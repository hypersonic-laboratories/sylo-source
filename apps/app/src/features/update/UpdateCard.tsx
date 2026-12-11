/**
 * The update card's face (UpdateFrame.tsx puts it under the status bar): the glass card with the line the phase says, its one or two actions and
 * the hairline of progress. A plain view of what it is told, so a web render can draw every phase (update-card.render.test.ts): it reads no
 * store and no safe area, and its buttons are the shared ones, which hug their label and wrap at large text, never cutting it (ui/Button.tsx).
 */

import { t } from "@lingui/core/macro";
import { SymbolView } from "expo-symbols";
import { StyleSheet, View } from "react-native";
import { useLanguageUpdates } from "@/i18n/updates";
import type { UpdatePhase } from "../../core/self-update/updater-core.ts";
import { updateWords } from "../../core/self-update/words.ts";
import { useTheme } from "../../design/theme";
import { radius } from "../../design/tokens";
import { Button, DeclineButton } from "../../ui/Button";
import { Glass } from "../../ui/Glass";
import { Text } from "../../ui/Text";

export type UpdateCardViewProps = {
  phase: UpdatePhase;
  /** The build's own name ("Sylo Dev"). */
  app: string;
  progress: number;
  error?: string;
  waiting?: boolean;
  /** The newer build's number, said under the line while it is on offer. */
  build?: number;
  onLater: () => void;
  onAction: () => void;
};

export function UpdateCardView({ phase, app, progress, error, waiting, build, onLater, onAction }: UpdateCardViewProps) {
  useLanguageUpdates();
  const { colors, elevation } = useTheme();
  const { text, action } = updateWords(phase, app, progress, error, waiting);
  const icon = phase === "permission" ? "settings" : phase === "error" ? "error_outline" : "system_update";
  const detail = phase === "available" && build !== undefined ? t`${app} build ${build}` : undefined;
  return (
    <View style={[styles.card, { boxShadow: elevation.lift }]}>
      <Glass style={styles.glass}>
        <View style={styles.content}>
          <View style={styles.line}>
            <SymbolView
              name={{ ios: "arrow.down.circle", android: icon, web: icon }}
              size={22}
              tintColor={phase === "error" ? colors.status.dangerSolid : colors.accent.solid}
            />
            <View style={styles.words}>
              <Text variant="subheadline.strong" color={phase === "error" ? "danger" : "primary"}>
                {text}
              </Text>
              {detail === undefined ? null : (
                <Text variant="footnote" color="secondary">
                  {detail}
                </Text>
              )}
            </View>
          </View>
          {action ? (
            // a row that wraps: when the two answers no longer fit side by side (large text, a long label) the act drops under the decline, whole
            <View style={styles.actions}>
              {phase === "available" ? <DeclineButton label={t`Later`} onPress={onLater} testID="update-later" /> : null}
              <Button label={action} size="card" block={false} onPress={onAction} testID="update-action" />
            </View>
          ) : null}
          {phase === "downloading" ? (
            <View style={[styles.track, { backgroundColor: colors.separator }]}>
              <View style={[styles.bar, { width: `${Math.round(progress * 100)}%`, backgroundColor: colors.accent.solid }]} />
            </View>
          ) : null}
        </View>
      </Glass>
    </View>
  );
}

const styles = StyleSheet.create({
  card: { width: "100%", maxWidth: 480, borderRadius: radius.card, borderCurve: "continuous" },
  glass: { borderRadius: radius.card, borderCurve: "continuous", overflow: "hidden" },
  content: { paddingTop: 14, paddingBottom: 12, paddingHorizontal: 16, gap: 10 },
  line: { flexDirection: "row", alignItems: "center", gap: 12 },
  words: { flex: 1, gap: 1 },
  actions: { flexDirection: "row", flexWrap: "wrap", justifyContent: "flex-end", alignItems: "center", gap: 8 },
  track: { height: 2, borderRadius: 1, overflow: "hidden" },
  bar: { height: 2 },
});
