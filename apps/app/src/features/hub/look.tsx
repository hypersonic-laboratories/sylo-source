/**
 * What the Hub is drawn in: the type, the clay tiles and the soft washes of its mockups (hub B, "Shelves"), written once. The numbers are the
 * mockups' CSS (apps-hub's `ui.mjs` and `parts.mjs`), which were themselves written from this app's tokens, so a change of a token carries here.
 */
import { LinearGradient } from "expo-linear-gradient";
import { memo, type ReactNode, useMemo } from "react";
import { Image, type ImageSourcePropType, Platform, StyleSheet, View, type ViewStyle } from "react-native";
import Svg, { Defs, RadialGradient, Rect, Stop } from "react-native-svg";

import { angleToPoints, family, oklabStops, type Theme, type TypeToken, typeScale, useTheme } from "@/design";
import { Text } from "@/ui";

const web = Platform.OS === "web";
type Weight = "400" | "500" | "600";
const face = (weight: Weight) => ({ fontFamily: family(weight), fontWeight: weight }) as const;

/** The mockups' type classes, each one of the app's type tokens (design/typography.ts): a change of the scale carries here. */
const hubType = (token: TypeToken, extra?: { fontWeight?: Weight; letterSpacing?: number }) => {
  const { maxFontSizeMultiplier: _cap, ...style } = typeScale[token];
  return {
    ...style,
    ...(extra?.fontWeight ? { ...face(extra.fontWeight) } : null),
    ...(extra?.letterSpacing !== undefined ? { letterSpacing: extra.letterSpacing } : null),
  } as const;
};
export const TYPE = {
  large: hubType("title.large"),
  t2: hubType("title.2"),
  // The Hub's two steps, written once so a heading is always a step above what it heads: a section's heading (Apps, Skills, Souls, Safety, Information) is the
  // app's `title.1`, one step under the page title; the title of an item under it (a row, a card, a line in a section) is `body` in semibold, a step down.
  heading: hubType("title.1", { letterSpacing: -0.4 }),
  rowTitle: hubType("body", { fontWeight: "600", letterSpacing: -0.2 }),
  body: hubType("body"),
  bodyLong: hubType("body.long"),
  sub: hubType("subheadline"),
  subStrong: hubType("subheadline.strong", { fontWeight: "500" }),
  foot: hubType("footnote"),
  cap: hubType("caption"),
  eyebrow: hubType("eyebrow"),
  // a product page on a wide screen, as the App Store sets it: the name
  product: { ...hubType("title.large"), letterSpacing: -0.6 },
} as const;

export type TypeKind = keyof typeof TYPE;
/** The scale a heading may grow to under large text, as the app's own titles (typography.ts). */
const CAP: Partial<Record<TypeKind, number>> = { large: 1.76, heading: 2.07, t2: 2.55, eyebrow: 1.2, product: 1.5 };

export type Tone = "primary" | "secondary" | "tertiary" | "disabled" | "link" | "accent" | "success" | "warning" | "danger" | "eyebrow";

export function toneOf(theme: Theme, tone: Tone): string {
  const { colors } = theme;
  switch (tone) {
    case "accent":
      return colors.accent.text;
    case "success":
      return colors.status.successText;
    case "warning":
      return colors.status.warningText;
    case "danger":
      return colors.status.dangerText;
    default:
      return colors.text[tone];
  }
}

/** One run of text in a mockup class. */
export function T({
  kind,
  tone = "primary",
  lines,
  fit = false,
  align,
  style,
  children,
  ...rest
}: {
  kind: TypeKind;
  tone?: Tone;
  lines?: number;
  /** One line that shrinks to the width it has (down to 75%) rather than being cut off. */
  fit?: boolean;
  align?: "center" | "left" | "right";
  style?: object;
  children?: ReactNode;
  testID?: string;
  accessibilityRole?: "header" | "link" | "button" | "text";
  selectable?: boolean;
  /** The direction of the text itself, for words that are not ours (`auto` reads it from the first strong character). */
  dir?: "auto" | "ltr" | "rtl";
}) {
  const theme = useTheme();
  return (
    <Text
      variant="body"
      numberOfLines={lines}
      {...(fit ? { adjustsFontSizeToFit: true, minimumFontScale: 0.75 } : {})}
      maxFontSizeMultiplier={CAP[kind]}
      style={[TYPE[kind], { color: toneOf(theme, tone) }, align === undefined ? null : { textAlign: align }, style]}
      {...rest}
    >
      {children}
    </Text>
  );
}

