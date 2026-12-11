/**
 * "Export notes": a file of the notes listed, made on this device, as Markdown to read or as JSON for another program. It sits at the
 * foot of the list, on the page that forgets everything, where it is offered first, and in Settings → Data controls, which names it
 * in its own words (`words`: the notes aren't listed there).
 *
 *   Export notes
 *   A file of the notes listed here, made on this device. It isn’t an export of your whole account.
 *   [ Markdown ]  [ JSON ]
 *   Reading every note first… 100 of 240 so far.
 *
 * - Every older note is read before the file is made, and the panel says how far that has got. A list that can't be brought up to
 *   date makes no file, and says so: a file of part of the notes is never handed over as all of them.
 * - One export at a time: while one is on its way neither format takes a press.
 * - What became of it stays in words until the next one is asked for.
 */
import { StyleSheet, View } from "react-native";

import { lastWordsTogether, Text } from "@/ui";

import { Act } from "./parts";
import type { NotedDoes, NotedState } from "./source";
import { exportView } from "./view";

export function ExportPanel({
  state,
  does,
  name,
  words,
}: {
  state: NotedState;
  does: NotedDoes;
  name: string;
  /** Away from the list (Settings → Data controls): the panel's name there, and what the file is said from there. The export is the same one. */
  words?: { title: string; line: string };
}) {
  const view = exportView(state, name);
  return (
    <View style={styles.panel}>
      <Text variant="headline" accessibilityRole="header" {...H3}>
        {words?.title ?? view.title}
      </Text>
      <Text variant="subheadline" color="secondary" lineBreakStrategyIOS="push-out">
        {lastWordsTogether(words?.line ?? view.line)}
      </Text>
      <View style={styles.acts}>
        {view.formats.map((each) => (
          <Act
            key={each.format}
            label={each.label}
            a11y={each.a11y}
            busy={view.busy}
            disabled={view.cant !== undefined}
            onPress={() => {
              if (view.settled) does.settleExport();
              does.exportAll(each.format);
            }}
          />
        ))}
        {view.cant ? (
          <Text variant="footnote" color="tertiary">
            {view.cant}
          </Text>
        ) : null}
      </View>
      {view.status ? (
        <Text variant="footnote" color="secondary" accessibilityLiveRegion="polite" aria-live="polite" style={styles.tabular}>
          {view.status}
        </Text>
      ) : null}
    </View>
  );
}

/** A third-level heading (react-native-web renders it <h3>; native ignores the level). */
const H3 = { "aria-level": 3 } as object;

const styles = StyleSheet.create({
  panel: { gap: 8 },
  acts: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8, marginTop: 2 },
  tabular: { fontVariant: ["tabular-nums"] },
});
