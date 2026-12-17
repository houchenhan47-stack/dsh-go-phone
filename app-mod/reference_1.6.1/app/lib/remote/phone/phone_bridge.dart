// 手机桥 (phone bridge): the computer's DSH reaches this phone over the web
// server it already exposes, and runs commands here as root.
//
// The computer side is the dsh-go-phone plugin: a WebSocket at
// /dsh-go/phone?token=<pairing code>, plus the phone_exec / phone_status tools.
// This client dials that socket, answers hello with the device's facts, and for
// every exec frame runs the command through su when it is installed, otherwise
// through /system/bin/sh as this app's own user, returning the framed result.
//
// Policy B: commands run without a confirmation prompt (the pairing code and
// the explicit 启用手机桥 switch are the consent); close the switch to cut the
// bridge at once. Every command is appended to a short local audit.

import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter/foundation.dart';

import '../../phone/android_shell_channel.dart';
import 'phone_bridge_native.dart';

/// Where the bridge stands, for the settings row and the status sheet.
enum PhoneBridgePhase { off, connecting, connected, retrying, failed }

/// Which identity ran the last command: root through su, the Shizuku/ADB shell,
/// or the app's own user.
enum PhoneExecMode { root, privileged, user }

/// The permission tier the user picked for the bridge. [auto] resolves to root
/// when su exists, otherwise to the Shizuku/ADB shell when it is ready, and
/// finally to the app's own user.
enum PhoneBridgeTier {
  auto,
  root,
  privileged,
  user;

  static PhoneBridgeTier parse(Object? value) => switch (value) {
    'root' => root,
    'privileged' => privileged,
    'user' => user,
    _ => auto,
  };
}

@immutable
class PhoneBridgeLink {
  const PhoneBridgeLink({
    required this.tier,
    required this.preference,
    required this.suInstalled,
    required this.privilegedReady,
    required this.backend,
    required this.endpoint,
  });

  final PhoneBridgeTier tier;
  final PhoneBridgeTier preference;
  final bool suInstalled;
  final bool privilegedReady;
  final String backend;
  final String endpoint;

  bool get virtualScreen =>
      (tier == PhoneBridgeTier.root && suInstalled) ||
      (tier == PhoneBridgeTier.privileged && privilegedReady);

  Map<String, Object?> toJson() => {
    'tier': tier.name,
    'preference': preference.name,
    'suInstalled': suInstalled,
    'privilegedReady': privilegedReady,
    'backend': backend,
    'endpoint': endpoint,
    'virtualScreen': virtualScreen,
  };
}

@immutable
class PhoneBridgeStatus {
  const PhoneBridgeStatus({
    this.phase = PhoneBridgePhase.off,
    this.detail = '',
    this.deviceName = '',
    this.lastSeen,
    this.execCount = 0,
    this.lastMode,
    this.tier = PhoneBridgeTier.auto,
    this.suInstalled = false,
    this.privilegedReady = false,
  });

  final PhoneBridgePhase phase;

  /// Why it is retrying or failed; empty while all is well.
  final String detail;
  final String deviceName;
  final DateTime? lastSeen;
  final int execCount;

  /// Identity of the most recent command; null until one has run.
  final PhoneExecMode? lastMode;

  /// Effective tier this phone actually runs at.
  final PhoneBridgeTier tier;
  final bool suInstalled;
  final bool privilegedReady;

  bool get live => phase == PhoneBridgePhase.connected;

  bool get canScreen =>
      (tier == PhoneBridgeTier.root && suInstalled) ||
      (tier == PhoneBridgeTier.privileged && privilegedReady);

  PhoneBridgeStatus copyWith({
    PhoneBridgePhase? phase,
    String? detail,
    String? deviceName,
    DateTime? lastSeen,
    int? execCount,
    PhoneExecMode? lastMode,
    PhoneBridgeTier? tier,
    bool? suInstalled,
    bool? privilegedReady,
  }) => PhoneBridgeStatus(
    phase: phase ?? this.phase,
    detail: detail ?? this.detail,
    deviceName: deviceName ?? this.deviceName,
    lastSeen: lastSeen ?? this.lastSeen,
    execCount: execCount ?? this.execCount,
    lastMode: lastMode ?? this.lastMode,
    tier: tier ?? this.tier,
    suInstalled: suInstalled ?? this.suInstalled,
    privilegedReady: privilegedReady ?? this.privilegedReady,
  );
}

