/**
 * CardsStrip: the options Sylo dealt, in a horizontal strip that snaps card by card.
 *
 * - Each card is 84% of the column, so the next one peeks in (there are more); off-centre cards sit
 *   back at scale .96 / opacity .88, read live from the scroll position (1:1 with the finger, no
 *   spring). Cards are equal height (the row stretches), so their buttons line up.
 * - The deal: on a fresh `cards` event the slots are laid out invisibly, measured, and handed
 *   to the DealLayer, which throws twins from the header hedgehog to each slot, 70 ms apart, the pick
 *   LAST. When a twin lands, its real card appears in the same frame. The pick then lifts 2 pt and
 *   its comet Beam ignites (5.2 s lap, the one moving light; it holds still once you've chosen or
 *   when an approval needs you). Prices never animate.
 * - Choosing: your choice keeps its light and lift; the others step back (opacity .62, scale .985,
 *   `settle`). The choice's reply goes out as your message (your tap, not Sylo's).
 * - Calm twin (Reduce Motion): no flight, no stagger: the strip fades in (150 ms); no scroll scale.
 * - Accessibility sizes: the strip becomes a stack of full-width cards (times can't fit at 84%).
 * - Any kind of option: flights, stays and places (options/OptionCard draws each by its kind), with
 *   the same deal, pick, light and choosing; the words follow the kind ("3 stays", "You chose Casa Lume").
 * - The web never scrolls sideways: two or three options stack in one column; four form a 2 × 2
 *   grid where the column is wide enough (never a lone row of two). Sylo's pick stays first, lit;
 *   the count never says "swipe".
 */

import { plural, t } from "@lingui/core/macro";
import { type ComponentRef, type ReactElement, useEffect, useRef, useState } from "react";
import { Platform, StyleSheet, View } from "react-native";
import { VirtualGestureDetector } from "react-native-gesture-handler";
import Animated, {
  interpolate,
  type SharedValue,
  useAnimatedScrollHandler,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
} from "react-native-reanimated";
import { distance, duration, ease, layout, ms, radius, springs, useReducedMotion } from "@/design";
import { Beam } from "@/fx";
import { useLanguageUpdates } from "@/i18n/Provider";
import type { ChatCard } from "@/mock/events";
import { Text } from "@/ui";
import { useSidewaysPan } from "../../../fx/useSidewaysPan";
import { useFontScale } from "../../../ui/useFontScale";
import { useOwnsLight } from "../light";
import { appearStyle } from "../motion";
import { gapBetween, ROW_GAP } from "../row-gap";
import { type AssistantItem, useChat } from "../store";
import { useChatColumn } from "../useChatColumn";
import { type Flight, seededTilt, useDeal } from "./deal";
import { lapsLight, useFlightStack, useFlightStripAt, useFlightStyle } from "./flight/style";
import { OptionCard, optionName, optionsNoun } from "./options/OptionCard";

// the judged list design (dev builds only; release draws the strip): see flight/review.ts
// eslint-disable-next-line @typescript-eslint/no-require-imports
const FlightList: typeof import("./flight/review").FlightList | null = __DEV__ ? require("./flight/review").FlightList : null;

/** Between cards side by side (the strip, the web grid): a gutter across, not a row of the chat, so a phone keeps the wide gap here. Cards one over another use the row gap between two cards. */
const GAP = ROW_GAP.break;
const FRESH = 2500; // ms: cards younger than this are dealt; older ones (seeded, scrolled back) just sit
const STAGGER = 70; // why: the deal's beat; slower than the 40 ms list stagger because each card travels far
const AX_SCALE = 1.6;
/**
 * The web never scrolls options sideways (the founder's call, from a carousel running off a desktop
 * window): a column, or a 2 × 2 grid when there are four (even columns and rows only: never a lone
 * row of two), once the column holds two cards of a phone strip's width side by side.
 */
const WEB = Platform.OS === "web";
const GRID_MIN = 2 * 280 + GAP;

export type CardsStripProps = {
  turn: AssistantItem;
  name: string;
  /** @deprecated the light arbiter decides (LightOwnerContext); kept for the lab. */
  approvalPending?: boolean;
};

