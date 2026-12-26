// 手机桥 state: whether it is on, where it is dialled, and the last commands.
//
// The address comes from the 网页版链接 setting (the same computer); only the
// pairing code is its own setting. Turning the switch on dials the computer's
// /dsh-go/phone socket; turning it off closes the socket at once (一键断开).

import 'dart:async';
import 'dart:io';
import 'dart:math';

import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../remote/phone/phone_bridge.dart';
import '../remote/web/web_host_target.dart';
import 'app_info.dart';
import 'settings_state.dart';

@immutable
class PhoneBridgeView {
  const PhoneBridgeView({this.status = const PhoneBridgeStatus(), this.audit = const []});

  final PhoneBridgeStatus status;
  final List<PhoneBridgeAuditEntry> audit;
}

/// ws(s)://host/dsh-go/phone for a DSH Web address, or null when it is not one.
///
/// [customWsUrl] wins when set: a full ws(s) address (or http(s)/bare host,
/// converted), so a published plugin can point at any deployment.
Uri? phoneBridgeEndpoint(String webUrl, {String customWsUrl = ''}) {
  final custom = customWsUrl.trim();
  if (custom.isNotEmpty) {
    var text = custom;
    if (!text.contains('://')) text = 'ws://$text';
    final uri = Uri.tryParse(text);
    if (uri != null && uri.host.isNotEmpty) {
      final scheme = switch (uri.scheme) {
        'wss' || 'https' => 'wss',
        'ws' || 'http' => 'ws',
        _ => null,
      };
      if (scheme != null) {
        // A bare host, a trailing slash, or a full copied URL all resolve to the
        // one path the plugin serves.
        var path = uri.path;
        if (path.isEmpty || path == '/') {
          path = '/dsh-go/phone';
        } else if (path.endsWith('/')) {
          path = path.substring(0, path.length - 1);
        }
        return _socketUri(uri, scheme, path);
      }
    }
  }
  final target = WebHostTarget.parse(webUrl);
  if (target == null) return null;
  final base = target.baseUri;
  final secure = base.scheme == 'https';
  return _socketUri(base, secure ? 'wss' : 'ws', '/dsh-go/phone');
}

/// [Uri.replace] with empty query/fragment still renders a trailing "?#" on some
/// SDK versions, which is not a valid part of the bridge path. Build a clean URI.
Uri _socketUri(Uri uri, String scheme, String path) => Uri(
      scheme: scheme,
      userInfo: uri.userInfo,
      host: uri.host,
      port: uri.hasPort ? uri.port : null,
      path: path,
    );

class PhoneBridgeController extends Notifier<PhoneBridgeView> {
  PhoneBridgeClient? _client;

  @override
  PhoneBridgeView build() {
    ref.onDispose(() {
      unawaited(_client?.stop());
      _client = null;
    });
    ref.listen(settingsProvider.select((s) => s.loaded), (previous, next) {
      if (next && previous != true) unawaited(_autoStart());
    });
    // The settings may already have loaded before this provider was read.
    if (ref.read(settingsProvider).loaded && ref.read(settingsProvider).phoneBridgeEnabled) {
      unawaited(_autoStart());
    }
    return const PhoneBridgeView();
  }

  Future<void> _autoStart() async {
    final settings = ref.read(settingsProvider);
    if (settings.phoneBridgeEnabled && _client == null) await _start();
  }

  /// 启用手机桥: save the choice, then connect or cut immediately.
  Future<void> setEnabled(bool enabled) async {
    await ref.read(settingsProvider.notifier).setPhoneBridgeEnabled(enabled);
    if (enabled) {
      await _start();
    } else {
      await _stop();
    }
  }

  Future<void> setToken(String token) async {
    await ref.read(settingsProvider.notifier).setPhoneBridgeToken(token);
    if (_client != null) {
      await _stop();
      await _start();
    } else if (ref.read(settingsProvider).phoneBridgeEnabled) {
      await _start();
    }
  }

  Future<void> setTier(PhoneBridgeTier tier) async {
    await ref.read(settingsProvider.notifier).setPhoneBridgeTier(tier);
    await restart();
  }

  Future<void> setWsUrl(String url) async {
    await ref.read(settingsProvider.notifier).setPhoneBridgeWsUrl(url);
    await restart();
  }

  Future<void> restart() async {
    await _stop();
    if (ref.read(settingsProvider).phoneBridgeEnabled) await _start();
  }

  Future<void> _start() async {
    try {
      final settings = ref.read(settingsProvider);
      final endpoint = phoneBridgeEndpoint(settings.customWebUrl, customWsUrl: settings.phoneBridgeWsUrl);
      if (endpoint == null) {
        _fail('先在远程主机里填网页版链接');
        return;
      }
      if (settings.phoneBridgeToken.trim().isEmpty) {
        _fail('先填配对码');
        return;
      }
      final link = await resolvePhoneBridgeLink(preference: settings.phoneBridgeTier, endpoint: endpoint);
      if (!ref.mounted) return;
      final client = PhoneBridgeClient(
        endpoint: endpoint,
        token: settings.phoneBridgeToken.trim(),
        device: await _device(),
        link: link,
        onStatus: (status) {
          state = PhoneBridgeView(status: status, audit: state.audit);
        },
        onAudit: (entry) {
          final audit = [entry, ...state.audit].take(50).toList(growable: false);
          state = PhoneBridgeView(status: state.status, audit: audit);
        },
      );
      _client = client;
      await client.start();
    } catch (error) {
      _fail('$error');
    }
  }

  Future<void> _stop() async {
    final client = _client;
    _client = null;
    if (client != null) await client.stop();
    state = PhoneBridgeView(
      status: const PhoneBridgeStatus(phase: PhoneBridgePhase.off),
      audit: state.audit,
    );
  }

  void _fail(String detail) {
    state = PhoneBridgeView(
      status: PhoneBridgeStatus(phase: PhoneBridgePhase.failed, detail: detail),
      audit: state.audit,
    );
  }

  /// This phone as the computer sees it: a stable id, the model line, the app build.
  Future<Map<String, Object?>> _device() async {
    final prefs = await SharedPreferences.getInstance();
    var id = prefs.getString('phone_bridge_device_id');
    if (id == null || id.isEmpty) {
      final random = Random.secure();
      id = List.generate(8, (_) => random.nextInt(256).toRadixString(16).padLeft(2, '0')).join();
      await prefs.setString('phone_bridge_device_id', id);
    }
    final host = Platform.localHostname;
    return {
      'id': id,
      'name': host.isEmpty || host == 'localhost' ? 'Android' : host,
      'model': Platform.operatingSystemVersion,
      'android': Platform.operatingSystemVersion,
      'appVersion': AppInfo.version,
      'suInstalled': phoneBridgeSuInstalled(),
    };
  }
}

final phoneBridgeProvider = NotifierProvider<PhoneBridgeController, PhoneBridgeView>(PhoneBridgeController.new);
