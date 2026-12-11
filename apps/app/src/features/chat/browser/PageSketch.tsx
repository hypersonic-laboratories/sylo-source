/**
 * PageSketch: one page of a site, drawn as a clean wireframe from its spec (./pages): the brand band
 * in the site's letter-disc fill, real labels, fields, buttons, checks, lists. A picture of the page,
 * not the app's UI: every size is the page's own times `width / PAGE_W`, so the card's thumbnail and
 * the full view draw the same page at their own scale.
 *
 *   <PageSketch page={page} geo={geo} width={354} state={state} />                     // watching
 *   <PageSketch … typing={{ field: 'ref', count: 3 }} pressed={{ block: 'find', key: 2 }} />
 *   <PageSketch … drive={{ onPress, onTap, error }} />                                 // you have the wheel
 *
 * - Theme-aware paper: white in light, a lit dark grey in dark (a site in its dark theme), so the
 *   sketch never glares out of the dark chat. Ink on the brand fill stays near-black in both themes
 *   (`material.text.onLight`: the pastel fills are light in both).
 * - Text inside the page doesn't follow Dynamic Type: it's a picture of a page at the page's own
 *   size, like the stream it stands in for. The chrome around it (the live line, the bar, the
 *   buttons) scales; while you drive, every control here is a real accessible control.
 * - Watching, the whole page is one accessible element ("Live view of Sylo’s browser: Check in").
 * - A press lands as a beat (scale .96 and back, 220 ms; Reduce Motion: a dim and back); a tick draws
 *   its check (260 ms `out`; Reduce Motion: it appears); the block Sylo reads gets a soft accent wash.
 */

import { t } from "@lingui/core/macro";
import { SymbolView, type SymbolViewProps } from "expo-symbols";
import { useEffect, useMemo } from "react";
import { type GestureResponderEvent, Pressable, type PressableProps, StyleSheet, View } from "react-native";
import Animated, { useAnimatedProps, useSharedValue, withTiming } from "react-native-reanimated";
import Svg, { Path } from "react-native-svg";
import {
  type Colors,
  cssEase,
  ease,
  material,
  ms,
  type Style,
  type TextStyleProp,
  type TypeToken,
  typeScale,
  useReducedMotion,
  useTheme,
  withAlpha,
} from "@/design";
import { useLanguageUpdates } from "@/i18n/Provider";
import { seeded } from "@/mock/build";
import { ariaState, siteFill, Text } from "@/ui";
import {
  type Block,
  FIELD_LABEL_H,
  LINE,
  LIST_LABEL_H,
  linkTo,
  PAGE_PAD,
  PAGE_W,
  type PageLayout,
  type PageSpec,
  type Rect,
  ROW_H,
  type SketchState,
  shownValue,
} from "./pages";

export type SketchTarget = { block: string; item?: string };
export type SketchDrive = {
  /** A control on the page was pressed (at: where, in page units). */
  onPress: (target: SketchTarget, at: { x: number; y: number }) => void;
  /** Anywhere else on the page (the tap still lands: a ripple, nothing happens). */
  onTap: (at: { x: number; y: number }) => void;
  /** A field the page refused (its own words, under it). */
  error?: { field: string; text: string } | null;
};

export type PageSketchProps = {
  page: PageSpec;
  geo: PageLayout;
  /** Screen points; the page's scale is width / PAGE_W. */
  width: number;
  state: SketchState;
  /** A field mid-typing: how many of its characters show yet. */
  typing?: { field: string; count: number } | null;
  /** The press landing (re-key `key` to play the beat again). */
  pressed?: { block: string; item?: string; key: number } | null;
  /** You have the wheel: the page's controls are live. */
  drive?: SketchDrive;
  /** Fill at least this tall (the view's frame). */
  minHeight?: number;
  /** Watching: the page is one element with this label. */
  label?: string;
};