@immutable
class PhoneBridgeAuditEntry {
  const PhoneBridgeAuditEntry({
    required this.at,
    required this.command,
    required this.exitCode,
    required this.durationMs,
    required this.mode,
  });

  final DateTime at;
  final String command;
  final int exitCode;
  final int durationMs;
  final PhoneExecMode mode;

  Map<String, Object?> toJson() => {
    'at': at.toIso8601String(),
    'command': command,
    'exitCode': exitCode,
    'durationMs': durationMs,
    'mode': mode.name,
  };
}

@immutable
class PhoneExecResult {
  const PhoneExecResult({
    required this.exitCode,
    required this.stdout,
    required this.stderr,
    required this.truncated,
    required this.timedOut,
    required this.durationMs,
    required this.mode,
  });

  final int exitCode;
  final String stdout;
  final String stderr;
  final bool truncated;
  final bool timedOut;
  final int durationMs;

  /// root when su ran the command, user when the app's own shell did.
  final PhoneExecMode mode;
}

/// One WebSocket link to the computer's DSH; reconnects on its own until [stop].
class PhoneBridgeClient {
  PhoneBridgeClient({
    required this.endpoint,
    required this.token,
    required this.device,
    required this.link,
    required this.onStatus,
    required this.onAudit,
    this.screen = const PhoneBridgeScreenChannel(),
  });

  /// ws(s)://host/dsh-go/phone, token in [token].
  final Uri endpoint;
  final String token;
  final Map<String, Object?> device;
  final PhoneBridgeLink link;
  final PhoneBridgeScreenChannel screen;
  final void Function(PhoneBridgeStatus status) onStatus;
  final void Function(PhoneBridgeAuditEntry entry) onAudit;

  WebSocket? _socket;
  Timer? _retryTimer;
  Timer? _handshakeTimer;
  bool _closed = true;
  int _attempt = 0;
  int _execCount = 0;
  DateTime? _lastSeen;
  PhoneBridgeStatus _status = const PhoneBridgeStatus();
  final _pending = <String, bool>{};
  bool _screenActive = false;
  bool _screenPushWanted = false;
  bool _screenPushInFlight = false;
  Timer? _screenPushTimer;
  int _screenPushFps = 30;
  int _screenPushGeneration = 0;
  int _lastPushSequence = -1;
  int _screenPushIntervalMs = 33;

  /// The longest command accepted, the same bound the tool's description states.
  static const maxCommandBytes = 8192;
  static const maxCaptureChars = 200000;

  PhoneBridgeStatus get status => _status;

  Future<void> start() async {
    if (!_closed) return;
    _closed = false;
    _attempt = 0;
    await _connect();
  }

  Future<void> stop() async {
    _closed = true;
    _retryTimer?.cancel();
    _retryTimer = null;
    _handshakeTimer?.cancel();
    _handshakeTimer = null;
    await _stopScreenIfNeeded();
    final socket = _socket;
    _socket = null;
    if (socket != null) {
      try {
        await socket.close(1000, 'bridge off');
      } catch (_) {}
    }
    _emit(const PhoneBridgeStatus(phase: PhoneBridgePhase.off));
  }

  void _emit(PhoneBridgeStatus next) {
    _status = next;
    onStatus(next);
  }

  Uri get _url {
    final query = Map<String, String>.from(endpoint.queryParameters);
    query['token'] = token;
    return endpoint.replace(queryParameters: query);
  }

  Future<void> _connect() async {
    if (_closed) return;
    _retryTimer = null;
    _emit(
      PhoneBridgeStatus(
        phase: _attempt == 0 ? PhoneBridgePhase.connecting : PhoneBridgePhase.retrying,
        detail: _attempt == 0 ? '' : '第 $_attempt 次重连',
        deviceName: _status.deviceName,
        lastSeen: _lastSeen,
        execCount: _execCount,
        lastMode: _status.lastMode,
        tier: link.tier,
        suInstalled: link.suInstalled,
        privilegedReady: link.privilegedReady,
      ),
    );
    try {
      final socket = await WebSocket.connect(_url.toString()).timeout(const Duration(seconds: 15));
      if (_closed) {
        await socket.close(1000, 'bridge off');
        return;
      }
      _socket = socket;
      socket.listen(_onMessage, onDone: _onDone, onError: (Object error) => _onDone(), cancelOnError: true);
      // A socket that opens but never answers hello is not usable; retry rather
      // than sit on "connecting" forever (common with a wrong custom WS path).
      _handshakeTimer?.cancel();
      _handshakeTimer = Timer(const Duration(seconds: 10), () {
        if (_status.phase == PhoneBridgePhase.connected || _socket != socket) return;
        unawaited(socket.close(4002, 'hello timeout'));
        _onDone(detail: '握手超时');
      });
    } catch (error) {
      _onDone(detail: _describe(error));
    }
  }

