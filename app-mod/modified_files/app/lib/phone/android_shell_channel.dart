import 'dart:convert';

import 'package:flutter/services.dart';

Map<Object?, Object?> _map(Object? value) => value is Map ? value.cast<Object?, Object?>() : const {};

String? _code(Object? value) =>
    value is String && RegExp(r'^[a-zA-Z][a-zA-Z0-9_]{0,63}$').hasMatch(value) ? value : null;

int? _nonNegativeInt(Object? value) => value is int && value >= 0 ? value : null;

enum AndroidShellBackend {
  shizuku,
  adb,

  /// Only while a `host-root` plugin is enabled on the phone's engine.
  root;

  static AndroidShellBackend? parse(Object? value) => switch (value) {
    'shizuku' => shizuku,
    'adb' => adb,
    'root' => root,
    _ => null,
  };
}

class AndroidShellShizukuStatus {
  const AndroidShellShizukuStatus({this.installed = false, this.running = false, this.granted = false});

  factory AndroidShellShizukuStatus.fromMap(Map<Object?, Object?> value) => AndroidShellShizukuStatus(
    installed: value['installed'] == true,
    running: value['running'] == true,
    granted: value['granted'] == true,
  );

  final bool installed;
  final bool running;
  final bool granted;
}

class AndroidShellAdbStatus {
  const AndroidShellAdbStatus({this.paired = false, this.connected = false});

  factory AndroidShellAdbStatus.fromMap(Map<Object?, Object?> value) =>
      AndroidShellAdbStatus(paired: value['paired'] == true, connected: value['connected'] == true);

  final bool paired;
  final bool connected;
}

/// Older native builds send no `root`: unavailable.
class AndroidShellRootStatus {
  const AndroidShellRootStatus({this.available = false, this.connected = false, this.starting = false});

  factory AndroidShellRootStatus.fromMap(Map<Object?, Object?> value) => AndroidShellRootStatus(
    available: value['available'] == true,
    connected: value['connected'] == true,
    starting: value['starting'] == true,
  );

  final bool available;
  final bool connected;
  final bool starting;
}

/// Independent of the screen-control/background-display status and permissions.
class AndroidShellStatus {
  const AndroidShellStatus({
    this.supported = false,
    this.enabled = false,
    this.backend = AndroidShellBackend.shizuku,
    this.ready = false,
    this.uid,
    this.reasonCode,
    this.shizuku = const AndroidShellShizukuStatus(),
    this.adb = const AndroidShellAdbStatus(),
    this.root = const AndroidShellRootStatus(),
    this.limits = const {},
  });

  const AndroidShellStatus.unavailable(String code) : this(reasonCode: code);

  factory AndroidShellStatus.fromMap(Map<Object?, Object?> value) {
    if (value['v'] != 1 || value['v'] is! int) {
      return const AndroidShellStatus.unavailable('protocolMismatch');
    }
    final backend = AndroidShellBackend.parse(value['backend']);
    if (backend == null || value['enabled'] is! bool || value['ready'] is! bool) {
      return const AndroidShellStatus.unavailable('invalidResponse');
    }
    final limits = _map(value['limits']);
    return AndroidShellStatus(
      supported: true,
      enabled: value['enabled'] == true,
      backend: backend,
      ready: value['ready'] == true,
      uid: _nonNegativeInt(value['uid']),
      reasonCode: _code(value['reasonCode']),
      shizuku: AndroidShellShizukuStatus.fromMap(_map(value['shizuku'])),
      adb: AndroidShellAdbStatus.fromMap(_map(value['adb'])),
      root: AndroidShellRootStatus.fromMap(_map(value['root'])),
      limits: Map.unmodifiable({
        for (final key in const ['defaultTimeoutMs', 'maxTimeoutMs', 'maxOutputBytes', 'maxCommandBytes'])
          key: ?_nonNegativeInt(limits[key]),
      }),
    );
  }

  final bool supported;
  final bool enabled;
  final AndroidShellBackend backend;
  final bool ready;
  final int? uid;
  final String? reasonCode;
  final AndroidShellShizukuStatus shizuku;
  final AndroidShellAdbStatus adb;
  final AndroidShellRootStatus root;
  final Map<String, int> limits;
}

class AndroidShellResult {
  const AndroidShellResult(this.ok, {this.errorCode});

  factory AndroidShellResult.fromMap(Map<Object?, Object?> value) {
    if (value['ok'] == true) return const AndroidShellResult(true);
    return AndroidShellResult(false, errorCode: _code(value['errorCode']) ?? 'invalidResponse');
  }

  final bool ok;
  final String? errorCode;
}

/// One command run through the Shizuku/ADB shell. [ok] is false when the shell
/// refused or the transport failed; [stdout]/[stderr] then stay empty.
class AndroidShellExecResult {
  const AndroidShellExecResult({
    required this.ok,
    this.errorCode,
    this.exitCode,
    this.stdout = '',
    this.stderr = '',
    this.truncated = false,
    this.timedOut = false,
    this.durationMs = 0,
    this.uid,
    this.backend,
  });

  factory AndroidShellExecResult.fromMap(Map<Object?, Object?> value) {
    final ok = value['ok'] == true;
    final exit = value['exitCode'];
    return AndroidShellExecResult(
      ok: ok,
      errorCode: _code(value['errorCode']),
      exitCode: exit is int ? exit : null,
      stdout: value['stdout'] is String ? value['stdout']! as String : '',
      stderr: value['stderr'] is String ? value['stderr']! as String : '',
      truncated: value['truncated'] == true,
      timedOut: value['timedOut'] == true,
      durationMs: value['durationMs'] is int ? value['durationMs']! as int : 0,
      uid: _nonNegativeInt(value['uid']),
      backend: _code(value['backend']),
    );
  }

