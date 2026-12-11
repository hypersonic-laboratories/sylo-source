/**
 * "Remove and lock out" on a device's page (Settings → Devices → a device), beside the plain removal: the cost in plain words before the
 * person agrees, then who confirms it (the recovery words, Face ID or a fingerprint), the wait, and what came of it. It takes the place of
 * the page's commands while it is open, as the plain removal's question does. A device that can't do it says why and what to do instead,
 * and offers no button. What each press asks is lock-out.ts's; this draws it.
 *
 *   ┌────────────────────────────────────────┐
 *   │ Lock out every other device?           │
 *   │ Your account gets new keys right away… │
 *   │ · This device stays signed in.         │
 *   │ · Every other phone, computer and …    │
 *   ├────────────────────────────────────────┤
 *   │ Continue                               │
 *   │ Cancel                                 │
 *   └────────────────────────────────────────┘
 */
import { useEffect, useState, useSyncExternalStore } from "react";
import { StyleSheet, View } from "react-native";
import { useSecureScreen } from "@/core/device/secure-screen";
import type { DevicesState } from "@/core/devices/use-devices";
import { AFTER_WORDS, LOCK_OUT_WORDS, lockOutBlockLine } from "@/core/rotation/words";
import { radius, useTheme } from "@/design";
import { useLanguageUpdates } from "@/i18n/Provider";
import { Field, Text } from "@/ui";
import { asksWords, LockOutFlow, type LockOutSnapshot } from "./lock-out";
import { ErrorLine, Group, QuietLine, Row, TextAction } from "./parts";

/** The flow for one device's page, on the latest device list; it reads whether this device can do it as the page opens. */
export function useLockOut(state: DevicesState, on: boolean): { readonly flow: LockOutFlow; readonly snapshot: LockOutSnapshot } {
  const [held] = useState(() => ({ state }));
  held.state = state;
  const [flow] = useState(
    () =>
      new LockOutFlow(() => ({
        standing: () => held.state.lockOutStanding(),
        lockOut: (choice) => held.state.lockOut(choice),
        seenWords: () => held.state.seenWords(),
      })),
  );
  // read once the list has said what this device is: on the account, or removed by another device with its keys still here
  const isRead = state.state === "ready" || state.state === "removed";
  useEffect(() => {
    if (on && isRead) void flow.read();
  }, [flow, on, isRead]);
  return { flow, snapshot: useSyncExternalStore(flow.subscribe, flow.getSnapshot, flow.getSnapshot) };
}

/** The command on the page, under the plain removal: the row where this device can do it, or why it can't and what to do instead. */
export function LockOutRow({ flow, snapshot, label }: { flow: LockOutFlow; snapshot: LockOutSnapshot; label?: string }) {
  useLanguageUpdates();
  const { standing } = snapshot;
  // unknown yet, or a build that doesn't offer it: no row and no sentence, as if it weren't there
  if (standing === undefined || (!standing.can && standing.why === "off")) return null;
  if (!standing.can) return <QuietLine text={lockOutBlockLine(standing.why)} />;
  return (
    <Group plain>
      <Row tone="danger" title={label ?? LOCK_OUT_WORDS.action} onPress={() => flow.open()} accessibilityHint={LOCK_OUT_WORDS.actionHint} />
    </Group>
  );
}

/** The flow once it is open, in place of the page's commands. */
export function LockOutPanel({ flow, snapshot }: { flow: LockOutFlow; snapshot: LockOutSnapshot }) {
  useLanguageUpdates();
  const words = snapshot.result?.words;
  // new recovery words on screen stay out of screenshots and the recents list, as on the recovery words page
  useSecureScreen(words !== undefined);
  if (snapshot.step === "asking") {
    return (
      <Group plain>
        <View style={styles.block}>
          <Text variant="headline" accessibilityRole="header">
            {LOCK_OUT_WORDS.askTitle}
          </Text>
          <Text variant="body" color="secondary">
            {LOCK_OUT_WORDS.askLede}
          </Text>
          <View style={styles.costs}>
            {LOCK_OUT_WORDS.costs.map((cost) => (
              <Text key={cost} variant="subheadline" color="secondary">
                {cost}
              </Text>
            ))}
          </View>
        </View>
        <Row tone="danger" title={LOCK_OUT_WORDS.next} onPress={() => flow.next()} />
        <Row tone="action" title={LOCK_OUT_WORDS.cancel} onPress={() => flow.close()} />
      </Group>
    );
  }
  if (snapshot.step === "confirming" || snapshot.step === "working") {
    return <Confirming flow={flow} snapshot={snapshot} />;
  }
  if (snapshot.step !== "done" || snapshot.result === undefined) return null;
  const { state } = snapshot.result;
  return (
    <Group plain>
      <View style={styles.block}>
        <Text variant="headline" accessibilityRole="header">
          {LOCK_OUT_WORDS.doneTitle}
        </Text>
        <Text variant="body" color="secondary">
          {state === "done" ? LOCK_OUT_WORDS.doneBody : state === "pending" ? LOCK_OUT_WORDS.pendingBody : LOCK_OUT_WORDS.unfinishedBody}
        </Text>
        {words === undefined ? null : <NewWords words={words} note={LOCK_OUT_WORDS.newWordsNote} />}
        {snapshot.result.wordsLost === true ? <ErrorLine text={AFTER_WORDS.wordsLost} /> : null}
      </View>
      <Row tone="action" title={LOCK_OUT_WORDS.done} onPress={() => flow.close()} />
    </Group>
  );
}

