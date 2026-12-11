/**
 * The Journal's charts: the pager that follows a finger from one period to the next, the stacked bars, the legend with its Other that opens, Leo's calendar
 * for a month. A year is the same stacked bars, a bar a month. All of them read the same counts (`Counts`, by group) and tell the screen which unit was tapped.
 */

import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { SymbolView } from "expo-symbols";
import { type ReactNode, useMemo, useRef, useState } from "react";
import { Animated, type LayoutChangeEvent, PanResponder, Platform, StyleSheet, View } from "react-native";
import { radius, typeScale, useTheme, withAlpha } from "@/design";
import { useLanguageUpdates } from "@/i18n/Provider";
import { PressableScale, Text } from "@/ui";
import { useFontScale } from "@/ui/useFontScale";
import { axisScale, axisTicks } from "../items/axis";
import { type AppCounts, type Counts, countIn, GROUP_BY, namedApps, type Slice, stackOrder, totalOf } from "../items/groups";
import { dateOf, daysOfMonth, dow, dowNames, monthName, type Range, shift } from "../items/span";
import { type Bucket, bucketLabel, thingsWords } from "../items/view";
import { type AppNames, appWords } from "../items/words";
import { GroupGlyph, useHue } from "./look";
import { useNav } from "./nav";

// ── the pager: swipe the chart to the period before or after, and the neighbours are already drawn
const GAP = 24;
const SWIPE_FROM = 12;
const monthYear = (day: string) => {
  const [month, year] = [monthName(Number(day.slice(5, 7)) - 1), day.slice(0, 4)];
  return t`${month} ${year}`;
};

const dayCell = (day: string, things: string, today: boolean) => {
  const [month, date] = [monthName(Number(day.slice(5, 7)) - 1), dateOf(day)];
  return today ? t`${month} ${date}: ${things}, today` : t`${month} ${date}: ${things}`;
};

export function Pager({ range, day, render }: { range: Range; day: string; render: (day: string) => ReactNode }) {
  const nav = useNav();
  const [w, setW] = useState(0);
  const x = useRef(new Animated.Value(0)).current;
  const live = useRef({ w, later: nav.canLater, step: nav.step });
  live.current = { w, later: nav.canLater, step: nav.step };
  const pan = useMemo(
    () =>
      PanResponder.create({
        onMoveShouldSetPanResponder: (_, g) => Math.abs(g.dx) > SWIPE_FROM && Math.abs(g.dx) > Math.abs(g.dy) * 1.6,
        onMoveShouldSetPanResponderCapture: (_, g) => Math.abs(g.dx) > SWIPE_FROM && Math.abs(g.dx) > Math.abs(g.dy) * 1.6,
        onPanResponderTerminationRequest: () => false,
        // past Today the pane gives only a little: there is nothing later
        onPanResponderMove: (_, g) => x.setValue(!live.current.later && g.dx < 0 ? g.dx * 0.25 : g.dx),
        onPanResponderRelease: (_, g) => {
          const { w: W, later, step } = live.current;
          const dir = g.dx < -W * 0.2 && later ? 1 : g.dx > W * 0.2 ? -1 : 0;
          if (dir === 0) {
            Animated.timing(x, { toValue: 0, duration: 160, useNativeDriver: false }).start();
            return;
          }
          Animated.timing(x, { toValue: dir === 1 ? -(W + GAP) : W + GAP, duration: 180, useNativeDriver: false }).start(() => {
            step(dir as 1 | -1);
            x.setValue(0);
          });
        },
      }),
    [x],
  );
  const onLayout = (e: LayoutChangeEvent) => setW(Math.round(e.nativeEvent.layout.width));
  return (
    <View onLayout={onLayout} style={[{ overflow: "hidden" }, WEB_PAN]} {...pan.panHandlers}>
      <Animated.View style={{ transform: [{ translateX: x }] }}>
        {/* this span is in the flow and sets the height; the ones either side wait just out of view, so a neighbour with longer words leaves no gap */}
        <View>{render(day)}</View>
        {w ? (
          <>
            <View
              style={{ position: "absolute", top: 0, left: -(w + GAP), width: w }}
              accessibilityElementsHidden
              importantForAccessibility="no-hide-descendants"
              pointerEvents="none"
            >
              {render(shift(range, day, -1))}
            </View>
            {nav.canLater ? (
              <View
                style={{ position: "absolute", top: 0, left: w + GAP, width: w }}
                accessibilityElementsHidden
                importantForAccessibility="no-hide-descendants"
                pointerEvents="none"
              >
                {render(shift(range, day, 1))}
              </View>
            ) : null}
          </>
        ) : null}
      </Animated.View>
    </View>
  );
}
const WEB_PAN = Platform.OS === "web" ? ({ touchAction: "pan-y" } as unknown as object) : null;