/** A turn's dealt cards: the deck, with the turn's pick, choice and arrival. */
export function CardsStrip({ turn, name }: CardsStripProps) {
  // the pick laps only while it's the arbiter's top light (an approval on screen outranks it)
  const ownsLight = useOwnsLight("pick", turn.id);
  return (
    <CardsDeck
      id={turn.id}
      cards={ordered(turn.cards ?? [], turn.cardOrder)}
      pickId={turn.pickCardId}
      chosenId={turn.chosenCardId}
      at={turn.cardsAt}
      name={name}
      ownsLight={ownsLight}
      onChoose={(cardId) => useChat.getState().choose(turn.id, cardId)}
    />
  );
}

export type CardsDeckProps = {
  /** Keys the deal's twins: the turn's id, or a block's key. */
  id: string;
  /** In strip order. */
  cards: ChatCard[];
  pickId?: string;
  chosenId?: string;
  /** When the cards arrived (ms epoch): a deck younger than FRESH is dealt. */
  at?: number;
  name: string;
  ownsLight: boolean;
  onChoose: (cardId: string) => void;
};

/** The strip, the deal, the pick's light and the choosing, for any list of cards (a turn's, or a generated block's). */
export function CardsDeck({ id, cards, pickId, chosenId, at, name, ownsLight, onChoose }: CardsDeckProps) {
  useLanguageUpdates();
  const reduced = useReducedMotion();
  const fontScale = useFontScale();
  // dev only: a judged flight design (flight/style.ts); compact draws one list, the pass laps no light
  // (stays and places have one design: the review sets are the flights')
  const isFlights = cards[0]?.kind === "flight";
  const design = useFlightStyle();
  const reviewStack = useFlightStack();
  // dev only (`?strip=<index>`): the strip starts scrolled to that card
  const startAt = useFlightStripAt();
  const compact = isFlights && design === "compact" && !!FlightList;
  const n = cards.length;
  // compute, don't measure: the transcript column is the page less its gutters, capped
  const colW = useChatColumn();
  const grid = WEB && !compact && !reviewStack && n % 4 === 0 && colW >= GRID_MIN && fontScale < AX_SCALE;
  const stacked = fontScale >= AX_SCALE || n === 1 || reviewStack || (WEB && !grid);
  const cardW = stacked ? colW : Math.round(colW * 0.84);
  const step = cardW + GAP;

  // the deal is decided once, at mount: a strip scrolled back into view never re-deals
  const origin = useDeal((s) => s.origin);
  const [dealing] = useState(() => !!at && Date.now() - at < FRESH && !reduced && !!origin && !stacked && !compact);
  const [fadeIn] = useState(() => !!at && Date.now() - at < FRESH && !dealing);
  const landed = useDeal((s) => s.landed);
  const keyOf = (cardId: string) => `${id}:${cardId}`;

  const slots = useRef<(ComponentRef<typeof View> | null)[]>([]);
  const laidOut = useRef(new Set<number>());
  const launched = useRef(false);
  const launch = () => {
    if (!dealing || launched.current || laidOut.current.size < n || !colW) return;
    launched.current = true;
    // a frame later, so the list has placed the cell before we read window positions
    requestAnimationFrame(() => {
      const rects: Flight["to"][] = [];
      let pending = n;
      cards.forEach((c, i) => {
        const node = slots.current[i];
        if (!node) {
          pending--;
          return;
        }
        node.measureInWindow((x, y, w, h) => {
          rects[i] = { x, y, w, h };
          if (--pending === 0) dealAll(rects);
        });
      });
    });
  };

  const dealAll = (rects: Flight["to"][]) => {
    const pickIdx = Math.max(
      0,
      cards.findIndex((c) => c.id === pickId),
    );
    // the others first, in strip order; Sylo's pick lands last
    const order = [...cards.keys()].filter((i) => i !== pickIdx).concat(pickIdx);
    const flights: Flight[] = order.map((i, k) => ({
      key: keyOf(cards[i].id),
      card: cards[i],
      pick: i === pickIdx && !!pickId,
      to: rects[i],
      delay: k * STAGGER,
      tilt: seededTilt(cards[i].id),
      endScale: i === 0 ? 1 : 0.96,
      endOpacity: i === 0 ? 1 : 0.88,
      // <= 3 ticks: the first card you can see land, and the pick (cards dealt off-screen stay silent)
      tick: (k === 0 && rects[i].x < colW + 40) || i === pickIdx,
    }));
    useDeal.getState().launch(flights);
  };

  useEffect(launch);

  const sx = useSharedValue(startAt ? Math.min(startAt, n - 1) * step : 0);
  // inside the chat the strip is the table's mechanism, not a native scroll view (../SidewaysScroll.tsx says why), and lands on a card when the finger lifts
  const hold = useSidewaysPan({ step, initial: startAt ? Math.min(startAt, n - 1) * step : 0 });
  const stripRoom = useRef({ view: 0, content: 0 });
  const stripSized = (next: Partial<typeof stripRoom.current>) => {
    stripRoom.current = { ...stripRoom.current, ...next };
    hold.farthest.set(Math.max(0, stripRoom.current.content - stripRoom.current.view));
  };
  const onScroll = useAnimatedScrollHandler((e) => {
    sx.set(e.contentOffset.x);
  });

  const chosen = chosenId;
  const pickLanded = !!pickId && (!dealing || !!landed[keyOf(pickId)]);
  const allLanded = !dealing || cards.every((c) => landed[keyOf(c.id)]);
  const chosenCard = cards.find((c) => c.id === chosen);
  // (a no-break space before the "·", so a wrapped note never starts a line with it)
  const more = !(stacked || compact || grid);
  const note = chosenCard
    ? t`You chose ${{ name: optionName(chosenCard) }}`
    : more
      ? plural(n, { one: "# option\u00A0· swipe for more", other: "# options\u00A0· swipe for more" })
      : plural(n, { one: "# option", other: "# options" });
  const [firstNote] = useState(note);

  const renderCard = (c: ChatCard, i: number) => {
    const isPick = c.id === pickId;
    const isChosen = c.id === chosen;
    const hidden = dealing && !landed[keyOf(c.id)];
    return (
      <View
        key={c.id}
        ref={(node) => {
          slots.current[i] = node;
        }}
        onLayout={() => {
          laidOut.current.add(i);
          launch();
        }}
        style={[grid ? styles.gridSlot : stacked ? styles.stackSlot : { width: cardW }, hidden ? styles.hidden : null]}
      >
        <Slot index={i} sx={sx} step={step} scrolls={!stacked && !grid} lifted={chosen ? isChosen : isPick && pickLanded} stepsBack={!!chosen && !isChosen}>
          <Beam
            variant="comet"
            radius={radius.card}
            stroke={1.5}
            // why 5.2 s: the pick's lap is slower than the working beam (3.6 s); it waits, it doesn't hurry
            period={5200}
            active={(!isFlights || lapsLight(design)) && (chosen ? isChosen : isPick && pickLanded)}
            moving={!chosen && ownsLight}
            style={styles.fill}
          >
            <OptionCard
              card={c}
              pick={isPick}
              name={name}
              state={isChosen ? "chosen" : chosen ? "spent" : "open"}
              onChoose={() => onChoose(c.id)}
              position={t`Option ${{ index: i + 1 }} of ${n}`}
            />
          </Beam>
        </Slot>
      </View>
    );
  };

  return (
    <Animated.View style={[styles.wrap, fadeIn ? appearStyle(reduced) : null]}>
      {colW > 0 ? (
        compact && FlightList ? (
          <FlightList cards={cards} pickId={pickId} chosenId={chosen} name={name} onChoose={onChoose} />
        ) : grid ? (
          <View style={styles.grid} accessibilityLabel={optionsNoun(cards, n)}>
            {cards.map(renderCard)}
          </View>
        ) : stacked ? (
          <View style={{ gap: gapBetween("card", "card") }} accessibilityLabel={optionsNoun(cards, n)}>
            {cards.map(renderCard)}
          </View>
        ) : (
          <StripHold pan={hold.grouped ? hold.pan : null}>
            <Animated.ScrollView
              ref={hold.scroller}
              horizontal
              scrollEnabled={!hold.grouped}
              onLayout={(e) => stripSized({ view: e.nativeEvent.layout.width })}
              onContentSizeChange={(w) => stripSized({ content: w })}
              onScroll={onScroll}
              scrollEventThrottle={16}
              showsHorizontalScrollIndicator={false}
              decelerationRate="fast"
              snapToOffsets={cards.map((_, i) => i * step)}
              contentOffset={startAt ? { x: Math.min(startAt, n - 1) * step, y: 0 } : undefined}
              snapToEnd={false}
              disableIntervalMomentum
              // room for the shadow and the beam's glow, which a scroll view clips (KyKu)
              style={styles.scroller}
              contentContainerStyle={[styles.row, { paddingEnd: Math.max(layout.gutter.compact, colW - cardW + layout.gutter.compact) }]}
              accessibilityLabel={optionsNoun(cards, n)}
            >
              {cards.map(renderCard)}
            </Animated.ScrollView>
          </StripHold>
        )
      ) : null}
      <Animated.View style={allLanded && dealing ? appearStyle(reduced) : null}>
        {/* the note changes in place when you choose ("4 options …" → "You chose TAP 1331"): the new
            words rise in (4 pt, `quick`) instead of cutting; the note the strip mounted with just sits */}
        <Animated.View key={note} style={note !== firstNote ? appearStyle(reduced, 0, distance.micro) : null}>
          <Text variant="caption" color="tertiary" style={[styles.note, !allLanded ? styles.hidden : null]}>
            {note}
          </Text>
        </Animated.View>
      </Animated.View>
    </Animated.View>
  );
}

