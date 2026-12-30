import { plural, t } from "@lingui/core/macro";
import { useLingui as useLanguage } from "@lingui/react";
import { useEffect, useState } from "react";
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, View } from "react-native";
import { KeyboardAvoidingView } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Avatar } from "../avatar/avatar.tsx";
import type { Endpoints } from "../config/endpoints.ts";
import { useTheme } from "../theme/theme.tsx";
import { CAPS, SPACE } from "../theme/tokens.ts";
import { Button } from "../ui/button.tsx";
import { feelRefused, say } from "../ui/feedback.ts";
import { FormLine } from "../ui/form-line.tsx";
import { Text } from "../ui/text.tsx";
import { TextField } from "../ui/text-field.tsx";
import { codeEntry, countdown } from "./code-entry.ts";
import { type Credential, devTokenProblem } from "./credentials.ts";
import { isEmailAddress, isEmailCode, type SignInClient, type SignInProblem } from "./sign-in-client.ts";

export interface SignInScreenProps {
  readonly endpoints: Endpoints;
  /** The backend to sign in at, where this build has one. */
  readonly client: SignInClient | undefined;
  /** The identity key of the device that would start the account, base64url, where this device can enroll. */
  readonly identity: () => Promise<string | undefined>;
  readonly onSignedIn: (credential: Credential) => void;
  /** Why the person signs in again, when the app sent them back here (setup-words.ts): shown under the heading. */
  readonly reason?: string;
}

const ENVIRONMENT_NAMES: Readonly<Record<Endpoints["env"], string>> = { local: "Local", staging: "Staging", production: "Production" };

/** How long before another email can be asked for, as the app's own code step waits. */
const RESEND_S = 30;
const newCodeSent = (): string => t`New code sent.`;

/** What the person reads for each way sign-in can fail: never a code or anything the backend said. */
function problemLine(problem: SignInProblem): string {
  switch (problem) {
    case "wrong_code":
      return t`That code isn't right. Check the latest email and try again.`;
    case "code_expired":
      return t`That code has expired. Send a new one.`;
    case "rate_limited":
      return t`Too many tries for now. Wait a little, then try again.`;
    case "network":
      return t`Can't reach Sylo right now. Check your connection and try again.`;
    case "email_unavailable":
    case "email_failed":
      return t`The email couldn't be sent just now. Try again in a moment.`;
    default:
      return t`Something went wrong. Try again.`;
  }
}

/** The code itself was refused: felt as well as read. */
function isRefusedCode(problem: SignInProblem): boolean {
  return problem === "wrong_code" || problem === "code_expired";
}

type Step = { readonly kind: "email" } | { readonly kind: "code"; readonly email: string; readonly challenge: string };

const emailOf = (step: Step): string => (step.kind === "code" ? step.email : "");

