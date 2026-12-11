/**
 * What the cards Sylo makes have in common (an email draft, code, a fix, a document, an invite), on
 * top of the family's shared parts (../parts): when a card is fresh, whether its Undo window is still
 * open, whether its light may move, and the small pieces they're built from.
 *
 *   const fresh = useFresh(at);                         // Appear on mount only when it just arrived
 *   const undoOpen = useUndoOpen(state);                // true until state.undoUntil, then false (a timer)
 *   const moving = useMovingLight(turn, artifact.id);   // the needs-you comet laps only on the newest ask
 *   receipts['sent-undo'] = { mark: 'done', text: 'Sent to Priya', actions: [undoAction(turn.id, id, hint)] };
 *   <TextFold text={body} open={open} onToggle={…} />   // the whole text, folded past six lines
 *
 * - Time-driven UI follows the code rules: no clock read in render (except a useState initializer);
 *   the Undo window closes by a timer scheduled in an effect, and only its callback sets state.
 * - One moving light per viewport: the arbiter picks the turn, and inside a turn only
 *   the newest thing that waits on you (an approval, a request, a draft, a fix, an invite, a text or
 *   a call to make) laps;
 *   anything older holds still at rest strength.
 * - Folding never hides what you agree to: the fold counts real wrapped lines (a hidden copy is
 *   measured, so it works on the web too, where Text has no onTextLayout), and one tap shows it all.
 */

