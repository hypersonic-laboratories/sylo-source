import { t } from "@lingui/core/macro";
import { useLingui as useLanguage } from "@lingui/react";
import { useEffect, useRef, useState } from "react";
import { ActivityIndicator, Alert, Platform, Pressable, StyleSheet, View } from "react-native";
import { setupLine } from "../auth/setup-words.ts";
import { DeviceCustody } from "../device/custody-view.tsx";
import { useBackgrounded, useSecureScreen } from "../device/secure-screen.ts";
import { wordsElsewhereLine } from "../rotation/words.ts";
import { claimSticker } from "../stickers/claims.ts";
import { useTheme } from "../theme/theme.tsx";
import { RADIUS, SPACE } from "../theme/tokens.ts";
import { Button } from "../ui/button.tsx";
import { noPaint } from "../ui/no-paint.ts";
import { Text } from "../ui/text.tsx";
import { RecoveryFrame } from "./frame.tsx";
import {
  introCopy,
  kitFailedLine,
  kitOutcomeLine,
  makeProblemLine,
  removedKitLine,
  removeKitFailedLine,
  removeKitLabel,
  removeKitTitle,
  removeKitWarning,
  replaceKitLabel,
  savedCopy,
  savedKitLine,
  saveProblemLine,
  shownCopy,
  unavailableLine,
  unbackedKitLine,
  unknownKitLine,
  unreplacedKitLine,
} from "./lines.ts";
import { choiceFor, type KitOutcome, type KitQuestion, kitQuestion, saveNewWords } from "./new-words.ts";
import type { Recovery, RecoveryStatus, ShownWords } from "./recovery.ts";

export interface RecoveryWordsProps {
  /** Recovery for this device, or undefined where it can't make words (no crypto core, no backend). */
  readonly recovery: Recovery | undefined;
  /** Offered once, after onboarding: "Not now" goes on, and an account that has words already goes on at once. */
  readonly isOffer?: boolean;
  /** Leaves: the words saved, or, offered, not now. */
  readonly onDone: () => void;
}

interface Shown {
  readonly kind: "shown";
  readonly shown: ShownWords;
  /** Whether the account had words before, which these replace. */
  readonly replaces: boolean;
  readonly isConfirmed: boolean;
  readonly isSaving: boolean;
  /** What the phone says about a Kit saved on it: none (nothing is asked), saved (asked), or unknown (not asked, any saved one is removed). */
  readonly kit: KitQuestion;
  /** Where a Kit is saved on this phone: whether these words replace it (asked, default yes); when not, it is removed once they are saved. */
  readonly replacesKit: boolean;
  readonly problem?: string | undefined;
}

interface Intro {
  readonly kind: "intro";
  readonly status: RecoveryStatus;
  readonly problem?: string;
}

type Step =
  | { readonly kind: "loading" }
  /** No words here: the device can't make them, or this phone couldn't make its device (`problem` says why, and what to do). */
  | { readonly kind: "unavailable"; readonly problem?: string }
  | Intro
  | { readonly kind: "making" }
  | Shown
  | { readonly kind: "saved"; readonly replaced: boolean; readonly kit: Exclude<KitOutcome, "replaceFailed" | "removeFailed" | "sweepFailed"> };

/**
 * Recovery words on a device that holds the account's root key: new words made here, shown once, numbered, and saved as their wrap only once
 * the person says they wrote them down. The words live in this component's state alone, and go when it does.
 */
