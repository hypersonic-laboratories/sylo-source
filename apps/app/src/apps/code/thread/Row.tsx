/**
 * One row of a session, drawn with the main chat's leaf components and nothing of its pipeline: the person's bubble (./OwnBubble, the chat's face and words with
 * the attachment tiles over them; the web and the words your Sylo sent keep the chat's `UserBubble`), a reply's words (`fx/StreamingText` with `fx/markdown`, in the chat's bubble numbers), the time over a stretch (`RowStamp`), and quiet lines for steps,
 * notices and what other sessions sent (./PeerRun). The row reads what it is handed; it asks nothing of any store, so a row draws again only when its own item is another object.
 */
import { plural, t } from "@lingui/core/macro";
import type { AttachmentRef } from "@sylo/protocol/client/attachments";
import { memo, type ReactNode, useState } from "react";
import { ActivityIndicator, Platform, Pressable, ScrollView, type StyleProp, StyleSheet, View, type ViewStyle } from "react-native";
import { useTheme } from "@/design";
import { AttachmentsBlock } from "@/features/chat/attachments/AttachmentsBlock";
import { bubbleCap, bubbleFace, bubbleFill, bubbleRound } from "@/features/chat/bubble-style";
import { Holdable, replyHolds, UserBubble } from "@/features/chat/Messages";
import { RowStamp, STAMP_ABOVE } from "@/features/chat/RowStamp";
import { plainText } from "@/features/chat/reply";
import { FrozenWords } from "@/features/chat/SelectableWords";
import { useThread, useThreadScope } from "@/features/chat/thread-scope";
import { StreamingText } from "@/fx";
import { mayHoldTable } from "@/fx/markdown";
import { useLanguageUpdates } from "@/i18n/updates";
import { Text } from "@/ui";
import type { Row as RowData, Step } from "../data/rows";
import { HoldBubble } from "./Hold";
import type { ListItem } from "./items";
import { moreClear } from "./moreGutter";
import { OwnBubble } from "./OwnBubble";
import { PeerRun } from "./PeerRun";
import { stepLine, summarize } from "./stepGroup";
import { THREAD_GUTTER } from "./threadMax";

/**
 * A reply's words in the chat's bubble: the face, the cap and the fill are the chat's own numbers. The cap is the holder's alone: a second one on the face
 * (a percentage of the holder, itself capped) made the bubble 88% of 88% and left the ⋯ floating off its corner. On the web the words are selectable, also while the reply
 * arrives (a working session's last one does, all the while). Off the web a selectable Android text is dear and there are many: a hold opens the chat's menu (./Hold).
 */
function ReplyBubble({ row, tail, reaction }: { row: Extract<RowData, { kind: "assistant" }>; tail: boolean; reaction: string | undefined }) {
  const { colors } = useTheme();
  const scope = useThreadScope();
  const veil = bubbleFill(colors, "them");
  const [updatedAt] = useState(() => Date.now());
  const cap = replyCap(row.text);
  const face = [bubbleFace.them, { backgroundColor: veil }, moreClear, tail ? null : bubbleRound.them];
  const words = (selectable: boolean) => (
    <StreamingText
      text={row.text}
      streaming={row.streaming === true}
      updatedAt={row.streaming ? Date.now() : updatedAt}
      veil={veil}
      variant="body"
      selectable={selectable}
      selectWhileStreaming={selectable}
    />
  );
  const chip =
    reaction === undefined ? null : (
      <Pressable
        onPress={() => scope.store.getState().react(row.id, null)}
        accessibilityRole="button"
        accessibilityLabel={t`Your reaction`}
        style={[styles.chip, { backgroundColor: colors.bg.surfaceRaised, borderColor: colors.border.subtle }]}
        testID="reply-reaction"
      >
        <Text variant="footnote">{reaction}</Text>
      </Pressable>
    );
  if (Platform.OS === "web") return <WebReply row={row} face={face} cap={cap} words={words} reaction={reaction} chip={chip} />;
  return (
    <View style={styles.reply}>
      <HoldBubble
        id={row.id}
        who="sylo"
        text={row.text}
        reaction={reaction}
        style={cap}
        render={({ selecting, at }) => (
          <View style={[bubbleFace.them, { backgroundColor: veil }, moreClear, tail ? null : bubbleRound.them]}>
            {selecting ? <FrozenWords text={plainText(row.text)} at={at} /> : words(false)}
          </View>
        )}
      />
      {chip}
    </View>
  );
}

/**
 * A program's reply on the web: the chat's own holder (a ⋯ on hover or keyboard focus, a right click) over its selectable words, so Reply, Copy, Select and
 * Share are one move away as on the chat's bubbles. Your reaction to it is kept on this device (the program has no one to read it). Reply stays on while the session works, as on the phone: its newest words count as streaming until the run ends.
 */