  String _describe(Object error) {
    if (error is SocketException) return error.message;
    if (error is WebSocketException) return error.message;
    if (error is TimeoutException) return '连接超时';
    return error.toString();
  }

  Future<void> _stopScreenIfNeeded() async {
    _stopScreenPush();
    if (!_screenActive) return;
    _screenActive = false;
    try {
      await screen.stop();
    } catch (_) {}
  }

  void _onDone({String detail = ''}) {
    // The socket can report done after a handshake-timeout retry was already
    // scheduled; keep one retry per failed connection.
    if (_socket == null && _retryTimer != null) return;
    _socket = null;
    _handshakeTimer?.cancel();
    _handshakeTimer = null;
    unawaited(_stopScreenIfNeeded());
    if (_closed) return;
    _attempt += 1;
    final delay = Duration(seconds: _attempt >= 5 ? 30 : (1 << _attempt).clamp(2, 30).toInt());
    _emit(
      PhoneBridgeStatus(
        phase: PhoneBridgePhase.retrying,
        detail: detail.isEmpty ? '连接断开，$delay 后重试' : '$detail；$delay 后重试',
        deviceName: _status.deviceName,
        lastSeen: _lastSeen,
        execCount: _execCount,
        lastMode: _status.lastMode,
        tier: link.tier,
        suInstalled: link.suInstalled,
        privilegedReady: link.privilegedReady,
      ),
    );
    _retryTimer?.cancel();
    _retryTimer = Timer(delay, _connect);
  }

  void _send(Map<String, Object?> frame) {
    final socket = _socket;
    if (socket == null) return;
    try {
      socket.add(jsonEncode(frame));
    } catch (_) {}
  }

  void _onMessage(dynamic data) {
    if (data is! String) return;
    final Object? decoded = jsonDecode(data);
    if (decoded is! Map) return;
    final frame = decoded.cast<String, dynamic>();
    switch (frame['type']) {
      case 'welcome':
        _send({'type': 'hello', 'device': device, 'link': link.toJson()});
      case 'hello-ack':
        _handshakeTimer?.cancel();
        _handshakeTimer = null;
        _attempt = 0;
        _lastSeen = DateTime.now();
        final acked = frame['device'];
        final name = acked is Map ? '${acked['name'] ?? ''}'.trim() : '';
        _emit(
          PhoneBridgeStatus(
            phase: PhoneBridgePhase.connected,
            deviceName: name.isEmpty ? '${device['name'] ?? ''}' : name,
            lastSeen: _lastSeen,
            execCount: _execCount,
            lastMode: _status.lastMode,
            tier: link.tier,
            suInstalled: link.suInstalled,
            privilegedReady: link.privilegedReady,
          ),
        );
      case 'ping':
        _send({'type': 'pong', 'now': DateTime.now().toUtc().toIso8601String()});
      case 'exec':
        final id = '${frame['id'] ?? ''}';
        if (id.isEmpty || _pending.containsKey(id)) return;
        _pending[id] = true;
        unawaited(_run(id, frame));
      case 'screen':
        final id = '${frame['id'] ?? ''}';
        if (id.isEmpty || _pending.containsKey('screen:$id')) return;
        _pending['screen:$id'] = true;
        unawaited(_runScreen(id, frame));
    }
  }