const PRESS_BEAT = { "0%": { transform: [{ scale: 1 }] }, "40%": { transform: [{ scale: 0.96 }] }, "100%": { transform: [{ scale: 1 }] } };
const PRESS_DIM = { "0%": { opacity: 1 }, "40%": { opacity: 0.55 }, "100%": { opacity: 1 } };
const WASH_IN = { from: { opacity: 0 }, to: { opacity: 1 } };

export function PageSketch({ page, geo, width, state, typing, pressed, drive, minHeight = 0, label }: PageSketchProps) {
  const { colors, isDark } = useTheme();
  const reduced = useReducedMotion();
  const k = width / PAGE_W;
  const fill = siteFill(page.domain);
  const pal = useMemo(
    () => ({
      page: pagePaper(colors, isDark),
      ink: colors.text.primary,
      soft: colors.text.secondary,
      faint: colors.text.tertiary,
      bar: colors.bg.muted,
      line: colors.separator,
      field: colors.bg.surface,
      edge: colors.border.default,
      notice: isDark ? colors.bg.muted : colors.bg.sunken,
      focus: colors.accent.solid,
      danger: colors.status.dangerText,
      brand: fill,
      onBrand: material.text.onLight,
      chosen: withAlpha(fill, isDark ? 0.22 : 0.32),
      wash: colors.accent.subtle,
      washEdge: colors.accent.border,
      success: colors.status.successSubtle,
      successText: colors.status.successText,
    }),
    [colors, isDark, fill],
  );
  const height = Math.max(geo.height * k, minHeight);

  const beat = (id: string, item?: string): Style | null =>
    pressed && pressed.block === id && pressed.item === item && pressed.key > 0
      ? ({ animationName: reduced ? PRESS_DIM : PRESS_BEAT, animationDuration: ms(220), animationTimingFunction: cssEase.out } as unknown as Style)
      : null;
  // a new press re-keys the block, so its beat plays again
  const beatKey = (id: string, item?: string) => (pressed && pressed.block === id && pressed.item === item ? `p${pressed.key}` : "p");

  const at = (r: Rect): Style => ({ position: "absolute", left: r.x * k, top: r.y * k, width: r.w * k, height: r.h * k });
  const tapAt = (r: Rect, e: GestureResponderEvent) => ({ x: r.x + e.nativeEvent.locationX / k, y: r.y + e.nativeEvent.locationY / k });

  const blocks = page.blocks.map((b) => {
    const r = geo.rects[b.id];
    if (!r) return null;
    switch (b.kind) {
      case "nav":
        return (
          <View key={b.id} style={[at(r), styles.nav, { backgroundColor: pal.brand, paddingHorizontal: PAGE_PAD * k }]}>
            <T token="headline" k={k} size={16} line={20} weight="700" color={pal.onBrand} numberOfLines={1} style={styles.flex}>
              {page.brand}
            </T>
            <View style={{ gap: 4 * k }}>
              {[0, 1, 2].map((i) => (
                <View key={i} style={{ width: 18 * k, height: 2 * k, borderRadius: k, backgroundColor: pal.onBrand, opacity: 0.75 }} />
              ))}
            </View>
          </View>
        );
      case "heading":
        return (
          <View key={b.id} style={at(r)}>
            {state.read === b.id ? <Wash k={k} pal={pal} /> : null}
            <T token={b.size === "m" ? "headline" : "title.2"} k={k} weight="700" color={pal.ink} numberOfLines={b.lines ?? 1}>
              {b.text}
            </T>
          </View>
        );
      case "text":
        return (
          <View key={b.id} style={at(r)}>
            {state.read === b.id ? <Wash k={k} pal={pal} /> : null}
            {b.text ? (
              <T token="footnote" k={k} color={pal.soft} numberOfLines={b.lines ?? 1}>
                {b.text}
              </T>
            ) : (
              <Bars lines={b.lines ?? 1} k={k} color={pal.bar} seed={`${page.url}#${b.id}`} />
            )}
          </View>
        );
      case "field":
        return <Field key={b.id} b={b} r={r} k={k} pal={pal} at={at} page={page} state={state} typing={typing} drive={drive} tapAt={tapAt} />;
      case "button": {
        const box = (
          <Animated.View
            key={beatKey(b.id)}
            style={[
              styles.center,
              { height: r.h * k, borderRadius: 10 * k, borderCurve: "continuous" },
              b.primary ? { backgroundColor: pal.brand } : { borderWidth: 1, borderColor: pal.edge },
              beat(b.id),
            ]}
          >
            <T token="subheadline.strong" k={k} weight="600" color={b.primary ? pal.onBrand : pal.ink} numberOfLines={1}>
              {b.label}
            </T>
          </Animated.View>
        );
        return drive ? (
          <Pressable
            key={b.id}
            style={pressStyle(at(r))}
            onPress={(e) => drive.onPress({ block: b.id }, tapAt(r, e))}
            accessibilityRole="button"
            accessibilityLabel={b.label}
          >
            {box}
          </Pressable>
        ) : (
          <View key={b.id} style={at(r)}>
            {box}
          </View>
        );
      }
      case "checkbox":
        return (
          <Check
            key={b.id}
            b={b}
            r={r}
            k={k}
            pal={pal}
            at={at}
            on={!!state.checked[b.id]}
            beat={beat(b.id)}
            beatKey={beatKey(b.id)}
            drive={drive}
            tapAt={tapAt}
          />
        );
      case "list":
        return (
          <List key={b.id} b={b} r={r} k={k} pal={pal} at={at} geo={geo} page={page} state={state} beat={beat} beatKey={beatKey} drive={drive} tapAt={tapAt} />
        );
      case "image":
        return (
          <View
            key={b.id}
            style={[
              at(r),
              styles.center,
              { borderRadius: 10 * k, borderCurve: "continuous", backgroundColor: b.look === "code" ? "transparent" : pal.bar, gap: 6 * k },
            ]}
          >
            {state.read === b.id ? <Wash k={k} pal={pal} /> : null}
            {b.look === "code" ? (
              <Code size={r.h * k} color={pal.ink} seed={page.url} />
            ) : (
              <>
                <SymbolView name={PHOTO} size={22 * k} tintColor={pal.faint} />
                <T token="caption" k={k} color={pal.faint} numberOfLines={1}>
                  {b.label}
                </T>
              </>
            )}
          </View>
        );
      case "notice": {
        const done = b.tone === "done";
        return (
          <View
            key={b.id}
            style={[at(r), styles.notice, { backgroundColor: done ? pal.success : pal.notice, borderRadius: 10 * k, padding: 11 * k, gap: 8 * k }]}
          >
            {state.read === b.id ? <Wash k={k} pal={pal} /> : null}
            <SymbolView name={done ? DONE : INFO} size={14 * k} tintColor={done ? pal.successText : pal.soft} style={{ marginTop: 2 * k }} />
            <T token="footnote" k={k} color={done ? pal.successText : pal.soft} numberOfLines={b.lines ?? 1} style={styles.flex}>
              {b.text}
            </T>
          </View>
        );
      }
    }
  });

  const paper = (
    <View style={[{ width, height, backgroundColor: pal.page }]}>
      {drive ? (
        // the page under the controls: a tap here still lands (a ripple), nothing else happens
        <Pressable
          style={StyleSheet.absoluteFill}
          onPress={(e) => drive.onTap({ x: e.nativeEvent.locationX / k, y: e.nativeEvent.locationY / k })}
          accessible={false}
        />
      ) : null}
      {blocks}
    </View>
  );
  if (drive) return paper;
  return (
    <View accessible accessibilityRole="image" accessibilityLabel={label ?? page.title}>
      <View importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
        {paper}
      </View>
    </View>
  );
}

