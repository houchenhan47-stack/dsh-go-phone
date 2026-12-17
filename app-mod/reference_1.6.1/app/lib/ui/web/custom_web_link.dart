// 设置 → 界面 → 网页主机: a DSH Web address the user types in, connected as a
// host of its own.
//
// The app's SSH and relay host kinds both end at a `dsh web` endpoint; a DSH
// Web behind a tunnel needs neither, only the address with its launch token.
// Saving the address here makes [HostRef.web] the active host, and the normal
// connection pipeline (native chat, sessions, plugins, 网页模式) runs against
// it directly.
//
// The address is stored in AppSettings (customWebUrl) and dialled by
// WebHostLink; this file only owns the dialog and the switch.

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../l10n/l10n.dart';
import '../../state/hosts_state.dart';
import '../../state/settings_state.dart';
import '../remote/host_key_dialog.dart' show activateHost;

/// The address as a URL, or null when [raw] is not an http(s) address.
Uri? normalizeCustomWebUrl(String raw) {
  final text = raw.trim();
  if (text.isEmpty) return null;
  final Uri uri;
  try {
    uri = Uri.parse(text);
  } on FormatException {
    return null;
  }
  if (uri.scheme != 'http' && uri.scheme != 'https') return null;
  if (uri.host.isEmpty) return null;
  return uri;
}

/// Ask for the address, save it, and connect to it as the active host.
Future<void> openCustomWebLink(BuildContext context, WidgetRef ref) async {
  final l10n = context.l10n;
  final controller = TextEditingController(text: ref.read(settingsProvider).customWebUrl);
  String? error;
  final raw = await showDialog<String>(
    context: context,
    builder: (dialogContext) => StatefulBuilder(
      builder: (context, setState) {
        void submit() {
          final uri = normalizeCustomWebUrl(controller.text);
          if (uri == null) {
            setState(() => error = l10n.webCustomLinkInvalid);
            return;
          }
          Navigator.pop(dialogContext, uri.toString());
        }

        return AlertDialog(
          title: Text(l10n.webCustomLinkTitle),
          content: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              TextField(
                controller: controller,
                autofocus: true,
                keyboardType: TextInputType.url,
                autocorrect: false,
                textInputAction: TextInputAction.done,
                onSubmitted: (_) => submit(),
                onChanged: (_) {
                  if (error != null) setState(() => error = null);
                },
                decoration: InputDecoration(
                  labelText: l10n.webCustomLinkField,
                  hintText: 'http://127.0.0.1:3080/?token=…',
                  errorText: error,
                ),
              ),
              const SizedBox(height: 12),
              Text(
                l10n.webCustomLinkDialogHint,
                style: Theme.of(context).textTheme.bodySmall,
              ),
            ],
          ),
          actions: [
            TextButton(
              onPressed: () => Navigator.pop(dialogContext),
              child: Text(l10n.commonCancel),
            ),
            FilledButton(onPressed: submit, child: Text(l10n.webHostConnect)),
          ],
        );
      },
    ),
  );
  if (raw == null || !context.mounted) return;
  final uri = normalizeCustomWebUrl(raw);
  if (uri == null) return;
  await ref.read(settingsProvider.notifier).setCustomWebUrl(uri.toString());
  if (!context.mounted) return;
  final ok = await activateHost(context, ref, HostRef.web);
  if (!ok || !context.mounted) return;
  // The typed address becomes the host; land on the home that uses it.
  Navigator.of(context, rootNavigator: true).popUntil((route) => route.isFirst);
}
