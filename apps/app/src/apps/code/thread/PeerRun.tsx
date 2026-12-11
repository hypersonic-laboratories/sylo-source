/**
 * Messages other sessions sent, folded: one quiet line where the bubbles were, the thread's own idiom for what a reader may skip (a run of tool calls is
 * "Ran a command ›"). One message is its sender, and on a wide thread the start of what it said; several with nothing between them are one line with a count.
 * A press opens the words in place, in a card and not a bubble, so they never read as the program's reply. Nothing is left out: every message is a press away.
 */
import { plural, t } from "@lingui/core/macro";
import { useState } from "react";
import { Platform, Pressable, StyleSheet, useWindowDimensions, View } from "react-native";
import { layout, useTheme } from "@/design";
import { bubbleFill } from "@/features/chat/bubble-style";
import { plainText } from "@/features/chat/reply";
import { StreamingText } from "@/fx";
import { useLanguageUpdates } from "@/i18n/updates";
import { Text } from "@/ui";
import type { PeerMessage } from "./items";

/** Two arrows passing: a glyph of the row's own type (no icon font), and one with no emoji form, so Android draws it as text. */
const GLYPH = "⇄";
/** The room over and under a line that still takes a touch: the line is 22 pt, a finger's target 42. */
const SLOP = { top: 10, bottom: 10 } as const;

/** The senders of a run, each once, in the order they first wrote. */
export function sendersOf(run: readonly PeerMessage[]): string[] {
  return [...new Set(run.map((m) => m.from))];
}

/** What a folded run says: how many, and from whom (the first sender, a second by name, any more as a count). */
export function runWords(run: readonly PeerMessage[]): string {
  const [first = "", second, ...rest] = sendersOf(run);
  const others = rest.length + 1;
  const who =
    second === undefined
      ? first
      : rest.length === 0
        ? t`${first} and ${second}`
        : plural(others, { one: `${first} and # other`, other: `${first} and # others` });
  return plural(run.length, { one: `# message from ${who}`, other: `# messages from ${who}` });
}

/** The start of a message on one line, without its markdown. */
const startOf = (text: string): string => plainText(text).replace(/\s+/g, " ").trim().slice(0, 200);

function Chevron({ open }: { open: boolean }) {
  return (
    <Text variant="footnote" color="tertiary" accessible={false} style={open ? styles.chevronOpen : styles.chevron}>
      ›
    </Text>
  );
}

/** A message's words: markdown (a session's report has lists and bold), drawn as a reply's words are. */
function Words({ text }: { text: string }) {
  const { colors } = useTheme();
  const [updatedAt] = useState(() => Date.now());
  return (
    <StreamingText text={text} streaming={false} updatedAt={updatedAt} veil={bubbleFill(colors, "them")} variant="body" selectable={Platform.OS === "web"} />
  );
}

/**
 * The line of one message: who sent it, the start of it, and a chevron. A line in the thread says the start only where it is `wide`; a row of a run's card
 * (`inCard`, with the card's own padding) always does, as two messages of one sender are told apart by nothing else.
 */
function MessageLine({ m, open, wide, inCard, onPress }: { m: PeerMessage; open: boolean; wide: boolean; inCard: boolean; onPress: () => void }) {
  const name = m.from;
  const starts = (wide || inCard) && !open;
  return (
    <Pressable
      testID="peer-message"
      accessibilityRole="button"
      // the web reads the state from `aria-expanded` alone (react-native-web drops `accessibilityState.expanded`); a phone reads either
      accessibilityState={{ expanded: open }}
      aria-expanded={open}
      accessibilityLabel={t`Message from ${name}`}
      accessibilityHint={open ? t`Hides the message` : t`Shows the message`}
      onPress={onPress}
      hitSlop={inCard ? undefined : SLOP}
      style={inCard ? styles.cardPress : styles.press}
    >
      {inCard ? null : (
        <Text variant="footnote" color="tertiary" accessible={false}>
          {GLYPH}
        </Text>
      )}
      <Text variant="footnote" color="secondary" numberOfLines={1} style={starts ? styles.nameFirst : styles.name}>
        {name}
      </Text>
      {starts ? (
        <Text variant="footnote" color="tertiary" numberOfLines={1} style={styles.start}>
          {startOf(m.text)}
        </Text>
      ) : null}
      <Chevron open={open} />
    </Pressable>
  );
}

/** One message of a run's card: its line, open to its words under it. */
function CardRow({ m, first }: { m: PeerMessage; first: boolean }) {
  const { colors } = useTheme();
  const [open, setOpen] = useState(false);
  return (
    <View style={first ? null : [styles.sep, { borderTopColor: colors.border.subtle }]}>
      <MessageLine m={m} open={open} wide inCard onPress={() => setOpen((v) => !v)} />
      {open ? (
        <View style={styles.cardWords}>
          <Words text={m.text} />
        </View>
      ) : null}
    </View>
  );
}

/**
 * The run of other sessions' messages a row opens (./items.ts `peers`), folded. One message is its own line, open to a card of its words; several are one line
 * that counts them, open to a card of their lines. One component for both, so a message that is open stays open when another arrives after it.
 */
export function PeerRun({ run }: { run: readonly PeerMessage[] }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const [open, setOpen] = useState(false);
  // a phone's line has room for the sender alone: the start of the words is said only where a line is wide enough to hold both
  const wide = useWindowDimensions().width >= layout.breakpoints.medium;
  const toggle = () => setOpen((v) => !v);
  const only = run.length === 1 ? run[0] : undefined;
  if (only) {
    return (
      <View style={styles.box}>
        <MessageLine m={only} open={open} wide={wide} inCard={false} onPress={toggle} />
        {open ? (
          <View style={[styles.card, styles.words, { borderColor: colors.border.subtle }]}>
            <Words text={only.text} />
          </View>
        ) : null}
      </View>
    );
  }
  const said = runWords(run);
  return (
    <View style={styles.box}>
      <Pressable
        testID="peer-run"
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        aria-expanded={open}
        accessibilityLabel={said}
        accessibilityHint={open ? t`Hides the messages` : t`Shows the messages`}
        onPress={toggle}
        hitSlop={SLOP}
        style={styles.press}
      >
        <Text variant="footnote" color="tertiary" accessible={false}>
          {GLYPH}
        </Text>
        <Text variant="footnote" color="tertiary" numberOfLines={1} style={styles.name}>
          {said}
        </Text>
        <Chevron open={open} />
      </Pressable>
      {open ? (
        <View style={[styles.card, { borderColor: colors.border.subtle }]}>
          {run.map((m, i) => (
            <CardRow key={m.id} m={m} first={i === 0} />
          ))}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  box: { gap: 6, paddingVertical: 2 },
  press: { flexDirection: "row", alignItems: "center", gap: 6, alignSelf: "stretch" },
  name: { flexShrink: 1 },
  // beside the start of its words a name keeps its whole width, up to most of the line: any shrink at all would cut it short with room to spare
  nameFirst: { flexShrink: 0, maxWidth: "60%" },
  start: { flexShrink: 1, minWidth: 0 },
  chevron: { lineHeight: 16 },
  chevronOpen: { lineHeight: 16, transform: [{ rotate: "90deg" }] },
  card: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 12, overflow: "hidden" },
  words: { paddingHorizontal: 12, paddingVertical: 10 },
  sep: { borderTopWidth: StyleSheet.hairlineWidth },
  cardPress: { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 12, paddingVertical: 9 },
  cardWords: { paddingHorizontal: 12, paddingBottom: 10 },
});
