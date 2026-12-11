import { StyleSheet, View } from "react-native";
import { TYPE } from "../theme/tokens.ts";
import { Text } from "./text.tsx";

export interface FormLineProps {
  /** What went wrong, read out at once. */
  readonly problem: string | undefined;
  /** What just happened ("New code sent."), read out politely; a problem takes its place. */
  readonly notice?: string | undefined;
}

/** The line under a form. Its two lines are always laid out, so a line coming or going never moves the form around it. */
export function FormLine({ problem, notice }: FormLineProps) {
  // Empty, it's no stop for VoiceOver (iOS only: there the line is spoken by say(); Android and the web keep the live region).
  return (
    <View style={styles.slot} accessibilityElementsHidden={problem === undefined && notice === undefined}>
      {problem === undefined ? (
        <Text variant="footnote" color="muted" style={styles.centered} accessibilityLiveRegion="polite">
          {notice ?? ""}
        </Text>
      ) : (
        <Text variant="footnote" color="danger" style={styles.centered} accessibilityRole="alert" accessibilityLiveRegion="assertive">
          {problem}
        </Text>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  slot: { minHeight: TYPE.footnote.lineHeight * 2 },
  centered: { textAlign: "center" },
});