import { plural, t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { SymbolView, type SymbolViewProps } from "expo-symbols";
import { useEffect, useState } from "react";
import { StyleSheet, View } from "react-native";
import { haptic, radius, type TypeToken, useTheme, type ViewStyleProp } from "@/design";
import { useLanguageUpdates } from "@/i18n/Provider";
import type { ArtifactState, ChatArtifact } from "@/mock/cards/types";
import { PressableScale, Text } from "@/ui";
import { useOwnsLight } from "../../light";
import { type AssistantItem, useChat } from "../../store";
import { FRESH_CARD } from "../props";
import type { ReceiptAction } from "../Receipt";

export { nameList } from "../name-list";

// ───────────────────────────────────────── time, light, answers

/** A card younger than FRESH_CARD Appears; a seeded or scrolled-back one is simply there. */
export function useFresh(at: number): boolean {
  const [fresh] = useState(() => Date.now() - at < FRESH_CARD);
  return fresh;
}

/**
 * Whether a settled card's Undo window is still open: true from the settle until `undoUntil`, then
 * false. A card that mounts after its window closed reads false at once. (An approval's decision
 * carries the same `undoUntil`.)
 */
export function useUndoOpen(state?: Pick<ArtifactState, "undoUntil">): boolean {
  const until = state?.undoUntil ?? 0;
  const [closed, setClosed] = useState<number>(() => (until && until <= Date.now() ? until : 0));
  useEffect(() => {
    if (!until || closed === until) return;
    const t = setTimeout(() => setClosed(until), Math.max(0, until - Date.now()));
    return () => clearTimeout(t);
  }, [until, closed]);
  return !!until && closed !== until;
}

/** What Sylo made that waits on your yes or your hand (a forecast, code and documents never wait). */
const WAITS = new Set<ChatArtifact["kind"]>(["email", "diff", "invite", "text", "call"]);

/** The newest thing in a turn that waits on you (beamed asks only: a question's chips carry no light). */
function newestWaiting(turn: AssistantItem): string | undefined {
  let best: { id: string; at: number } | undefined;
  const take = (id: string, at: number) => {
    if (!best || at >= best.at) best = { id, at };
  };
  if (turn.approval && !turn.decision) take(turn.approval.id, turn.approvalAt ?? 0);
  for (const r of turn.requests ?? []) if (!r.answer && r.request.kind !== "choice") take(r.request.id, r.at);
  for (const a of turn.artifacts ?? []) if (!a.state && WAITS.has(a.artifact.kind)) take(a.artifact.id, a.at);
  return best?.id;
}

/** True when this card's needs-you comet may lap (its turn owns the light and it's the newest ask in it). */
export function useMovingLight(turn: AssistantItem, id: string): boolean {
  const owns = useOwnsLight("approval", turn.id);
  return owns && newestWaiting(turn) === id;
}

/** Undo on a receipt: the card comes back, waiting, as it was (`commit`). */
export function undoAction(turnId: string, artifactId: string, hint: string): ReceiptAction {
  return {
    label: t`Undo`,
    hint,
    onPress: () => {
      haptic("commit");
      useChat.getState().settle(turnId, artifactId, null);
    },
  };
}

// ───────────────────────────────────────── words

/** "Priya Desai" → "Priya"; an address stays whole. */
export function firstName(name: string): string {
  return name.includes("@") ? name : (name.trim().split(/\s+/)[0] ?? name);
}

/** "0.4 s", "12 s", "1 min 5 s" (a no-break space before the unit). */
export function seconds(ms: number): string {
  if (ms < 10_000) return t`${{ sec: (ms / 1000).toFixed(1) }} s`;
  const s = Math.round(ms / 1000);
  if (s < 60) return t`${s} s`;
  return s % 60 ? t`${{ min: Math.floor(s / 60) }} min ${{ sec: s % 60 }} s` : t`${{ min: Math.floor(s / 60) }} min`;
}

/** "1 line", "48 lines". */
export const lineCount = (n: number) => plural(n, { one: "# line", other: "# lines" });

// ───────────────────────────────────────── pieces

/** "Show all …" / "Show less": blue words under what folds, a 48 pt target (32 + the press slop). */
export function More({ open, label, onPress, style }: { open: boolean; label: string; onPress: () => void; style?: ViewStyleProp }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  return (
    <PressableScale
      onPress={onPress}
      pressScale="pressSmall"
      accessibilityRole="button"
      accessibilityLabel={open ? t`Show less` : label}
      accessibilityState={{ expanded: open }}
      containerStyle={[styles.moreWrap, style]}
      style={styles.more}
    >
      <Text variant="footnote" style={[styles.strong, { color: colors.accent.text }]}>
        {open ? t`Show less` : label}
      </Text>
    </PressableScale>
  );
}

/**
 * A block of text shown whole, folded past `max` lines (wrapped lines, as you'd count them), with
 * Show all / Show less. Selectable. The open state belongs to the card, so a dev state can open it.
 */
export function TextFold({
  text,
  open,
  onToggle,
  max = 6,
  variant = "subheadline",
}: {
  text: string;
  open: boolean;
  onToggle: () => void;
  max?: number;
  variant?: TypeToken;
}) {
  useLanguageUpdates();
  const [line, setLine] = useState(0);
  const [full, setFull] = useState(0);
  // why measured copies: onTextLayout never fires on the web, and a line's height grows with Dynamic Type
  const total = line ? Math.round(full / line) : 0;
  const long = total > max;
  return (
    <View>
      {/* folded from the first frame (a short text is the same either way), so the row never shrinks after it lands */}
      <Text variant={variant} numberOfLines={open ? undefined : max} selectable>
        {text}
      </Text>
      <View style={styles.measure} pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
        <Text variant={variant} onLayout={(e) => setLine(e.nativeEvent.layout.height)}>
          <Trans>A</Trans>
        </Text>
        <Text variant={variant} onLayout={(e) => setFull(e.nativeEvent.layout.height)}>
          {text}
        </Text>
      </View>
      {long ? <More open={open} label={t`Show all`} onPress={onToggle} style={styles.moreBelow} /> : null}
    </View>
  );
}

/** A small round mark that says the outcome before the words do: done (ink, a check) or failed (danger). */
export function Mark({ tone, size = 18 }: { tone: "done" | "failed"; size?: number }) {
  const { colors } = useTheme();
  const done = tone === "done";
  return (
    <View style={[styles.mark, { width: size, height: size, borderRadius: size / 2, backgroundColor: done ? colors.bg.inverse : colors.status.dangerSolid }]}>
      <SymbolView
        name={done ? { ios: "checkmark", android: "check", web: "check" } : { ios: "exclamationmark", android: "priority_high", web: "priority_high" }}
        size={Math.round(size * 0.5)}
        weight="bold"
        tintColor={colors.text.inverse}
      />
    </View>
  );
}

/** A quiet capsule that names something riding along (an attachment: its name and size). Not pressable. */
export function Chip({
  glyph,
  label,
  detail,
  accessibilityLabel,
}: {
  glyph: SymbolViewProps["name"];
  label: string;
  detail?: string;
  accessibilityLabel?: string;
}) {
  const { colors } = useTheme();
  return (
    <View
      style={[styles.chip, { backgroundColor: colors.bg.sunken }]}
      accessible
      accessibilityLabel={accessibilityLabel ?? [label, detail].filter(Boolean).join(", ")}
    >
      <SymbolView name={glyph} size={12} weight="medium" tintColor={colors.text.secondary} style={styles.chipGlyph} />
      <Text variant="footnote" numberOfLines={1} style={styles.chipLabel}>
        {label}
      </Text>
      {detail ? (
        <Text variant="caption" color="tertiary" style={styles.tabular}>
          {detail}
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  strong: { fontWeight: "600" },
  tabular: { fontVariant: ["tabular-nums"] },
  moreWrap: { alignSelf: "flex-start" },
  more: { minHeight: 32, justifyContent: "center" },
  moreBelow: { marginTop: 4 },
  measure: { position: "absolute", top: 0, left: 0, right: 0, opacity: 0 },
  mark: { alignItems: "center", justifyContent: "center" },
  chip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    minHeight: 32,
    maxWidth: "100%",
    paddingStart: 10,
    paddingEnd: 12,
    borderRadius: radius.full,
    borderCurve: "continuous",
  },
  chipGlyph: { width: 12, height: 12 },
  chipLabel: { flexShrink: 1 },
});