function WebReply({
  row,
  face,
  cap,
  words,
  reaction,
  chip,
}: {
  row: Extract<RowData, { kind: "assistant" }>;
  face: StyleProp<ViewStyle>;
  cap: ViewStyle;
  words: (selectable: boolean) => ReactNode;
  reaction: string | undefined;
  chip: ReactNode;
}) {
  const scope = useThreadScope();
  const selecting = useThread((s) => s.selecting === row.id);
  return (
    <View style={styles.reply}>
      <Holdable
        message={{ id: row.id, who: "sylo", text: row.text, reactable: true, reaction }}
        name={scope.agent ?? "Claude Code"}
        label={plainText(row.text)}
        bubble={<View style={face}>{words(true)}</View>}
        selecting={selecting}
        style={cap}
      />
      {chip}
    </View>
  );
}

/**
 * The box a reply's bubble sits in: its words' width up to the cap, or, for a reply that may hold a table, the cap's whole width, as the chat's own bubble does
 * (fx/markdown.ts `mayHoldTable`). A table's cells grow from a zero basis, so in a box sized to its words it had no width to share: on a reply that arrived
 * while the thread was open, layout made the bubble thousands of points tall and empty.
 */
export function replyCap(text: string): ViewStyle {
  const wide = mayHoldTable(text);
  // the web's holder is the chat's own (it leaves the hover time its room, and the ⋯ is on the bubble's corner only when the bubble fills the holder)
  if (Platform.OS === "web") return (wide ? replyHolds.wide : replyHolds.words) as ViewStyle;
  return wide ? WIDE_CAP : bubbleCap.them;
}
const WIDE_CAP: ViewStyle = { ...bubbleCap.them, alignSelf: "stretch" };

/** A small chevron, turned down while open: a glyph of the row's own type, so a row asks for no icon font. */
function Chevron({ open }: { open: boolean }) {
  return (
    <Text variant="footnote" color="tertiary" accessible={false} style={open ? styles.chevronOpen : styles.chevron}>
      ›
    </Text>
  );
}

/** One call in the card: a quiet verb, what it was on, a change's lines, and its output under it once opened. */
const StepCardRow = memo(function StepCardRow({ step, first, pictures }: { step: Step; first: boolean; pictures: readonly AttachmentRef[] }) {
  const { colors } = useTheme();
  const [open, setOpen] = useState(false);
  const { verb, detail } = stepLine(step);
  const out = step.out;
  const opens = (out !== undefined && out !== "") || pictures.length > 0;
  const said = detail === "" ? verb : `${verb} ${detail}`;
  const line = (
    <View style={styles.stepLine}>
      <Text variant="footnote" color={step.error ? "danger" : "tertiary"} numberOfLines={1} style={styles.verb}>
        {verb}
      </Text>
      {detail !== "" ? (
        <Text variant="footnote" color={step.error ? "danger" : "secondary"} numberOfLines={1} style={styles.detail}>
          {detail}
        </Text>
      ) : (
        <View style={styles.detail} />
      )}
      {step.diff ? (
        <Text variant="footnote" style={styles.counts}>
          {step.diff.added > 0 ? <Text variant="footnote" style={{ color: colors.status.successText }}>{`+${step.diff.added}`}</Text> : null}
          {step.diff.added > 0 && step.diff.removed > 0 ? " " : null}
          {step.diff.removed > 0 ? <Text variant="footnote" style={{ color: colors.status.dangerText }}>{`−${step.diff.removed}`}</Text> : null}
        </Text>
      ) : null}
      {step.running ? <ActivityIndicator size="small" color={colors.text.tertiary} style={styles.spin} /> : opens ? <Chevron open={open} /> : null}
    </View>
  );
  return (
    <View style={first ? null : [styles.stepSep, { borderTopColor: colors.border.subtle }]}>
      {opens ? (
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded: open }}
          accessibilityLabel={said}
          accessibilityHint={open ? t`Hides what it gave back` : t`Shows what it gave back`}
          onPress={() => setOpen((v) => !v)}
          style={styles.stepPress}
        >
          {line}
        </Pressable>
      ) : (
        <View style={styles.stepPress} accessible accessibilityLabel={said}>
          {line}
        </View>
      )}
      {open && out !== undefined && out !== "" ? (
        <ScrollView style={[styles.out, { backgroundColor: colors.bg.sunken }]} nestedScrollEnabled>
          <Text variant="mono.small" color="secondary" selectable={Platform.OS === "web"}>
            {out}
          </Text>
        </ScrollView>
      ) : null}
      {open && pictures.length > 0 ? (
        <View style={styles.shown}>
          <AttachmentsBlock refs={[...pictures]} side="them" thumbs />
        </View>
      ) : null}
    </View>
  );
});