// ───────────────────────────────────────────── tiles

const TILE = {
  app: { light: ["#EDF5FF", "#F3F0FF", "#FBF0FB"], dark: ["#131720", "#171628", "#1A1420"], at: [0, 0.55, 1] },
  skill: { light: ["#FFF2EC", "#FBF0FB", "#F5EEFF"], dark: ["#1E1512", "#1A1420", "#17142A"], at: [0, 0.6, 1] },
} as const;

export type TileKind = keyof typeof TILE;

/** One clay object on a soft wash in an app-icon squircle: the picture of an app or a skill. With `children` it holds those on the wash instead (a pod app with no picture draws its glyph). */
export const Tile = memo(function Tile({
  uri,
  size,
  kind,
  source,
  children,
}: {
  uri?: string;
  source?: ImageSourcePropType;
  size: number;
  kind: TileKind;
  style?: ViewStyle;
  children?: ReactNode;
}) {
  const { colors, isDark } = useTheme();
  const t = TILE[kind];
  const stops = useMemo(() => oklabStops(isDark ? t.dark : t.light, t.at, 8), [isDark, t]);
  const { start, end } = angleToPoints(135);
  const radius = Math.round(size * 0.23);
  return (
    <View style={{ width: size, height: size, borderRadius: radius, overflow: "hidden", alignItems: "center", justifyContent: "center", flexShrink: 0 }}>
      <LinearGradient
        colors={stops.colors as [string, string, ...string[]]}
        locations={stops.locations as [number, number, ...number[]]}
        start={start}
        end={end}
        style={StyleSheet.absoluteFill}
      />
      {children ?? (
        <Image
          source={source ?? { uri }}
          accessibilityIgnoresInvertColors
          resizeMode="contain"
          style={[{ width: size * 0.76, height: size * 0.76 }, web ? ({ filter: "drop-shadow(0 3px 5px rgba(60,50,100,.16))" } as object) : null]}
        />
      )}
      <View pointerEvents="none" style={[StyleSheet.absoluteFill, { borderRadius: radius, boxShadow: `inset 0 0 0 1px ${colors.border.subtle}` }]} />
    </View>
  );
});

/** A soul's creature in a round frame. */
export const Disc = memo(function Disc({ uri, size, source }: { uri?: string; source?: ImageSourcePropType; size: number }) {
  const { colors, isDark } = useTheme();
  return (
    <View
      style={{
        width: size,
        height: size,
        borderRadius: size / 2,
        overflow: "hidden",
        backgroundColor: isDark ? "#282421" : "#EAE5E0",
        flexShrink: 0,
        boxShadow: `inset 0 0 0 1px ${colors.border.subtle}`,
      }}
    >
      <Image
        source={source ?? { uri }}
        accessibilityIgnoresInvertColors
        resizeMode="cover"
        style={{ width: size, height: size, transform: [{ scale: 1.18 }, { translateY: size * 0.04 }] }}
      />
    </View>
  );
});

// ───────────────────────────────────────────── washes

type Layer = { x: number; y: number; rx: number; ry: number; color: readonly [number, number, number, number] };
type Wash = { base: string; layers: readonly Layer[] };

