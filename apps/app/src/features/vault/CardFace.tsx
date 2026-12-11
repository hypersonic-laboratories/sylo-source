/**
 * CardFace: a saved card drawn as the card it is (the brief: "cards look like cards"). The ID-1 shape
 * (85.6 × 54 mm), a finish of its own, the chip, the brand set in type (as the chat's brand plates:
 * no logo images), the nickname, the number (its last four; the whole number only for a moment,
 * after Face ID) and the expiry.
 *
 *   ┌──────────────────────────────────────┐
 *   │ Travel                          VISA │
 *   │ ▣  )))                               │
 *   │ ···· ···· ···· 4242                  │
 *   │ Expires 08/28                        │
 *   └──────────────────────────────────────┘
 *
 *   <CardFace card={card} width={340} tilt />              // tilt and glare follow the finger
 *   <CardFace card={card} width={340} number="4242 4242 4242 4242" />   // shown after Face ID
 *
 * - Tilt (≤ 6°: the Vault card is one of the three that may) and a soft glare
 *   follow your finger while it's on the card (there are no motion sensors in this binary), chasing
 *   it on `follow`; let go and the card settles flat on `settle` and the glare fades (250 ms). It
 *   runs on the UI thread from the touches (a manual gesture that never activates, so a tap still
 *   opens the card and a drag still scrolls the page). The web: a fine pointer drives it on hover.
 * - Reduce Motion: no tilt and no moving glare; the card sits flat with its still sheen.
 * - A physical object: its finish and its type are the same in both themes, its words scale with
 *   the card (not with Dynamic Type: the page's rows say the same in text that does), and white
 *   holds ≥ 4.5:1 on every finish. Decorative to assistive tech: the caller labels the card.
 * - No jelly (none on the Vault): the tilt is a rotation, never a squash.
 */

import { t } from "@lingui/core/macro";
import { LinearGradient } from "expo-linear-gradient";
import { SymbolView } from "expo-symbols";
import { type ReactNode, useEffect } from "react";
import { Platform, StyleSheet, View } from "react-native";
import { GestureDetector, useHoverGesture, useManualGesture, useSimultaneousGestures } from "react-native-gesture-handler";
import Animated, {
  FadeIn,
  FadeOut,
  LayoutAnimationConfig,
  type SharedValue,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
} from "react-native-reanimated";
import Svg, { Defs, RadialGradient, Rect, Stop } from "react-native-svg";
import { scheduleOnUI } from "react-native-worklets";
import { distance, duration, ms, radius, spring, tween, useReducedMotion, useTheme, type ViewStyleProp } from "@/design";
import { swapEnter, swapExit } from "@/features/onboarding/swap";
import { useLanguageUpdates } from "@/i18n/Provider";
import { Text } from "@/ui";
import { maskedNumber } from "./format";

import type { VaultCard } from "./types";

/** ID-1: 85.6 × 53.98 mm. */
export const CARD_RATIO = 85.6 / 53.98;
/** The most a card leans toward your finger (tilt ≤ 6°). */
const MAX_TILT = 6;

type Finish = { from: string; to: string };
/**
 * A card's finish follows its brand (so a card being typed already wears the finish it keeps), deep
 * enough that white type holds ≥ 4.5:1 on every one (contrast at the light end in the comment).
 */
const FINISH: Record<VaultCard["brand"], Finish> = {
  Visa: { from: "#1C2A4D", to: "#2F4C88" }, // midnight · 8.6
  Mastercard: { from: "#26262C", to: "#47474F" }, // graphite · 9.1
  Amex: { from: "#203F37", to: "#376555" }, // sage · 6.7
};
/** Before the number says its brand (Add a card). */
const NEUTRAL: Finish = { from: "#2B2F3A", to: "#4B5263" }; // slate · 7.9

/** The brand as the card prints it, in white (set in type, like the chat's brand plates). */
const MARK: Record<VaultCard["brand"], { text: string; size: number; weight: "700" | "800"; italic?: boolean; spacing?: number }> = {
  Visa: { text: "VISA", size: 22, weight: "800", italic: true, spacing: 0.6 },
  Mastercard: { text: "mastercard", size: 15, weight: "700", spacing: 0.2 },
  Amex: { text: "AMEX", size: 18, weight: "800", spacing: 1.6 },
};