  Future<void> _runScreen(String id, Map<String, dynamic> frame) async {
    final key = 'screen:$id';
    final action = '${frame['action'] ?? ''}';
    Map<String, Object?> result;
    if (!link.virtualScreen) {
      result = const {'ok': false, 'error': 'tierUnsupported'};
    } else {
      try {
        switch (action) {
          case 'start':
            final started = await screen.start(
              '${frame['packageName'] ?? 'com.android.settings'}',
              shortSide: switch (frame['shortSide']) {
                final num n => n.toInt(),
                _ => 720,
              },
              tier: link.tier.name,
              backend: link.backend,
              fps: switch (frame['fps']) {
                final num n => n.toInt(),
                _ => 30,
              },
              previewShortSide: switch (frame['previewShortSide'] ?? frame['shortSide']) {
                final num n => n.toInt(),
                _ => 720,
              },
              quality: switch (frame['quality']) {
                final num n => n.toInt(),
                _ => 65,
              },
            );
            _screenActive = started.status.active;
            _lastPushSequence = started.status.sequence;
            _stopScreenPush();
            result = _screenResult(started);
          case 'stop':
            _stopScreenPush();
            result = _screenResult(await screen.stop());
            _screenActive = false;
          case 'watch':
            final enabled = frame['enabled'] == true;
            if (enabled) {
              _startScreenPush(switch (frame['fps']) {
                final num n => n.toInt(),
                _ => _screenPushFps,
              });
            } else {
              _stopScreenPush();
            }
            result = {'ok': true, 'watch': _screenPushWanted};
          case 'frame':
            final frameResult = await screen.frame(after: switch (frame['after']) {
              final num n => n.toInt(),
              _ => -1,
            });
            final bytes = frameResult.bytes;
            result = {
              'ok': frameResult.ok,
              'error': frameResult.error,
              'busy': frameResult.busy,
              'state': frameResult.state,
              'hasFrame': bytes != null,
              'bytes': bytes == null ? null : base64Encode(bytes),
              'width': frameResult.width,
              'height': frameResult.height,
              'sequence': frameResult.sequence,
            };
          case 'input':
            final ok = await screen.input(
              action: '${frame['input'] ?? frame['gesture'] ?? ''}',
              x: _fraction(frame['x']),
              y: _fraction(frame['y']),
              x2: _fraction(frame['x2']),
              y2: _fraction(frame['y2']),
              durationMs: switch (frame['durationMs']) {
                final num n => n.toInt(),
                _ => null,
              },
              key: frame['key'] is String ? frame['key'] as String : null,
              text: frame['text'] is String ? frame['text'] as String : null,
            );
            result = {'ok': ok, 'error': ok ? '' : 'inputFailed'};
          default:
            result = {'ok': false, 'error': 'unknownAction'};
        }
      } catch (error) {
        result = {'ok': false, 'error': '$error'};
      }
    }
    _pending.remove(key);
    _send({'type': 'screen-result', 'id': id, ...result});
  }

  Map<String, Object?> _screenResult(PhoneBridgeScreenResult value) => {
    'ok': value.ok,
    'error': value.error,
    'active': value.status.active,
    'displayId': value.status.displayId,
    'width': value.status.width,
    'height': value.status.height,
    'packageName': value.status.packageName,
    'sequence': value.status.sequence,
  };

  void _startScreenPush(int fps) {
    _screenPushWanted = true;
    _screenPushFps = fps.clamp(5, 60);
    // A new viewer must not inherit a request left in flight by the previous one.
    _screenPushGeneration++;
    _screenPushInFlight = false;
    _screenPushTimer?.cancel();
    _screenPushIntervalMs = (1000 / _screenPushFps).round().clamp(16, 200);
    _scheduleScreenPush(_screenPushGeneration, 0);
  }

  /// A self-rescheduling push loop. A periodic timer that skips ticks while a
  /// frame is in flight silently halves the rate (30 fps becomes 15 fps), so
  /// the next request starts relative to when the previous one finished.
  void _scheduleScreenPush(int generation, int delayMs) {
    if (generation != _screenPushGeneration || !_screenPushWanted) return;
    _screenPushTimer?.cancel();
    _screenPushTimer = Timer(Duration(milliseconds: delayMs), () async {
      if (generation != _screenPushGeneration || !_screenPushWanted) return;
      final startedAt = DateTime.now().millisecondsSinceEpoch;
      await _pushScreenFrame(generation);
      if (generation != _screenPushGeneration || !_screenPushWanted) return;
      final elapsed = DateTime.now().millisecondsSinceEpoch - startedAt;
      final wait = (_screenPushIntervalMs - elapsed).clamp(0, _screenPushIntervalMs);
      _scheduleScreenPush(generation, wait);
    });
  }

