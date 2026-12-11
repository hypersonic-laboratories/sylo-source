/**
 * A block's picks: `Fares` (flights) and `Stays` (places to stay), rules 937 to 939. One quiet card (./answer-card) with a ticket a pick: the facts of each
 * pick (./picks), the best of the list called out in words, never in a colour that urges.
 *
 *   ╭──────────────────────────────────────────────╮
 *   │ (clay) SFO to JFK, Friday Nov 6              │  the plane, or the bed for stays; the block's head and sub
 *   │        4 flights · from $264                 │
 *   │ ╭──────────────────────────────────────────╮ │
 *   │ │ (B6) JetBlue                       $313  │ │  the airline, the price (what it's for under it)
 *   │ │ 12:30pm ──── 5h 36m ──✈── ───── 9:06pm   │ │  the route drawn: departure and arrival either side of a line
 *   │ │ SFO           Nonstop               JFK  │ │
 *   │ │ [Fastest]  Bag extra · Kayak             │ │  the call-outs as tinted words, then what the fare includes
 *   │ ╰──────────────────────────────────────────╯ │
 *   │ ╭ a stay: its picture or a bed, its name, … ╮ │
 *   ╰──────────────────────────────────────────────╯
 *   and 2 more
 *
 * A tap sends the pick's words as the person's message and spends the block like any choice (./UiChoices): the ticket sent keeps its place,
 * tinted, with a filled check under its price; every other ticket steps back and stops answering. A pick never books or pays, so the check
 * says "Picked" and nothing like "Booked". A stay's picture, where its row has one, fills the tile at the row's start; without one the tile
 * holds a bed. Picks past what is drawn are counted in a line under the card.
 */

import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { Image } from "expo-image";
import { SymbolView, type SymbolViewProps } from "expo-symbols";
import { StyleSheet, View } from "react-native";
import { radius, typeScale, useTheme } from "@/design";
import { atAlpha } from "@/design/backdrop/panels";
import { useLanguageUpdates } from "@/i18n/Provider";
import { PressableScale, siteFill, Text } from "@/ui";
import { ANSWER_ART } from "./answer-art";
import { CARD_IN, TILE_PAD, useAnswerCard } from "./answer-card";
import { type FareRow, type Picks, passedOpacity, photoSource, rowAccess, type StayRow } from "./picks";
import type { Choice, ChoiceState } from "./UiChoices";

export type PicksProps = {
  picks: Picks;
  choices: readonly Choice[];
  stateOf: (c: Choice) => ChoiceState;
  onTap: (c: Choice) => void;
};

const CHECK: SymbolViewProps["name"] = { ios: "checkmark", android: "check", web: "check" };
const BED: SymbolViewProps["name"] = { ios: "bed.double.fill", android: "bed", web: "bed" };
const PLANE: SymbolViewProps["name"] = { ios: "airplane", android: "flight", web: "flight" };

const ART = 40;
const DISC = 24;
const TILE = 32;
const PHOTO = 64;
/** Ink on the airline's pastel disc, as the app's letter discs (ui/LetterDisc): dark in both themes. */
const DISC_INK = "#111217";
const tabular = { fontVariant: ["tabular-nums" as const] };
/** A fact kept whole when its line wraps: "8h 32m" and "Nov 6 to 8" break between facts, never inside one. */
const whole = (text: string) => text.replace(/ /g, " ");

