/**
 * What a fact's sheet says of its past (rule 1016): that a newer fact took its place and when, with the newer words, or the earlier facts this one
 * took the place of. Nothing is drawn for a fact with no past. The words come from ./fact-detail (`history`), never from the sheet's own state.
 */

import { t } from "@lingui/core/macro";
import { StyleSheet, View } from "react-native";
import { useLanguageUpdates } from "@/i18n/Provider";
import { Text } from "@/ui";
import { useSyloWords } from "../use-sylo-words";
import type { FactHistory } from "./fact-detail";

export function FactHistoryLines({ history }: { history: FactHistory }) {
  useLanguageUpdates();
  const syloWords = useSyloWords();
  return (
    <View style={styles.lines}>
      {history.replaced === undefined ? null : (
        <Text variant="callout" color="secondary">
          {history.replaced.by === undefined
            ? history.replaced.label
            : t`${{ label: history.replaced.label }}. Now: ${{ now: syloWords(history.replaced.by) }}`}
        </Text>
      )}
      {history.earlier.map((words) => (
        <Text key={words} variant="callout" color="secondary">
          {t`Earlier: ${{ earlier: syloWords(words) }}`}
        </Text>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({ lines: { gap: 4 } });