  final bool ok;
  final String? errorCode;
  final int? exitCode;
  final String stdout;
  final String stderr;
  final bool truncated;
  final bool timedOut;
  final int durationMs;
  final int? uid;
  final String? backend;
}

/// Setup only: opening/refreshing never authorizes, connects or runs a command.
/// Native reason/exception messages are deliberately not surfaced: they may
/// contain pairing input. The UI localizes stable error codes instead.
class AndroidShellChannel {
  const AndroidShellChannel();

  static const _channel = MethodChannel('dsh/phone');

  Future<AndroidShellStatus> status() async {
    try {
      final value = await _channel.invokeMethod<Object?>('androidShellStatus');
      if (value is! Map) return const AndroidShellStatus.unavailable('invalidResponse');
      return AndroidShellStatus.fromMap(value.cast<Object?, Object?>());
    } on MissingPluginException {
      return const AndroidShellStatus.unavailable('nativeUnavailable');
    } on PlatformException catch (error) {
      return AndroidShellStatus.unavailable(_code(error.code) ?? 'invalidResponse');
    }
  }

  Future<AndroidShellResult> configure({required bool enabled, required AndroidShellBackend backend}) =>
      _result('configureAndroidShell', {'enabled': enabled, 'backend': backend.name});

  /// Turns the shell on and connects it for the phone bridge, even while 手机操控
  /// is off (the bridge is its own opt-in). Returns the status afterwards.
  Future<AndroidShellStatus> prepareBridgeShell(AndroidShellBackend backend) async {
    try {
      final value = await _channel.invokeMethod<Object?>('phoneBridgePrepareShell', {'backend': backend.name});
      if (value is! Map) return const AndroidShellStatus.unavailable('invalidResponse');
      return AndroidShellStatus.fromMap(value.cast<Object?, Object?>());
    } on MissingPluginException {
      return const AndroidShellStatus.unavailable('nativeUnavailable');
    } on PlatformException catch (error) {
      return AndroidShellStatus.unavailable(_code(error.code) ?? 'invalidResponse');
    }
  }

  Future<bool> requestPermission() => _bool('androidShellRequestPermission');

  Future<AndroidShellResult> startPairing() => _result('androidShellStartPairing');

  Future<AndroidShellResult> pair(String code, {int? port}) {
    if (code.length != 6 || !RegExp(r'^[0-9]{6}$').hasMatch(code) || !_validPort(port)) {
      return Future.value(const AndroidShellResult(false, errorCode: 'invalidArguments'));
    }
    return _result('androidShellPair', {'code': code, 'port': ?port});
  }

  Future<AndroidShellResult> connect({int? port}) {
    if (!_validPort(port)) return Future.value(const AndroidShellResult(false, errorCode: 'invalidArguments'));
    return _result('androidShellConnect', {'port': ?port});
  }

  Future<bool> stop() => _bool('androidShellStop');

  /// Runs one command through the configured Shizuku/ADB shell. The native side
  /// applies its own 2048-byte and 60-second bounds.
  Future<AndroidShellExecResult> execute(String command, {int timeoutMs = 30000}) async {
    final watch = Stopwatch()..start();
    final text = command.trim();
    if (text.isEmpty || utf8.encode(command).length > 2048) {
      return const AndroidShellExecResult(ok: false, errorCode: 'invalidCommand');
    }
    final bounded = timeoutMs.clamp(1000, 60000);
    try {
      final value = await _channel.invokeMethod<Object?>('androidShellExecute', {
        'command': text,
        'timeoutMs': bounded,
      });
      final result = AndroidShellExecResult.fromMap(_map(value));
      return result.durationMs > 0
          ? result
          : AndroidShellExecResult(
              ok: result.ok,
              errorCode: result.errorCode,
              exitCode: result.exitCode,
              stdout: result.stdout,
              stderr: result.stderr,
              truncated: result.truncated,
              timedOut: result.timedOut,
              durationMs: watch.elapsedMilliseconds,
              uid: result.uid,
              backend: result.backend,
            );
    } on MissingPluginException {
      return const AndroidShellExecResult(ok: false, errorCode: 'nativeUnavailable');
    } on PlatformException catch (error) {
      return AndroidShellExecResult(ok: false, errorCode: _code(error.code) ?? 'invalidResponse');
    }
  }

  bool _validPort(int? port) => port == null || (port >= 1 && port <= 65535);

  Future<AndroidShellResult> _result(String method, [Map<String, Object?>? arguments]) async {
    try {
      final value = await _channel.invokeMethod<Object?>(method, arguments);
      return AndroidShellResult.fromMap(_map(value));
    } on MissingPluginException {
      return const AndroidShellResult(false, errorCode: 'nativeUnavailable');
    } on PlatformException catch (error) {
      return AndroidShellResult(false, errorCode: _code(error.code) ?? 'invalidResponse');
    }
  }

  Future<bool> _bool(String method) async {
    try {
      return await _channel.invokeMethod<Object?>(method) == true;
    } on MissingPluginException {
      return false;
    } on PlatformException {
      return false;
    }
  }
}