export function UiPicks({ picks, choices, stateOf, onTap }: PicksProps) {
  useLanguageUpdates();
  const { colors, isDark } = useTheme();
  const { card, tile } = useAnswerCard();
  const sized = picks.kind === "stays" && picks.rows.some((r) => photoSource(r.photo) !== undefined);
  // a list the block left unnamed is named by what it holds
  const title = picks.head !== "" ? picks.head : picks.kind === "fares" ? t`Flights` : t`Places to stay`;
  return (
    <View style={styles.wrap}>
      <View style={[...card, styles.card]}>
        <View style={styles.head}>
          <Image source={ANSWER_ART[picks.kind]} style={styles.art} contentFit="contain" accessible={false} />
          <View style={styles.mid}>
            <Text variant="title.card" numberOfLines={2} accessibilityRole="header">
              {title}
            </Text>
            {picks.sub !== "" ? (
              <Text variant="footnote" color="secondary" numberOfLines={1}>
                {picks.sub}
              </Text>
            ) : null}
          </View>
        </View>
        {picks.rows.map((row, i) => {
          const choice = choices[i];
          if (!choice) return null;
          const state = stateOf(choice);
          const chosen = state === "chosen";
          const open = state === "open";
          const access = rowAccess(state);
          return (
            <View key={row.key} style={{ opacity: passedOpacity(state, isDark) }}>
              <PressableScale
                onPress={open ? () => onTap(choice) : undefined}
                disabled={!open}
                haptic={open ? "select" : undefined}
                accessibilityRole="button"
                accessibilityLabel={row.spoken}
                accessibilityHint={access.hint}
                accessibilityState={{ disabled: access.disabled, selected: access.selected }}
                style={[
                  tile,
                  styles.ticket,
                  chosen ? { backgroundColor: atAlpha(colors.accent.solid, isDark ? 0.2 : 0.1), boxShadow: `inset 0 0 0 1.5px ${colors.accent.border}` } : null,
                ]}
              >
                {"letters" in row ? <FareTicket row={row} chosen={chosen} /> : <StayTicket row={row} chosen={chosen} sized={sized} />}
              </PressableScale>
            </View>
          );
        })}
      </View>
      {picks.more > 0 ? (
        <Text variant="footnote" color="secondary" style={styles.more}>
          {t`and ${{ more: picks.more }} more`}
        </Text>
      ) : null}
    </View>
  );
}

/** A call-out ("Lowest fare", "Fastest"): its word on a faint wash of the success tone, never a colour that urges. */
function Tag({ text }: { text: string }) {
  const { colors, isDark } = useTheme();
  return (
    <View style={[styles.tag, { backgroundColor: atAlpha(colors.status.successSolid, isDark ? 0.16 : 0.14) }]}>
      <Text variant="caption.strong" maxFontSizeMultiplier={1.6} style={{ color: colors.status.successText }}>
        {text}
      </Text>
    </View>
  );
}

/** The ticket's last line: the call-outs, then what the pick includes and where its price is from. */
function Foot({ tags, line }: { tags: readonly string[]; line: string }) {
  if (tags.length === 0 && line === "") return null;
  return (
    <View style={styles.foot}>
      {tags.map((tag) => (
        <Tag key={tag} text={tag} />
      ))}
      {line !== "" ? (
        <Text variant="caption" color="tertiary" numberOfLines={2} style={styles.footLine}>
          {line}
        </Text>
      ) : null}
    </View>
  );
}

/** The price at the ticket's end, what it is for under it, and "Picked" when the ticket was. */
function End({ price, note, chosen }: { price: string; note?: string; chosen: boolean }) {
  return (
    <View style={styles.end}>
      <Text variant="headline" style={tabular} numberOfLines={1}>
        {price}
      </Text>
      {note ? (
        <Text variant="caption" color="tertiary" style={styles.endNote} numberOfLines={2}>
          {note}
        </Text>
      ) : null}
      {chosen ? <PickedMark /> : null}
    </View>
  );
}

/** "Picked", with its filled check: the chosen ticket's own word, in the accent (never green: a pick is not a commitment). */
function PickedMark() {
  const { colors } = useTheme();
  return (
    <View style={styles.picked}>
      <View style={[styles.badge, { backgroundColor: colors.accent.solid }]}>
        <SymbolView name={CHECK} size={9} weight="bold" tintColor={colors.text.inverse} />
      </View>
      <Text variant="caption.strong" style={{ color: colors.accent.text }}>
        <Trans>Picked</Trans>
      </Text>
    </View>
  );
}

function FareTicket({ row, chosen }: { row: FareRow; chosen: boolean }) {
  return (
    <>
      <View style={styles.top}>
        <View style={[styles.disc, { backgroundColor: siteFill(`${row.airline.toLowerCase()}.com`) }]}>
          <Text variant="caption2" maxFontSizeMultiplier={1.2} style={styles.discText}>
            {row.letters}
          </Text>
        </View>
        <Text variant="footnote" color="secondary" numberOfLines={1} style={styles.mid}>
          {row.airline}
        </Text>
        <End price={row.price} note={row.priceNote} chosen={chosen} />
      </View>
      <Route row={row} />
      <Foot tags={row.tags} line={row.line} />
    </>
  );
}