/** The page's paper: white in light, a lit dark grey in dark (a site in its dark theme). The card's window fades into it. */
export function pagePaper(colors: Colors, isDark: boolean): string {
  return isDark ? colors.bg.surfaceRaised : colors.bg.surface;
}

// ───────────────────────────────────────── pieces

type Pal = {
  page: string;
  ink: string;
  soft: string;
  faint: string;
  bar: string;
  line: string;
  field: string;
  edge: string;
  notice: string;
  focus: string;
  danger: string;
  brand: string;
  onBrand: string;
  chosen: string;
  wash: string;
  washEdge: string;
  success: string;
  successText: string;
};

const PHOTO: SymbolViewProps["name"] = { ios: "photo", android: "image", web: "image" };
const INFO: SymbolViewProps["name"] = { ios: "info.circle", android: "info", web: "info" };
const DONE: SymbolViewProps["name"] = { ios: "checkmark.circle.fill", android: "check_circle", web: "check_circle" };
const CHEVRON: SymbolViewProps["name"] = { ios: "chevron.right", android: "chevron_right", web: "chevron_right" };
const SHIELD: SymbolViewProps["name"] = { ios: "checkmark.shield", android: "verified_user", web: "verified_user" };

/** Page text: a type token at the page's scale (never Dynamic Type: it's a picture of the page). */
function T({
  token,
  k,
  size,
  line,
  weight,
  color,
  style,
  children,
  numberOfLines,
}: {
  token: TypeToken;
  k: number;
  size?: number;
  line?: number;
  weight?: "400" | "500" | "600" | "700";
  color: string;
  style?: TextStyleProp;
  children: string;
  numberOfLines?: number;
}) {
  const t = typeScale[token];
  return (
    <Text
      variant={token}
      allowFontScaling={false}
      numberOfLines={numberOfLines}
      style={[
        { fontSize: (size ?? t.fontSize) * k, lineHeight: (line ?? t.lineHeight) * k, color },
        t.letterSpacing ? { letterSpacing: t.letterSpacing * k } : null,
        weight ? { fontWeight: weight } : null,
        style,
      ]}
    >
      {children}
    </Text>
  );
}