/** The soft washes behind a story's art (the mockups' `WASH`): a ground and three soft radial lights. */
export const WASH: Record<"sky" | "peach" | "lilac", { light: Wash; dark: Wash }> = {
  sky: {
    light: {
      base: "#F7F9FE",
      layers: [
        { x: 15, y: 20, rx: 70, ry: 60, color: [109, 187, 229, 0.42] },
        { x: 90, y: 30, rx: 60, ry: 60, color: [232, 183, 226, 0.55] },
        { x: 60, y: 100, rx: 70, ry: 60, color: [242, 120, 85, 0.2] },
      ],
    },
    dark: {
      base: "#171A24",
      layers: [
        { x: 15, y: 20, rx: 70, ry: 60, color: [109, 187, 229, 0.42] },
        { x: 90, y: 30, rx: 60, ry: 60, color: [232, 183, 226, 0.3] },
        { x: 60, y: 100, rx: 70, ry: 60, color: [143, 99, 201, 0.3] },
      ],
    },
  },
  peach: {
    light: {
      base: "#FFF8F4",
      layers: [
        { x: 20, y: 15, rx: 70, ry: 60, color: [242, 120, 85, 0.3] },
        { x: 95, y: 55, rx: 60, ry: 60, color: [232, 183, 226, 0.55] },
        { x: 30, y: 100, rx: 70, ry: 60, color: [245, 196, 81, 0.22] },
      ],
    },
    dark: {
      base: "#1C1512",
      layers: [
        { x: 20, y: 15, rx: 70, ry: 60, color: [242, 120, 85, 0.36] },
        { x: 95, y: 55, rx: 60, ry: 60, color: [232, 183, 226, 0.26] },
      ],
    },
  },
  lilac: {
    light: {
      base: "#FBF7FD",
      layers: [
        { x: 85, y: 15, rx: 70, ry: 60, color: [232, 183, 226, 0.65] },
        { x: 10, y: 70, rx: 60, ry: 60, color: [143, 99, 201, 0.2] },
        { x: 70, y: 100, rx: 70, ry: 60, color: [109, 187, 229, 0.3] },
      ],
    },
    dark: {
      base: "#141218",
      layers: [
        { x: 85, y: 15, rx: 70, ry: 60, color: [232, 183, 226, 0.2] },
        { x: 10, y: 70, rx: 60, ry: 60, color: [143, 99, 201, 0.22] },
      ],
    },
  },
};

export type WashName = keyof typeof WASH;
export const WASH_ORDER: readonly WashName[] = ["sky", "peach", "lilac"];

/** A ground with its soft lights, filling its box. */
export function WashFill({ name, id }: { name: WashName; id: string }) {
  const { isDark } = useTheme();
  const wash = WASH[name][isDark ? "dark" : "light"];
  return (
    <Svg width="100%" height="100%" style={StyleSheet.absoluteFill} preserveAspectRatio="none">
      <Defs>
        {wash.layers.map((layer, at) => (
          <RadialGradient
            key={`${layer.x}-${layer.y}`}
            id={`${id}-${at}`}
            cx={`${layer.x}%`}
            cy={`${layer.y}%`}
            rx={`${layer.rx}%`}
            ry={`${layer.ry}%`}
            fx={`${layer.x}%`}
            fy={`${layer.y}%`}
          >
            <Stop offset="0" stopColor={`rgb(${layer.color[0]},${layer.color[1]},${layer.color[2]})`} stopOpacity={layer.color[3]} />
            <Stop offset="0.7" stopColor={`rgb(${layer.color[0]},${layer.color[1]},${layer.color[2]})`} stopOpacity={0} />
          </RadialGradient>
        ))}
      </Defs>
      <Rect x="0" y="0" width="100%" height="100%" fill={wash.base} />
      {wash.layers.map((layer, at) => (
        <Rect key={`${layer.x}-${layer.y}`} x="0" y="0" width="100%" height="100%" fill={`url(#${id}-${at})`} />
      ))}
    </Svg>
  );
}

/** The soft ground of a callout (the mockups' `--soft`). */
export function SoftFill() {
  const { isDark, light } = useTheme();
  const stops = light.soft;
  const { start, end } = angleToPoints(135);
  void isDark;
  return (
    <LinearGradient
      colors={stops.colors as [string, string, ...string[]]}
      locations={stops.locations as [number, number, ...number[]]}
      start={start}
      end={end}
      style={StyleSheet.absoluteFill}
    />
  );
}