/** A run of tool calls: a summary line by kind, open to a card of the calls (./stepGroup.ts says the words). */
function StepsRow({ steps, pictures }: { steps: readonly Step[]; pictures: readonly AttachmentRef[] }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const [open, setOpen] = useState(false);
  const summary = summarize(steps);
  const failed = summary.failed > 0 ? plural(summary.failed, { one: "# failed", other: "# failed" }) : "";
  const said = failed === "" ? summary.words : `${summary.words}, ${failed}`;
  return (
    <View style={styles.steps}>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        accessibilityLabel={said}
        onPress={() => setOpen((v) => !v)}
        hitSlop={8}
        style={styles.summary}
      >
        <Text variant="footnote" color="tertiary" numberOfLines={1} style={styles.summaryWords}>
          {summary.words}
          {failed !== "" ? (
            <Text variant="footnote" color="danger">
              {`, ${failed}`}
            </Text>
          ) : null}
        </Text>
        {summary.running ? <ActivityIndicator size="small" color={colors.text.tertiary} style={styles.spin} /> : null}
        <Chevron open={open} />
      </Pressable>
      {open ? (
        <View style={[styles.card, { borderColor: colors.border.subtle }]}>
          {steps.map((s, i) => {
            // `pictures` runs in step order (./items.ts), so each step takes the next of its own count
            const from = steps.slice(0, i).reduce((n, x) => n + (x.atts?.length ?? 0), 0);
            return <StepCardRow key={s.id} step={s} first={i === 0} pictures={pictures.slice(from, from + (s.atts?.length ?? 0))} />;
          })}
        </View>
      ) : null}
    </View>
  );
}

function Rule({ text }: { text: string }) {
  const { colors } = useTheme();
  return (
    <View style={styles.rule} accessibilityRole="text">
      <View style={[styles.line, { backgroundColor: colors.border.subtle }]} />
      <Text variant="footnote" color="tertiary">
        {text}
      </Text>
      <View style={[styles.line, { backgroundColor: colors.border.subtle }]} />
    </View>
  );
}

export const ThreadRow = memo(function ThreadRow({ l }: { l: ListItem }) {
  const { row } = l;
  // a message another session sent is drawn by the first of its run (./items.ts `peers`): the rest of the run draws nothing, and takes no room
  const run = row.kind === "peer" ? (l.peers ?? [row]) : undefined;
  if (run?.length === 0) return null;
  return (
    <View style={[styles.gutter, { marginTop: l.stamp && !l.first ? Math.max(l.top, STAMP_ABOVE) : l.top }]}>
      {l.stamp ? <RowStamp label={l.stamp} /> : null}
      {row.kind === "user" && l.item ? (
        Platform.OS === "web" || l.item.bySylo ? (
          <UserBubble item={l.item} thumbs />
        ) : (
          <OwnBubble item={l.item} tail={l.tail} />
        )
      ) : null}
      {row.kind === "assistant" ? <ReplyBubble row={row} tail={l.tail} reaction={l.reaction} /> : null}
      {run ? <PeerRun run={run} /> : null}
      {row.kind === "steps" ? <StepsRow steps={row.steps} pictures={l.atts.map((a) => a.ref)} /> : null}
      {row.kind === "notice" ? (
        row.rule ? (
          <Rule text={row.text} />
        ) : (
          <View style={styles.note}>
            <Text variant="footnote" color={row.tone === "danger" ? "danger" : "tertiary"} align="center">
              {row.text}
            </Text>
          </View>
        )
      ) : null}
    </View>
  );
});

const styles = StyleSheet.create({
  gutter: { paddingHorizontal: THREAD_GUTTER },
  reply: { alignItems: "flex-start" },
  chip: { marginTop: 2, marginStart: 8, paddingHorizontal: 8, paddingVertical: 2, borderRadius: 12, borderWidth: StyleSheet.hairlineWidth },
  steps: { paddingVertical: 2, gap: 6 },
  summary: { flexDirection: "row", alignItems: "center", gap: 6, alignSelf: "flex-start", maxWidth: "100%" },
  summaryWords: { flexShrink: 1 },
  chevron: { lineHeight: 16 },
  chevronOpen: { lineHeight: 16, transform: [{ rotate: "90deg" }] },
  spin: { transform: [{ scale: 0.6 }], width: 14, height: 14 },
  card: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 12, overflow: "hidden" },
  stepSep: { borderTopWidth: StyleSheet.hairlineWidth },
  stepPress: { paddingHorizontal: 12, paddingVertical: 9 },
  stepLine: { flexDirection: "row", alignItems: "center", gap: 8 },
  verb: { flexShrink: 0 },
  detail: { flex: 1, minWidth: 0 },
  counts: { flexShrink: 0 },
  out: { maxHeight: 240, marginHorizontal: 12, marginBottom: 10, borderRadius: 8, padding: 10 },
  shown: { paddingTop: 4 },
  rule: { flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 6 },
  note: { paddingVertical: 2 },
  line: { flex: 1, height: StyleSheet.hairlineWidth },
});
