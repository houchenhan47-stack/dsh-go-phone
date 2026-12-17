import 'package:flutter/services.dart';

/// Native virtual-screen surface exposed by PhonePlugin as `dsh/phone`.
///
/// The App only opens this on the root or privileged tier; the native engine
/// hosts the display and the frames arrive as JPEG bytes.
class PhoneBridgeScreenStatus {
  const PhoneBridgeScreenStatus({
    this.active = false,
    this.displayId = 0,
    this.width = 0,
    this.height = 0,
    this.packageName = '',
    this.sequence = 0,
    this.error = '',
  });

  factory PhoneBridgeScreenStatus.fromMap(Map<Object?, Object?> value) => PhoneBridgeScreenStatus(
    active: value['active'] == true,
    displayId: _int(value['displayId']),
    width: _int(value['width']),
    height: _int(value['height']),
    packageName: value['packageName'] is String ? value['packageName']! as String : '',
    sequence: _int(value['sequence']),
    error: value['error'] is String ? value['error']! as String : '',
  );

  final bool active;
  final int displayId;
  final int width;
  final int height;
  final String packageName;
  final int sequence;
  final String error;
}

class PhoneBridgeScreenResult {
  const PhoneBridgeScreenResult(this.ok, {this.error = 'invalidResponse', this.status = const PhoneBridgeScreenStatus()});

  factory PhoneBridgeScreenResult.fromMap(Map<Object?, Object?> value) => PhoneBridgeScreenResult(
    value['ok'] == true,
    error: value['error'] is String ? value['error']! as String : '',
    status: PhoneBridgeScreenStatus.fromMap(value),
  );

  final bool ok;
  final String error;
  final PhoneBridgeScreenStatus status;
}

class PhoneBridgeScreenFrame {
  const PhoneBridgeScreenFrame({
    required this.ok,
    this.error = '',
    this.busy = false,
    this.state = '',
    this.bytes,
    this.width = 0,
    this.height = 0,
    this.sequence = 0,
  });

  factory PhoneBridgeScreenFrame.fromMap(Map<Object?, Object?> value) {
    final raw = value['bytes'];
    return PhoneBridgeScreenFrame(
      ok: value['ok'] == true,
      error: value['error'] is String ? value['error']! as String : '',
      busy: value['busy'] == true,
      state: value['state'] is String ? value['state']! as String : '',
      bytes: raw is Uint8List ? raw : raw is List<int> ? Uint8List.fromList(raw) : null,
      width: _int(value['width']),
      height: _int(value['height']),
      sequence: _int(value['sequence']),
    );
  }

  final bool ok;
  final String error;
  final bool busy;
  final String state;
  final Uint8List? bytes;
  final int width;
  final int height;
  final int sequence;
}

int _int(Object? value) => value is int ? value : 0;

class PhoneBridgeScreenChannel {
  const PhoneBridgeScreenChannel();

  static const _channel = MethodChannel('dsh/phone');

  Future<PhoneBridgeScreenResult> start(
    String packageName, {
    int shortSide = 720,
    String tier = 'root',
    String backend = '',
    int fps = 15,
    int previewShortSide = 360,
    int quality = 65,
  }) => _screenCall('phoneBridgeScreenStart', {
    'packageName': packageName,
    'shortSide': shortSide,
    'tier': tier,
    'backend': backend,
    'fps': fps,
    'previewShortSide': previewShortSide,
    'quality': quality,
  });

  Future<PhoneBridgeScreenResult> stop() => _screenCall('phoneBridgeScreenStop');

  Future<PhoneBridgeScreenFrame> frame({int after = -1}) async {
    try {
      final value = await _channel.invokeMethod<Object?>('phoneBridgeScreenFrame', {'after': after});
      return PhoneBridgeScreenFrame.fromMap(_map(value));
    } on MissingPluginException {
      return const PhoneBridgeScreenFrame(ok: false, error: 'nativeUnavailable');
    } on PlatformException catch (error) {
      return PhoneBridgeScreenFrame(ok: false, error: _code(error.code));
    }
  }

  Future<bool> input({
    required String action,
    double? x,
    double? y,
    double? x2,
    double? y2,
    int? durationMs,
    String? key,
    String? text,
  }) async {
    try {
      final value = await _channel.invokeMethod<Object?>('phoneBridgeScreenInput', {
        'action': action,
        'x': ?x,
        'y': ?y,
        'x2': ?x2,
        'y2': ?y2,
        'durationMs': ?durationMs,
        'key': ?key,
        'text': ?text,
      });
      return value is Map && value['ok'] == true;
    } on MissingPluginException {
      return false;
    } on PlatformException {
      return false;
    }
  }

  /// One continuous touch transition injected on the virtual display: down, move, up or cancel.
  Future<bool> touch(String input, double x, double y) async {
    try {
      final value = await _channel.invokeMethod<Object?>('phoneBridgeScreenTouch', {
        'input': input,
        'x': x,
        'y': y,
      });
      return value is Map && value['ok'] == true;
    } on MissingPluginException {
      return false;
    } on PlatformException {
      return false;
    }
  }

  Future<PhoneBridgeScreenResult> _screenCall(String method, [Map<String, Object?>? args]) async {
    try {
      final value = await _channel.invokeMethod<Object?>(method, args);
      return PhoneBridgeScreenResult.fromMap(_map(value));
    } on MissingPluginException {
      return const PhoneBridgeScreenResult(false, error: 'nativeUnavailable');
    } on PlatformException catch (error) {
      return PhoneBridgeScreenResult(false, error: _code(error.code));
    }
  }

}

Map<Object?, Object?> _map(Object? value) => value is Map ? value.cast<Object?, Object?>() : const {};

String _code(Object? value) =>
    value is String && RegExp(r'^[a-zA-Z][a-zA-Z0-9_]{0,63}$').hasMatch(value) ? value : 'invalidResponse';