/** The soft wash on the block Sylo is reading. */
function Wash({ k, pal }: { k: number; pal: Pal }) {
  return (
    <Animated.View
      pointerEvents="none"
      style={[
        styles.wash,
        { top: -5 * k, bottom: -5 * k, left: -7 * k, right: -7 * k, borderRadius: 10 * k, backgroundColor: pal.wash, borderColor: pal.washEdge },
        { animationName: WASH_IN, animationDuration: ms(250), animationFillMode: "both", animationTimingFunction: cssEase.out } as unknown as Style,
      ]}
    />
  );
}

/** Wireframe lines: seeded widths, so a page always draws the same. */
function Bars({ lines, k, color, seed }: { lines: number; k: number; color: string; seed: string }) {
  const widths = useMemo(() => {
    const rand = seeded(hash(seed));
    return Array.from({ length: lines }, (_, i) => (i === lines - 1 && lines > 1 ? 0.45 + rand() * 0.25 : 0.82 + rand() * 0.18));
  }, [lines, seed]);
  return (
    <View>
      {widths.map((w, i) => (
        <View key={i} style={{ height: LINE * k, justifyContent: "center" }}>
          <View style={{ width: `${w * 100}%`, height: 8 * k, borderRadius: 4 * k, backgroundColor: color }} />
        </View>
      ))}
    </View>
  );
}