export type CardFaceProps = {
  /** `brand: null`: not known yet (a number being typed): a neutral finish, no mark. */
  card: Pick<VaultCard, "id" | "last4" | "expires" | "nickname"> & { brand: VaultCard["brand"] | null };
  width: number;
  /** The whole number, grouped, for the moment it's shown; otherwise the masked number. */
  number?: string | null;
  /** Tilt and glare follow the finger (and a fine pointer on the web). */
  tilt?: boolean;
  style?: ViewStyleProp;
};

export function CardFace({ card, width, number, tilt = false, style }: CardFaceProps) {
  useLanguageUpdates();
  const { isDark } = useTheme();
  const reduced = useReducedMotion();
  const height = Math.round(width / CARD_RATIO);
  // everything on the card is sized from it (a card is an object: its print scales with it)
  const k = width / 340;
  const { expires } = card;
  const finish = card.brand ? FINISH[card.brand] : NEUTRAL;
  const pad = Math.round(20 * k);
  const mark = card.brand ? MARK[card.brand] : null;
  const corner = Math.round(Math.max(radius.row, 14 * k));

  const rx = useSharedValue(0);
  const ry = useSharedValue(0);
  const gx = useSharedValue(width / 2);
  const gy = useSharedValue(height / 3);
  const glare = useSharedValue(0);
  const live = tilt && !reduced;

  const face = (
    <View style={[styles.face, { width, height, borderRadius: corner, boxShadow: isDark ? SHADOW.dark : SHADOW.light }]}>
      <View style={[StyleSheet.absoluteFill, styles.clip, { borderRadius: corner }]}>
        {/* a new finish crossfades in (the brand became known as you typed); a seeded one sits still */}
        <LayoutAnimationConfig skipEntering>
          <Animated.View
            key={finish.from}
            entering={FadeIn.duration(ms(duration.crossfade))}
            exiting={FadeOut.duration(ms(duration.quick))}
            style={StyleSheet.absoluteFill}
          >
            <LinearGradient colors={[finish.from, finish.to]} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={StyleSheet.absoluteFill} />
          </Animated.View>
        </LayoutAnimationConfig>
        {/* the still sheen: light from the top-left, as the clay's key light */}
        <LinearGradient
          colors={["rgba(255,255,255,0.14)", "rgba(255,255,255,0)"]}
          start={{ x: 0, y: 0 }}
          end={{ x: 0.7, y: 0.8 }}
          style={StyleSheet.absoluteFill}
        />
        {live ? <Glare x={gx} y={gy} o={glare} size={Math.round(width * 1.25)} /> : null}
      </View>
      {/* the rim and the top lip: its edge holds on a dark page too */}
      <View pointerEvents="none" style={[StyleSheet.absoluteFill, { borderRadius: corner, boxShadow: RIM }]} />

      <View style={[styles.content, { padding: pad }]}>
        <View style={styles.top}>
          <Text
            variant="headline"
            maxFontSizeMultiplier={1}
            numberOfLines={1}
            style={[styles.ink, styles.nickname, { fontSize: Math.round(17 * k), lineHeight: Math.round(22 * k) }]}
          >
            {/* no nickname: its last four (never the brand twice, and a card behind in the wallet still says which it is) */}
            {card.nickname ?? (card.last4.length === 4 ? `···· ${card.last4}` : t`New card`)}
          </Text>
          {mark ? (
            <Text
              variant="headline"
              maxFontSizeMultiplier={1}
              style={[
                styles.ink,
                {
                  fontSize: Math.round(mark.size * k),
                  lineHeight: Math.round((mark.size + 4) * k),
                  fontWeight: mark.weight,
                  fontStyle: mark.italic ? "italic" : "normal",
                  letterSpacing: (mark.spacing ?? 0) * k,
                },
              ]}
            >
              {mark.text}
            </Text>
          ) : null}
        </View>

        <View style={[styles.chipRow, { gap: Math.round(12 * k) }]}>
          <Chip w={Math.round(42 * k)} h={Math.round(32 * k)} />
          <SymbolView name={{ ios: "wave.3.right", android: "contactless", web: "contactless" }} size={Math.round(20 * k)} tintColor="rgba(255,255,255,0.8)" />
        </View>

        <View style={{ gap: Math.round(6 * k) }}>
          {/* shown and hidden crossfade in place (the same line, the same length: nothing moves); while
              you type a new card the digits just change, keyed by whether it’s masked */}
          <View style={{ height: Math.round(26 * k) }}>
            <LayoutAnimationConfig skipEntering>
              {/* the row's swap: the old line rises out as the new rises in, 4 pt, so
                  bullets and digits never sit on top of each other mid-way; a fade under Reduce Motion */}
              <Animated.View
                key={number && !number.includes("•") ? "shown" : "masked"}
                entering={swapEnter(reduced ? 0 : distance.micro)}
                exiting={swapExit(reduced ? 0 : distance.micro)}
                style={StyleSheet.absoluteFill}
              >
                <Text
                  variant="mono.words"
                  maxFontSizeMultiplier={1}
                  numberOfLines={1}
                  style={[styles.ink, styles.tabular, { fontSize: Math.round(20 * k), lineHeight: Math.round(26 * k), letterSpacing: 1.2 * k }]}
                >
                  {number ?? maskedNumber(card.brand ?? "Visa", card.last4)}
                </Text>
              </Animated.View>
            </LayoutAnimationConfig>
          </View>
          <Text
            variant="caption"
            maxFontSizeMultiplier={1}
            style={[styles.soft, styles.tabular, { fontSize: Math.round(12 * k), lineHeight: Math.round(16 * k) }]}
          >
            {t`Expires ${expires}`}
          </Text>
        </View>
      </View>
    </View>
  );

  const lean = useAnimatedStyle(() => ({ transform: [{ perspective: 900 }, { rotateX: `${rx.get()}deg` }, { rotateY: `${ry.get()}deg` }] }));
  if (!live) return <View style={style}>{face}</View>;
  return (
    <Tilting w={width} h={height} rx={rx} ry={ry} gx={gx} gy={gy} glare={glare} style={style}>
      <Animated.View style={lean}>{face}</Animated.View>
    </Tilting>
  );
}

