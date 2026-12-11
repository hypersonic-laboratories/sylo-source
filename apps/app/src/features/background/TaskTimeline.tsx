/**
 * The Activity's rail: every row is a quiet monochrome mark on one thread and its words. A conversation moment (what Sylo handed the task, what was said
 * to it, what it wrote back) is a caption and a soft quote; a step is its mark, its words and its time under them; a long task's run of steps is one
 * row ("14 steps · …", quiet with a count of any step that did not work, red only for the run a failed task ended in) that opens in place to those
 * same steps (./timeline.ts says where it folds).
 *
 *   ✓ Sylo handed this off · 9:41 AM
 *   ┊ ╭──────────────────────────╮
 *   ┊ │ Compare the two bars…    │
 *   ┊ ╰──────────────────────────╯
 *   ◯ 14 steps · Opened the Raven Bar page            9:42 AM   ›
 *   ◌ Sent to the chat · 9:52 AM
 *
 * Every word of a task is drawn as plain text: nothing in it is a link, a style or an instruction.
 */
import { t } from "@lingui/core/macro";
import { SymbolView, type SymbolViewProps } from "expo-symbols";
import { useState } from "react";
import { StyleSheet, View } from "react-native";

import { radius, typeScale, useTheme } from "@/design";
import { stamp } from "@/features/things/time";
import { StepMark } from "@/fx";
import { plainLine } from "@/fx/markdown";
import { useLanguageUpdates } from "@/i18n/updates";
import { PressableScale, QuietMark, Text, TIMELINE_MARK, TimelineRow } from "@/ui";

import { rowWords } from "./activity";
import { goingOn } from "./milestones";
import { groupWords, type TaskStep } from "./task";
import { liveStepOf, type Node, runWords } from "./timeline";

// why: iOS draws SF Symbols and the rest Material names; a Material name on iOS draws nothing, which left these rings empty
const sym = (ios: string, other: string): SymbolViewProps["name"] => ({ ios, android: other, web: other }) as SymbolViewProps["name"];
const NEXT = sym("chevron.right", "chevron_right");
const DOWN = sym("chevron.down", "expand_more");
const GLYPH = {
  you: sym("person", "person"),
  sylo: sym("bubble.left.and.bubble.right", "forum"),
  said: sym("paperplane", "send"),
  helper: sym("sparkles", "auto_awesome"),
};

type MomentNode = Extract<Node, { kind: "moment" }>;

/** A short moment's words show whole; past this many characters they fold to two lines with "Read all". */
const LONG = 120;

function Chevron({ open }: { open: boolean }) {
  const { colors } = useTheme();
  return <SymbolView name={open ? DOWN : NEXT} size={16} weight="semibold" tintColor={colors.text.tertiary} />;
}

/** The mark of a row that is words, not a step: a quiet ring with its glyph. */
function Ring({ glyph }: { glyph: SymbolViewProps["name"] }) {
  const { colors } = useTheme();
  return (
    <View style={[styles.ring, { borderColor: colors.border.strong }]} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <SymbolView name={glyph} size={10} weight="semibold" tintColor={colors.text.tertiary} />
    </View>
  );
}

/** One step: its mark on the rail, its words, what it kept of it and its time under them. */
function Step({ step, last, live }: { step: TaskStep; last: boolean; live: boolean }) {
  useLanguageUpdates();
  const bad = step.state === "failed";
  const trouble = bad ? t`Didn’t work` : step.state === "declined" ? t`Stopped` : undefined;
  const going = live && step.state === "running";
  const words = going ? goingOn(rowWords(step)) : rowWords(step);
  return (
    <TimelineRow
      mark={<StepMark state={step.state === "running" && !live ? "done" : step.state} size={TIMELINE_MARK} />}
      lineHeight={typeScale.subheadline.lineHeight}
      last={last}
      gap={16}
    >
      <View
        style={styles.grow}
        accessible
        accessibilityRole="text"
        accessibilityLabel={`${trouble ?? (going ? t`Working` : t`Done`)}. ${words}. ${step.detail === undefined ? "" : `${step.detail}. `}${stamp(step.at)}`}
        testID="task-step"
      >
        <Text variant="subheadline" wholeWords color={bad ? "danger" : "primary"}>
          {words}
        </Text>
        {step.detail === undefined ? null : (
          <Text variant="footnote" wholeWords color="tertiary" testID="task-step-detail">
            {step.detail}
          </Text>
        )}
        <Text variant="footnote" color="tertiary" style={styles.tabular}>
          {trouble === undefined ? stamp(step.at) : `${trouble} · ${stamp(step.at)}`}
        </Text>
      </View>
    </TimelineRow>
  );
}