// ── bars
const NICE = [1, 2, 3, 4, 5, 6, 8, 10, 12, 15, 20, 25, 30, 40, 50, 60, 80, 100, 120, 150, 200, 250, 300, 400, 500, 600, 800, 1000, 1500, 2000];
const nice = (n: number) => NICE.find((v) => v >= n) ?? n;

export function StackedBars({
  list,
  slices,
  height = 96,
  max,
  solo,
  picked,
  onBar,
  nowAt,
}: {
  list: readonly Bucket[];
  slices: readonly Slice[];
  height?: number;
  max?: number;
  solo?: string;
  picked?: string;
  onBar?: (bucket: Bucket) => void;
  /** Where "Now" falls across a Day chart, 0 to 1. */
  nowAt?: number;
}) {
  const { colors } = useTheme();
  const hue = useHue();
  const order = stackOrder(slices);
  const top = max ?? nice(Math.max(1, ...list.map((b) => totalOf(b.counts))));
  const gap = list.length > 20 ? 2 : list.length > 10 ? 3 : 6;
  const hourly = list[0]?.hour !== undefined;
  // the words under the bars: placed in points from the chart's own width and the text size, so "Now" and an hour never share a place (../items/axis.ts)
  const [axisW, setAxisW] = useState(0);
  const scale = axisScale(useFontScale(), typeScale.caption2.maxFontSizeMultiplier);
  const axis = useMemo(
    () =>
      axisTicks(
        list.flatMap((b, i) =>
          b.label ? [{ id: b.id, at: (i + 0.5) / list.length, text: b.label, align: hourly ? ("start" as const) : ("middle" as const) }] : [],
        ),
        { width: axisW, scale, ...(nowAt === undefined ? {} : { now: nowAt }) },
      ),
    [list, hourly, axisW, scale, nowAt],
  );
  const placed = useMemo(() => new Map(axis.shown.map((p) => [p.id, p.left])), [axis]);
  return (
    <View>
      <View style={{ height, flexDirection: "row", alignItems: "flex-end", gap }}>
        <View
          pointerEvents="none"
          style={{ position: "absolute", left: 0, right: 0, top: 0, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.separator }}
        />
        <View
          pointerEvents="none"
          style={{
            position: "absolute",
            left: 0,
            right: 0,
            top: height / 2,
            borderTopWidth: StyleSheet.hairlineWidth,
            borderTopColor: colors.separator,
            opacity: 0.6,
          }}
        />
        {list.map((b) => {
          const t = totalOf(b.counts);
          return (
            <PressableScale
              key={b.id}
              disabled={onBar === undefined || b.future === true}
              onPress={() => onBar?.(b)}
              accessibilityRole="button"
              accessibilityLabel={bucketLabel(b)}
              accessibilityState={{ selected: picked === b.id }}
              containerStyle={{ flex: 1, height, justifyContent: "flex-end" }}
              style={{ alignItems: "stretch", justifyContent: "flex-end", height, opacity: picked && picked !== b.id ? 0.4 : 1 }}
              pressScale="pressLarge"
            >
              {t === 0 ? (
                <View style={{ height: 3, borderRadius: 1.5, backgroundColor: b.future ? "transparent" : colors.border.subtle }} />
              ) : (
                <View style={{ borderTopLeftRadius: 4, borderTopRightRadius: 4, overflow: "hidden", justifyContent: "flex-end", gap: 1 }}>
                  {[...order].reverse().map((slice) => {
                    const n = countIn(b.counts, slice);
                    if (n === 0) return null;
                    const dim = solo !== undefined && solo !== slice.id && !(slice.members as readonly string[] | undefined)?.includes(solo);
                    return (
                      <View key={slice.id} style={{ height: Math.max(2, (n / top) * (height - 2)), backgroundColor: hue(slice.id), opacity: dim ? 0.22 : 1 }} />
                    );
                  })}
                </View>
              )}
            </PressableScale>
          );
        })}
      </View>
      {nowAt !== undefined ? (
        <View pointerEvents="none" style={{ position: "absolute", left: `${nowAt * 100}%`, top: 0, height, width: 1.5, backgroundColor: colors.accent.text }} />
      ) : null}
      <View style={{ height: 16, marginTop: 5 }} onLayout={(e) => setAxisW(Math.round(e.nativeEvent.layout.width))}>
        {list.map((b) => {
          const at = placed.get(b.id);
          return b.label && at !== undefined ? (
            <Text key={b.id} variant="caption2" color="tertiary" numberOfLines={1} style={{ position: "absolute", left: at }}>
              {b.label}
            </Text>
          ) : null;
        })}
        {axis.now !== undefined ? (
          <Text variant="caption2" numberOfLines={1} style={{ position: "absolute", left: axis.now.left, color: colors.accent.text, fontWeight: "700" }}>
            <Trans>Now</Trans>
          </Text>
        ) : null}
      </View>
      <Text
        variant="caption2"
        color="tertiary"
        style={{ position: "absolute", right: 0, top: -14, fontVariant: ["tabular-nums"] }}
        accessibilityElementsHidden
        importantForAccessibility="no"
      >
        {top}
      </Text>
    </View>
  );
}

