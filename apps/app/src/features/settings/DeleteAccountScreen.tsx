/**
 * Data controls: who receives what you write, and Delete account. What the page shows of the notes your Sylo keeps is handed in as
 * `children` and drawn between the two (features/settings/data/DataControls): this file knows nothing of it, and nothing about how an
 * account is deleted changes with what is drawn beside it. (The designed page whole, with the download and the pod wipe, is the
 * sample-data build's: DataScreen.tsx.)
 *
 *   Delete account
 *   ┌ Permanently deletes everything, encrypted data included, after 7 days … ┐
 *   │ [ Hold to delete your account ]          a hold, then Face ID or the passcode │
 *   └──────────────────────────────────────────────────────────────────────────────┘
 *
 *   while it waits, on every device of the account:
 *   ┌ Your account will be deleted on Tuesday, October 20 at 9:41 PM              ┐
 *   │ Until then everything stays as it is. …                                     │
 *   │ [ Keep my account ]                         Face ID or the passcode again    │
 *   └──────────────────────────────────────────────────────────────────────────────┘
 *
 * The deletion is src/core/deletion's: the hold asks it, the phone's check signs it, and the backend deletes
 * everything a week later unless any of the person's devices keeps the account first. Once it's done the app
 * erases this account's keys and goes back to the start on its own. The words are core/deletion/words.ts. A build with no
 * backend has no deletion to ask (dev: `?deletion=none|pending|started|refused` stands one up, features/settings/deletion-dev.ts).
 */

import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type { Href } from "expo-router";
import { type ReactNode, useState } from "react";
import { ActivityIndicator, StyleSheet, View } from "react-native";
import { useDeletion } from "@/core/deletion/use-deletion";
import { DELETION_WORDS, pendingWords, problemWords } from "@/core/deletion/words";
import { announce, haptic, layout, radius, useTheme } from "@/design";
import { HoldToConfirm } from "@/features/chat/approval/HoldToConfirm";
import { useLanguageUpdates } from "@/i18n/Provider";
import { useSession } from "@/session/session";
import { Button, lastWordsTogether, Text } from "@/ui";
import { AI_DATA } from "./glyphs";
import { ErrorLine, Group, GroupTitle, Row, SettingsPage } from "./parts";

export function DeleteAccountScreen({ children }: { children?: ReactNode }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const { snapshot, ask, cancel } = useDeletion(useSession((s) => s.deletion));
  // a one-shot control: a fresh hold after a try that didn't go through
  const [generation, setGeneration] = useState(0);
  // why: a hold that ends without a deletion says so on the screen and never just resets: the core's snapshot only carries a problem where
  // it exists (none on a device with no account to delete from), and a check the person cancelled is no problem at all
  const [refused, setRefused] = useState<string | undefined>(undefined);
  const problem = (snapshot.problem === undefined ? undefined : problemWords(snapshot.problem)) ?? refused;

  const remove = async () => {
    setRefused(undefined);
    announce(DELETION_WORDS.asking);
    const asked = await ask();
    if (asked.ok) return;
    const said = problemWords(asked.problem);
    const words = said ?? DELETION_WORDS.checkCancelled;
    if (said !== undefined) haptic("error");
    announce(words, { assertive: true });
    setRefused(words);
    setGeneration((g) => g + 1);
  };

  const keep = async () => {
    const kept = await cancel();
    const words = kept.ok ? DELETION_WORDS.cancelled : problemWords(kept.problem);
    if (words !== undefined) announce(words, { assertive: !kept.ok });
  };

  return (
    <SettingsPage title={t`Data controls`}>
      <Group note={t`Who receives what you write, and why.`}>
        <Row icon={AI_DATA} title={t`AI & your data`} href={"/settings/ai-data" as Href} accessibilityHint={t`Shows who your messages are sent to`} />
      </Group>
      {children}
      <GroupTitle>
        <Trans>Delete account</Trans>
      </GroupTitle>
      <View style={[styles.card, { backgroundColor: colors.bg.surface }]}>
        {snapshot.status === "pending" ? (
          <Waiting due={snapshot.due} started={snapshot.started} cancelling={snapshot.busy === "cancelling"} onKeep={() => void keep()} />
        ) : (
          <>
            <Text variant="subheadline" color="secondary" lineBreakStrategyIOS="push-out">
              {lastWordsTogether(DELETION_WORDS.about)}
            </Text>
            {snapshot.busy === "asking" ? (
              // the hold's place and height while the request is signed and sent (a fresh hold returns after a failure)
              <View
                style={[styles.busy, { backgroundColor: colors.bg.sunken }]}
                accessible
                accessibilityLabel={DELETION_WORDS.asking}
                accessibilityLiveRegion="polite"
              >
                <ActivityIndicator size="small" color={colors.text.secondary} />
                <Text variant="headline" color="secondary" align="center" style={styles.busyText}>
                  {`${DELETION_WORDS.asking}…`}
                </Text>
              </View>
            ) : (
              <View key={generation}>
                <HoldToConfirm label={DELETION_WORDS.hold} action={DELETION_WORDS.holdAction} hint={DELETION_WORDS.holdHint} onConfirm={() => void remove()} />
              </View>
            )}
          </>
        )}
        {problem !== undefined ? <ErrorLine text={problem} /> : null}
      </View>
    </SettingsPage>
  );
}

/** A deletion that waits: when it happens and how to keep the account, or, once the purge began, that it can't be kept. */
function Waiting({ due, started, cancelling, onKeep }: { due: number; started: boolean; cancelling: boolean; onKeep: () => void }) {
  useLanguageUpdates();
  const words = pendingWords(due);
  return (
    <>
      <Text variant="headline" accessibilityRole="header">
        {words.title}
      </Text>
      <Text variant="subheadline" color="secondary" lineBreakStrategyIOS="push-out">
        {lastWordsTogether(started ? DELETION_WORDS.started : words.body)}
      </Text>
      {started ? null : (
        <Button
          label={DELETION_WORDS.cancel}
          variant="secondary"
          loading={cancelling}
          accessibilityLabel={DELETION_WORDS.cancelAction}
          accessibilityHint={DELETION_WORDS.cancelHint}
          onPress={onKeep}
        />
      )}
    </>
  );
}

const styles = StyleSheet.create({
  card: { padding: 16, gap: 14, borderRadius: radius.card, borderCurve: "continuous" },
  busy: {
    minHeight: layout.control,
    borderRadius: radius.full,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 10,
    paddingHorizontal: 24,
  },
  busyText: { flexShrink: 1 },
});
