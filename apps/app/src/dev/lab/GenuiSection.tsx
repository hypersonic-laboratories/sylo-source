/**
 * Lab · generative UI (/lab?section=genui): every component of a `sylo-ui` block in each of its states, as a reply draws it (dev only).
 *
 *   complete    each sample block, closed, read strictly
 *   streaming   the same block at a few points while it is written (the shell and its skeletons, then components as their lines end),
 *               and one that streams on a loop (&autoplay=1 starts it)
 *   failed      parts that don't pass read as their words; a block with no root reads whole as text
 *
 * `&only=<name>` shows one sample alone (table, options, place, flight, fares, stays, checklist, timeline, stats, chart, line, link, buttons, draft,
 * invalid, rootless, stream, picks: stays with pictures, ./PicksSection), for a screenshot at large text or in dark mode. `&rm=1` turns Reduce Motion on.
 */
import { useEffect, useState } from "react";
import { StyleSheet, View } from "react-native";

import { useTheme } from "@/design";
import { SAMPLE_BLOCKS, type SampleName } from "@/features/chat/ui/samples";
import { forgetBlocks } from "@/features/chat/ui/state";
import { UiBlock } from "@/features/chat/ui/UiBlock";
import { Button, Text } from "@/ui";

import { Section } from "./LabKit";
import { PicksSection } from "./PicksSection";

const COMPLETE: SampleName[] = [
  "table",
  "wideTable",
  "linkTable",
  "options",
  "place",
  "flight",
  "fares",
  "stays",
  "checklist",
  "timeline",
  "stats",
  "chart",
  "line",
  "link",
  "buttons",
  "draft",
];

/** A block cut at `share` of its length, as it stands mid-stream (the last line half-written). */
const cut = (block: string, share: number) => block.slice(0, Math.max(1, Math.round(block.length * share)));

const STREAM: string = SAMPLE_BLOCKS.table
  .replace("root = Stack([t, b])", "root = Stack([t, s, b])")
  .replace("\nb = ", '\ns = Stats([Stat("Saved with easyJet", "£12"), Stat("Flight time", "2h 50m")])\nb = ');

export function GenuiSection({ only, autoplay }: { only?: string; autoplay: boolean }) {
  const { colors } = useTheme();
  if (only === "picks") return <PicksSection />;
  if (only) {
    const name = only as SampleName;
    return (
      <View style={styles.column}>
        {only === "stream" ? (
          <Looping block={STREAM} run />
        ) : SAMPLE_BLOCKS[name] ? (
          <UiBlock body={SAMPLE_BLOCKS[name]} open={false} blockKey={`lab:${name}`} />
        ) : null}
      </View>
    );
  }
  return (
    <View style={styles.column}>
      <Section title="Complete" note="Each component as a closed block. Generated UI's own look: flat, a hairline rim, no shadow, no beam.">
        {COMPLETE.map((name) => (
          <Sample key={name} label={name}>
            <UiBlock body={SAMPLE_BLOCKS[name]} open={false} blockKey={`lab:${name}`} />
          </Sample>
        ))}
        <Button label="Forget taps" variant="secondary" onPress={forgetBlocks} />
      </Section>
      <Section title="Streaming" note="The root arrives first: the shell lays out with a skeleton per part, and each part lands as its line ends.">
        {[0.12, 0.45, 0.8].map((share) => (
          <Sample key={share} label={`${Math.round(share * 100)}% written`}>
            <UiBlock body={cut(STREAM, share)} open blockKey={`lab:cut:${share}`} />
          </Sample>
        ))}
        <Sample label="on a loop">
          <Looping block={STREAM} run={autoplay} />
        </Sample>
      </Section>
      <Section title="Failed parts" note="A part that fails its check reads as its words; a block with no root reads whole as text.">
        <Sample label="unknown component, table over its limit">
          <UiBlock body={SAMPLE_BLOCKS.invalid} open={false} blockKey="lab:invalid" />
        </Sample>
        <Sample label="no root">
          <UiBlock body={SAMPLE_BLOCKS.rootless} open={false} blockKey="lab:rootless" />
        </Sample>
      </Section>
      <View style={{ height: 1, backgroundColor: colors.separator, marginTop: 24 }} />
    </View>
  );
}

function Sample({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <View style={styles.sample}>
      <Text variant="caption" color="tertiary">
        {label}
      </Text>
      {children}
    </View>
  );
}

/** A block written a few characters at a time, again and again, as the loop streams it (a pause when it closes). */
function Looping({ block, run }: { block: string; run: boolean }) {
  const [n, setN] = useState(run ? 0 : block.length);
  useEffect(() => {
    if (!run) return;
    const t = setTimeout(() => setN((was) => (was >= block.length + 60 ? 0 : was + 6)), 40);
    return () => clearTimeout(t);
  }, [n, run, block.length]);
  const open = n < block.length;
  return <UiBlock key={n === 0 ? "start" : "run"} body={block.slice(0, Math.min(n, block.length))} open={open} blockKey="lab:loop" />;
}

const styles = StyleSheet.create({
  column: { maxWidth: 640, width: "100%", alignSelf: "center" },
  sample: { gap: 8, marginBottom: 12 },
});