function Field({
  b,
  r,
  k,
  pal,
  at,
  page,
  state,
  typing,
  drive,
  tapAt,
}: {
  b: Extract<Block, { kind: "field" }>;
  r: Rect;
  k: number;
  pal: Pal;
  at: (r: Rect) => Style;
  page: PageSpec;
  state: SketchState;
  typing?: { field: string; count: number } | null;
  drive?: SketchDrive;
  tapAt: (r: Rect, e: GestureResponderEvent) => { x: number; y: number };
}) {
  useLanguageUpdates();
  const value = state.values[b.id] ?? "";
  const full = shownValue(page, b.id, value);
  const shown = typing && typing.field === b.id ? full.slice(0, typing.count) : full;
  const focused = state.focus === b.id;
  const error = drive?.error?.field === b.id ? drive.error.text : null;
  const box = (
    <>
      <T token="caption.strong" k={k} weight="500" color={pal.soft} numberOfLines={1} style={{ height: (FIELD_LABEL_H - 6) * k }}>
        {b.label}
      </T>
      <View
        style={[
          styles.fieldBox,
          {
            marginTop: 6 * k,
            height: 44 * k,
            borderRadius: 8 * k,
            paddingHorizontal: 12 * k,
            backgroundColor: pal.field,
            borderColor: error ? pal.danger : focused ? pal.focus : pal.edge,
            borderWidth: focused || error ? 2 : 1,
          },
        ]}
      >
        <T token="subheadline" k={k} color={shown ? pal.ink : pal.faint} numberOfLines={1} style={styles.flex}>
          {shown || b.placeholder || ""}
        </T>
      </View>
      {error ? (
        <T token="caption" k={k} color={pal.danger} numberOfLines={1} style={{ position: "absolute", top: (FIELD_LABEL_H + 46) * k, left: 0 }}>
          {error}
        </T>
      ) : null}
    </>
  );
  if (!drive) return <View style={at(r)}>{box}</View>;
  return (
    <Pressable
      style={pressStyle(at(r))}
      onPress={(e) => drive.onPress({ block: b.id }, tapAt(r, e))}
      accessibilityRole="button"
      accessibilityLabel={`${b.label}, ${t`text field`}, ${value ? (b.secret ? t`filled` : value) : t`empty`}`}
      accessibilityHint={t`Then type in the bar below`}
      accessibilityState={{ selected: focused }}
      {...ariaState("button", { selected: focused })}
    >
      {box}
    </Pressable>
  );
}

const AnimatedPath = Animated.createAnimatedComponent(Path);
const CHECK_LEN = 17;

function Check({
  b,
  r,
  k,
  pal,
  at,
  on,
  beat,
  beatKey,
  drive,
  tapAt,
}: {
  b: Extract<Block, { kind: "checkbox" }>;
  r: Rect;
  k: number;
  pal: Pal;
  at: (r: Rect) => Style;
  on: boolean;
  beat: Style | null;
  beatKey: string;
  drive?: SketchDrive;
  tapAt: (r: Rect, e: GestureResponderEvent) => { x: number; y: number };
}) {
  const reduced = useReducedMotion();
  // one number draws the tick: 0 = empty, 1 = drawn (a tick that arrives already on is just there)
  const draw = useSharedValue(on ? 1 : 0);
  useEffect(() => {
    if (!on) {
      draw.set(0);
      return;
    }
    draw.set(reduced ? 1 : withTiming(1, { duration: ms(260), easing: ease.out }));
  }, [on, reduced, draw]);
  const tick = useAnimatedProps(() => ({ strokeDashoffset: CHECK_LEN * (1 - draw.get()) }));
  const s = 26 * k;
  const box = (
    <Animated.View
      key={beatKey}
      style={[
        {
          width: s,
          height: s,
          borderRadius: 6 * k,
          borderCurve: "continuous",
          borderWidth: on ? 0 : 1.5,
          borderColor: pal.edge,
          backgroundColor: on ? pal.brand : pal.field,
        },
        beat,
      ]}
    >
      {on ? (
        <Svg width={s} height={s} viewBox="0 0 26 26">
          <AnimatedPath
            d="M7 13.5 L11 17.5 L19.5 8.5"
            stroke={pal.onBrand}
            strokeWidth={2.4}
            strokeLinecap="round"
            strokeLinejoin="round"
            fill="none"
            strokeDasharray={[CHECK_LEN, CHECK_LEN]}
            animatedProps={tick}
          />
        </Svg>
      ) : null}
    </Animated.View>
  );
  const row = (
    <View
      style={[
        styles.checkRow,
        { gap: 12 * k },
        b.panel ? { flex: 1, paddingHorizontal: 16 * k, borderRadius: 10 * k, borderWidth: 1, borderColor: pal.edge, backgroundColor: pal.field } : null,
      ]}
    >
      {box}
      <T token="subheadline" k={k} color={pal.ink} numberOfLines={1} style={styles.flex}>
        {b.label}
      </T>
      {b.panel ? <SymbolView name={SHIELD} size={18 * k} tintColor={pal.faint} /> : null}
    </View>
  );
  if (!drive) return <View style={[at(r), styles.row]}>{row}</View>;
  return (
    <Pressable
      style={pressStyle([at(r), styles.row])}
      // a plain row is shorter than a finger: its hit area grows to 44 pt
      hitSlop={Math.max(0, (44 - r.h * k) / 2)}
      onPress={(e) => drive.onPress({ block: b.id }, tapAt(r, e))}
      accessibilityRole="checkbox"
      accessibilityLabel={b.label}
      aria-checked={on}
    >
      {row}
    </Pressable>
  );
}