/** The route drawn: departure and arrival either side of a line, how long and how many stops over and under it, the airports under the times. */
function Route({ row }: { row: FareRow }) {
  const { colors } = useTheme();
  return (
    <View style={styles.route}>
      <View>
        <Text variant="title.card" style={tabular}>
          {row.departs}
        </Text>
        <Text variant="caption" color="tertiary">
          {row.from}
        </Text>
      </View>
      <View style={styles.leg}>
        <Text variant="caption2" color="tertiary" numberOfLines={1} style={tabular}>
          {whole(row.duration)}
        </Text>
        <View style={styles.rail}>
          <View style={[styles.line, { backgroundColor: colors.border.default }]} />
          <SymbolView name={PLANE} size={12} weight="medium" tintColor={colors.text.tertiary} />
          <View style={[styles.line, { backgroundColor: colors.border.default }]} />
        </View>
        <Text variant="caption2" color="tertiary" numberOfLines={1}>
          {row.stops}
        </Text>
      </View>
      <View style={styles.arrive}>
        <Text variant="title.card" style={tabular}>
          {row.arrives}
        </Text>
        <Text variant="caption" color="tertiary">
          {row.to}
        </Text>
      </View>
    </View>
  );
}

function StayTicket({ row, chosen, sized }: { row: StayRow; chosen: boolean; sized: boolean }) {
  const line = row.line;
  return (
    <>
      <View style={styles.top}>
        <Tile photo={photoSource(row.photo)} big={sized} label={row.name} />
        <View style={styles.mid}>
          <Text variant="headline" numberOfLines={2}>
            {row.name}
          </Text>
          <Text variant="footnote" color="secondary" numberOfLines={2}>
            {[row.area, row.dates ? whole(row.dates) : undefined].filter(Boolean).join(" · ")}
          </Text>
        </View>
        <End price={row.price} note={row.priceNote} chosen={chosen} />
      </View>
      <Foot tags={row.tags} line={line} />
    </>
  );
}

/** A stay's picture, or the bed it stands in for. The picture sits over the bed, so one that has not arrived (or never does) leaves the bed. */
function Tile({ photo, big, label }: { photo: string | undefined; big: boolean; label: string }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const size = big ? PHOTO : TILE;
  return (
    <View style={[styles.tile, { width: size, height: size, backgroundColor: colors.bg.sunken }]}>
      <SymbolView name={BED} size={big ? 22 : 16} weight="medium" tintColor={colors.text.tertiary} />
      {photo ? (
        <Image
          source={photo}
          style={StyleSheet.absoluteFill}
          contentFit="cover"
          transition={120}
          accessible
          accessibilityLabel={t`Photo of ${label}`}
          recyclingKey={photo}
        />
      ) : null}
      {photo ? <View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.rim, { borderColor: colors.border.subtle }]} /> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { alignSelf: "stretch", gap: 8 },
  card: { alignSelf: "stretch", padding: CARD_IN, gap: 8 },
  // the head's words line up with the tickets' words under it
  head: { flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: TILE_PAD - CARD_IN, paddingTop: 4, paddingBottom: 4 },
  art: { width: ART, height: ART },
  mid: { flex: 1, minWidth: 0, gap: 1 },
  ticket: { paddingHorizontal: TILE_PAD, paddingVertical: 12, gap: 10 },
  top: { flexDirection: "row", alignItems: "center", gap: 10 },
  route: { flexDirection: "row", alignItems: "center", gap: 10 },
  leg: { flex: 1, minWidth: 0, alignItems: "center" },
  rail: { flexDirection: "row", alignItems: "center", gap: 4, alignSelf: "stretch", marginVertical: 2 },
  line: { flex: 1, height: StyleSheet.hairlineWidth * 2 },
  arrive: { alignItems: "flex-end" },
  foot: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 },
  footLine: { flexShrink: 1 },
  tag: { borderRadius: radius.full, paddingHorizontal: 8, paddingVertical: 2 },
  end: { alignItems: "flex-end", gap: 2, maxWidth: 120 },
  endNote: { textAlign: "right" },
  picked: { flexDirection: "row", alignItems: "center", gap: 4, marginTop: 2 },
  badge: { width: 16, height: 16, borderRadius: radius.full, alignItems: "center", justifyContent: "center" },
  disc: { width: DISC, height: DISC, borderRadius: DISC / 2, alignItems: "center", justifyContent: "center" },
  discText: { color: DISC_INK, fontSize: typeScale.caption2.fontSize, fontWeight: "700" },
  tile: { borderRadius: radius.tile, alignItems: "center", justifyContent: "center", overflow: "hidden" },
  rim: { borderRadius: radius.tile, borderWidth: StyleSheet.hairlineWidth },
  more: { paddingHorizontal: 4 },
});
