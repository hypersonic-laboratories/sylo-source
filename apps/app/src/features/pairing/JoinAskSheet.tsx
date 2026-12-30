/**
 * A device asks to join, in the desktop app: a sheet over the conversation (the app's one sheet, DetailSheet), opened when the session's watch
 * hears an ask (join-ask.ts). It says what the notice is and asks for the code the asking device shows; Continue finds that pairing, and
 * once the asking device's offer is in, the approval sheet's own words (rule 135: what is joining, what it says it is, where our servers saw
 * it, the warning) take its place, and Approve asks for the person's presence. Not mine closes it and approves nothing.
 *
 * Everything comes from `useApprovePairing` (src/core/pairing/use-pairing.ts), started as the side that types; this sheet decides nothing.
 *
 * Sample-data build, dev only: any page with `?ask=` shows the sheet over it in that approving state (features/pairing/samples.ts `sampleAdd`:
 * typing, typing-typo, waiting, asking, approving, adding, added, ended-declined…).
 */
import { t } from "@lingui/core/macro";
import { router, useGlobalSearchParams } from "expo-router";
import { SymbolView } from "expo-symbols";
import { useEffect, useSyncExternalStore } from "react";
import { StyleSheet, View } from "react-native";

import { MOCK } from "@/api/config";
import { type ApprovePairingState, useApprovePairing } from "@/core/pairing/use-pairing";
import { radius, useTheme } from "@/design";
import { useLanguageUpdates } from "@/i18n/Provider";
import { useSession } from "@/session/session";
import { Button, DeclineButton, DetailSheet, Text } from "@/ui";

import { ApprovalSheet } from "./ApprovalSheet";
import { joinAsk } from "./join-ask";
import { ASKED, PAIR } from "./pair-words";
import { DoneMark, TypeCode, Waiting } from "./parts";
import { sampleAdd } from "./samples";

/** The steps the approval sheet's own words draw, once the asking device's offer is in. */
const ASKING_STEPS: ReadonlySet<string> = new Set(["asking", "approving", "adding", "added", "ended"]);
/** While the person's presence is asked for, or the device is being added, the sheet stays up: closing it then would leave that half done. */
const HOLDS: ReadonlySet<string> = new Set(["approving", "adding"]);

/** The sheet while an ask is on show; nothing otherwise. */
export function JoinAskHost() {
  const { at } = useSyncExternalStore(joinAsk.subscribe, joinAsk.get, joinAsk.get);
  const { ask } = useGlobalSearchParams<{ ask?: string }>();
  if (MOCK && __DEV__ && ask !== undefined) {
    return <JoinAskSheet state={sampleAdd(ask)} onClose={() => router.setParams({ ask: undefined })} />;
  }
  // a new ask is a new sheet, with a pairing of its own
  return at === undefined ? null : <LiveJoinAsk key={at} />;
}

function LiveJoinAsk() {
  const pairing = useSession((s) => s.pairing);
  const state = useApprovePairing(pairing, "type");
  const began = state.step !== "typing" || state.typed.trim() !== "";
  useEffect(() => {
    joinAsk.engage(began);
    return () => joinAsk.engage(false);
  }, [began]);
  return <JoinAskSheet state={state} onClose={() => joinAsk.done()} />;
}

export interface JoinAskSheetProps {
  readonly state: Pick<
    ApprovePairingState,
    | "step"
    | "typed"
    | "typedProblem"
    | "setTyped"
    | "submit"
    | "retry"
    | "asking"
    | "words"
    | "length"
    | "problem"
    | "ended"
    | "approve"
    | "decline"
    | "choose"
    | "computer"
    | "nameComputer"
    | "talk"
    | "chooseTalk"
  >;
  readonly onClose: () => void;
}

