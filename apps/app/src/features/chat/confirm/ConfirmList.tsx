/**
 * ConfirmList: two or more confirm cards waiting at once, as one card on the dock (./ConfirmDock), listed as the Heads-up lists its items: a row each,
 * oldest first, each with its own Allow and "Not now". Stacked as cards, three of them filled the screen above the composer.
 *
 *   ╭──────────────────────────────────────╮
 *   │               3 things               │  how many wait, centred
 *   │ (clay) Sylo wants to save a fact     │
 *   │        Topic  Health                 │
 *   │        Dentist on Friday at 3, …     │
 *   │        [ Allow ]  Not now            │  the first yes that can be given solid, the others tinted
 *   │        ───────────────────────────── │  a hairline from the words' edge
 *   │ (clay) Sylo wants to set a reminder  │
 *   │        …                             │
 *   │  ◷ Sylo waits until 3:41 PM. Unanswered, nothing is done.  │  the soonest any of them stops waiting
 *   ╰──────────────────────────────────────╯
 *
 * - Each row is its own card underneath: one answer each, never one for all. Answered, a row leaves the list and becomes its receipt under it
 *   (./ConfirmDock); with one left, the list is that card again.
 * - The line under the list names the soonest time any card here stops waiting, so none is ever said to wait longer than it does.
 */
import { plural } from "@lingui/core/macro";
import { Image, type ImageSource } from "expo-image";
import { useState } from "react";
import { StyleSheet, View } from "react-native";
import { useTheme } from "@/design";
import { useLanguageUpdates } from "@/i18n/Provider";
import { Text } from "@/ui";
import type { Ask } from "../approval/ask";
import { TextFold } from "../cards/artifacts/kit";
import { CardShell } from "../cards/CardShell";
import { HonestLine } from "../cards/HonestLine";
import { Note } from "../cards/parts";
import { CLOCK, PROBLEM } from "./ConfirmCard";
import { AskButtons, AskLines } from "./parts";

export type ListedAsk = { key: string; ask: Ask; art: ImageSource; expires: number };

const ART = 40;

export function ConfirmList({ items, fresh, light }: { items: readonly ListedAsk[]; fresh: boolean; light: "moving" | "still" }) {
  useLanguageUpdates();
  const n = items.length;
  // one solid act in view: the first yes that can be given
  const lead = items.findIndex((item) => item.ask.answers !== undefined && item.ask.answers.yesOff !== true);
  const soonest = items.reduce<ListedAsk | undefined>(
    (best, item) => (item.ask.until && (best === undefined || item.expires < best.expires) ? item : best),
    undefined,
  );
  // the journal's own words for a count of things (the Heads-up's), so the card says it as the rest of the app does
  const count = plural(n, { one: "# thing", other: "# things" });
  return (
    <CardShell outcome={null} receipts={{}} fresh={fresh} glass beam={{ active: true, moving: light === "moving" }} accessibilityLabel={count}>
      <Text variant="title.card" align="center" accessibilityRole="header">
        {count}
      </Text>
      <View>
        {items.map((item, i) => (
          <Row key={item.key} item={item} first={i === 0} lead={i === lead} />
        ))}
      </View>
      {soonest?.ask.until ? <HonestLine glyph={CLOCK} text={soonest.ask.until} /> : null}
    </CardShell>
  );
}

function Row({ item, first, lead }: { item: ListedAsk; first: boolean; lead: boolean }) {
  const { colors } = useTheme();
  const [open, setOpen] = useState(false);
  const { ask, art } = item;
  return (
    <View style={styles.row}>
      <Image source={art} style={[styles.art, first ? styles.artFirst : null]} contentFit="contain" accessible={false} />
      <View style={[styles.body, first ? styles.first : { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.separator }]}>
        <View accessible accessibilityLabel={ask.label}>
          <AskLines ask={ask} title="subheadline.strong" />
        </View>
        {ask.detail ? (
          <View style={styles.words}>
            <TextFold text={ask.detail} open={open} onToggle={() => setOpen((o) => !o)} />
          </View>
        ) : null}
        {ask.problem ? (
          <View accessibilityLiveRegion="polite" style={styles.problem}>
            <Note glyph={PROBLEM} text={ask.problem} tone={ask.answers ? "danger" : "tertiary"} />
          </View>
        ) : null}
        <View style={styles.buttons}>
          <AskButtons ask={ask} lead={lead} />
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", gap: 12 },
  // the picture sits on its title's line, not in the middle of a long row
  art: { width: ART, height: ART, marginTop: 12 },
  artFirst: { marginTop: 4 },
  // the hairline runs from the words' edge, so the pictures stand clear of it
  body: { flex: 1, minWidth: 0, paddingTop: 12, paddingBottom: 12 },
  first: { paddingTop: 4 },
  words: { marginTop: 6 },
  problem: { marginTop: 6 },
  buttons: { marginTop: 8 },
});
