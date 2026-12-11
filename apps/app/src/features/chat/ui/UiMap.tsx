/**
 * A `Map` block (client protocol, rules 1098 to 1100): places someone might go to, near somewhere, on a map with a card for each.
 *
 *   ┌────────────────────────────────┐
 *   │ Wine bars near Chez Brando     │  its title, when it has one
 *   │            [map]            ⤢  │  one lettered pin for each spot code placed; the one on the card is coral and larger
 *   │ ┌─────────────┐ ┌──────────    │  the cards, one for each spot, a pager that snaps: the map follows it, and a tap on a pin moves it
 *   │ │ A Waystone  │ │ B Bar ag…    │  its name, "350 m from Chez Brando · Wine bar", a line of why, the hours
 *   │ │ [Directions]│ │              │  Directions (always), Book, Call and Website (only with a `book`, `phone` and `url`), the draft
 *   │ └─────────────┘ └──────────    │
 *   └────────────────────────────────┘
 *
 * A pin exists only for a spot code placed (`at`, written by the edge, never the model), and none is drawn while the reply is still being written: what streams is the model's words,
 * coordinates included. A spot with no pin is its card alone, and a map with no pin is the cards one under another. Distances are the device's, from the two pins. A tap never
 * books, pays or sends (rule 273): Directions, Website and Book show the link first (`ConfirmLink`), Call shows the number (`ConfirmCall`), and the draft is put in the composer unsent.
 * The map's style and tiles come from the edge's own origin (rule 276); with none to ask (a build with no backend) the cards stand alone.
 */
import { t } from "@lingui/core/macro";
import { uiUrlHost } from "@sylo/protocol/client/ui";
import { SymbolView } from "expo-symbols";
import { type ReactElement, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Modal, Platform, Pressable, StyleSheet, useWindowDimensions, View } from "react-native";
import { VirtualGestureDetector } from "react-native-gesture-handler";
import Animated, { useAnimatedReaction, withTiming } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { scheduleOnRN } from "react-native-worklets";
import { openSystem } from "@/core/links/open-url";
import { radius, useTheme } from "@/design";
import { useSidewaysPan } from "@/fx/useSidewaysPan";
import { useLanguageUpdates } from "@/i18n/Provider";
import { useSession } from "@/session/session";
import { Text } from "@/ui";
import { runTap } from "./act";
import { mapsUrl, tapFor } from "./blocks";
import { ConfirmCall } from "./ConfirmCall";
import { LiveMap } from "./map/LiveMap";
import { MapSurface } from "./map/MapSurface";
import {
  actionsOf,
  anchorPoint,
  CARD_GAP,
  CARD_PAD,
  cardMetrics,
  cardsOf,
  leanFit,
  type MapNode,
  type MapView,
  pinsOf,
  pointOf,
  restingCard,
  type SpotCard,
  telOf,
} from "./map/model";
import { AnchorDot, Pin } from "./map/Pins";
import { Hairline, UiPanel } from "./parts";

const GAP = CARD_GAP;
const PAD = CARD_PAD;
const MAP_HEIGHT = 250;
const FIT_PAD = { t: 50, r: 44, b: 28, l: 44 };
const ICONS = {
  directions: { ios: "arrow.triangle.turn.up.right.diamond.fill", android: "directions", web: "directions" },
  phone: { ios: "phone.fill", android: "call", web: "call" },
  website: { ios: "globe", android: "language", web: "language" },
  book: { ios: "calendar", android: "event", web: "event" },
  draft: { ios: "text.bubble", android: "chat", web: "chat" },
  expand: { ios: "arrow.up.left.and.arrow.down.right", android: "open_in_full", web: "open_in_full" },
  close: { ios: "xmark", android: "close", web: "close" },
} as const;

