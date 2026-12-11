import { t } from "@lingui/core/macro";
import { useLingui as useLanguage } from "@lingui/react";
import { type ReactNode, useState } from "react";
import { ScrollView, StyleSheet, View } from "react-native";
import { KeyboardAvoidingView } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useTheme } from "../theme/theme.tsx";
import { CAPS, SPACE } from "../theme/tokens.ts";
import { Button } from "../ui/button.tsx";
import { feelRefused, say } from "../ui/feedback.ts";
import { FormLine } from "../ui/form-line.tsx";
import { Text } from "../ui/text.tsx";
import { TextField } from "../ui/text-field.tsx";
import { codeEntry } from "./code-entry.ts";
import { type PhoneCheck, type PhoneProblem, type PhoneResult, phoneNumberFrom } from "./phone-check.ts";
import type { PhoneHandoff } from "./phone-step.ts";
import { recaptchaToken } from "./recaptcha.ts";

/** The element reCAPTCHA's invisible widget renders into. */
const RECAPTCHA_ELEMENT = "sylo-recaptcha";

export interface PhoneStepScreenProps {
  readonly check: PhoneCheck;
  /** Hands the verified number's ID token to the backend, at once. */
  readonly onVerified: (idToken: string) => Promise<PhoneHandoff>;
  readonly onSignOut: () => void;
  /** What the host app puts above the heading (its companion and way back), so the step looks like the ones around it. */
  readonly top?: ReactNode;
}

function problemLine(problem: PhoneProblem): string {
  switch (problem) {
    case "invalid_number":
      return t`That number doesn't look right. Start with + and your country code.`;
    case "invalid_code":
      return t`That code isn't right. Check the latest text and try again.`;
    case "code_expired":
      return t`That code has expired. Send a new one.`;
    case "too_many_attempts":
      return t`Too many tries for now. Wait a little, then try again.`;
    case "captcha_failed":
      return t`We couldn't confirm you're a person just now. Try again.`;
    case "unavailable":
      return t`Texts aren't available right now. Try again later.`;
    case "network":
      return t`Can't reach the phone check right now. Check your connection and try again.`;
    case "unexpected":
      return t`Something went wrong. Try again.`;
  }
}

function handoffLine(handoff: Exclude<PhoneHandoff, "taken">): string {
  switch (handoff) {
    case "refused":
      return t`That check didn't go through. Ask for a new code and try again.`;
    case "unavailable":
      return t`We can't confirm phones just now. Try again in a little while.`;
    case "network":
      return problemLine("network");
    case "unexpected":
      return problemLine("unexpected");
  }
}

/** reCAPTCHA first, as Firebase requires, then the text; a reCAPTCHA that can't run counts as its check failing. */
async function textCode(check: PhoneCheck, phoneNumber: string): Promise<PhoneResult<string>> {
  const siteKey = await check.recaptchaSiteKey();
  if (!siteKey.ok) {
    return siteKey;
  }
  const token = await recaptchaToken(RECAPTCHA_ELEMENT, siteKey.value).catch(() => undefined);
  return token === undefined ? { ok: false, problem: "captcha_failed" } : check.sendCode(phoneNumber, token);
}

/** The code itself was refused: felt as well as read. */
function isRefusedCode(problem: PhoneProblem): boolean {
  return problem === "invalid_code" || problem === "code_expired";
}

type Step = { readonly kind: "number" } | { readonly kind: "code"; readonly phoneNumber: string; readonly sessionInfo: string };