export function RecoveryWordsPanel({ recovery, isOffer = false, onDone }: RecoveryWordsProps) {
  useLanguage();
  const { colors } = useTheme();
  const [step, setStep] = useState<Step>(recovery === undefined ? { kind: "unavailable" } : { kind: "loading" });
  // The caller's latest `onDone`, so a new function each render doesn't ask the backend again.
  const done = useRef(onDone);
  done.current = onDone;
  const saving = useRef<{ busy: boolean }>({ busy: false });

  useEffect(() => {
    if (recovery === undefined) {
      return;
    }
    let isLive = true;
    const unavailable = (problem: string) => {
      if (isLive) {
        setStep({ kind: "unavailable", problem });
      }
    };
    const settle = (status: RecoveryStatus) => {
      if (!isLive) {
        return;
      }
      if (isOffer && status.kind === "made") {
        done.current();
        return;
      }
      setStep({ kind: "intro", status });
    };
    const readWords = () => recovery.status().then(settle, () => settle({ kind: "unknown" }));
    // Words on record that this device may not replace: it says where to do it, rather than showing words the account would refuse.
    const readStatus = () =>
      (recovery.wordsBlock?.() ?? Promise.resolve(undefined)).then(
        (block) => (block === undefined ? readWords() : unavailable(wordsElsewhereLine())),
        () => readWords(),
      );
    // A phone that couldn't make its device can't make words either: it says why rather than offering words that will fail.
    (recovery.deviceProblem?.() ?? Promise.resolve(undefined)).then(
      (problem) => (problem === undefined ? readStatus() : unavailable(setupLine(problem))),
      () => readStatus(),
    );
    return () => {
      isLive = false;
    };
  }, [recovery, isOffer]);

  const make = async (status: RecoveryStatus): Promise<void> => {
    setStep({ kind: "making" });
    const shown = await recovery?.show();
    const replaces = status.kind === "made";
    // asked only where a Kit is saved on this phone and the new words can go there: the default is to keep it current
    const kit = shown === undefined ? "none" : await kitQuestion(recovery, shown);
    setStep(
      shown === undefined
        ? { kind: "intro", status, problem: makeProblemLine() }
        : { kind: "shown", shown, replaces, isConfirmed: false, isSaving: false, kit, replacesKit: true },
    );
  };

  const save = async (now: Shown): Promise<void> => {
    // one save at a time: a second press before the button has gone inert is dropped
    if (saving.current.busy) {
      return;
    }
    saving.current.busy = true;
    try {
      await saveNow(now);
    } finally {
      saving.current.busy = false;
    }
  };

  const saveNow = async (now: Shown): Promise<void> => {
    setStep({ ...now, isSaving: true, problem: undefined });
    // the account takes the new words first and the saved Kit after: a save that fails leaves the Kit as it was, so it never holds words the
    // account may not have; then it is replaced or, when the person said no (or the phone couldn't say), removed
    const choice = choiceFor(now.kit, now.replacesKit);
    const saved = await saveNewWords(recovery, now.shown, choice);
    if (!saved.ok) {
      setStep({ ...now, isSaving: false, problem: saveProblemLine(saved.problem) });
      return;
    }
    // saved on this device: the one thing that earns "hello-kept-words", claimed until your Sylo answers (../stickers/claims)
    claimSticker("hello-kept-words");
    if (saved.kit === "replaceFailed" || saved.kit === "removeFailed" || saved.kit === "sweepFailed") {
      // the account has the words and the words stay on screen: Done tries the Kit again (the account is sent the same words, a safe retry)
      setStep({ ...now, isSaving: false, problem: kitFailedLine(saved.kit) });
      return;
    }
    setStep({ kind: "saved", replaced: now.replaces, kit: saved.kit });
  };

  switch (step.kind) {
    case "loading":
    case "making":
      return (
        <View style={styles.centered}>
          <ActivityIndicator color={colors.muted} />
        </View>
      );
    case "unavailable":
      return (
        <View style={styles.panel}>
          {/* Settings' page is already titled Recovery words; the offer after onboarding has no page title of its own */}
          {isOffer ? <Text variant="title">{t`Recovery words`}</Text> : null}
          <Text color="muted">{step.problem ?? unavailableLine()}</Text>
          {isOffer ? <Button label={t`Continue`} onPress={() => done.current()} /> : null}
        </View>
      );
    case "intro":
      // Settings' page also says where this device's keys are; the offer after onboarding doesn't.
      return isOffer ? (
        <IntroStep step={step} isOffer={isOffer} onMake={() => make(step.status)} onLater={() => done.current()} />
      ) : (
        <View style={styles.panel}>
          <IntroStep step={step} isOffer={isOffer} onMake={() => make(step.status)} onLater={() => done.current()} />
          <SavedKit recovery={recovery} />
          <DeviceCustody source={recovery} />
        </View>
      );
    case "shown":
      return (
        <ShownStep
          step={step}
          isOffer={isOffer}
          onConfirm={() => setStep({ ...step, isConfirmed: !step.isConfirmed })}
          onReplaceKit={() => (step.isSaving ? undefined : setStep({ ...step, replacesKit: !step.replacesKit, problem: undefined }))}
          onSave={() => save(step)}
        />
      );
    case "saved":
      return <SavedStep step={step} isOffer={isOffer} onDone={() => done.current()} />;
  }
}