export function UiMap({
  node,
  blockKey,
  streaming,
  ask,
}: {
  node: MapNode;
  blockKey: string;
  /** The reply is still being written: no pin is drawn, since what streams is the model's words, which code has not placed. */
  streaming: boolean;
  ask: (url: string) => void;
}) {
  useLanguageUpdates();
  const edgeOrigin = useSession((s) => s.endpoints?.edgeOrigin);
  const cards = useMemo(() => cardsOf(node), [node]);
  const [selected, setSelected] = useState(0);
  const [full, setFull] = useState(false);
  const [calling, setCalling] = useState<{ name: string; phone: string } | null>(null);
  const placed = streaming ? [] : pinsOf(cards);
  const onMap = placed.length > 0 && edgeOrigin !== undefined;
  const run = useMemo(() => actionRunner(blockKey, ask, setCalling), [blockKey, ask]);
  const call = calling ? (
    <ConfirmCall name={calling.name} phone={calling.phone} onClose={() => setCalling(null)} onCall={() => void openSystem(telOf(calling.phone))} />
  ) : null;
  const title =
    node.title === undefined ? null : (
      <Text variant="subheadline.strong" color="secondary" style={styles.title} accessibilityRole="header">
        {node.title}
      </Text>
    );
  if (!onMap) {
    // no pin to draw (none placed, still being written, or no edge to ask): the cards, one under another
    return (
      <>
        <UiPanel padded={false}>
          {title}
          {cards.map((card, i) => (
            <View key={card.index}>
              {i > 0 ? <Hairline /> : null}
              <SpotBody card={card} anchorName={node.anchor?.name} selected={false} run={run} compact />
            </View>
          ))}
        </UiPanel>
        {call}
      </>
    );
  }
  return (
    <>
      <UiPanel padded={false} style={styles.clip}>
        {title}
        <Pager
          blockKey={blockKey}
          node={node}
          cards={cards}
          edgeOrigin={edgeOrigin}
          selected={selected}
          onSelect={setSelected}
          run={run}
          mapHeight={MAP_HEIGHT}
          onExpand={() => setFull(true)}
        />
      </UiPanel>
      {full ? (
        <FullMap node={node} cards={cards} edgeOrigin={edgeOrigin} selected={selected} onSelect={setSelected} run={run} onClose={() => setFull(false)} />
      ) : null}
      {call}
    </>
  );
}

type Run = {
  directions: (card: SpotCard) => void;
  link: (url: string) => void;
  call: (card: SpotCard) => void;
  draft: (text: string) => void;
};

function actionRunner(blockKey: string, ask: (url: string) => void, setCalling: (call: { name: string; phone: string }) => void): Run {
  const open = (url: string) => runTap(tapFor({ kind: "open_url", url, host: uiUrlHost(url) ?? "" }), ask);
  return {
    directions: (card) => open(mapsUrl(card.spot.name, card.spot.address, Platform.OS)),
    link: open,
    call: (card) => (card.spot.phone === undefined ? undefined : setCalling({ name: card.spot.name, phone: card.spot.phone })),
    draft: (text) => runTap(tapFor({ kind: "draft", text }), ask, blockKey),
  };
}

/** The strip's own pan around it, in the chat; anywhere else the scroll view is native and this is nothing. */
function StripHold({ pan, children }: { pan: ReturnType<typeof useSidewaysPan>["pan"] | null; children: ReactElement }) {
  return pan ? <VirtualGestureDetector gesture={pan}>{children}</VirtualGestureDetector> : children;
}

