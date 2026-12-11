import { plural, t } from "@lingui/core/macro";
import { useLingui as useLanguage } from "@lingui/react";
import { useState } from "react";
import { Pressable, StyleSheet, TextInput, View } from "react-native";
import { useTheme } from "../theme/theme.tsx";
import { FONTS, RADIUS, SPACE, TYPE } from "../theme/tokens.ts";
import { Button } from "../ui/button.tsx";
import { say } from "../ui/feedback.ts";
import { Text } from "../ui/text.tsx";
import { RecoveryFrame } from "./frame.tsx";
import type { JoinProblem, Recovery } from "./recovery.ts";
import { completed, partialWord, suggestions, tokensOf, WORD_COUNT, withWord } from "./words.ts";

export interface RecoveryEntryScreenProps {
  /** Recovery for this device, or undefined where it can't join (no crypto core, no backend). */
  readonly recovery: Recovery | undefined;
  /** Signs out, to sign in with another email. */
  readonly onSignOut: () => void;
}

const unknownWordLine = (position: number, word: string): string => t`Word ${position}, “${word}”, isn't one of the recovery words. Check its spelling.`;

/** What the person reads for each way joining can fail: never a code, and never the words but the one they typed wrong. */
export function joinProblemLine(problem: JoinProblem): string {
  switch (problem.kind) {
    case "count":
      return plural(problem.count, {
        one: "You've entered # word. Your recovery words are 24.",
        other: "You've entered # words. Your recovery words are 24.",
      });
    case "unknown":
      return unknownWordLine(problem.index, problem.word);
    case "mismatch":
      return t`These words don't match your account. Check each word and its order.`;
    case "no-words":
      return t`Your account has no recovery words yet. On a device that's on your account, open Settings, then Recovery words, to make them.`;
    case "network":
      return t`Can't reach Sylo right now. Check your connection and try again.`;
    case "refused":
      return t`Something went wrong. Try again.`;
  }
}

/**
 * After sign-in, on a device the account doesn't list: the person types the 24 recovery words, completed from their first four letters, and
 * the device joins the account, then goes on to the same Sylo and conversation. The words stay in this screen's state, and go with it.
 */
export function RecoveryEntryScreen({ recovery, onSignOut }: RecoveryEntryScreenProps) {
  useLanguage();
  const { colors } = useTheme();
  const [text, setText] = useState("");
  const [problem, setProblem] = useState<string | undefined>(undefined);
  const [isBusy, setBusy] = useState(false);
  const count = tokensOf(text).length;
  const partial = partialWord(text);
  const offered = partial !== "" && completed(partial) !== partial ? suggestions(partial) : [];

  const join = async (): Promise<void> => {
    if (recovery === undefined) {
      return;
    }
    setBusy(true);
    setProblem(undefined);
    const joined = await recovery.join(text).catch((): { readonly ok: false; readonly problem: JoinProblem } => ({ ok: false, problem: { kind: "refused" } }));
    // Joined, the session goes on from here to your Sylo, so the screen stays busy until it's replaced.
    if (!joined.ok) {
      const line = joinProblemLine(joined.problem);
      setBusy(false);
      setProblem(line);
      say(line);
    }
  };

  return (
    <RecoveryFrame>
      <View style={styles.panel}>
        <Text variant="title">{t`Enter your recovery words`}</Text>
        <Text color="muted">
          {t`This device isn't on your account yet. Enter the 24 recovery words you wrote down, and your Sylo will be here, with your whole conversation.`}
        </Text>
        {recovery === undefined ? (
          <Text color="danger">{t`This device can't join an account. Try another browser or device.`}</Text>
        ) : (
          <>
            <TextInput
              accessibilityLabel={t`Recovery words`}
              placeholder={t`Your 24 words, separated by spaces`}
              placeholderTextColor={colors.faint}
              value={text}
              onChangeText={(next) => {
                setText(next);
                setProblem(undefined);
              }}
              multiline
              autoCapitalize="none"
              autoCorrect={false}
              autoComplete="off"
              spellCheck={false}
              importantForAutofill="no"
              textContentType="none"
              style={[styles.words, { backgroundColor: colors.inputBackground, color: colors.text, borderColor: colors.border }]}
            />
            <View style={styles.row}>
              <Text variant="footnote" color="muted">
                {t`${count} of ${WORD_COUNT} words`}
              </Text>
            </View>
            {offered.length > 0 ? (
              <View style={styles.suggestions}>
                {offered.map((word) => (
                  <Pressable
                    key={word}
                    accessibilityRole="button"
                    accessibilityLabel={t`Use ${word}`}
                    onPress={() => setText(withWord(text, word))}
                    style={[styles.chip, { backgroundColor: colors.inputBackground, borderColor: colors.border }]}
                  >
                    <Text variant="subheadMedium">{word}</Text>
                  </Pressable>
                ))}
              </View>
            ) : null}
            {problem === undefined ? null : (
              <Text variant="footnote" color="danger" accessibilityRole="alert" accessibilityLiveRegion="assertive">
                {problem}
              </Text>
            )}
            <Button label={t`Continue`} isBusy={isBusy} onPress={join} />
          </>
        )}
        <Text variant="footnote" color="muted">
          {t`Lost your words? On a device that's still on your account, open Settings, then Recovery words, to make new ones.`}
        </Text>
        <Button label={t`Use another email`} kind="plain" onPress={onSignOut} />
      </View>
    </RecoveryFrame>
  );
}

const styles = StyleSheet.create({
  panel: { gap: SPACE.lg },
  words: {
    minHeight: 132,
    borderRadius: RADIUS.md,
    borderWidth: 1,
    paddingHorizontal: SPACE.lg,
    paddingVertical: SPACE.md,
    fontFamily: FONTS.regular,
    fontSize: TYPE.input.fontSize,
    lineHeight: 24,
    textAlignVertical: "top",
  },
  row: { flexDirection: "row", justifyContent: "flex-end", marginTop: -SPACE.sm },
  suggestions: { flexDirection: "row", flexWrap: "wrap", gap: SPACE.sm },
  chip: { borderWidth: 1, borderRadius: RADIUS.pill, paddingHorizontal: SPACE.md, paddingVertical: SPACE.xs },
});