/** The strip's own pan around it, in the chat; anywhere else the scroll view is native and this is nothing. */
function StripHold({ pan, children }: { pan: ReturnType<typeof useSidewaysPan>["pan"] | null; children: ReactElement }) {
  return pan ? <VirtualGestureDetector gesture={pan}>{children}</VirtualGestureDetector> : children;
}

/** One slot's resting reading: off-centre scale/opacity from the scroll, the pick's lift, the step back. */
function Slot({
  index,
  sx,
  step,
  scrolls,
  lifted,
  stepsBack,
  children,
}: {
  index: number;
  sx: SharedValue<number>;
  step: number;
  scrolls: boolean;
  lifted: boolean;
  stepsBack: boolean;
  children: React.ReactNode;
}) {
  const reduced = useReducedMotion();
  const lift = useSharedValue(lifted ? 1 : 0);
  const back = useSharedValue(stepsBack ? 1 : 0);
  useEffect(() => {
    lift.set(reduced ? (lifted ? 1 : 0) : withSpring(lifted ? 1 : 0, springs.snap));
  }, [lifted, reduced, lift]);
  useEffect(() => {
    back.set(reduced ? withTiming(stepsBack ? 1 : 0, { duration: ms(duration.quick), easing: ease.out }) : withSpring(stepsBack ? 1 : 0, springs.settle));
  }, [stepsBack, reduced, back]);

  const style = useAnimatedStyle(() => {
    const d = scrolls && step > 0 ? Math.min(1, Math.abs(sx.get() - index * step) / step) : 0;
    const b = back.get();
    return {
      opacity: (1 - 0.12 * d) * interpolate(b, [0, 1], [1, 0.62]),
      transform: [
        // why 2 pt: the pick rises off the table, enough to catch light, not enough to float
        { translateY: reduced ? 0 : -2 * lift.get() },
        { scale: reduced ? 1 : (1 - 0.04 * d) * interpolate(b, [0, 1], [1, 0.985]) },
      ],
    };
  });
  return <Animated.View style={[styles.fill, style]}>{children}</Animated.View>;
}

function ordered(cards: ChatCard[], order?: string[]) {
  if (!order) return cards;
  const rank = (id: string) => {
    const i = order.indexOf(id);
    return i < 0 ? order.length : i;
  };
  return [...cards].sort((a, b) => rank(a.id) - rank(b.id));
}

const styles = StyleSheet.create({
  wrap: { alignSelf: "stretch" },
  scroller: { marginHorizontal: -layout.gutter.compact, marginVertical: -12, overflow: "visible" },
  row: { paddingHorizontal: layout.gutter.compact, paddingVertical: 12, gap: GAP, alignItems: "stretch" },
  stackSlot: { alignSelf: "stretch" },
  // two to a row, each half the column less half the gap; a row's two cards stretch to one height,
  // so their acts line up as the strip's do
  grid: { flexDirection: "row", flexWrap: "wrap", gap: GAP, alignItems: "stretch" },
  gridSlot: { flexBasis: "40%", flexGrow: 1, minWidth: 0 },
  fill: { flex: 1 },
  hidden: { opacity: 0 },
  // the strip's own caption: close under its cards, so it reads as theirs; the row gap after the strip is the next row's
  note: { marginTop: 8 },
});
