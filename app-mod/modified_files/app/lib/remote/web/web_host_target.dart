import 'package:flutter/foundation.dart';

/// One parsed 网页版链接: the Host root to dial and the launch token that
/// address carries in its query.
@immutable
class WebHostTarget {
  const WebHostTarget({required this.baseUri, required this.token});

  final Uri baseUri;
  final String token;

  /// `http://host/?token=…` → base `http://host` + token; null when the text
  /// is not an http(s) address.
  static WebHostTarget? parse(String? raw) {
    final text = raw?.trim() ?? '';
    if (text.isEmpty) return null;
    final Uri uri;
    try {
      uri = Uri.parse(text);
    } on FormatException {
      return null;
    }
    if (uri.scheme != 'http' && uri.scheme != 'https') return null;
    if (uri.host.isEmpty) return null;
    final token = uri.queryParameters['token'] ?? '';
    return WebHostTarget(baseUri: uri.replace(query: null), token: token);
  }

  /// The address as the user typed it, token included.
  String get launchUrl => baseUri.replace(queryParameters: token.isEmpty ? null : {'token': token}).toString();

  @override
  bool operator ==(Object other) =>
      other is WebHostTarget && other.baseUri == baseUri && other.token == token;

  @override
  int get hashCode => Object.hash(baseUri, token);
}