function SavedStep({
  step,
  isOffer,
  onDone,
}: {
  readonly step: Extract<Step, { readonly kind: "saved" }>;
  readonly isOffer: boolean;
  readonly onDone: () => void;
}) {
  useLanguage();
  const copy = savedCopy(step.replaced, isOffer);
  const line = kitOutcomeLine(step.kit);
  return (
    <View style={styles.panel}>
      {copy.title === undefined ? null : <Text variant="title">{copy.title}</Text>}
      <Text color="muted">{copy.text}</Text>
      {line === null ? null : (
        <Text color="muted" accessibilityLiveRegion="polite">
          {line}
        </Text>
      )}
      <Button label={t`Done`} onPress={onDone} />
    </View>
  );
}

function IntroStep({
  step,
  isOffer,
  onMake,
  onLater,
}: {
  readonly step: Intro;
  readonly isOffer: boolean;
  readonly onMake: () => void;
  readonly onLater: () => void;
}) {
  useLanguage();
  const { status } = step;
  const copy = introCopy(status, isOffer);
  return (
    <View style={styles.panel}>
      {copy.title === undefined ? null : <Text variant="title">{copy.title}</Text>}
      <Text color="muted">{copy.about}</Text>
      {copy.made === undefined ? null : <Text color="muted">{copy.made}</Text>}
      <Text color="muted">{copy.keep}</Text>
      {step.problem === undefined ? null : (
        <Text variant="footnote" color="danger">
          {step.problem}
        </Text>
      )}
      <Button label={status.kind === "made" ? t`Make new words` : t`Show my recovery words`} onPress={onMake} />
      {isOffer ? <Button label={t`Not now`} kind="plain" onPress={onLater} /> : null}
    </View>
  );
}

function ShownStep({
  step,
  isOffer,
  onConfirm,
  onReplaceKit,
  onSave,
}: {
  readonly step: Shown;
  readonly isOffer: boolean;
  readonly onConfirm: () => void;
  readonly onReplaceKit: () => void;
  readonly onSave: () => void;
}) {
  useLanguage();
  const { colors } = useTheme();
  const copy = shownCopy(isOffer);
  // the words are on screen: out of screenshots and recents, and covered in the app switcher
  useSecureScreen();
  const away = useBackgrounded();
  return (
    <View style={styles.panel}>
      {copy.title === undefined ? null : <Text variant="title">{copy.title}</Text>}
      <Text color="muted">{copy.text}</Text>
      {away ? (
        <View style={[styles.grid, styles.covered, { backgroundColor: colors.surface, borderColor: colors.border }]} />
      ) : (
        <WordGrid words={step.shown.words} />
      )}
      <CheckRow checked={step.isConfirmed} label={t`I've written all 24 words down`} onPress={onConfirm} />
      {step.kit === "saved" ? (
        <>
          <CheckRow checked={step.replacesKit} label={replaceKitLabel()} onPress={onReplaceKit} />
          {step.replacesKit ? null : (
            <Text variant="footnote" color="muted">
              {unreplacedKitLine(Platform.OS)}
            </Text>
          )}
        </>
      ) : null}
      {step.kit === "unknown" || step.kit === "unbacked" ? (
        <Text variant="footnote" color="muted">
          {step.kit === "unknown" ? unknownKitLine() : unbackedKitLine()}
        </Text>
      ) : null}
      {step.problem === undefined ? null : (
        <Text variant="footnote" color="danger">
          {step.problem}
        </Text>
      )}
      <Button label={t`Done`} isDisabled={!step.isConfirmed} isBusy={step.isSaving} onPress={onSave} />
    </View>
  );
}

function CheckRow({ checked, label, onPress }: { readonly checked: boolean; readonly label: string; readonly onPress: () => void }) {
  const { colors } = useTheme();
  const look = checked ? { borderColor: colors.accent, backgroundColor: colors.accent } : { borderColor: colors.faint, backgroundColor: "transparent" };
  return (
    <Pressable accessibilityRole="checkbox" accessibilityState={{ checked }} accessibilityLabel={label} onPress={onPress} style={styles.confirm}>
      <View style={[styles.box, look]}>
        {checked ? (
          <Text variant="footnote" color="onAccent">
            ✓
          </Text>
        ) : null}
      </View>
      <Text style={styles.confirmText}>{label}</Text>
    </Pressable>
  );
}

