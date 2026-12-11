import { plural, t } from "@lingui/core/macro";
import { useLingui as useLanguage } from "@lingui/react";
import { useState } from "react";
import { KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Avatar } from "../avatar/avatar.tsx";
import { useTheme } from "../theme/theme.tsx";
import { CAPS, RADIUS, SPACE } from "../theme/tokens.ts";
import { Button } from "../ui/button.tsx";
import { Text } from "../ui/text.tsx";
import { TextField } from "../ui/text-field.tsx";
import { CHARACTERS, characterLabel, MAX_NAME_LENGTH, type NameProblem, nameProblem, type Profile } from "./profile.ts";

export interface OnboardingScreenProps {
  /** Your Sylo's name and character as they are, when the person is changing them; none when they first meet it. */
  readonly current?: Profile;
  readonly onDone: (profile: Profile) => void;
  /** Leaves without changing anything, when there's something to go back to. */
  readonly onCancel?: () => void;
}

function nameProblemLine(problem: NameProblem): string {
  switch (problem) {
    case "empty":
      return t`Give your Sylo a name.`;
    case "too_long":
      return plural(MAX_NAME_LENGTH, { one: "Names are up to # character.", other: "Names are up to # characters." });
    case "malformed":
      return t`That name has characters that can't be used.`;
  }
}

function screenWords(isChange: boolean): { readonly title: string; readonly line: string; readonly done: string } {
  return isChange
    ? {
        title: t`Your Sylo`,
        line: t`Pick who you're texting, and what to call them. Your Sylo goes by the new name from its next reply.`,
        done: t`Save`,
      }
    : {
        title: t`Meet your Sylo`,
        line: t`Pick who you'll be texting, and what to call them. You can change the name later.`,
        done: t`Start texting`,
      };
}

/** The person meets their Sylo, or changes it later: picks a character and gives it a name. */
export function OnboardingScreen({ current, onDone, onCancel }: OnboardingScreenProps) {
  useLanguage();
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const words = screenWords(current !== undefined);
  const [character, setCharacter] = useState(current?.character ?? CHARACTERS[0]?.id ?? "hedgehog");
  const [name, setName] = useState(current?.name ?? CHARACTERS[0]?.suggestedName ?? "Sylo");
  const [problem, setProblem] = useState<string | undefined>(undefined);

  const finish = (): void => {
    const found = nameProblem(name);
    if (found !== undefined) {
      setProblem(nameProblemLine(found));
      return;
    }
    onDone({ character, name: name.trim() });
  };

  return (
    <KeyboardAvoidingView style={[styles.screen, { backgroundColor: colors.background }]} behavior={Platform.OS === "ios" ? "padding" : undefined}>
      <ScrollView contentContainerStyle={[styles.content, { paddingTop: insets.top + SPACE.xxl, paddingBottom: insets.bottom + SPACE.xl }]}>
        <View style={styles.column}>
          <View style={styles.header}>
            <Text variant="title">{words.title}</Text>
            <Text color="muted" style={styles.centered}>
              {words.line}
            </Text>
          </View>
          <View style={styles.characters}>
            {CHARACTERS.map((option) => {
              const isPicked = option.id === character;
              return (
                <Pressable
                  key={option.id}
                  accessibilityRole="radio"
                  accessibilityState={{ checked: isPicked }}
                  accessibilityLabel={characterLabel(option.id)}
                  onPress={() => setCharacter(option.id)}
                  style={[styles.character, { borderColor: isPicked ? colors.accent : colors.border, backgroundColor: colors.surface }]}
                >
                  <Avatar mood="idle" size={132} name={characterLabel(option.id)} />
                  <Text variant="subheadMedium">{characterLabel(option.id)}</Text>
                </Pressable>
              );
            })}
          </View>
          <View style={styles.form}>
            <Text variant="subheadMedium">{t`Name`}</Text>
            <TextField
              accessibilityLabel={t`Your Sylo's name`}
              value={name}
              onChangeText={(text) => {
                setName(text);
                setProblem(undefined);
              }}
              maxLength={MAX_NAME_LENGTH * 2}
              autoCorrect={false}
              onSubmitEditing={finish}
            />
            {problem === undefined ? null : (
              <Text variant="footnote" color="danger">
                {problem}
              </Text>
            )}
            <Button label={words.done} onPress={finish} />
            {onCancel === undefined ? null : <Button label={t`Cancel`} kind="plain" onPress={onCancel} />}
          </View>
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
  characters: { flexDirection: "row", justifyContent: "center", gap: SPACE.md },
  character: { alignItems: "center", gap: SPACE.sm, padding: SPACE.lg, borderRadius: RADIUS.bubble, borderWidth: 2 },
  form: { gap: SPACE.md },
});