export function JoinAskSheet({ state, onClose }: JoinAskSheetProps) {
  useLanguageUpdates();
  const dismiss = () => {
    if (!HOLDS.has(state.step)) onClose();
  };
  if (state.asking !== undefined && ASKING_STEPS.has(state.step)) {
    return (
      <DetailSheet label={state.words?.title ?? ASKED.title} onDismiss={dismiss} glide>
        <ApprovalSheet
          embedded
          view={{
            step: state.step,
            length: state.length,
            ...(state.computer === undefined ? {} : { computer: state.computer }),
            ...(state.talk === undefined ? {} : { talk: state.talk }),
            problem: state.problem,
            ended: state.ended,
            ...(state.words ? { words: state.words } : {}),
          }}
          onChoose={state.choose}
          onName={state.nameComputer}
          onTalk={state.chooseTalk}
          onApprove={state.approve}
          onDecline={state.decline}
          onDone={onClose}
        />
      </DetailSheet>
    );
  }
  switch (state.step) {
    case "finding":
    case "waiting":
    case "adding":
      return (
        <DetailSheet label={ASKED.title} onDismiss={dismiss} glide>
          <Waiting line={state.step === "adding" ? PAIR.adding.add : state.step === "finding" ? PAIR.checking : PAIR.waitingToAdd} />
        </DetailSheet>
      );
    case "added":
      return (
        <DetailSheet label={PAIR.added} onDismiss={onClose} glide foot={<Button label={t`Done`} onPress={onClose} />}>
          <Text variant="title.2" align="center" accessibilityRole="header">
            {PAIR.added}
          </Text>
          <DoneMark />
        </DetailSheet>
      );
    case "ended":
      return (
        <DetailSheet
          label={ASKED.title}
          onDismiss={onClose}
          glide
          foot={
            <View style={styles.actions}>
              <Button label={PAIR.tryAgain} onPress={state.retry} />
              <DeclineButton label={PAIR.notNow} onPress={onClose} />
            </View>
          }
        >
          <Text variant="title.2" accessibilityRole="header">
            {ASKED.title}
          </Text>
          <Text variant="body" color="danger" accessibilityRole="alert">
            {state.ended?.line ?? ""}
          </Text>
        </DetailSheet>
      );
    default:
      return <AskedCode state={state} onClose={onClose} />;
  }
}

/** The first page: what the notice is, and the code the asking device shows. */
function AskedCode({ state, onClose }: JoinAskSheetProps) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const empty = state.typed.trim() === "";
  return (
    <DetailSheet
      label={ASKED.title}
      onDismiss={onClose}
      glide
      foot={
        <View style={styles.row}>
          <View style={styles.half}>
            <Button label={ASKED.notMine} variant="secondary" onPress={onClose} />
          </View>
          <View style={styles.half}>
            <Button label={ASKED.continue} onPress={state.submit} dimmed={empty} accessibilityHint={ASKED.next} />
          </View>
        </View>
      }
    >
      <View style={styles.head}>
        <View style={[styles.plate, { backgroundColor: colors.accent.subtle }]}>
          <SymbolView name={{ ios: "laptopcomputer.and.iphone", android: "devices", web: "devices" }} size={26} tintColor={colors.accent.solid} />
        </View>
        <Text variant="title.2" align="center" accessibilityRole="header">
          {ASKED.title}
        </Text>
        <Text variant="body" color="secondary" align="center">
          {ASKED.line(false)}
        </Text>
      </View>
      <TypeCode typed={state.typed} problem={state.typedProblem} onType={state.setTyped} onSubmit={state.submit} focus button={false} />
      <View style={styles.notes}>
        <Text variant="footnote" color="tertiary" align="center">
          {ASKED.next}
        </Text>
        <Text variant="footnote" color="tertiary" align="center">
          {ASKED.notYou}
        </Text>
      </View>
    </DetailSheet>
  );
}

const styles = StyleSheet.create({
  head: { alignItems: "center", gap: 10, paddingTop: 8 },
  plate: { width: 56, height: 56, borderRadius: radius.full, alignItems: "center", justifyContent: "center", marginBottom: 4 },
  notes: { gap: 4 },
  row: { flexDirection: "row", gap: 12 },
  half: { flex: 1 },
  actions: { gap: 8 },
});
