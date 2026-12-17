import 'dart:async';

import 'package:dsh_client/dsh_client.dart';

import '../../l10n/l10n.dart';
import '../link_status.dart';

/// A DSH Web address the user typed in (设置 → 界面 → 网页版链接), connected
/// directly: no SSH, no relay account, no tunnel the app has to build.
///
/// The address carries the launch token in its query (`?token=…`); it is
/// exchanged once for the `dsh-auth` cookie and the client then speaks the
/// Host's `/api` and `/api/remote.mux` transport exactly like an SSH host does
/// behind its forward. [hostHeader] is only for a deployment that must be
/// dialled by a different authority than the URL's (a tunnel preserving
/// `127.0.0.1:port`, for example).
class WebHostLink implements HostLink {
  WebHostLink({
    required this.baseUri,
    required this.token,
    this.hostHeader,
    Stream<void>? kicks,
    Backoff? backoff,
    this.healthInterval = const Duration(seconds: 20),
  }) : _backoff = backoff ?? Backoff() {
    _kickSub = kicks?.listen((_) => kick());
  }

  final Uri baseUri;
  final String token;
  final String? hostHeader;
  final Duration healthInterval;

  final Backoff _backoff;
  final _statuses = StreamController<HostLinkStatus>.broadcast(sync: true);
  final _clients = StreamController<DshClient>.broadcast();
  final _delay = InterruptibleDelay();
  StreamSubscription<void>? _kickSub;
  HostLinkStatus _status = HostLinkStatus.idle;
  DshClient? _client;
  Future<DshClient>? _opening;
  Future<void>? _recovering;
  bool _closed = false;
  bool _published = false;
  int _reconnects = 0;

  @override
  HostLinkStatus get status => _status;

  @override
  Stream<HostLinkStatus> get statuses => _statuses.stream;

  @override
  Stream<DshClient> get clients => _clients.stream;

  @override
  DshClient? get currentClient => _status.isConnected ? _client : null;

  void _emit(HostLinkStatus next) {
    if (_closed) return;
    _status = next;
    _statuses.add(next);
  }

  @override
  Future<DshClient> open() {
    if (_closed) return Future.error(StateError('link closed'));
    final client = currentClient;
    if (client != null) return Future.value(client);
    return _opening ??= _run().whenComplete(() => _opening = null);
  }

  Future<DshClient> _run() async {
    _backoff.reset();
    var last = HostLinkError(HostLinkErrorKind.other, appL10n.commonConnectionFailed, retryable: true);
    while (!_closed) {
      try {
        return await _connectOnce();
      } on HostLinkError catch (e) {
        last = e;
      } catch (e) {
        last = HostLinkError(HostLinkErrorKind.other, appL10n.commonConnectionFailed, detail: '$e', retryable: true);
      }
      if (_closed || !last.retryable || _backoff.exhausted) break;
      final delay = _backoff.next();
      _emit(HostLinkStatus(
        HostLinkPhase.reconnecting,
        attempt: _backoff.attempt,
        error: last,
        nextRetryAt: DateTime.now().add(delay),
      ));
      await _delay.wait(delay);
    }
    _emit(HostLinkStatus(HostLinkPhase.failed, error: last));
    throw last;
  }

  Future<DshClient> _connectOnce() async {
    if (token.trim().isEmpty) {
      throw HostLinkError(HostLinkErrorKind.loginFailed, appL10n.webHostNoToken);
    }
    _emit(_status.withStep(HostLinkStep.connect, detail: baseUri.authority));
    final client = await DshClient.connect(
      baseUri: baseUri,
      token: token,
      hostHeader: hostHeader,
      backgroundLists: true,
    );
    if (_closed) {
      await client.close();
      throw StateError('link closed');
    }
    _emit(_status.withStep(HostLinkStep.login));
    final previous = _client;
    _client = client;
    _reconnects = 0;
    _backoff.reset();
    _emit(HostLinkStatus(
      HostLinkPhase.connected,
      completed: HostLinkStep.values.toSet(),
      detail: baseUri.authority,
    ));
    if (previous != null) unawaited(previous.close().catchError((_) {}));
    if (_published) _clients.add(client);
    _published = true;
    unawaited(_watch(client));
    return client;
  }

  /// Periodic readiness probe; a Host restart or a dead tunnel rebuilds the
  /// client instead of leaving a silently broken one.
  Future<void> _watch(DshClient client) async {
    while (!_closed && identical(client, _client)) {
      await Future<void>.delayed(healthInterval);
      if (_closed || !identical(client, _client)) return;
      final DshHealth health;
      try {
        health = await client.connection.checkHealth();
      } catch (_) {
        if (_closed || !identical(client, _client)) return;
        return _recover();
      }
      if (_closed || !identical(client, _client)) return;
      if (health == DshHealth.ok) continue;
      if (health == DshHealth.unauthorized) {
        _emit(HostLinkStatus(
          HostLinkPhase.failed,
          error: HostLinkError(HostLinkErrorKind.loginFailed, appL10n.remoteErrDshSignInExpired),
        ));
        return;
      }
      return _recover();
    }
  }

  Future<void> _recover() => _recovering ??= _recoverOnce().whenComplete(() => _recovering = null);

  Future<void> _recoverOnce() async {
    final old = _client;
    _client = null;
    if (old != null) unawaited(old.close().catchError((_) {}));
    while (!_closed) {
      _reconnects++;
      _emit(HostLinkStatus(HostLinkPhase.reconnecting, attempt: _reconnects));
      try {
        await _connectOnce();
        return;
      } on Object catch (e) {
        if (_closed) return;
        final error = e is HostLinkError
            ? e
            : HostLinkError(HostLinkErrorKind.other, appL10n.commonConnectionFailed, detail: '$e', retryable: true);
        if (!error.retryable || _backoff.exhausted) {
          _emit(HostLinkStatus(HostLinkPhase.failed, error: error));
          return;
        }
        final delay = _backoff.next();
        _emit(HostLinkStatus(HostLinkPhase.reconnecting, attempt: _reconnects, error: error));
        await _delay.wait(delay);
      }
    }
  }

  @override
  void kick() {
    _delay.skip();
    final client = currentClient;
    if (client == null) return;
    unawaited(client.connection.checkHealth().then((health) {
      if (health == DshHealth.unreachable) unawaited(_recover());
    }).catchError((_) {}));
  }

  @override
  void retry() {
    if (_closed) return;
    _backoff.reset();
    final client = currentClient;
    if (client != null) {
      _delay.skip();
      unawaited(_recover());
      return;
    }
    // A failed first open: run again through open().
    if (_status.phase == HostLinkPhase.failed) {
      unawaited(open().then((_) {}, onError: (_) {}));
    }
  }

  @override
  Future<void> close() async {
    if (_closed) return;
    _closed = true;
    _delay.cancel();
    await _kickSub?.cancel();
    final client = _client;
    _client = null;
    if (client != null) unawaited(client.close().catchError((_) {}));
    _emit(HostLinkStatus.idle);
    await _statuses.close();
    await _clients.close();
  }
}
