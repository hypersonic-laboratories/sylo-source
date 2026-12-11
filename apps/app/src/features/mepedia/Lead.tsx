/**
 * Lead: the page's opening paragraph, as an encyclopedia writes it. The page's own name in bold on
 * its first mention, other pages' names as links on theirs, a phrase or two linked to Things, and a
 * numbered citation after each sentence, [1] [2], each opening its source directly.
 *
 *   **Maya** is your daughter.[1] She turns 12 on November 3[…] and has cello lessons on Thursdays.[2][3]
 *
 * One Text (so it wraps and selects as prose), its links nested Text with onPress (VoiceOver reads
 * them as links). Citations are a step smaller in the link colour; the paragraph is body.long.
 */

import { t } from "@lingui/core/macro";
import { Fragment } from "react";
import { StyleSheet } from "react-native";
import { typeScale, useTheme } from "@/design";
import { useLanguageUpdates } from "@/i18n/Provider";
import { Text } from "@/ui";
import { leadRuns } from "./article";
import { CiteText } from "./CiteText";
import type { PageEntry } from "./pages/source";

export type LeadProps = {
  page: PageEntry;
  pages: readonly PageEntry[];
  /** A line's citation number, or undefined when it has none (a hidden sensitive line). */
  numberOf: (line: string) => number | undefined;
  onPage: (id: string) => void;
  onThing: (id: string) => void;
  /** Open the source behind citation `n`. */
  onCite: (n: number) => void;
};

export function Lead({ page, pages, numberOf, onPage, onThing, onCite }: LeadProps) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const runs = leadRuns(page, pages);
  // the paragraph never ends on one word alone ("Lume.[2]" under four lines; push-out only helps
  // at two): the last space of the last sentence, in whichever run it falls ("Casa Lume", "dinner
  // at "), doesn't break
  const last = runs.length - 1;
  const glue = runs[last]?.reduce((at, run, j) => (run.text.includes(" ") ? j : at), -1) ?? -1;
  const text = (i: number, j: number, t: string) => (i === last && j === glue ? t.replace(/ (?=\S*$)/, "\u00A0") : t);
  return (
    <Text variant="body.long" selectable lineBreakStrategyIOS="push-out">
      {(page.lead ?? []).map((sentence, i) => {
        const cites = [...new Set((sentence.cites ?? []).map(numberOf).filter((n): n is number => !!n))];
        return (
          <Fragment key={i}>
            {i > 0 ? " " : ""}
            {runs[i].map((run, j) =>
              run.page || run.thing ? (
                <Text
                  key={j}
                  variant="body.long"
                  accessibilityRole="link"
                  onPress={() => (run.page ? onPage(run.page) : onThing(run.thing!))}
                  style={{ color: colors.text.link }}
                >
                  {text(i, j, run.text)}
                </Text>
              ) : run.bold ? (
                <Text key={j} variant="body.long" style={styles.bold}>
                  {text(i, j, run.text)}
                </Text>
              ) : (
                <Fragment key={j}>{text(i, j, run.text)}</Fragment>
              ),
            )}
            {cites.map((n) => (
              <CiteText
                key={`c${n}`}
                variant="footnote"
                accessibilityRole="link"
                accessibilityLabel={t`Source ${n}`}
                onPress={() => onCite(n)}
                style={[styles.cite, { color: colors.text.link }]}
              >
                {`[${n}]`}
              </CiteText>
            ))}
          </Fragment>
        );
      })}
    </Text>
  );
}

const styles = StyleSheet.create({
  bold: { fontWeight: "600" },
  // a step smaller than the prose, tabular so [1][2] line up; RN can't raise a nested run, so it sits on the line
  cite: { fontSize: typeScale.caption.fontSize, fontVariant: ["tabular-nums"] },
});