function List({
  b,
  r,
  k,
  pal,
  at,
  geo,
  page,
  state,
  beat,
  beatKey,
  drive,
  tapAt,
}: {
  b: Extract<Block, { kind: "list" }>;
  r: Rect;
  k: number;
  pal: Pal;
  at: (r: Rect) => Style;
  geo: PageLayout;
  page: PageSpec;
  state: SketchState;
  beat: (id: string, item?: string) => Style | null;
  beatKey: (id: string, item?: string) => string;
  drive?: SketchDrive;
  tapAt: (r: Rect, e: GestureResponderEvent) => { x: number; y: number };
}) {
  useLanguageUpdates();
  const rects = geo.items[b.id] ?? {};
  const chips = b.style === "chips";
  const links = b.style === "links";
  return (
    <>
      <View style={at(r)} pointerEvents="none">
        {state.read === b.id ? <Wash k={k} pal={pal} /> : null}
        {b.label ? (
          <T token="caption.strong" k={k} weight="600" color={pal.faint} numberOfLines={1} style={{ height: LIST_LABEL_H * k }}>
            {b.label}
          </T>
        ) : null}
      </View>
      {b.items.map((it, i) => {
        const ir = rects[it.id];
        if (!ir) return null;
        const picked = state.chosen[b.id] === it.id;
        const live = !!drive && (b.choose || chips || links);
        const face = chips ? (
          <Animated.View
            key={beatKey(b.id, it.id)}
            style={[
              styles.center,
              { height: ir.h * k, borderRadius: (ir.h / 2) * k, paddingHorizontal: 10 * k },
              picked ? { backgroundColor: pal.brand } : { borderWidth: 1, borderColor: pal.edge, backgroundColor: pal.field },
              beat(b.id, it.id),
            ]}
          >
            <T token="footnote" k={k} weight="500" color={picked ? pal.onBrand : pal.ink} numberOfLines={1}>
              {it.label}
            </T>
          </Animated.View>
        ) : (
          <Animated.View
            key={beatKey(b.id, it.id)}
            style={[
              styles.listRow,
              { height: ROW_H * k, gap: 10 * k, paddingHorizontal: (picked ? 10 : 0) * k, borderRadius: 8 * k },
              i > 0 && !picked && state.chosen[b.id] !== b.items[i - 1]?.id ? { borderTopWidth: StyleSheet.hairlineWidth, borderColor: pal.line } : null,
              picked ? { backgroundColor: pal.chosen } : null,
              beat(b.id, it.id),
            ]}
          >
            {b.choose ? <Radio on={picked} k={k} pal={pal} /> : null}
            <T token="subheadline" k={k} color={pal.ink} numberOfLines={1} style={styles.flex}>
              {it.label}
            </T>
            {it.detail ? (
              <T token="footnote" k={k} color={pal.soft} numberOfLines={1} style={styles.tabular}>
                {it.detail}
              </T>
            ) : null}
            {links ? <SymbolView name={CHEVRON} size={12 * k} weight="semibold" tintColor={pal.faint} /> : null}
          </Animated.View>
        );
        if (!live)
          return (
            <View key={it.id} style={at(ir)}>
              {face}
            </View>
          );
        return (
          <Pressable
            key={it.id}
            style={pressStyle(at(ir))}
            // chips are 36 tall on the page: their hit area grows to 44 pt
            hitSlop={Math.max(0, (44 - ir.h * k) / 2)}
            onPress={(e) => drive!.onPress({ block: b.id, item: it.id }, tapAt(ir, e))}
            accessibilityRole={b.choose ? "radio" : "link"}
            accessibilityLabel={[it.label, it.detail].filter(Boolean).join(", ")}
            aria-checked={b.choose ? picked : undefined}
            accessibilityHint={b.choose ? undefined : t`Opens ${{ linkTo: linkTo(page, it) }}`}
          >
            {face}
          </Pressable>
        );
      })}
    </>
  );
}