/** After email sign-in: a code texted to the person's phone confirms the number, checked by Firebase and passed to the backend once. */
export function PhoneStepScreen({ check, onVerified, onSignOut, top }: PhoneStepScreenProps) {
  useLanguage();
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const [step, setStep] = useState<Step>({ kind: "number" });
  const textedTo = step.kind === "code" ? step.phoneNumber : "";
  const [number, setNumber] = useState("");
  const [code, setCode] = useState("");
  const [problem, setProblem] = useState<string | undefined>(undefined);
  const [isBusy, setBusy] = useState(false);

  const fail = (line: string): void => {
    setProblem(line);
    say(line);
  };

  const sendCode = async (): Promise<void> => {
    if (isBusy) {
      return;
    }
    const phoneNumber = phoneNumberFrom(number);
    if (phoneNumber === undefined) {
      fail(problemLine("invalid_number"));
      return;
    }
    setBusy(true);
    setProblem(undefined);
    const sent = await textCode(check, phoneNumber);
    setBusy(false);
    if (sent.ok) {
      setCode("");
      setStep({ kind: "code", phoneNumber, sessionInfo: sent.value });
    } else {
      fail(problemLine(sent.problem));
    }
  };

  const confirm = async (entered: string): Promise<void> => {
    if (isBusy || step.kind !== "code") {
      return;
    }
    setBusy(true);
    setProblem(undefined);
    const confirmed = await check.confirmCode(step.sessionInfo, entered);
    if (!confirmed.ok) {
      setBusy(false);
      fail(problemLine(confirmed.problem));
      if (isRefusedCode(confirmed.problem)) {
        feelRefused();
      }
      return;
    }
    const handoff = await onVerified(confirmed.value.idToken);
    // Taken, the session goes on from here, so the screen stays busy until it's replaced.
    if (handoff === "taken") {
      return;
    }
    setBusy(false);
    // Firebase's token is good once and briefly: a refused one means starting again from a new text.
    if (handoff === "refused") {
      setStep({ kind: "number" });
    }
    fail(handoffLine(handoff));
  };

  return (
    <KeyboardAvoidingView style={[styles.screen, { backgroundColor: colors.background }]} behavior="padding">
      <ScrollView
        contentContainerStyle={[styles.content, { paddingTop: insets.top + SPACE.xxl, paddingBottom: insets.bottom + SPACE.xl }]}
        keyboardShouldPersistTaps="handled"
      >
        <View style={styles.column}>
          {top}
          <View style={styles.header}>
            <Text variant="title">{t`Your phone`}</Text>
            <Text color="muted" style={styles.centered}>
              {t`We'll text you a code to confirm your number. It's only used to check it's you.`}
            </Text>
          </View>
          {step.kind === "number" ? (
            <View style={styles.form}>
              <TextField
                accessibilityLabel={t`Phone number`}
                placeholder="+1 415 555 0132"
                value={number}
                onChangeText={(text) => {
                  setNumber(text);
                  setProblem(undefined);
                }}
                keyboardType="phone-pad"
                inputMode="tel"
                autoComplete="tel"
                onSubmitEditing={() => void sendCode()}
              />
              <Button label={t`Text me a code`} isBusy={isBusy} onPress={() => void sendCode()} />
            </View>
          ) : (
            <View style={styles.form}>
              <Text color="muted">{t`We texted a code to ${textedTo}.`}</Text>
              <TextField
                accessibilityLabel={t`Text code`}
                placeholder="123456"
                value={code}
                onChangeText={(text) => {
                  // A whole code goes at once, so one filled in from Messages needs no press.
                  const entry = codeEntry(text, code);
                  setCode(entry.digits);
                  setProblem(undefined);
                  if (entry.isNew) {
                    void confirm(entry.digits);
                  }
                }}
                keyboardType="number-pad"
                inputMode="numeric"
                autoComplete="one-time-code"
                autoFocus
                onSubmitEditing={() => void confirm(code)}
              />
              <Button label={t`Confirm`} isBusy={isBusy} onPress={() => void confirm(code)} />
              <Button label={t`Use another number`} kind="plain" isDisabled={isBusy} onPress={() => setStep({ kind: "number" })} />
            </View>
          )}
          <FormLine problem={problem} />
          <Button label={t`Sign out`} kind="plain" onPress={onSignOut} />
          <View nativeID={RECAPTCHA_ELEMENT} />
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  content: { flexGrow: 1, justifyContent: "center", paddingHorizontal: SPACE.xl },
  column: { width: "100%", maxWidth: CAPS.form, alignSelf: "center", gap: SPACE.xl },
  header: { alignItems: "center", gap: SPACE.sm },
  centered: { textAlign: "center" },
  form: { gap: SPACE.md },
});