/** Words that went in to the task or that it wrote, as one row of the rail: a caption and one soft surface that only grows when opened, never a bubble inside it. */
function Moment({ node, last, caption }: { node: MomentNode; last: boolean; caption: string }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const [all, setAll] = useState(false);
  const { entry } = node;
  const long = entry.text.length > LONG;
  const glyph = entry.kind === "said" ? GLYPH.said : entry.kind === "in" && entry.from === "you" ? GLYPH.you : GLYPH.sylo;
  const when = `${caption} · ${stamp(entry.at)}`;
  // the handoff has always happened by the time it is shown, so it is ticked like the steps done after it, never a pending ring
  const mark = entry.kind === "brief" ? <StepMark state="done" size={TIMELINE_MARK} /> : <Ring glyph={glyph} />;
  return (
    <TimelineRow mark={mark} lineHeight={typeScale.footnote.lineHeight} last={last} gap={16}>
      <View accessible accessibilityRole="text" accessibilityLabel={`${when}. ${entry.text}`} testID="task-moment">
        <Text variant="footnote" color="tertiary" style={styles.tabular}>
          {when}
        </Text>
        <View style={[styles.quote, { backgroundColor: colors.bg.sunken }]}>
          <Text variant="subheadline" wholeWords numberOfLines={all || !long ? undefined : 2}>
            {all || !long ? entry.text : plainLine(entry.text)}
          </Text>
          {long && !all ? (
            <PressableScale onPress={() => setAll(true)} accessibilityRole="button" pressScale="press" containerStyle={styles.readAll} testID="task-read-all">
              <Text variant="footnote" color="link">
                {t`Read all`}
              </Text>
            </PressableScale>
          ) : null}
        </View>
      </View>
    </TimelineRow>
  );
}

/** A task this one started for itself: a row with its title and how it stands; a press opens that task's own thread. */
function Helper({ group, last, onOpen }: { group: Extract<Node, { kind: "helper" }>["group"]; last: boolean; onOpen: ((id: string) => void) | undefined }) {
  useLanguageUpdates();
  const title = group.title;
  const words = groupWords(group).replace(" · ", ", ");
  const row = (
    <View style={styles.rowTop}>
      <View style={styles.grow}>
        <Text variant="subheadline" wholeWords>
          {`${group.emoji} ${group.title}`}
        </Text>
        <Text variant="footnote" color="tertiary">
          {groupWords(group)}
        </Text>
      </View>
      {onOpen ? <Chevron open={false} /> : null}
    </View>
  );
  return (
    <TimelineRow mark={<Ring glyph={GLYPH.helper} />} lineHeight={typeScale.subheadline.lineHeight} last={last} gap={16}>
      {onOpen ? (
        <PressableScale
          onPress={() => onOpen(group.id)}
          accessibilityRole="button"
          accessibilityLabel={t`${title}. ${words}. Opens its steps`}
          pressScale="press"
          containerStyle={styles.hit}
          testID="task-group"
        >
          {row}
        </PressableScale>
      ) : (
        <View testID="task-group">{row}</View>
      )}
    </TimelineRow>
  );
}

/**
 * A run of steps folded into one row that opens in place, on the same rail: closed, its mark is the run's state (the turning ring while its step is live,
 * red only for the run a failed task ended in; a step that did not work along the way is only counted); open, the row stays as a quiet label and its
 * steps are rows of the rail like the moments, each with its own mark, a failed one red.
 */
