// 手机桥 detail page: the link's state, the pairing code, and the last commands
// the computer ran here. The switch on 远程主机 turns the bridge on and off; this
// page is where the audit of what ran is read.

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../l10n/l10n.dart';
import '../../remote/phone/phone_bridge.dart';
import '../../state/phone_bridge_state.dart';
import '../../state/settings_state.dart';
import '../settings/settings_widgets.dart';
import '../shell/page_frame.dart';
import '../theme/app_icons.dart';
import '../theme/semantic_colors.dart';

String phoneBridgePhaseLabel(L10n l10n, PhoneBridgePhase phase) => switch (phase) {
  PhoneBridgePhase.off => l10n.phoneBridgePhaseOff,
  PhoneBridgePhase.connecting => l10n.phoneBridgePhaseConnecting,
  PhoneBridgePhase.connected => l10n.phoneBridgePhaseConnected,
  PhoneBridgePhase.retrying => l10n.phoneBridgePhaseRetrying,
  PhoneBridgePhase.failed => l10n.phoneBridgePhaseFailed,
};

class PhoneBridgePage extends ConsumerWidget {
  const PhoneBridgePage({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l10n = context.l10n;
    final view = ref.watch(phoneBridgeProvider);
    final status = view.status;
    final settings = ref.watch(settingsProvider);
    final endpoint = phoneBridgeEndpoint(settings.customWebUrl, customWsUrl: settings.phoneBridgeWsUrl);
    final colors = DshColors.of(context);
    return AppPage(
      title: l10n.phoneBridgeTitle,
      slivers: [
        SliverList.list(
          children: [
            SettingsSection(
              title: l10n.phoneBridgeStatus,
              children: [
                SettingsTile(
                  icon: AppIcons.terminal,
                  tinted: false,
                  title: phoneBridgePhaseLabel(l10n, status.phase),
                  subtitle: status.detail.isEmpty ? (endpoint?.toString() ?? l10n.phoneBridgeNoHost) : status.detail,
                  trailing: status.live ? Icon(AppIcons.done, color: colors.success, size: 20) : null,
                  onTap: () => ref.read(phoneBridgeProvider.notifier).restart(),
                ),
                SettingsTile(
                  icon: AppIcons.permissions,
                  tinted: false,
                  title: l10n.phoneBridgeRootCheck,
                  subtitle: phoneBridgeSuInstalled() ? l10n.phoneBridgeRootInstalled : l10n.phoneBridgeRootMissing,
                ),
                if (status.lastMode != null)
                  SettingsTile(
                    icon: AppIcons.terminal,
                    tinted: false,
                    title: l10n.phoneBridgeRunMode,
                    value: Text(switch (status.lastMode!) {
                      PhoneExecMode.root => l10n.phoneBridgeRunModeRoot,
                      PhoneExecMode.privileged => l10n.phoneBridgeRunModePrivileged,
                      PhoneExecMode.user => l10n.phoneBridgeRunModeUser,
                    }),
                  ),
                if (status.deviceName.isNotEmpty)
                  SettingsTile(
                    icon: AppIcons.phoneLayout,
                    tinted: false,
                    title: l10n.phoneBridgeDevice,
                    value: Text(status.deviceName),
                  ),
                if (status.execCount > 0)
                  SettingsTile(
                    icon: AppIcons.command,
                    tinted: false,
                    title: l10n.phoneBridgeExecCount,
                    value: Text(l10n.phoneBridgeCommands(status.execCount)),
                  ),
              ],
            ),
            SettingsSection(
              title: l10n.phoneBridgeAudit,
              children: view.audit.isEmpty
                  ? [SettingsTile(icon: AppIcons.history, tinted: false, title: l10n.phoneBridgeAuditEmpty)]
                  : [for (final entry in view.audit) _AuditRow(entry: entry)],
            ),
          ],
        ),
      ],
    );
  }
}

class _AuditRow extends StatelessWidget {
  const _AuditRow({required this.entry});

  final PhoneBridgeAuditEntry entry;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final l10n = context.l10n;
    final colors = DshColors.of(context);
    final command = entry.command.replaceAll('\n', ' ').trim();
    final mode = switch (entry.mode) {
      PhoneExecMode.root => l10n.phoneBridgeRunModeRoot,
      PhoneExecMode.privileged => l10n.phoneBridgeRunModePrivileged,
      PhoneExecMode.user => l10n.phoneBridgeRunModeUser,
    };
    return Padding(
      padding: const EdgeInsets.fromLTRB(20, 10, 20, 10),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  command.length > 120 ? '${command.substring(0, 120)}…' : command,
                  maxLines: 2,
                  overflow: TextOverflow.ellipsis,
                  style: theme.textTheme.bodyMedium?.copyWith(fontFamily: 'monospace'),
                ),
                const SizedBox(height: 2),
                Text(
                  '${_time(entry.at)} · ${entry.durationMs} ms · $mode',
                  style: theme.textTheme.bodySmall?.copyWith(color: colors.textTertiary),
                ),
              ],
            ),
          ),
          const SizedBox(width: 12),
          Text(
            '${entry.exitCode}',
            style: theme.textTheme.bodySmall?.copyWith(
              color: entry.exitCode == 0 ? colors.success : colors.danger,
              fontFeatures: const [FontFeature.tabularFigures()],
            ),
          ),
        ],
      ),
    );
  }

  String _time(DateTime at) {
    String two(int value) => value.toString().padLeft(2, '0');
    return '${two(at.month)}-${two(at.day)} ${two(at.hour)}:${two(at.minute)}';
  }
}