function Radio({ on, k, pal }: { on: boolean; k: number; pal: Pal }) {
  const s = 18 * k;
  return (
    <View
      style={[
        styles.center,
        { width: s, height: s, borderRadius: s / 2, borderWidth: on ? 0 : 1.5, borderColor: pal.edge, backgroundColor: on ? pal.brand : "transparent" },
      ]}
    >
      {on ? <View style={{ width: 7 * k, height: 7 * k, borderRadius: 3.5 * k, backgroundColor: pal.onBrand }} /> : null}
    </View>
  );
}

/** A boarding pass's code: a seeded square of modules with its three finder corners (never a real code). */
function Code({ size, color, seed }: { size: number; color: string; seed: string }) {
  const d = useMemo(() => {
    const n = 25;
    const rand = seeded(hash(seed));
    const finder = (x: number, y: number) => {
      const near = (cx: number, cy: number) => x >= cx && x < cx + 7 && y >= cy && y < cy + 7;
      const corner = near(0, 0) ? [0, 0] : near(n - 7, 0) ? [n - 7, 0] : near(0, n - 7) ? [0, n - 7] : null;
      if (!corner) return null;
      const dx = x - corner[0];
      const dy = y - corner[1];
      const ring = dx === 0 || dy === 0 || dx === 6 || dy === 6;
      const core = dx >= 2 && dx <= 4 && dy >= 2 && dy <= 4;
      return ring || core;
    };
    let p = "";
    for (let y = 0; y < n; y++)
      for (let x = 0; x < n; x++) {
        const f = finder(x, y);
        const on = f === null ? rand() < 0.48 : f;
        if (on) p += `M${x} ${y}h1v1h-1z`;
      }
    return p;
  }, [seed]);
  return (
    <Svg width={size} height={size} viewBox="0 0 25 25">
      <Path d={d} fill={color} />
    </Svg>
  );
}

/** Pressable's style type differs from View's under Expo's web typings (PressableScale casts the same way). */
function pressStyle(style: Style | (Style | null)[]): PressableProps["style"] {
  return style as PressableProps["style"];
}

function hash(s: string) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

const styles = StyleSheet.create({
  flex: { flex: 1, minWidth: 0 },
  center: { alignItems: "center", justifyContent: "center", borderCurve: "continuous" },
  nav: { flexDirection: "row", alignItems: "center", gap: 12 },
  fieldBox: { flexDirection: "row", alignItems: "center", borderCurve: "continuous" },
  row: { justifyContent: "center" },
  checkRow: { flexDirection: "row", alignItems: "center", alignSelf: "stretch", borderCurve: "continuous" },
  listRow: { flexDirection: "row", alignItems: "center", borderCurve: "continuous" },
  notice: { flexDirection: "row", alignItems: "flex-start", borderCurve: "continuous" },
  wash: { position: "absolute", borderWidth: 1, borderCurve: "continuous" },
  tabular: { fontVariant: ["tabular-nums"] },
});