  void _stopScreenPush() {
    _screenPushWanted = false;
    _screenPushGeneration++;
    _screenPushTimer?.cancel();
    _screenPushTimer = null;
  }

  /// One frame in flight at a time; the encoder is local, so this keeps the
  /// cadence up without letting a slow tunnel queue stale frames.
  Future<void> _pushScreenFrame(int generation) async {
    if (generation != _screenPushGeneration || !_screenPushWanted || _screenPushInFlight ||
        !_screenActive || _socket == null) {
      return;
    }
    _screenPushInFlight = true;
    try {
      final frameResult = await screen
          .frame(after: _lastPushSequence)
          .timeout(const Duration(seconds: 3));
      if (generation != _screenPushGeneration || !_screenPushWanted || !frameResult.ok) return;
      final bytes = frameResult.bytes;
      if (bytes == null || bytes.isEmpty) return;
      if (frameResult.sequence <= _lastPushSequence) return;
      _lastPushSequence = frameResult.sequence;
      _send({
        'type': 'screen-frame',
        'width': frameResult.width,
        'height': frameResult.height,
        'sequence': frameResult.sequence,
        'bytes': base64Encode(bytes),
      });
    } catch (_) {
      // A transient native failure is retried by the next tick.
    } finally {
      _screenPushInFlight = false;
    }
  }

  double? _fraction(Object? value) => value is num ? value.toDouble() : null;

  Future<void> _run(String id, Map<String, dynamic> frame) async {
    final command = '${frame['command'] ?? ''}';
    final timeoutMs = switch (frame['timeoutMs']) {
      final num n => n.toInt().clamp(1000, 120000),
      _ => 30000,
    };
    final cwd = '${frame['cwd'] ?? ''}'.trim();
    PhoneExecResult result;
    try {
      result = await runBridgeCommand(command, timeoutMs: timeoutMs, cwd: cwd.isEmpty ? null : cwd, tier: link.tier);
    } catch (error) {
      // A broken local runner must still answer the computer, or its phone_exec
      // call waits for its own timeout with no explanation.
      result = PhoneExecResult(
        exitCode: 125,
        stdout: '',
        stderr: 'bridge error: $error',
        truncated: false,
        timedOut: false,
        durationMs: 0,
        mode: switch (link.tier) {
          PhoneBridgeTier.root => PhoneExecMode.root,
          PhoneBridgeTier.privileged => PhoneExecMode.privileged,
          _ => PhoneExecMode.user,
        },
      );
    }
    _pending.remove(id);
    _execCount += 1;
    _lastSeen = DateTime.now();
    _send({
      'type': 'result',
      'id': id,
      'exitCode': result.exitCode,
      'stdout': result.stdout,
      'stderr': result.stderr,
      'truncated': result.truncated,
      'timedOut': result.timedOut,
      'durationMs': result.durationMs,
      'mode': result.mode.name,
    });
    try {
      onAudit(
        PhoneBridgeAuditEntry(
          at: DateTime.now(),
          command: command,
          exitCode: result.exitCode,
          durationMs: result.durationMs,
          mode: result.mode,
        ),
      );
    } catch (_) {}
    if (_status.phase == PhoneBridgePhase.connected) {
      _emit(_status.copyWith(execCount: _execCount, lastSeen: _lastSeen, lastMode: result.mode));
    }
  }
}

/// The su binary this phone exposes, if any. Existence is only a capability
/// hint: a root manager may still refuse the request, and the command output
/// is the source of truth for which uid actually ran.
String? phoneBridgeSuPath() {
  for (final path in const ['/system/bin/su', '/system/xbin/su', '/sbin/su', '/su/bin/su', '/debug_ramdisk/su']) {
    try {
      if (File(path).existsSync()) return path;
    } catch (_) {}
  }
  final path = Platform.environment['PATH'] ?? '';
  for (final dir in path.split(':')) {
    if (dir.isEmpty) continue;
    try {
      if (File('$dir/su').existsSync()) return '$dir/su';
    } catch (_) {}
  }
  return null;
}

/// Whether a su binary exists. Cheap enough to call while building the UI; it
/// never starts a process.
bool phoneBridgeSuInstalled() => phoneBridgeSuPath() != null;

