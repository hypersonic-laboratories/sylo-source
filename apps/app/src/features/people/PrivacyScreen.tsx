/**
 * Settings › Privacy: what another person can and can't do with you. Sharing (./SharingScreen.tsx: your card, your contacts and Stop all
 * sharing) where this build links people (`RELEASE.people`), and Blocked people (./BlockedScreen.tsx). The people area's switches (mute, and
 * later who may reach you) join it as they are built. The same in lab and in the default mode.
 *
 *   Privacy
 *   ┌ ⇄ Sharing                                       › ┐   only with people
 *   └───────────────────────────────────────────────────┘
 *   People
 *   ┌ ⊘ Blocked people                                › ┐
 *   └───────────────────────────────────────────────────┘
 *   Nobody is told when you block them.
 */
import { t } from "@lingui/core/macro";
import type { Href } from "expo-router";
import { Group, Row, SettingsPage } from "@/features/settings/parts";
import { useLanguageUpdates } from "@/i18n/Provider";
import { usePeopleRow } from "./PeopleRow";
import { SHARING_WORDS } from "./sharing-words";

/** Blocked people's glyph: the system's own for blocking (in the web build's icon subset). */
const BLOCKED = { ios: "nosign", android: "block", web: "block" } as const;
/** Sharing's glyph: the people the person shares with. */
const SHARING = { ios: "person.2.circle", android: "group", web: "group" } as const;

export function PrivacyScreen() {
  useLanguageUpdates();
  const people = usePeopleRow();
  return (
    <SettingsPage title={t`Privacy`}>
      {people ? (
        <Group>
          <Row icon={SHARING} title={SHARING_WORDS.title()} href={"/settings/sharing" as Href} accessibilityHint={SHARING_WORDS.privacyLine()} />
        </Group>
      ) : null}
      <Group title={t`People`} note={t`Nobody is told when you block them.`}>
        <Row icon={BLOCKED} title={t`Blocked people`} href={"/settings/blocked" as Href} accessibilityHint={t`The people you blocked, and Unblock`} />
      </Group>
    </SettingsPage>
  );
}
