/**
 * The reference over the composer (./reference.ts), laid out as a reply chip: a small quiet label saying what the message being
 * written is about, the words under it in one line cut off with an ellipsis, and × to leave it out after all. A reply has no icon;
 * the other kinds keep their kind's mark in front.
 *
 *   Replying to Sylo                          ✕
 *   I found 4 flights that skip the overnig…
 *
 *   ◈  Correcting                             ✕
 *      Maya turns 12 on November 3
 *
 * `ComposerReference` is the one the composer shows, from Chat's store. `ReferenceLine` is its body, for what is not a message's reference
 * but wants the same line (the run a message is aimed at: ./Composer.tsx).
 *
 * Accessibility: the line is one thing to a screen reader, its button, saying the whole of it and "remove". The × is a 44 pt target. A new
 * reference is announced (iOS; Android and the web read the line's live region).
 */
import { SymbolView, type SymbolViewProps } from "expo-symbols";
import { type ReactNode, useEffect } from "react";
import { Platform, StyleSheet, View } from "react-native";
import Animated from "react-native-reanimated";

import { announce, cssEase, duration, ms, useReducedMotion, useTheme } from "@/design";
import type { NavGlyphId } from "@/design/glyphs/sylo-nav";
import { useSideChats } from "@/features/sidechats/store";
import { NavGlyph } from "@/nav/sylonav/NavGlyph";
import { PressableScale, Text } from "@/ui";

import { useDraftFact } from "./draft";
import { useMessageThread } from "./message-thread";
import { type ReferenceKind, referenceLead, referenceSpoken, referenceStays } from "./reference";
import { clearReference, MAIN_CHAT } from "./reference-actions";
import { useThread, useThreadDraft, useThreadScope } from "./thread-scope";

const WEB = Platform.OS === "web";

type Mark = { symbol: SymbolViewProps["name"] } | { glyph: NavGlyphId };

/** Each kind's mark: the tab it belongs to wears that tab's own glyph; a reply and a routine have symbols of their own. */
const MARKS: Record<ReferenceKind, Mark> = {
  reply: { symbol: { ios: "arrowshape.turn.up.left", android: "reply", web: "reply" } },
  // Mepedia's mark: a fact is a line on one of its pages
  fact: { glyph: "mepedia" },
  routine: { symbol: { ios: "clock.arrow.circlepath", android: "update", web: "update" } },
  idea: { symbol: { ios: "lightbulb", android: "lightbulb", web: "lightbulb" } },
  post: { glyph: "feed" },
  task: { glyph: "things" },
  document: { glyph: "library" },
  hub: { symbol: { ios: "checkmark.shield", android: "verified_user", web: "verified_user" } },
};

const MARK_SIZE = 18;

/** A kind's icon, in the ink the line's words are in or beside them (`color`, for a symbol; a tab's glyph keeps the nav's own ink). */
export function ReferenceIcon({ kind, color, size = MARK_SIZE }: { kind: ReferenceKind; color: string; size?: number }) {
  const mark = MARKS[kind];
  if ("glyph" in mark) {
    return (
      <View style={{ opacity: 0.75 }}>
        <NavGlyph id={mark.glyph} selected={false} size={size} />
      </View>
    );
  }
  return <SymbolView name={mark.symbol} size={size - 2} weight="semibold" tintColor={color} />;
}

/** The composer's reference: shown while it still holds (./reference.ts `referenceStays`), gone with the send, a switch of chats or its ×. */
export function ComposerReference({ name }: { name: string }) {
  const { colors } = useTheme();
  const thread = useMessageThread();
  const reference = useThread((s) => s.reference);
  // a thread of another kind makes its references for itself alone; Chat's are for the chat on screen
  const shown = useSideChats((s) => s.current) ?? MAIN_CHAT;
  const chat = useThreadScope().chat ?? shown;
  // only whether there are words, so a keystroke that leaves it as it was draws nothing here
  const stays = useDraftFact((words) => referenceStays(reference, chat, words), useThreadDraft());
  useEffect(() => {
    if (reference !== null && !stays) thread.store.getState().setReference(null);
  }, [reference, stays, thread]);
  if (reference === null || !stays) return null;
  const spoken = referenceSpoken(reference, name);
  return (
    <ReferenceLine
      // a new reference lands as one thing, not a changed line
      key={`${reference.kind}:${reference.messageId ?? ""}:${reference.label}`}
      icon={reference.kind === "reply" ? undefined : <ReferenceIcon kind={reference.kind} color={colors.text.secondary} />}
      lead={referenceLead(reference, name)}
      words={reference.label}
      spoken={spoken}
      announced={spoken}
      closeLabel={spoken}
      onRemove={() => clearReference(thread.reference())}
    />
  );
}

