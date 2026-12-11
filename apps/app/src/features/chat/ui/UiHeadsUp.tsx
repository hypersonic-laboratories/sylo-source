/**
 * A block's `HeadsUp`: the few things that need the person now, as one quiet list on one card, each with its one suggested act and "Not now". Each item
 * wears its kind's clay picture (./brief-art), as the Brief's items do, with its deadline on its title's line, and the soonest deadline comes first. A tap
 * on an act sends its words as the person's own message, so the item is spent as any quick reply is; the card is never a commitment.
 *
 *   ╭──────────────────────────────────────╮
 *   │ Heads-up                     3 things│
 *   │ (clay) Maya needs a yes…   by 6:00 PM│  the kind's clay picture, the title, the deadline
 *   │        Dinner at 7, she holds a table│  the one fact under it
 *   │        From your mail                │  where Sylo learned it
 *   │        [Draft a reply to Maya] Not now│  the act (solid on the soonest item alone), and a way to let it go
 *   │        ───────────────────────────── │  a hairline from the words' edge, never round a card of its own
 *   │ (clay) Power bill is due …           │
 *   ╰──────────────────────────────────────╯
 *
 * Over a picture or the Sylo sky the card is glass (../cards/ground): the ground the card would have there, at 70%, so the background shows through it.
 */
import { plural, t } from "@lingui/core/macro";
import type { UiHeadsUpItem } from "@sylo/protocol/client/ui";
import { SymbolView, type SymbolViewProps } from "expo-symbols";
import type { ReactNode } from "react";
import { StyleSheet, View } from "react-native";
import { radius, useTheme } from "@/design";
import { atAlpha } from "@/design/backdrop/panels";
import { useLanguageUpdates } from "@/i18n/Provider";
import { PressableScale, Text } from "@/ui";
import { useCardGround } from "../cards/ground";
import { KindArt, sourceLabel } from "./UiBriefParts";
import type { Choice, ChoiceState } from "./UiChoices";

const CHECK: SymbolViewProps["name"] = { ios: "checkmark", android: "check", web: "check" };
/** The least height of a button, in points: the platforms' own floor for a tap target. */
const TAP = 44;
/** The card's corner and how far in its rows sit. */
const CARD_R = radius.card;
const CARD_IN = 16;
/** An item's clay picture, in points. */
const ART = 40;

/** What an item's row is read as in one go: what it is, the fact under it, and its deadline and source. */
const spoken = (item: UiHeadsUpItem): string => [item.title, item.detail, item.time, sourceLabel(item.source)].filter((part) => part !== undefined).join(", ");

/** What draws an item's buttons: the block's own choice state (a tap spends the item's pair), given the way to draw them. */
type Render = (choices: Choice[], stateOf: (c: Choice) => ChoiceState, onTap: (c: Choice) => void) => ReactNode;

export function UiHeadsUp({ items, acts }: { items: readonly UiHeadsUpItem[]; acts: (item: UiHeadsUpItem, index: number, render: Render) => ReactNode }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  // a bubble's grey with no edge; glass over a picture or the sky (../cards/ground)
  const { ground, edge } = useCardGround("bubble");
  // the journal's own words for a count of things, so the card says it as the rest of the app does
  const n = items.length;
  return (
    <View style={[styles.card, { backgroundColor: ground }, edge]}>
      <View style={styles.head}>
        <Text variant="title.card" accessibilityRole="header">{t`Heads-up`}</Text>
        <Text variant="footnote" style={[styles.count, { color: colors.text.secondary }]}>
          {plural(n, { one: "# thing", other: "# things" })}
        </Text>
      </View>
      {items.map((item, i) => (
        // one solid act in view: the soonest item's (they come soonest first); the others' acts are tinted, so the eye lands on one thing
        <ItemRow key={`${i}-${item.title}`} item={item} first={i === 0} lead={i === 0} buttons={(render) => acts(item, i, render)} />
      ))}
    </View>
  );
}