/** Signing in with a code sent by email. Where this build's edge takes dev tokens (local), a dev token works too. */
export function SignInScreen({ endpoints, client, identity, onSignedIn, reason }: SignInScreenProps) {
  useLanguage();
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const [step, setStep] = useState<Step>({ kind: "email" });
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [devToken, setDevToken] = useState("");
  const [problem, setProblem] = useState<string | undefined>(undefined);
  const [isBusy, setBusy] = useState(false);
  const [isResending, setResending] = useState(false);
  const [left, setLeft] = useState(0);
  const [notice, setNotice] = useState<string | undefined>(undefined);
  const [showsDevToken, setShowsDevToken] = useState(client === undefined);
  const sentTo = emailOf(step);

  useEffect(() => {
    if (left <= 0) {
      return;
    }
    const timer = setTimeout(() => setLeft((seconds) => seconds - 1), 1000);
    return () => clearTimeout(timer);
  }, [left]);

  const fail = (line: string): void => {
    setProblem(line);
    say(line);
  };

  const sendCode = async (address: string): Promise<void> => {
    if (isBusy || client === undefined) {
      return;
    }
    if (!isEmailAddress(address)) {
      fail(t`Enter your email address, like name@example.com.`);
      return;
    }
    setBusy(true);
    setProblem(undefined);
    setNotice(undefined);
    const started = await client.startEmail(address);
    setBusy(false);
    if (started.ok) {
      setCode("");
      setStep({ kind: "code", email: address.trim(), challenge: started.value });
      setLeft(RESEND_S);
    } else {
      fail(problemLine(started.problem));
    }
  };

  const resend = async (): Promise<void> => {
    if (client === undefined || step.kind !== "code" || isBusy || isResending || left > 0) {
      return;
    }
    setResending(true);
    setProblem(undefined);
    setNotice(undefined);
    const started = await client.startEmail(step.email);
    setResending(false);
    if (started.ok) {
      setCode("");
      setStep({ kind: "code", email: step.email, challenge: started.value });
      setLeft(RESEND_S);
      const sent = newCodeSent();
      setNotice(sent);
      say(sent);
    } else {
      fail(problemLine(started.problem));
    }
  };

  const verify = async (entered: string): Promise<void> => {
    if (isBusy || client === undefined || step.kind !== "code") {
      return;
    }
    if (!isEmailCode(entered)) {
      fail(t`Enter the six digits from the email.`);
      return;
    }
    setBusy(true);
    setProblem(undefined);
    setNotice(undefined);
    const verified = await client.verifyEmail(step.challenge, entered, await identity());
    if (verified.ok) {
      // Signed in, the session goes on from here, so the screen stays busy until it's replaced.
      onSignedIn({ kind: "session", session: verified.value.session, user: verified.value.user });
      return;
    }
    setBusy(false);
    fail(problemLine(verified.problem));
    if (isRefusedCode(verified.problem)) {
      feelRefused();
    }
  };

  const connectWithDevToken = (): void => {
    const found = devTokenProblem(devToken);
    if (found !== undefined) {
      fail(found === "empty" ? "Paste a dev token first." : "That isn't a dev token: they're 32 to 256 letters, digits, - and _.");
      return;
    }
    onSignedIn({ kind: "dev", token: devToken.trim() });
  };

  return (
    <KeyboardAvoidingView style={[styles.screen, { backgroundColor: colors.background }]} behavior="padding">
      <ScrollView
        contentContainerStyle={[styles.content, { paddingTop: insets.top + SPACE.xxl, paddingBottom: insets.bottom + SPACE.xl }]}
        keyboardShouldPersistTaps="handled"
      >
        <View style={styles.column}>
          <View style={styles.hero}>
            <Avatar mood="sleeping" size={120} />
            <Text variant="title">{t`Your Sylo`}</Text>
            <Text color="muted" style={styles.centered}>
              {t`Someone you text, who takes care of things for you and keeps what you share private.`}
            </Text>
            <ReasonLine reason={reason} />
          </View>
          {client !== undefined && step.kind === "email" ? (
            <View style={styles.form}>
              <TextField
                accessibilityLabel={t`Email address`}
                placeholder={t`Email address`}
                value={email}
                onChangeText={(text) => {
                  setEmail(text);
                  setProblem(undefined);
                  setNotice(undefined);
                }}
                autoCapitalize="none"
                autoCorrect={false}
                autoComplete="email"
                keyboardType="email-address"
                inputMode="email"
                onSubmitEditing={() => void sendCode(email)}
              />
              <Button label={t`Email me a code`} isBusy={isBusy} onPress={() => void sendCode(email)} />
            </View>
          ) : null}
          {client !== undefined && step.kind === "code" ? (
            <View style={styles.form}>
              <Text color="muted">{t`We sent a six-digit code to ${sentTo}.`}</Text>
              <TextField
                accessibilityLabel={t({ message: "Code", context: "a one-time code you were sent" })}
                placeholder="123456"
                value={code}
                onChangeText={(text) => {
                  // A whole code goes at once, so one filled in from Mail or Messages needs no press.
                  const entry = codeEntry(text, code);
                  setCode(entry.digits);
                  setProblem(undefined);
                  setNotice(undefined);
                  if (entry.isNew) {
                    void verify(entry.digits);
                  }
                }}
                keyboardType="number-pad"
                inputMode="numeric"
                autoComplete="one-time-code"
                autoFocus
                onSubmitEditing={() => void verify(code)}
              />
              <Button label={t`Sign in`} isBusy={isBusy} onPress={() => void verify(code)} />
              <View style={styles.links}>
                <ResendLink left={left} isResending={isResending} isDisabled={isBusy} onPress={() => void resend()} />
                <Button
                  label={t`Use another email`}
                  kind="plain"
                  isDisabled={isBusy || isResending}
                  onPress={() => {
                    setStep({ kind: "email" });
                    setProblem(undefined);
                    setNotice(undefined);
                  }}
                />
              </View>
            </View>
          ) : null}
          {client !== undefined || endpoints.acceptsDevTokens ? <FormLine problem={problem} notice={notice} /> : null}
          {endpoints.acceptsDevTokens && client !== undefined && !showsDevToken ? (
            <Pressable accessibilityRole="button" accessibilityLabel="Use a dev token" onPress={() => setShowsDevToken(true)}>
              <Text variant="footnote" color="muted" style={styles.centered}>
                Use a dev token
              </Text>
            </Pressable>
          ) : null}
          {endpoints.acceptsDevTokens && showsDevToken ? (
            <View style={styles.form}>
              <Text variant="subheadMedium">Dev sign-in</Text>
              <TextField
                accessibilityLabel="Dev token"
                placeholder="Dev token"
                value={devToken}
                onChangeText={(text) => {
                  setDevToken(text);
                  setProblem(undefined);
                }}
                autoCapitalize="none"
                autoCorrect={false}
                secureTextEntry
                onSubmitEditing={connectWithDevToken}
              />
              <Button label={t`Continue`} kind={client === undefined ? "primary" : "secondary"} onPress={connectWithDevToken} />
            </View>
          ) : null}
          {client === undefined && !endpoints.acceptsDevTokens ? (
            <Text color="muted" style={styles.centered}>
              This build has no way to sign in yet.
            </Text>
          ) : null}
          <EnvironmentName env={endpoints.env} />
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

/** Which backend this build signs in at. Store builds all run on staging, so only the people building it see the name. */
function EnvironmentName({ env }: { readonly env: Endpoints["env"] }) {
  if (!__DEV__ && env !== "local") {
    return null;
  }
  return (
    <Text variant="caption" color="faint" style={styles.centered}>
      {ENVIRONMENT_NAMES[env]}
    </Text>
  );
}

/** "Send a new code", once the last one is old enough: until then the seconds left, and a spinner while it sends. */
function ResendLink({
  left,
  isResending,
  isDisabled,
  onPress,
}: {
  readonly left: number;
  readonly isResending: boolean;
  readonly isDisabled: boolean;
  readonly onPress: () => void;
}) {
  useLanguage();
  const { colors } = useTheme();
  const timeLeft = countdown(left);
  if (isResending) {
    return (
      <View style={styles.wait} accessible accessibilityLabel={t`Sending a new code`}>
        <ActivityIndicator color={colors.accent} />
      </View>
    );
  }
  if (left > 0) {
    return (
      <View
        style={styles.wait}
        accessible
        accessibilityLabel={plural(left, { one: "You can ask for a new code in # second", other: "You can ask for a new code in # seconds" })}
      >
        <Text color="muted" style={styles.figures}>
          {t`Send a new code in ${timeLeft}`}
        </Text>
      </View>
    );
  }
  return <Button label={t`Send a new code`} kind="plain" isDisabled={isDisabled} onPress={onPress} />;
}

/** Why the person signs in again, under the heading, when the app sent them back here. */
function ReasonLine({ reason }: { readonly reason: string | undefined }) {
  if (reason === undefined) {
    return null;
  }
  return (
    <Text variant="bodyMedium" style={styles.centered} accessibilityRole="alert">
      {reason}
    </Text>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  content: { flexGrow: 1, justifyContent: "center", paddingHorizontal: SPACE.xl },
  column: { width: "100%", maxWidth: CAPS.form, alignSelf: "center", gap: SPACE.xl },
  hero: { alignItems: "center", gap: SPACE.md },
  centered: { textAlign: "center" },
  form: { gap: SPACE.md },
  // One above the other: side by side, the countdown and "Use another email" are wider than a phone's column.
  links: { alignItems: "center" },
  wait: { minHeight: 48, paddingHorizontal: SPACE.lg, alignItems: "center", justifyContent: "center" },
  figures: { fontVariant: ["tabular-nums"] },
});