/**
 * The Emergency Kit saved on this phone, with the way to remove it. Shown only when one is: removing it deletes the item, which on iOS is every
 * Apple device's copy and on Android the Google backup's, so it asks first. The recovery words themselves are untouched.
 */
function SavedKit({ recovery }: { readonly recovery: Recovery | undefined }) {
  const kit = recovery?.kit;
  // "hidden": none is saved, or the store couldn't say; "failed": the store would not delete it, so it is still saved
  const [saved, setSaved] = useState<"hidden" | "saved" | "removed" | "failed">("hidden");
  useEffect(() => {
    let isLive = true;
    void kit?.presence().then(
      (presence) => isLive && setSaved(presence === "saved" ? "saved" : "hidden"),
      () => undefined,
    );
    return () => {
      isLive = false;
    };
  }, [kit]);
  if (kit === undefined || saved === "hidden") {
    return null;
  }
  if (saved === "removed") {
    return (
      <Text variant="footnote" color="muted" accessibilityLiveRegion="polite">
        {removedKitLine()}
      </Text>
    );
  }
  // only once the store says it is gone: a delete that failed is not "removed"
  const remove = () =>
    Alert.alert(removeKitTitle(), removeKitWarning(Platform.OS), [
      { text: t`Cancel`, style: "cancel" },
      { text: t`Remove`, style: "destructive", onPress: () => void kit.remove().then((gone) => setSaved(gone ? "removed" : "failed")) },
    ]);
  return (
    <View style={styles.saved}>
      <Text color="muted">{savedKitLine()}</Text>
      {saved === "failed" ? (
        <Text variant="footnote" color="danger" accessibilityLiveRegion="polite">
          {removeKitFailedLine()}
        </Text>
      ) : null}
      <Button label={removeKitLabel()} kind="secondary" onPress={remove} />
    </View>
  );
}

/** The words numbered in two columns, as the person writes them down. A word can repeat, so its number is its key. */
function WordGrid({ words }: { readonly words: readonly string[] }) {
  useLanguage();
  const { colors } = useTheme();
  return (
    <View
      style={[styles.grid, { backgroundColor: colors.surface, borderColor: colors.border }]}
      {...noPaint}
      accessibilityLabel={t`Your 24 recovery words, in order`}
    >
      {words.map((word, index) => (
        <View key={`${index + 1}`} style={styles.cell} accessible accessibilityLabel={`${index + 1}. ${word}`}>
          <Text variant="footnote" color="muted" style={styles.number}>
            {index + 1}
          </Text>
          <Text variant="bodyMedium" selectable={false}>
            {word}
          </Text>
        </View>
      ))}
    </View>
  );
}

/** The same, as a whole screen: the onboarding's offer. */
export function RecoveryWordsScreen(props: RecoveryWordsProps) {
  return (
    <RecoveryFrame>
      <RecoveryWordsPanel {...props} />
    </RecoveryFrame>
  );
}

const styles = StyleSheet.create({
  panel: { gap: SPACE.lg },
  centered: { alignItems: "center", justifyContent: "center", padding: SPACE.xl },
  grid: { flexDirection: "row", flexWrap: "wrap", borderWidth: 1, borderRadius: RADIUS.md, paddingVertical: SPACE.sm, paddingHorizontal: SPACE.md },
  cell: { width: "50%", flexDirection: "row", alignItems: "baseline", gap: SPACE.sm, paddingVertical: SPACE.xs },
  covered: { minHeight: 300 },
  saved: { gap: SPACE.sm },
  number: { minWidth: 22, textAlign: "right", fontVariant: ["tabular-nums"] },
  confirm: { flexDirection: "row", alignItems: "center", gap: SPACE.md, paddingVertical: SPACE.xs, minHeight: 44 },
  box: { width: 22, height: 22, borderRadius: 6, borderWidth: 2, alignItems: "center", justifyContent: "center" },
  confirmText: { flex: 1 },
});