export type ReferenceLineProps = {
  /** The kind's mark, in front; none for a reply. */
  icon?: ReactNode;
  /** The small label over the words: what is being done with the thing ("Replying to Sylo", "Editing"). */
  lead: string;
  /** The thing itself, in one line cut off with an ellipsis. */
  words: string;
  /** What a screen reader says for the line (and its remove button, unless `wordsLabel` gives the words a label of their own). */
  spoken: string;
  /** Said once as the line lands (iOS). */
  announced?: string;
  /** A second, quieter line under the first: what will happen. */
  note?: string;
  /** The words as a polite live region of their own, with this label (a line whose words change while it stays). */
  wordsLabel?: string;
  closeLabel: string;
  closeHint?: string;
  onRemove: () => void;
};

/** The chip itself: the kind's icon if it has one, the label over the words, and the 44 pt ×. Rises in over `quick`; Reduce Motion fades. */
export function ReferenceLine({ icon, lead, words, spoken, announced, note, wordsLabel, closeLabel, closeHint, onRemove }: ReferenceLineProps) {
  const { colors } = useTheme();
  const reduced = useReducedMotion();
  useEffect(() => {
    // a line with a `wordsLabel` is a live region that carries the same words; without one the words are only the × button's label
    if (announced) announce(announced, wordsLabel ? { shownIn: "live-region" } : undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [announced]);
  return (
    <Animated.View
      style={[
        styles.line,
        { backgroundColor: colors.bg.sunken },
        {
          animationName: reduced ? FADE : RISE,
          animationDuration: ms(duration.quick),
          animationTimingFunction: cssEase.out,
          animationFillMode: "both",
        } as object,
      ]}
    >
      {icon ? <View style={styles.icon}>{icon}</View> : null}
      {/* the words are heard with the button, as one; a line with a label of its own is a live region, its × still its own */}
      <View
        style={styles.words}
        {...(wordsLabel
          ? { accessible: true, accessibilityLabel: wordsLabel, accessibilityLiveRegion: "polite" as const, ...LIVE_WEB }
          : { accessibilityElementsHidden: true, importantForAccessibility: "no-hide-descendants" as const })}
      >
        <Text variant="caption" color="secondary" numberOfLines={1} testID="reference-lead">
          {lead}
        </Text>
        <Text variant="footnote" color="primary" numberOfLines={1} ellipsizeMode="tail" testID="reference-words">
          {words}
        </Text>
        {note ? (
          <Text variant="footnote" color="tertiary" numberOfLines={1}>
            {note}
          </Text>
        ) : null}
      </View>
      <PressableScale
        onPress={onRemove}
        haptic="select"
        pressScale="pressSmall"
        accessibilityRole="button"
        accessibilityLabel={closeLabel}
        accessibilityHint={closeHint}
        style={styles.close}
      >
        <SymbolView name={{ ios: "xmark", android: "close", web: "close" }} size={16} weight="semibold" tintColor={colors.text.secondary} />
      </PressableScale>
    </Animated.View>
  );
}

/** react-native-web: a polite live region, as accessibilityLiveRegion is on Android. */
const LIVE_WEB = WEB ? ({ "aria-live": "polite" } as object) : null;

const RISE = { from: { opacity: 0, transform: [{ translateY: 6 }] }, to: { opacity: 1, transform: [{ translateY: 0 }] } };
// Reduce Motion: the fade without the rise
const FADE = { from: { opacity: 0 }, to: { opacity: 1 } };

const styles = StyleSheet.create({
  line: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    margin: 8,
    marginBottom: 0,
    paddingStart: 10,
    paddingEnd: 2,
    paddingVertical: 8,
    minHeight: 50,
    borderRadius: 16,
    borderCurve: "continuous",
  },
  icon: { width: MARK_SIZE, alignItems: "center", justifyContent: "center" },
  words: { flex: 1, minWidth: 0 },
  // a 44 pt target
  close: { width: 44, height: 44, marginVertical: -8, alignItems: "center", justifyContent: "center" },
});