/// Turns on and connects the Shizuku/ADB shell for an explicit privileged tier.
///
/// Never grants the OS permission itself: Shizuku has to be installed, running
/// and already granted, or wireless ADB already paired. Returns the status as
/// it stands afterwards, whatever the outcome.
Future<AndroidShellStatus> _preparePrivilegedShell(AndroidShellStatus shell) async {
  if (!shell.supported) return shell;
  final backend = shell.shizuku.running && shell.shizuku.granted
      ? AndroidShellBackend.shizuku
      : shell.adb.paired
      ? AndroidShellBackend.adb
      : shell.backend;
  if (shell.enabled && shell.backend == backend && shell.ready) return shell;
  // Native side enables and connects in one step; it is allowed to do so while
  // 手机操控 is off, because the bridge's own tier choice is the opt-in.
  return const AndroidShellChannel().prepareBridgeShell(backend);
}

/// Resolves the effective tier and the facts the computer needs to render it.
Future<PhoneBridgeLink> resolvePhoneBridgeLink({
  required PhoneBridgeTier preference,
  required Uri endpoint,
}) async {
  final su = phoneBridgeSuInstalled();
  var shell = await const AndroidShellChannel().status();
  // Picking the privileged tier is itself the consent to use the phone's
  // Shizuku/ADB shell, so bring that capability up instead of silently
  // dropping to the app-user tier for a switch that lives on another page.
  if (preference == PhoneBridgeTier.privileged) shell = await _preparePrivilegedShell(shell);
  final privilegedReady = shell.supported && shell.ready;
  var tier = preference;
  if (tier == PhoneBridgeTier.auto) {
    tier = su
        ? PhoneBridgeTier.root
        : privilegedReady
        ? PhoneBridgeTier.privileged
        : PhoneBridgeTier.user;
  } else if (tier == PhoneBridgeTier.root && !su) {
    // Choosing root on a phone without su must not pretend commands or the
    // virtual display work: fall back to what is actually available.
    tier = privilegedReady ? PhoneBridgeTier.privileged : PhoneBridgeTier.user;
  } else if (tier == PhoneBridgeTier.privileged && !privilegedReady) {
    tier = PhoneBridgeTier.user;
  }
  return PhoneBridgeLink(
    tier: tier,
    preference: preference,
    suInstalled: su,
    privilegedReady: privilegedReady,
    backend: shell.backend.name,
    endpoint: endpoint.toString(),
  );
}

/// Runs [command] at the requested tier, bounded by [timeoutMs].
///
/// root uses su only, privileged uses the Shizuku/ADB shell, user uses the
/// app's own /system/bin/sh (no root, Android sandbox still applies). auto
/// resolves to root when su exists, then privileged when that shell is ready,
/// then user.
Future<PhoneExecResult> runBridgeCommand(
  String command, {
  required int timeoutMs,
  String? cwd,
  PhoneBridgeTier tier = PhoneBridgeTier.auto,
}) async {
  final watch = Stopwatch()..start();
  if (command.trim().isEmpty) {
    return const PhoneExecResult(
      exitCode: 2,
      stdout: '',
      stderr: 'empty command',
      truncated: false,
      timedOut: false,
      durationMs: 0,
      mode: PhoneExecMode.user,
    );
  }
  var text = command;
  if (text.length > PhoneBridgeClient.maxCommandBytes) {
    text = text.substring(0, PhoneBridgeClient.maxCommandBytes);
  }
  if (cwd != null && cwd.isNotEmpty) {
    text = 'cd ${_shellQuote(cwd)} && $text';
  }

  var effective = tier;
  if (effective == PhoneBridgeTier.auto) {
    if (phoneBridgeSuPath() != null) {
      effective = PhoneBridgeTier.root;
    } else {
      final shell = await const AndroidShellChannel().status();
      effective = shell.supported && shell.ready ? PhoneBridgeTier.privileged : PhoneBridgeTier.user;
    }
  }

  switch (effective) {
    case PhoneBridgeTier.root:
      final su = phoneBridgeSuPath();
      if (su == null) {
        return PhoneExecResult(
          exitCode: 126,
          stdout: '',
          stderr: 'root 档已选，但这台手机没有可用的 su（未 root 或 root 管理器未授权）',
          truncated: false,
          timedOut: false,
          durationMs: watch.elapsedMilliseconds,
          mode: PhoneExecMode.root,
        );
      }
      return _runRoot(su, text, timeoutMs, watch);
    case PhoneBridgeTier.privileged:
      return _runPrivileged(text, timeoutMs, watch);
    case PhoneBridgeTier.user:
      return _runProcess('/system/bin/sh', ['-c', text], timeoutMs, PhoneExecMode.user, watch);
    case PhoneBridgeTier.auto:
      return _runProcess('/system/bin/sh', ['-c', text], timeoutMs, PhoneExecMode.user, watch);
  }
}