/**
 * Dev only: a scripted finger for the mounted tilting card (a headless run can't touch it), so the
 * tilt and the glare can be filmed: down near the top-left, a slow loop round the card, then up.
 */
export const tiltDev = { play: () => {} };

/** The touch (and, on the web, the pointer) that leans the card and moves its glare. */
function Tilting({
  w,
  h,
  rx,
  ry,
  gx,
  gy,
  glare,
  style,
  children,
}: {
  w: number;
  h: number;
  rx: SharedValue<number>;
  ry: SharedValue<number>;
  gx: SharedValue<number>;
  gy: SharedValue<number>;
  glare: SharedValue<number>;
  style?: ViewStyleProp;
  children: ReactNode;
}) {
  const follow = (x: number, y: number) => {
    "worklet";
    const fx = Math.min(1, Math.max(0, x / w));
    const fy = Math.min(1, Math.max(0, y / h));
    // the card leans toward the finger: its near edge dips, the far edge rises
    ry.set(withSpring((fx - 0.5) * 2 * MAX_TILT, spring("follow")));
    rx.set(withSpring(-(fy - 0.5) * 2 * MAX_TILT, spring("follow")));
    gx.set(withSpring(fx * w, spring("follow")));
    gy.set(withSpring(fy * h, spring("follow")));
  };
  const begin = (x: number, y: number) => {
    "worklet";
    // the glare appears where the finger lands (no slide in from elsewhere)
    gx.set(Math.min(w, Math.max(0, x)));
    gy.set(Math.min(h, Math.max(0, y)));
    glare.set(withTiming(1, tween(150)));
    follow(x, y);
  };
  const end = () => {
    "worklet";
    rx.set(withSpring(0, spring("settle")));
    ry.set(withSpring(0, spring("settle")));
    glare.set(withTiming(0, tween(250)));
  };
  const touch = useManualGesture({
    onTouchesDown: (e) => {
      "worklet";
      const t = e.allTouches[0];
      if (t) begin(t.x, t.y);
    },
    onTouchesMove: (e) => {
      "worklet";
      const t = e.allTouches[0];
      if (t) follow(t.x, t.y);
    },
    onTouchesUp: () => {
      "worklet";
      end();
    },
    onTouchesCancel: () => {
      "worklet";
      end();
    },
  });
  // a mouse or trackpad on the web (and an iPad pointer): the card follows the pointer while it's over it
  const hover = useHoverGesture({
    enabled: Platform.OS === "web",
    onBegin: (e) => {
      "worklet";
      begin(e.x, e.y);
    },
    onUpdate: (e) => {
      "worklet";
      follow(e.x, e.y);
    },
    onFinalize: () => {
      "worklet";
      end();
    },
  });
  const gesture = useSimultaneousGestures(touch, hover);
  useEffect(() => {
    if (!__DEV__) return;
    tiltDev.play = () => {
      const steps = 48;
      scheduleOnUI(begin, w * 0.2, h * 0.25);
      for (let i = 1; i <= steps; i++) {
        const a = (i / steps) * Math.PI * 2;
        setTimeout(() => scheduleOnUI(follow, w * (0.5 - 0.32 * Math.cos(a)), h * (0.5 - 0.3 * Math.sin(a))), i * 40);
      }
      setTimeout(() => scheduleOnUI(end), steps * 40 + 300);
    };
    return () => {
      tiltDev.play = () => {};
    };
  });
  return (
    <GestureDetector gesture={gesture}>
      <View style={style}>{children}</View>
    </GestureDetector>
  );
}