function Confirming({ flow, snapshot }: { flow: LockOutFlow; snapshot: LockOutSnapshot }) {
  const { standing } = snapshot;
  const working = snapshot.step === "working";
  if (standing?.can !== true) return null;
  const typed = asksWords(snapshot);
  const canChoose = standing.way === "biometric" && standing.words === "ask";
  const lede = standing.way === "words" ? LOCK_OUT_WORDS.wordsLede : typed ? LOCK_OUT_WORDS.biometricLede : LOCK_OUT_WORDS.newWordsLede;
  return (
    <Group plain>
      <View style={styles.block}>
        <Text variant="headline" accessibilityRole="header">
          {LOCK_OUT_WORDS.confirmTitle}
        </Text>
        <Text variant="body" color="secondary">
          {lede}
        </Text>
        {typed ? (
          <Field
            label={LOCK_OUT_WORDS.wordsLabel}
            value={snapshot.text}
            onChangeText={(text) => flow.type(text)}
            editable={!working}
            multiline
            autoCapitalize="none"
            autoCorrect={false}
            spellCheck={false}
            autoComplete="off"
            importantForAutofill="no"
            accessibilityLabel={LOCK_OUT_WORDS.wordsLabel}
          />
        ) : null}
        {typed ? null : (
          <Text variant="footnote" color="secondary">
            {LOCK_OUT_WORDS.noWordsNote}
          </Text>
        )}
        {canChoose ? (
          <View style={styles.choose}>
            <TextAction
              label={snapshot.makesNew ? LOCK_OUT_WORDS.haveWords : LOCK_OUT_WORDS.noWords}
              onPress={() => flow.makeNew(!snapshot.makesNew)}
              disabled={working}
              under
            />
          </View>
        ) : null}
        {snapshot.problem === undefined ? null : <ErrorLine text={snapshot.problem} />}
      </View>
      <Row tone="danger" title={working ? LOCK_OUT_WORDS.working : LOCK_OUT_WORDS.action} onPress={() => void flow.confirm()} busy={working} />
      {working ? null : <Row tone="action" title={LOCK_OUT_WORDS.cancel} onPress={() => flow.close()} />}
    </Group>
  );
}

/** The new recovery words, numbered, two to a row: 24 words fill 12 rows evenly at every width. */
export function NewWords({ words, note }: { words: readonly string[]; note: string }) {
  const { colors } = useTheme();
  return (
    <View style={styles.words}>
      <Text variant="subheadline.strong">{LOCK_OUT_WORDS.newWordsTitle}</Text>
      <View style={[styles.grid, { backgroundColor: colors.bg.sunken }]}>
        {words.map((word, index) => (
          // the place is part of what a word is: the same word may come twice
          <View key={`${index}:${word}`} style={styles.cell}>
            <Text variant="footnote" color="tertiary" style={styles.place}>
              {index + 1}
            </Text>
            <Text variant="body" selectable>
              {word}
            </Text>
          </View>
        ))}
      </View>
      <Text variant="footnote" color="secondary">
        {note}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  // the rows under it are inset 16: its words start where theirs do
  block: { gap: 10, paddingVertical: 8, paddingHorizontal: 16 },
  costs: { gap: 6 },
  choose: { alignItems: "flex-start" },
  words: { gap: 10, paddingTop: 6 },
  grid: { flexDirection: "row", flexWrap: "wrap", borderRadius: radius.row, borderCurve: "continuous", paddingVertical: 8, paddingHorizontal: 12 },
  cell: { width: "50%", flexDirection: "row", alignItems: "baseline", gap: 8, paddingVertical: 4 },
  place: { minWidth: 20, textAlign: "right" },
});
