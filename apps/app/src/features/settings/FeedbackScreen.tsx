/**
 * Submit feedback (Help & support → Submit feedback, pushed inside the pane on the web; the founder's
 * reference): who to answer, the closest topic, and what happened.
 *
 *   Contact info
 *   [ Full name               ]
 *   [ Email                   ]
 *   Topic
 *   ┌ ○ Account and sign-in       ┐
 *   │ ○ Something's not working    │
 *   │ ○ Safety and privacy         │ …
 *   └──────────────────────────────┘
 *   What happened?
 *   [                              ]
 *   ⓘ Prototype: nothing is sent yet.
 *   [ Submit feedback ]
 *
 * - Never a disabled Submit to say a field is missing: it checks on submit, says what's
 *   missing under each field, and moves focus to the first.
 * - The draft lives in the support store, so it survives Back, the web window resized, a relaunch of
 *   the page.
 * - After: thanks, and what really happened (nothing was sent), with Done.
 *
 * Dev: /settings/feedback?state=filled · ?state=invalid · ?state=sent.
 */

import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { router, useLocalSearchParams } from "expo-router";
import { SymbolView } from "expo-symbols";
import { type ComponentRef, useLayoutEffect, useRef, useState } from "react";
import { StyleSheet, type TextInput, View } from "react-native";
import Animated from "react-native-reanimated";
import { MOCK } from "@/api";
import { announce, cssEase, duration, radius, useReducedMotion, useTheme } from "@/design";
import { BLOCK_AIR } from "@/features/settings/page-air";
import { useLanguageUpdates } from "@/i18n/Provider";
import { Button, Field, lastWordsTogether, Text } from "@/ui";
import { ProtoNote } from "./ProtoNote";
import { ChoiceRow, ErrorLine, Group, GroupTitle, SettingsPage } from "./parts";
import { type FeedbackErrors, feedbackErrors, TOPICS, useSupport } from "./support";

/** Dev: a draft with what's missing (an email cut short, no topic, no words). */
const INVALID = { name: "Yoon Park", email: "yoon@arbour", topic: null, text: "" };