/** The glare: a soft white light centred under the finger (transform only: it never re-lays out). */
function Glare({ x, y, o, size }: { x: SharedValue<number>; y: SharedValue<number>; o: SharedValue<number>; size: number }) {
  const at = useAnimatedStyle(() => ({ opacity: o.get(), transform: [{ translateX: x.get() - size / 2 }, { translateY: y.get() - size / 2 }] }));
  return (
    <Animated.View pointerEvents="none" style={[styles.glare, { width: size, height: size }, at]}>
      <Svg width={size} height={size}>
        <Defs>
          <RadialGradient id="vault-glare" cx="50%" cy="50%" r="50%">
            <Stop offset="0" stopColor="#FFFFFF" stopOpacity="0.30" />
            <Stop offset="0.45" stopColor="#FFFFFF" stopOpacity="0.10" />
            <Stop offset="1" stopColor="#FFFFFF" stopOpacity="0" />
          </RadialGradient>
        </Defs>
        <Rect width={size} height={size} fill="url(#vault-glare)" />
      </Svg>
    </Animated.View>
  );
}

/** The EMV chip: a gold plate with its contact lines. */
function Chip({ w, h }: { w: number; h: number }) {
  const line = "rgba(70,50,10,0.32)";
  return (
    <View style={[styles.chip, { width: w, height: h, borderRadius: Math.round(h * 0.2) }]}>
      <LinearGradient colors={["#EDD9A3", "#C8A55A"]} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={StyleSheet.absoluteFill} />
      <View style={[styles.chipLine, { top: h / 3, backgroundColor: line }]} />
      <View style={[styles.chipLine, { top: (h * 2) / 3, backgroundColor: line }]} />
      <View style={[styles.chipMid, { left: w / 2 - 0.5, backgroundColor: line }]} />
    </View>
  );
}

const SHADOW = {
  light: "0 1px 2px rgba(24,28,50,.10), 0 14px 32px -14px rgba(24,28,50,.45)",
  dark: "0 1px 2px rgba(0,0,0,.6), 0 14px 32px -14px rgba(0,0,0,.85)",
};
const RIM = "inset 0 0 0 1px rgba(255,255,255,0.12), inset 0 1px 0 0 rgba(255,255,255,0.16)";

const styles = StyleSheet.create({
  face: { borderCurve: "continuous" },
  clip: { overflow: "hidden", borderCurve: "continuous" },
  glare: { position: "absolute", left: 0, top: 0 },
  content: { flex: 1, justifyContent: "space-between" },
  top: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12 },
  nickname: { flexShrink: 1 },
  ink: { color: "#FFFFFF" },
  soft: { color: "rgba(255,255,255,0.8)" },
  tabular: { fontVariant: ["tabular-nums"] },
  chipRow: { flexDirection: "row", alignItems: "center" },
  chip: { overflow: "hidden", borderCurve: "continuous" },
  chipLine: { position: "absolute", left: 0, right: 0, height: StyleSheet.hairlineWidth * 2 },
  chipMid: { position: "absolute", top: "22%", bottom: "22%", width: StyleSheet.hairlineWidth * 2 },
});
