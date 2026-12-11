/**
 * Settings › Privacy: what another person can and can't do with you. In this version, one row: Blocked people (./BlockedScreen.tsx). The
 * people area's switches (mute, and later who may reach you) join it as they are built. The same in lab and in the default mode.
 *
 *   Privacy
 *   People
 *   ┌ ⊘ Blocked people                                › ┐
 *   └───────────────────────────────────────────────────┘
 *   Nobody is told when you block them.
 */
import { t } from "@lingui/core/macro";
import type { Href } from "expo-router";
import { Group, Row, SettingsPage } from "@/features/settings/parts";
import { useLanguageUpdates } from "@/i18n/Provider";

/** Blocked people's glyph: the system's own for blocking (in the web build's icon subset). */
const BLOCKED = { ios: "nosign", android: "block", web: "block" } as const;

export function PrivacyScreen() {
  useLanguageUpdates();
  return (
    <SettingsPage title={t`Privacy`}>
      <Group title={t`People`} note={t`Nobody is told when you block them.`}>
        <Row icon={BLOCKED} title={t`Blocked people`} href={"/settings/blocked" as Href} accessibilityHint={t`The people you blocked, and Unblock`} />
      </Group>
    </SettingsPage>
  );
}