/// Some su builds (AOSP userdebug, older SuperSU) take a uid/gid, not `-c`.
/// Retry those as `su 0 sh -c` instead of reporting the root tier as broken.
Future<PhoneExecResult> _runRoot(String su, String text, int timeoutMs, Stopwatch watch) async {
  final direct = await _runProcess(su, ['-c', text], timeoutMs, PhoneExecMode.root, watch);
  if (direct.exitCode != 0 && direct.stderr.contains('invalid uid/gid')) {
    return _runProcess(su, ['0', 'sh', '-c', text], timeoutMs, PhoneExecMode.root, watch);
  }
  return direct;
}

Future<PhoneExecResult> _runPrivileged(String command, int timeoutMs, Stopwatch watch) async {
  final result = await const AndroidShellChannel().execute(command, timeoutMs: timeoutMs);
  if (!result.ok) {
    final code = result.errorCode ?? 'shellUnavailable';
    return PhoneExecResult(
      exitCode: 126,
      stdout: result.stdout,
      stderr: result.stderr.isNotEmpty ? result.stderr : 'Shizuku/ADB shell 不可用：$code',
      truncated: result.truncated,
      timedOut: result.timedOut,
      durationMs: result.durationMs > 0 ? result.durationMs : watch.elapsedMilliseconds,
      mode: PhoneExecMode.privileged,
    );
  }
  return PhoneExecResult(
    exitCode: result.timedOut ? 124 : (result.exitCode ?? -1),
    stdout: result.stdout,
    stderr: result.stderr,
    truncated: result.truncated,
    timedOut: result.timedOut,
    durationMs: result.durationMs > 0 ? result.durationMs : watch.elapsedMilliseconds,
    mode: PhoneExecMode.privileged,
  );
}

Future<PhoneExecResult> _runProcess(
  String executable,
  List<String> arguments,
  int timeoutMs,
  PhoneExecMode mode,
  Stopwatch watch,
) async {
  Process process;
  try {
    process = await Process.start(executable, arguments);
  } on ProcessException {
    return PhoneExecResult(
      exitCode: 127,
      stdout: '',
      stderr: 'no usable shell: $executable could not start',
      truncated: false,
      timedOut: false,
      durationMs: watch.elapsedMilliseconds,
      mode: mode,
    );
  }
  final out = _Capture();
  final err = _Capture();
  final outDone = process.stdout.transform(const Utf8Decoder(allowMalformed: true)).listen(out.add).asFuture<void>();
  final errDone = process.stderr.transform(const Utf8Decoder(allowMalformed: true)).listen(err.add).asFuture<void>();
  var timedOut = false;
  final timer = Timer(Duration(milliseconds: timeoutMs), () {
    timedOut = true;
    process.kill(ProcessSignal.sigkill);
  });
  int exitCode;
  try {
    exitCode = await process.exitCode;
  } catch (_) {
    exitCode = -1;
  }
  timer.cancel();
  try {
    await Future.wait([outDone, errDone]).timeout(const Duration(seconds: 2));
  } catch (_) {}
  return PhoneExecResult(
    exitCode: timedOut ? 124 : exitCode,
    stdout: out.value,
    stderr: err.value,
    truncated: out.truncated || err.truncated,
    timedOut: timedOut,
    durationMs: watch.elapsedMilliseconds,
    mode: mode,
  );
}

String _shellQuote(String value) => "'${value.replaceAll("'", "'\\''")}'";

class _Capture {
  final _buffer = StringBuffer();
  var _length = 0;
  var truncated = false;

  void add(String chunk) {
    if (truncated) return;
    final room = PhoneBridgeClient.maxCaptureChars - _length;
    if (chunk.length <= room) {
      _buffer.write(chunk);
      _length += chunk.length;
    } else {
      _buffer.write(chunk.substring(0, room));
      _length += room;
      truncated = true;
    }
  }

  String get value => _buffer.toString();
}