// ── legend: the groups of the period; Other opens to say what it holds
export function Legend({ slices, totals, apps, names }: { slices: readonly Slice[]; totals: Counts; apps: AppCounts; names: AppNames }) {
  useLanguageUpdates();
  const nav = useNav();
  const { colors } = useTheme();
  const hue = useHue();
  const [open, setOpen] = useState(false);
  const sorted = [...slices].sort((a, b) => (a.id === "other" ? 1 : b.id === "other" ? -1 : b.n - a.n));
  const other = sorted.find((s) => s.id === "other");
  // the apps inside Apps, named where the group is drawn (its own chip, or Other when it is folded there)
  const appsShown = sorted.some((s) => s.id === "app") || (open && other?.members?.includes("app") === true);
  const named = namedApps(apps, totals.app ?? 0);
  return (
    <View style={{ gap: 6 }}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
        {sorted.map((s) => {
          const on = nav.solo === s.id;
          return (
            <PressableScale
              key={s.id}
              onPress={() => (s.id === "other" ? setOpen((o) => !o) : nav.setSolo(on ? undefined : s.id))}
              accessibilityRole="button"
              accessibilityLabel={`${GROUP_BY[s.id].name}, ${s.n}`}
              accessibilityHint={
                s.id === "other" ? (open ? t`Hides what is in Other` : t`Shows what is in Other`) : on ? t`Shows every group again` : t`Lights only this group`
              }
              accessibilityState={s.id === "other" ? { expanded: open } : { selected: on }}
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 6,
                height: 30,
                paddingLeft: 5,
                paddingRight: 10,
                borderRadius: radius.full,
                backgroundColor: on ? withAlpha(hue(s.id), 0.2) : colors.bg.sunken,
                borderWidth: on ? 1 : 0,
                borderColor: hue(s.id),
              }}
            >
              {s.id === "other" ? (
                <View style={{ width: 18, height: 18, borderRadius: 5.4, backgroundColor: hue("other"), alignItems: "center", justifyContent: "center" }}>
                  <Text variant="caption.strong" style={{ color: "#fff", lineHeight: 12 }}>
                    {s.members?.length}
                  </Text>
                </View>
              ) : (
                <GroupGlyph id={s.id} size={18} />
              )}
              <Text variant="footnote" style={{ fontWeight: "600" }}>
                {GROUP_BY[s.id].short}
              </Text>
              <Text variant="footnote" color="tertiary" style={{ fontVariant: ["tabular-nums"] }}>
                {s.n}
              </Text>
            </PressableScale>
          );
        })}
      </View>
      {open && other?.members ? (
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 10, paddingLeft: 4 }}>
          {other.members.map((id) => (
            <View key={id} style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
              <GroupGlyph id={id} size={14} />
              <Text variant="caption2" color="secondary" style={{ fontWeight: "600" }}>
                {GROUP_BY[id].short} {totals[id] ?? 0}
              </Text>
            </View>
          ))}
        </View>
      ) : null}
      {appsShown && named.list.length > 0 ? (
        <View
          style={{ flexDirection: "row", flexWrap: "wrap", gap: 10, paddingLeft: 4 }}
          accessibilityLabel={t`In apps: ${appWords(apps, totals.app ?? 0, names)}`}
        >
          <Text variant="caption2" color="tertiary" style={{ fontWeight: "600" }}>
            <Trans>In Apps</Trans>
          </Text>
          {named.list.map((a) => (
            <Text key={a.id} variant="caption2" color="secondary" style={{ fontWeight: "600" }}>
              {names(a.id) ?? t`An app`} {a.n}
            </Text>
          ))}
          {named.rest > 0 ? (
            <Text variant="caption2" color="tertiary" style={{ fontWeight: "600" }}>
              {t`and ${{ rest: named.rest }} more`}
            </Text>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

// ── a month as Leo's calendar: a tile a day with its number and count, the day's mix at its foot, volume in four steps of one tint
export function CalendarMonth({
  day,
  slices,
  countsOf,
  today,
  onDay,
  solo,
  tileH = 42,
}: {
  day: string;
  slices: readonly Slice[];
  countsOf: (day: string) => Counts;
  today: string;
  onDay: (day: string) => void;
  solo?: string;
  tileH?: number;
}) {
  const { colors } = useTheme();
  const hue = useHue();
  const days = daysOfMonth(day);
  const cells: (string | null)[] = [...Array.from({ length: dow(days[0] ?? day) }, () => null), ...days];
  while (cells.length % 7) cells.push(null);
  const value = (d: string) => (solo ? (countsOf(d)[solo as keyof Counts] ?? 0) : totalOf(countsOf(d)));
  const sorted = days
    .map(value)
    .filter((v) => v > 0)
    .sort((a, b) => a - b);
  const order = stackOrder(slices);
  return (
    <View style={{ gap: 4 }} accessibilityLabel={monthYear(day)}>
      <View style={{ flexDirection: "row", gap: 4 }} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
        {dowNames().map((d) => (
          <Text key={d} variant="caption2" color="tertiary" style={{ flex: 1, textAlign: "center" }}>
            {d.slice(0, 1)}
          </Text>
        ))}
      </View>
      {Array.from({ length: cells.length / 7 }, (_, r) => (
        <View key={r} style={{ flexDirection: "row", gap: 4 }}>
          {cells.slice(r * 7, r * 7 + 7).map((d, c) => {
            if (d === null) return <View key={c} style={{ flex: 1, height: tileH }} />;
            const counts = countsOf(d);
            const t = totalOf(counts);
            const v = value(d);
            const future = d > today;
            const step = v === 0 ? 0 : 1 + Math.min(3, Math.floor((sorted.filter((x) => x < v).length / Math.max(1, sorted.length)) * 4));
            const wash = v === 0 ? "transparent" : withAlpha(solo ? hue(solo as Slice["id"]) : colors.accent.text, [0, 0.1, 0.2, 0.34, 0.5][step] ?? 0.5);
            const isToday = d === today;
            return (
              <PressableScale
                key={c}
                disabled={future}
                onPress={() => onDay(d)}
                accessibilityRole="button"
                accessibilityLabel={dayCell(d, thingsWords(t), isToday)}
                containerStyle={{ flex: 1, height: tileH }}
                style={{
                  height: tileH,
                  borderRadius: 10,
                  backgroundColor: future ? "transparent" : wash,
                  borderWidth: isToday ? 1.5 : StyleSheet.hairlineWidth,
                  borderColor: isToday ? colors.accent.text : future ? "transparent" : colors.border.subtle,
                  padding: 4,
                  justifyContent: "space-between",
                  opacity: future ? 0.45 : 1,
                }}
              >
                <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "baseline" }}>
                  <Text
                    variant="footnote"
                    style={{ fontWeight: isToday ? "700" : "600", fontVariant: ["tabular-nums"], color: isToday ? colors.accent.text : colors.text.primary }}
                  >
                    {dateOf(d)}
                  </Text>
                  {t > 0 ? (
                    <Text variant="caption2" color="secondary" style={{ fontVariant: ["tabular-nums"] }}>
                      {t}
                    </Text>
                  ) : null}
                </View>
                <View style={{ height: 4, flexDirection: "row", borderRadius: 2, overflow: "hidden", gap: 1 }}>
                  {order.map((slice) => {
                    const n = countIn(counts, slice);
                    return n > 0 ? (
                      <View key={slice.id} style={{ flex: n, backgroundColor: hue(slice.id), opacity: solo && solo !== slice.id ? 0.25 : 1 }} />
                    ) : null;
                  })}
                </View>
              </PressableScale>
            );
          })}
        </View>
      ))}
    </View>
  );
}

export function Chevron({ color, size = 12 }: { color: string; size?: number }) {
  return <SymbolView name={{ ios: "chevron.right", android: "chevron_right", web: "chevron_right" }} size={size} weight="semibold" tintColor={color} />;
}