/** The map above and the cards below that snap; the selected pin and the map follow the card, and a tap on a pin moves the card. */
function Pager({
  blockKey,
  node,
  cards,
  edgeOrigin,
  selected,
  onSelect,
  run,
  mapHeight,
  onExpand,
}: {
  /** The card's block: its map is live only while the message is on screen (./map/LiveMap). */
  blockKey: string;
  node: MapNode;
  cards: readonly SpotCard[];
  edgeOrigin: string;
  selected: number;
  onSelect: (index: number) => void;
  run: Run;
  mapHeight: number;
  onExpand?: () => void;
}) {
  const { colors } = useTheme();
  const [width, setWidth] = useState(0);
  const many = cards.length > 1;
  const { card: cardWidth, step } = cardMetrics(width, many);
  // In the chat's swipe group a native horizontal scroll view never gets the swipe (../SidewaysScroll.tsx says why), so the cards are the strip's own pan, as the options strip's.
  const hold = useSidewaysPan({ step, initial: selected * step });
  const room = useRef({ view: 0, content: 0 });
  const sized = (next: Partial<typeof room.current>) => {
    room.current = { ...room.current, ...next };
    hold.farthest.set(Math.max(0, room.current.content - room.current.view));
  };
  const to = useCallback(
    (index: number, animated: boolean) => {
      if (hold.grouped) hold.offset.set(animated ? withTiming(index * step, { duration: 220 }) : index * step);
      else hold.scroller.current?.scrollTo({ x: index * step, animated });
    },
    [hold.grouped, hold.offset, hold.scroller, step],
  );
  const go = useCallback(
    (index: number, animated: boolean) => {
      onSelect(index);
      to(index, animated);
    },
    [onSelect, to],
  );
  useEffect(() => {
    if (width > 0) to(selected, false);
    // placed once the card is measured
  }, [width > 0]);
  // the full-screen map picks a spot too: the strip follows whichever way the choice was made
  useEffect(() => {
    if (width > 0 && step > 0 && Math.round(hold.offset.get() / step) !== selected) to(selected, true);
  }, [selected]);
  const last = cards.length - 1;
  // only the shared values and the flag go into the worklet: the whole hold (its pan and scroller) cannot be copied there
  const { offset, farthest, grouped } = hold;
  // the card the strip comes to rest on is the choice; one it passes on the way to a pin's card is not (selected, it would turn the strip back)
  useAnimatedReaction(
    () => restingCard(offset.get(), step, last, farthest.get()),
    (index, was) => {
      if (grouped && was !== null && index >= 0 && index !== was) scheduleOnRN(onSelect, index);
    },
    [grouped, step, last, onSelect],
  );
  return (
    <View onLayout={(event) => setWidth(Math.round(event.nativeEvent.layout.width))}>
      {width > 0 ? (
        <>
          <LiveMap blockKey={blockKey} width={width} height={mapHeight}>
            <MapArea
              node={node}
              cards={cards}
              edgeOrigin={edgeOrigin}
              selected={selected}
              onSelect={(i) => go(i, true)}
              width={width}
              height={mapHeight}
              interactive={false}
            />
          </LiveMap>
          {onExpand ? (
            <Pressable
              onPress={onExpand}
              accessibilityRole="button"
              accessibilityLabel={t`Open the map full screen`}
              hitSlop={8}
              style={[styles.round, { backgroundColor: colors.bg.chrome, right: 10, top: 10 }]}
            >
              <SymbolView name={ICONS.expand} size={15} weight="semibold" tintColor={colors.text.primary} />
            </Pressable>
          ) : null}
          <StripHold pan={hold.grouped ? hold.pan : null}>
            <Animated.ScrollView
              ref={hold.scroller}
              horizontal
              scrollEnabled={!hold.grouped}
              scrollEventThrottle={16}
              onLayout={(event) => sized({ view: event.nativeEvent.layout.width })}
              onContentSizeChange={(w) => sized({ content: w })}
              showsHorizontalScrollIndicator={false}
              snapToInterval={many ? step : undefined}
              decelerationRate="fast"
              onMomentumScrollEnd={(event) => {
                const index = Math.min(cards.length - 1, Math.max(0, Math.round(event.nativeEvent.contentOffset.x / step)));
                if (index !== selected) onSelect(index);
              }}
              contentContainerStyle={[styles.cards, { paddingEnd: Math.max(PAD, width - cardWidth - PAD) }]}
              style={styles.flexNone}
            >
              {cards.map((card) => (
                <View
                  key={card.index}
                  style={[
                    styles.card,
                    {
                      width: cardWidth,
                      backgroundColor: colors.bg.sunken,
                      borderColor: card.index === selected ? colors.accent.border : "transparent",
                    },
                  ]}
                >
                  <SpotBody card={card} anchorName={node.anchor?.name} selected={card.index === selected} run={run} />
                </View>
              ))}
            </Animated.ScrollView>
          </StripHold>
          {many ? <Dots count={cards.length} selected={selected} /> : <View style={styles.dots} />}
        </>
      ) : (
        <View style={{ height: mapHeight }} />
      )}
    </View>
  );
}

/** The map and its pins: the camera leans from the middle of every pin toward the selected one, so a choice is followed without losing the rest. */
function MapArea({
  node,
  cards,
  edgeOrigin,
  selected,
  onSelect,
  width,
  height,
  interactive,
}: {
  node: MapNode;
  cards: readonly SpotCard[];
  edgeOrigin: string;
  selected: number;
  onSelect: (index: number) => void;
  width: number;
  height: number;
  interactive: boolean;
}) {
  const { scheme } = useTheme();
  const points = useMemo(() => pinsOf(cards).map((pin) => ({ index: pin.index, at: pointOf(pin.at) })), [cards]);
  const anchor = anchorPoint(node.anchor);
  const focus = points.find((point) => point.index === selected)?.at ?? points[0]?.at;
  const view = useMemo<MapView | undefined>(
    () =>
      focus === undefined
        ? undefined
        : leanFit([...points.map((point) => point.at), ...(anchor === undefined ? [] : [anchor])], focus, points.length > 1 ? 0.3 : 1, width, height, FIT_PAD),
    [points, anchor, focus, width, height],
  );
  if (view === undefined) return <View style={{ width, height }} />;
  return (
    <View style={{ width, height }}>
      <MapSurface
        view={view}
        points={points}
        {...(anchor === undefined ? {} : { anchor })}
        styleUrl={`${edgeOrigin}/v1/map/style/${scheme}.json`}
        scheme={scheme}
        interactive={interactive}
        width={width}
        height={height}
        renderPin={(index) => {
          const card = cards.find((each) => each.index === index);
          return (
            <Pin
              letter={card?.letter ?? ""}
              selected={index === selected}
              label={`${card?.letter ?? ""}, ${card?.spot.name ?? ""}`}
              onPress={() => onSelect(index)}
            />
          );
        }}
        renderAnchor={() => <AnchorDot name={node.anchor?.name ?? ""} />}
        onPin={onSelect}
      />
      <Text variant="caption2" color="tertiary" style={styles.credit} pointerEvents="none">
        © OpenStreetMap
      </Text>
    </View>
  );
}