function ItemRow({ item, first, lead, buttons }: { item: UiHeadsUpItem; first: boolean; lead: boolean; buttons: (render: Render) => ReactNode }) {
  const { colors } = useTheme();
  return (
    <View style={styles.row}>
      <View style={styles.art}>
        <KindArt kind={item.kind} size={ART} />
      </View>
      <View style={[styles.body, first ? null : { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.separator }]}>
        <View accessible accessibilityLabel={spoken(item)}>
          <View style={styles.titleLine}>
            <Text variant="subheadline.strong" style={styles.title}>
              {item.title}
            </Text>
            {item.time ? (
              <Text variant="footnote" style={[styles.time, { color: colors.status.warningText }]}>
                {item.time}
              </Text>
            ) : null}
          </View>
          {item.detail ? (
            <Text variant="footnote" style={{ color: colors.text.secondary }}>
              {item.detail}
            </Text>
          ) : null}
          <Text variant="caption" style={[styles.source, { color: colors.text.tertiary }]}>
            {sourceLabel(item.source)}
          </Text>
        </View>
        <View style={styles.buttons}>
          {buttons((choices, stateOf, onTap) =>
            choices.map((choice, i) => (
              <Pill
                key={choice.key}
                choice={choice}
                state={stateOf(choice)}
                look={i === 0 ? (lead ? "solid" : "tint") : "quiet"}
                onPress={() => onTap(choice)}
              />
            )),
          )}
        </View>
      </View>
    </View>
  );
}

/** How loud a button is: the soonest item's act solid, the others' acts tinted, "Not now" its words alone. */
type PillLook = "solid" | "tint" | "quiet";

function Pill({ choice, state, look, onPress }: { choice: Choice; state: ChoiceState; look: PillLook; onPress: () => void }) {
  const { colors, isDark } = useTheme();
  const open = state === "open";
  const chosen = state === "chosen";
  const ink = look === "solid" ? colors.text.inverse : look === "tint" ? colors.text.primary : colors.text.secondary;
  // the tint is the words' own colour, faint: it reads as a button on the plain card, the glass and every tone of the sky alike
  const face =
    look === "solid"
      ? { backgroundColor: colors.bg.inverse }
      : look === "tint"
        ? { backgroundColor: atAlpha(colors.text.primary, isDark ? 0.12 : 0.07) }
        : styles.quietFace;
  return (
    <PressableScale
      onPress={open ? onPress : undefined}
      disabled={!open}
      haptic={open ? "select" : undefined}
      accessibilityRole="button"
      accessibilityLabel={choice.title}
      accessibilityHint={choice.hint}
      accessibilityState={{ disabled: !open, selected: chosen }}
      containerStyle={{ opacity: state === "passed" || state === "unavailable" ? 0.42 : 1 }}
      style={[styles.pill, face]}
    >
      <Text variant="button.quiet" style={[styles.pillLabel, { color: ink }]}>
        {choice.title}
      </Text>
      {chosen ? <SymbolView name={CHECK} size={13} weight="semibold" tintColor={ink} /> : null}
    </PressableScale>
  );
}

const styles = StyleSheet.create({
  card: {
    borderRadius: CARD_R,
    borderCurve: "continuous",
    overflow: "hidden",
    alignSelf: "stretch",
    paddingTop: 14,
    paddingHorizontal: CARD_IN,
    paddingBottom: 4,
  },
  head: { flexDirection: "row", alignItems: "baseline", justifyContent: "space-between", gap: 12, paddingBottom: 2 },
  count: { fontVariant: ["tabular-nums"] },
  row: { flexDirection: "row", gap: 12 },
  // the picture sits on its title's line, not in the middle of a long row
  art: { width: ART, height: ART, marginTop: 12 },
  // the hairline runs from the words' edge, so the pictures stand clear of it
  body: { flex: 1, minWidth: 0, paddingTop: 12, paddingBottom: 14 },
  titleLine: { flexDirection: "row", alignItems: "baseline", gap: 10 },
  title: { flex: 1 },
  time: { fontWeight: "600", fontVariant: ["tabular-nums"] },
  source: { marginTop: 2 },
  buttons: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 4, marginTop: 10 },
  pill: {
    minHeight: TAP,
    minWidth: TAP,
    borderRadius: 999,
    paddingHorizontal: 18,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
  },
  // "Not now" is its words alone: the same reach as a pill, no face
  quietFace: { paddingHorizontal: 12 },
  pillLabel: { flexShrink: 1 },
});