export function FeedbackScreen() {
  useLanguageUpdates();
  const params = useLocalSearchParams<{ state?: string }>();
  const f = useSupport((s) => s.feedback);
  const sent = useSupport((s) => s.sentFeedback);
  const sending = useSupport((s) => s.sending);
  const sendError = useSupport((s) => s.sendError);
  // dev `?state=invalid`: the form as it looks after a submit with things missing
  const [errors, setErrors] = useState<FeedbackErrors>(() => (__DEV__ && params.state === "invalid" ? (feedbackErrors(INVALID) ?? {}) : {}));
  const email = useRef<ComponentRef<typeof TextInput>>(null);
  const text = useRef<ComponentRef<typeof TextInput>>(null);

  // dev: a filled form, one with what's missing said, or the thanks
  useLayoutEffect(() => {
    if (!__DEV__ || !params.state) return;
    const s = useSupport.getState();
    s.resetFeedback();
    if (params.state === "invalid") {
      s.setFeedback(INVALID);
      return;
    }
    s.setFeedback({
      name: "Yoon Park",
      email: "yoon@arbourstudio.com",
      topic: "not-working",
      text: t`The Lisbon errand stopped at the seat map and never came back to me.`,
    });
    if (params.state === "sent") s.submitFeedback();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const set = useSupport.getState().setFeedback;
  const clear = (k: keyof FeedbackErrors) => {
    if (errors[k]) setErrors({ ...errors, [k]: undefined });
  };
  const submit = () => {
    const missing = useSupport.getState().submitFeedback();
    if (!missing) {
      setErrors({});
      announce(MOCK ? t`Thanks for writing. In this preview, nothing was sent.` : t`Sending your feedback.`);
      return;
    }
    setErrors(missing);
    // focus the first thing that's missing, and say it
    if (missing.email) email.current?.focus();
    else if (missing.text && !missing.topic) text.current?.focus();
    announce(missing.email ?? missing.topic ?? missing.text ?? "", { assertive: true, shownIn: !missing.email && missing.topic ? "alert" : "live-region" });
  };

  if (sent) return <Thanks email={sent.email} />;

  return (
    <SettingsPage title={t`Submit feedback`}>
      {/* the server has no name or email field: the prototype's contact form is only there in the sample build */}
      {MOCK ? (
        <>
          <GroupTitle>
            <Trans>Contact info</Trans>
          </GroupTitle>
          <View style={styles.fields}>
            <Field
              label={t`Full name`}
              value={f.name}
              onChangeText={(v) => set({ name: v })}
              autoComplete="name"
              textContentType="name"
              returnKeyType="next"
              onSubmitEditing={() => email.current?.focus()}
              submitBehavior="submit"
            />
            <Field
              ref={email}
              label={t`Email`}
              value={f.email}
              onChangeText={(v) => {
                set({ email: v });
                clear("email");
              }}
              error={errors.email}
              helper={t`So we can answer you.`}
              autoComplete="email"
              textContentType="emailAddress"
              keyboardType="email-address"
              inputMode="email"
              autoCapitalize="none"
              autoCorrect={false}
              returnKeyType="next"
            />
          </View>
        </>
      ) : null}

      <Group title={t`Topic`} plain>
        {TOPICS.map((t) => (
          <ChoiceRow
            key={t.id}
            title={t.title}
            selected={f.topic === t.id}
            onPress={() => {
              set({ topic: t.id });
              clear("topic");
            }}
          />
        ))}
      </Group>
      {errors.topic ? <ErrorLine text={errors.topic} /> : null}

      <GroupTitle>
        <Trans>What happened?</Trans>
      </GroupTitle>
      <Field
        ref={text}
        value={f.text}
        onChangeText={(v) => {
          set({ text: v });
          clear("text");
        }}
        error={errors.text}
        // the error takes the helper's line: the form keeps its height when it says what's missing
        helper={t`The more you tell us, the more we can help.`}
        placeholder={t`Tell us what you were doing, and what you expected.`}
        accessibilityLabel={t`What happened`}
        multiline
        textAlignVertical="top"
        inputStyle={styles.long}
      />

      <ProtoNote lead={t`Prototype: nothing is sent yet.`} rest="The form works, so you can see how it will." style={styles.proto} />
      {sendError ? <ErrorLine text={sendError} /> : null}
      <Button label={t`Submit feedback`} onPress={submit} loading={sending} style={styles.submit} accessibilityHint={t`Checks the form first`} />
    </SettingsPage>
  );
}

// the thanks arrives as Settings' pages do: a short rise on the out curve (Reduce Motion: the fade alone)
const THANKS_IN = {
  animationName: { from: { opacity: 0, transform: [{ translateY: 8 }] }, to: { opacity: 1, transform: [{ translateY: 0 }] } },
  animationDuration: duration.fast,
  animationTimingFunction: cssEase.out,
} as const;
const THANKS_FADE = {
  animationName: { from: { opacity: 0 }, to: { opacity: 1 } },
  animationDuration: duration.crossfade,
  animationTimingFunction: cssEase.out,
} as const;

/** After: thanks, and what really happened. */
function Thanks({ email }: { email: string }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const reduced = useReducedMotion();
  const done = () => {
    useSupport.getState().resetFeedback();
    if (router.canGoBack()) router.back();
  };
  return (
    <SettingsPage title={t`Submit feedback`}>
      <Animated.View style={[styles.thanks, { backgroundColor: colors.bg.surface }, reduced ? THANKS_FADE : THANKS_IN]}>
        <View style={[styles.check, { backgroundColor: colors.status.successSubtle }]}>
          <SymbolView name={{ ios: "checkmark", android: "check", web: "check" }} size={20} weight="semibold" tintColor={colors.status.successText} />
        </View>
        <Text variant="title.3" accessibilityRole="header">
          <Trans>Thanks for writing.</Trans>
        </Text>
        <Text variant="body" color="secondary" lineBreakStrategyIOS="push-out">
          {lastWordsTogether(!MOCK ? t`It goes to the people who make Sylo.` : t`In this preview nothing is sent yet.`)}
        </Text>
      </Animated.View>
      <Button label={t`Done`} onPress={done} style={styles.submit} />
    </SettingsPage>
  );
}

const styles = StyleSheet.create({
  fields: { gap: 14 },
  long: { minHeight: 132 },
  proto: { marginTop: 24 },
  submit: { marginTop: 16 },
  thanks: { marginTop: BLOCK_AIR, padding: 20, gap: 8, borderRadius: radius.card, borderCurve: "continuous" },
  check: { width: 40, height: 40, borderRadius: radius.full, alignItems: "center", justifyContent: "center", marginBottom: 4 },
});