function Run({ steps, aborted, last, live }: { steps: readonly TaskStep[]; aborted: boolean; last: boolean; live: string | undefined }) {
  useLanguageUpdates();
  const [open, setOpen] = useState(false);
  const { text, trouble, state, failed } = runWords(steps, live, aborted);
  const first = steps[0];
  return (
    <>
      <TimelineRow
        mark={open ? <QuietMark dotted /> : <StepMark state={state} size={TIMELINE_MARK} />}
        lineHeight={typeScale.subheadline.lineHeight}
        last={last && !open}
        gap={open ? 12 : 16}
      >
        <View testID="task-run">
          <PressableScale
            onPress={() => setOpen((v) => !v)}
            accessibilityRole="button"
            accessibilityState={{ expanded: open }}
            accessibilityLabel={`${text}${trouble === undefined ? "" : `. ${trouble}`}`}
            accessibilityHint={open ? t`Hides the steps` : t`Shows the steps`}
            pressScale="press"
            containerStyle={styles.hit}
          >
            <View style={styles.rowTop}>
              <View style={styles.grow}>
                <Text
                  variant="subheadline"
                  wholeWords
                  color={open ? "tertiary" : failed ? "danger" : "primary"}
                  numberOfLines={open ? undefined : 2}
                  testID="task-run-words"
                >
                  {text}
                </Text>
                {trouble === undefined ? null : (
                  <Text variant="footnote" color={failed ? "danger" : "tertiary"} testID="task-run-trouble">
                    {trouble}
                  </Text>
                )}
              </View>
              {first === undefined || open ? null : (
                <Text variant="footnote" color="tertiary" style={styles.tabular}>
                  {stamp(first.at)}
                </Text>
              )}
              <Chevron open={open} />
            </View>
          </PressableScale>
        </View>
      </TimelineRow>
      {open ? steps.map((s, i) => <Step key={s.id} step={s} last={last && i === steps.length - 1} live={s.id === live} />) : null}
    </>
  );
}

/** The rail. `caption`: how a moment is introduced ("Sylo handed this off"), from whose words it is. */
export function TaskTimeline({
  nodes,
  running,
  caption,
  onOpen,
  earlier,
}: {
  nodes: readonly Node[];
  /** The task is at work: only then does a step turn its ring. */
  running: boolean;
  caption: (node: MomentNode) => string;
  onOpen?: ((id: string) => void) | undefined;
  /** The link to the older steps the server keeps, under the handoff, where they would begin. */
  earlier?: React.ReactNode;
}) {
  const live = running ? liveStepOf(nodes) : undefined;
  const brief = nodes[0]?.kind === "moment" && nodes[0].entry.kind === "brief" ? 1 : 0;
  const draw = (n: Node, i: number) => {
    const last = i === nodes.length - 1;
    switch (n.kind) {
      case "moment":
        return <Moment key={n.id} node={n} last={last} caption={caption(n)} />;
      case "helper":
        return <Helper key={n.id} group={n.group} last={last} onOpen={onOpen} />;
      case "step":
        return <Step key={n.id} step={n.step} last={last} live={n.step.id === live} />;
      case "run":
        return <Run key={n.id} steps={n.steps} aborted={n.aborted === true} last={last} live={live} />;
    }
  };
  return (
    <View accessibilityRole="list" testID="task-milestones" style={styles.rail}>
      {nodes.slice(0, brief).map((n, i) => draw(n, i))}
      {earlier}
      {nodes.slice(brief).map((n, i) => draw(n, i + brief))}
    </View>
  );
}

const styles = StyleSheet.create({
  rail: { paddingStart: 2 },
  grow: { flex: 1, minWidth: 0, gap: 2 },
  tabular: { fontVariant: ["tabular-nums"] },
  hit: { alignSelf: "stretch", minHeight: 36, justifyContent: "center" },
  rowTop: { flexDirection: "row", alignItems: "center", gap: 10 },
  ring: { width: TIMELINE_MARK, height: TIMELINE_MARK, borderRadius: TIMELINE_MARK / 2, borderWidth: 1.5, alignItems: "center", justifyContent: "center" },
  quote: { marginTop: 6, borderRadius: radius.row, borderCurve: "continuous", paddingHorizontal: 12, paddingVertical: 10 },
  readAll: { alignSelf: "flex-start", minHeight: 32, justifyContent: "center" },
});