function Dots({ count, selected }: { count: number; selected: number }) {
  const { colors } = useTheme();
  return (
    <View style={styles.dots} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      {Array.from({ length: count }, (_, i) => (
        <View
          key={i}
          style={{ width: i === selected ? 16 : 6, height: 6, borderRadius: 3, backgroundColor: i === selected ? colors.accent.solid : colors.border.strong }}
        />
      ))}
    </View>
  );
}

/** One spot's words and actions: used in a pager's card, in the list of a map with no pins, and in the full-screen map's. */
function SpotBody({
  card,
  anchorName,
  selected,
  run,
  compact = false,
}: {
  card: SpotCard;
  anchorName: string | undefined;
  selected: boolean;
  run: Run;
  compact?: boolean;
}) {
  const { colors, scheme } = useTheme();
  const { spot } = card;
  const actions = actionsOf(spot);
  const accent = scheme === "dark" ? "#FF8A63" : "#E5603E";
  const caption = [card.away === undefined || anchorName === undefined ? undefined : t`${card.away} from ${anchorName}`, spot.meta]
    .filter((part) => part !== undefined)
    .join(" · ");
  return (
    <View style={compact ? styles.listBody : styles.cardBody}>
      <View style={styles.head}>
        <View style={[styles.letter, { backgroundColor: selected ? accent : colors.bg.muted }]}>
          <Text variant="subheadline.strong" style={{ color: selected ? "#fff" : colors.text.primary, fontWeight: "700" }}>
            {card.letter}
          </Text>
        </View>
        <View style={styles.flex}>
          <Text variant="title.card" numberOfLines={1}>
            {spot.name}
          </Text>
          <Text variant="caption" color="tertiary" numberOfLines={1}>
            {caption === "" ? spot.address : caption}
          </Text>
        </View>
      </View>
      {spot.note === undefined ? null : (
        <Text variant="subheadline" color="secondary" numberOfLines={compact ? undefined : 2}>
          {spot.note}
        </Text>
      )}
      {caption === "" ? null : (
        <Text variant="footnote" color="secondary" numberOfLines={1} selectable>
          {spot.address}
        </Text>
      )}
      {compact ? null : <View style={styles.flex} />}
      <View style={styles.actions}>
        <Chip icon={ICONS.directions} label={t`Directions`} primary flex onPress={() => run.directions(card)} hint={t`Shows the link before it opens`} />
        {actions.book === undefined ? null : (
          <Chip icon={ICONS.book} label={t`Book`} iconOnly onPress={() => run.link(actions.book ?? "")} hint={t`Shows the link before it opens`} />
        )}
        {actions.call === undefined ? null : (
          <Chip icon={ICONS.phone} label={t`Call`} iconOnly onPress={() => run.call(card)} hint={t`Shows the number before it dials`} />
        )}
        {actions.website === undefined ? null : (
          <Chip icon={ICONS.website} label={t`Website`} iconOnly onPress={() => run.link(actions.website ?? "")} hint={t`Shows the link before it opens`} />
        )}
      </View>
      {actions.draft === undefined ? null : (
        <Chip
          icon={ICONS.draft}
          label={actions.draft.label ?? t`Draft a message about this one`}
          flex
          onPress={() => run.draft(actions.draft?.text ?? "")}
          hint={t`Puts the words in the message box, unsent`}
        />
      )}
    </View>
  );
}

function Chip({
  icon,
  label,
  primary,
  flex,
  iconOnly,
  onPress,
  hint,
}: {
  icon: (typeof ICONS)[keyof typeof ICONS];
  label: string;
  primary?: boolean;
  flex?: boolean;
  iconOnly?: boolean;
  onPress: () => void;
  hint: string;
}) {
  const { colors } = useTheme();
  const ink = primary ? "#fff" : colors.accent.text;
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={hint}
      // 36 high, 48 to touch
      hitSlop={6}
      style={[
        styles.chip,
        iconOnly ? styles.chipIcon : null,
        { backgroundColor: primary ? colors.accent.solid : colors.accent.subtle },
        flex ? styles.flexGrow : null,
      ]}
    >
      <SymbolView name={icon} size={15} weight="semibold" tintColor={ink} />
      {iconOnly ? null : (
        <Text variant="button.quiet" numberOfLines={1} style={{ color: ink, fontWeight: "600" }}>
          {label}
        </Text>
      )}
    </Pressable>
  );
}

/** The map over the whole window: pan and zoom it, and the cards below as the card has them. */
function FullMap({
  node,
  cards,
  edgeOrigin,
  selected,
  onSelect,
  run,
  onClose,
}: {
  node: MapNode;
  cards: readonly SpotCard[];
  edgeOrigin: string;
  selected: number;
  onSelect: (index: number) => void;
  run: Run;
  onClose: () => void;
}) {
  const { colors } = useTheme();
  const { width, height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const card = cards.find((each) => each.index === selected) ?? cards[0];
  return (
    <Modal visible animationType="slide" presentationStyle="fullScreen" onRequestClose={onClose} supportedOrientations={["portrait", "landscape"]}>
      <View style={[styles.full, { backgroundColor: colors.bg.canvas }]}>
        <MapArea node={node} cards={cards} edgeOrigin={edgeOrigin} selected={selected} onSelect={onSelect} width={width} height={height} interactive />
        <Pressable
          onPress={onClose}
          accessibilityRole="button"
          accessibilityLabel={t`Close the map`}
          hitSlop={8}
          style={[styles.round, styles.closeFull, { backgroundColor: colors.bg.chrome, top: insets.top + 10 }]}
        >
          <SymbolView name={ICONS.close} size={15} weight="semibold" tintColor={colors.text.primary} />
        </Pressable>
        {card === undefined ? null : (
          <View style={[styles.sheet, { backgroundColor: colors.bg.surface, paddingBottom: insets.bottom + 12 }]}>
            <View style={styles.fullTabs}>
              {cards.map((each) => (
                <Pressable
                  key={each.index}
                  onPress={() => onSelect(each.index)}
                  accessibilityRole="button"
                  accessibilityLabel={`${each.letter}, ${each.spot.name}`}
                  accessibilityState={{ selected: each.index === selected }}
                  hitSlop={6}
                  style={[styles.tab, { backgroundColor: each.index === selected ? colors.accent.solid : colors.bg.muted }]}
                >
                  <Text variant="subheadline.strong" style={{ color: each.index === selected ? "#fff" : colors.text.primary }}>
                    {each.letter}
                  </Text>
                </Pressable>
              ))}
            </View>
            <SpotBody card={card} anchorName={node.anchor?.name} selected run={run} compact />
          </View>
        )}
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  clip: { overflow: "hidden" },
  title: { paddingHorizontal: 16, paddingTop: 12, paddingBottom: 8 },
  flex: { flex: 1 },
  flexGrow: { flexGrow: 1 },
  flexNone: { flexGrow: 0 },
  cards: { paddingHorizontal: PAD, paddingTop: 12, gap: GAP },
  card: { minHeight: 204, borderRadius: radius.row, borderWidth: 1.5, overflow: "hidden" },
  cardBody: { flex: 1, padding: 12, gap: 6 },
  listBody: { padding: 14, gap: 6 },
  head: { flexDirection: "row", alignItems: "center", gap: 10 },
  letter: { width: 28, height: 28, borderRadius: 14, alignItems: "center", justifyContent: "center" },
  actions: { flexDirection: "row", gap: 8, flexWrap: "wrap" },
  chip: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6, height: 36, paddingHorizontal: 14, borderRadius: radius.full },
  chipIcon: { width: 36, paddingHorizontal: 0 },
  dots: { flexDirection: "row", justifyContent: "center", gap: 6, paddingVertical: 10, minHeight: 26 },
  round: {
    position: "absolute",
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: "center",
    justifyContent: "center",
    boxShadow: "0 1px 4px rgba(0,0,0,.25)",
  },
  closeFull: { right: 12 },
  credit: { position: "absolute", left: 8, bottom: 4, opacity: 0.8 },
  full: { flex: 1 },
  sheet: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    borderTopLeftRadius: radius.card,
    borderTopRightRadius: radius.card,
    boxShadow: "0 -2px 12px rgba(0,0,0,.18)",
    paddingTop: 12,
  },
  fullTabs: { flexDirection: "row", gap: 8, paddingHorizontal: 14, paddingBottom: 4 },
  tab: { width: 36, height: 36, borderRadius: 18, alignItems: "center", justifyContent: "center" },
});
