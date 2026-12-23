/**
 * The live preview at the top of Settings → Appearance. It follows every choice below it at once, and is drawn as the device it is on.
 * A computer sees a small window of the app; a phone sees the top of a phone.
 *
 *   A computer (web and the desktop app)            A phone
 *   ╭─────────────────────────────────────────╮      ╭────────────────╮
 *   │ ● ● ●                                    │      │    ▬▬▬▬▬▬      │  the island
 *   │ ▢ ┃ ▬▬▬▬    │        ( 🦔 )               │      │ ○   ( 🦔 )   ○ │  header buttons beside your Sylo
 *   │ ○ ┃ ▬▬▬     │        [ Max ]              │      │     [ Max ]    │
 *   │ ○ ┃         │              ▬▬▬▬▬▬▬▬▬▬     │      │     ▬▬▬▬▬▬▬▬▬▬ │  your bubble, in the highlight colour
 *   │ ○ ┃         │  ▬▬▬▬▬▬▬▬▬▬▬▬                │      │ ▬▬▬▬▬▬▬▬▬      │  its bubble
 *   │   ┃         │                ▬▬▬▬▬▬▬     │      │        ▬▬▬▬▬▬▬ │
 *   │   ┃         │  ╭────────────────────╮     │      │ ╭────────────╮ │  the message box
 *   ╰─────────────────────────────────────────╯      ╰────────────────╯
 *    rail  sidebar    the chat
 *
 * Behind them the background chosen: the Sylo sky as it is now, or the person's picture under its veil, from the small copy its record keeps. The
 * rail, the sidebar, the bubbles and the message box take the colours the app itself gives them: the page's (`usePageTheme`, since Settings on a
 * computer is a layer over the page with its own), with the rail and the sidebar as see-through as they are there, so what the page sets shows
 * here as it will in the app.
 *
 * Cheap on purpose: one still of your Sylo (no clip), plain views for everything else (no words in the bubbles: they're shapes, as a preview's
 * should be), no glass. It's a picture, so assistive tech hears one line for it.
 */
import { t } from "@lingui/core/macro";
import { LinearGradient } from "expo-linear-gradient";
import { createContext, type ReactNode, use, useMemo } from "react";
import { Image, PixelRatio, Platform, StyleSheet, useColorScheme, View } from "react-native";

import { type Colors, PeekScope, radius, type Scheme, useMoreContrast, usePageTheme, useThemePreference, wantsDark, withAlpha } from "@/design";
import { GRAIN_FILL, GRAIN_TILE, grainTile } from "@/design/backdrop/grain";
import { frameFilter } from "@/design/backdrop/panels";
import { type BackdropPhoto, useBackdrop, veilFor } from "@/design/backdrop-store";
import { useDrawnPhoto } from "@/design/drawn-photo";
import { SKY_LOCATIONS, type SkyState, skyAt } from "@/design/sky";
import { useSky } from "@/design/sky-store";
import { headerGeometry } from "@/features/chat/avatar-size";
import { useLanguageUpdates } from "@/i18n/Provider";
import { SyloPresence } from "@/presence";
import { useLook } from "@/state/look";
import { Text } from "@/ui";
import { BLOCK_AIR } from "./page-air";

const COMPUTER = Platform.OS === "web";

/** The computer's window: 16:10, as wide as the page allows up to this. */
const WINDOW = { width: 400, ratio: 10 / 16, corner: 14, rail: 30, side: 92 };
/** The phone: the top of one, its rim open at the foot where it runs off the page. */
const PHONE = { width: 220, height: 300, rim: 3, corner: 40 };

/** The bubbles: widths as fractions of the chat's column, and their heights. */
const BUBBLES = [
  { me: true, width: 0.62, height: 30 },
  { me: false, width: 0.74, height: 44 },
  { me: true, width: 0.44, height: 22 },
] as const;

/** A look of the picture to see in the preview, other than the one on show now: which look, and the picture shown in it (the one for dark). */
export type Peek = { look: Scheme; photo: BackdropPhoto };

export function ChatPreview({
  name,
  themeName,
  sizeName,
  peek = null,
  sky = null,
}: {
  name: string;
  themeName: string;
  sizeName: string;
  peek?: Peek | null;
  /** The Sylo sky at another hour (the time-of-day slider under the card): drawn, with its words and glass, in place of the sky now. */
  sky?: SkyState | null;
}) {
  useLanguageUpdates();
  const hidden = useLook((s) => s.avatarSize) === "hidden";
  return (
    <View
      style={styles.wrap}
      accessible
      accessibilityRole="image"
      accessibilityLabel={hidden ? t`Preview: ${themeName} bubbles, avatar hidden` : t`Preview: ${themeName} bubbles, ${sizeName} avatar`}
    >
      <PeekScope look={peek?.look ?? null} photo={peek?.photo ?? null} sky={sky}>
        <PeekedSky value={sky}>
          <PeekPhoto value={peek?.photo ?? null}>{COMPUTER ? <WindowPreview name={name} /> : <PhonePreview name={name} />}</PeekPhoto>
        </PeekedSky>
      </PeekScope>
    </View>
  );
}

/** The picture a peek shows in place of the one on show (none: the one on show). */
const PeekedPhoto = createContext<BackdropPhoto | null>(null);
function PeekPhoto({ value, children }: { value: BackdropPhoto | null; children: ReactNode }) {
  return <PeekedPhoto value={value}>{children}</PeekedPhoto>;
}

/** The sky a peek shows in place of the sky now (none: the sky now). */
const PeekedSky = createContext<SkyState | null>(null);

/** The background chosen, filling its box: the sky as it is now (or at the hour peeked at), or the picture under its veil. Nothing with no background. */
function Behind() {
  const { scheme } = usePageTheme();
  const peeked = use(PeekedPhoto);
  const peekedSky = use(PeekedSky);
  const chosen = useThemePreference((s) => s.background);
  const background = peeked !== null ? "photo" : chosen;
  const mode = useThemePreference((s) => s.mode);
  const systemDark = useColorScheme() !== "light";
  // the picture as it is drawn (design/drawn-photo.ts), so the card's picture and its look change together, as the app's do
  const dev = useBackdrop((s) => s.dev);
  const drawn = useDrawnPhoto((p) => p);
  const photo = peeked ?? (dev ? null : drawn);
  // the sky the app draws now (design/sky-store.ts: its clock runs while the sky is chosen, so this moves with it), never one of the preview's own:
  // its set (bright or dim) follows the device's dark mode, as the app's does (design/theme.tsx), not the words' scheme, which turns at dusk
  const live = useSky((s) => (background === "sky" ? (s.sky?.colors ?? null) : null));
  const first = useMemo(
    () => (background === "sky" && live === null ? skyAt(new Date(), { dim: wantsDark(mode, systemDark) }).colors : null),
    [background, live, mode, systemDark],
  );
  const sky = background === "sky" ? (peekedSky?.colors ?? live ?? first) : null;
  // the veil the app draws: at least what more contrast takes, where the device asks for it (ui/SkyBackdrop.tsx)
  const strict = useMoreContrast();
  const veil = background === "photo" && photo !== null ? veilFor(photo, scheme, strict) : null;
  // the picture's small copy from its record (a data address made in code: nothing is fetched, and nothing of it is cached)
  const small = photo === null ? undefined : (photo.thumb ?? photo.surround);
  if (sky !== null) {
    return (
      <LinearGradient
        colors={sky as unknown as readonly [string, string, ...string[]]}
        locations={SKY_LOCATIONS as unknown as readonly [number, number, ...number[]]}
        style={StyleSheet.absoluteFill}
      />
    );
  }
  if (veil === null || photo === null) return null;
  const grain = photo.grain ?? 0;
  return (
    <View style={[StyleSheet.absoluteFill, { backgroundColor: photo.ground }]}>
      <Image source={{ uri: small }} resizeMode="cover" style={StyleSheet.absoluteFill} accessibilityIgnoresInvertColors />
      {/* the grain the person added, as the app lays it (one small square edge to edge, between the picture and its veil) */}
      {grain > 0 ? (
        <Image
          source={{ uri: grainTile(Platform.OS === "web" ? 1 : PixelRatio.get()), width: GRAIN_TILE, height: GRAIN_TILE }}
          resizeMode="repeat"
          style={[StyleSheet.absoluteFill, GRAIN_FILL, { opacity: grain }]}
        />
      ) : null}
      {veil.alpha > 0 ? <View style={[StyleSheet.absoluteFill, { backgroundColor: veil.color, opacity: veil.alpha }]} /> : null}
    </View>
  );
}

/** Your Sylo at the size chosen (or none), its name on a pill: the top of the chat. `scale`: the preview's size against the app's. */
function Top({ name, scale }: { name: string; scale: number }) {
  const { colors } = usePageTheme();
  const geo = headerGeometry(
    useLook((s) => s.avatarSize),
    44,
  );
  const bust = geo.bust === null ? null : Math.round(geo.bust * scale);
  return (
    <View style={[styles.top, { paddingTop: geo.pillTop * scale }]}>
      {bust === null ? null : <SyloPresence size={bust} live={false} moving={false} glow={false} ring="none" />}
      <View style={[styles.pill, { backgroundColor: colors.bg.muted, marginTop: -geo.tuck * scale }]}>
        <Text variant="caption" numberOfLines={1} maxFontSizeMultiplier={1.2} style={styles.name}>
          {name}
        </Text>
      </View>
    </View>
  );
}

/** The three bubbles, in the highlight colour and Sylo's grey, each with its tail corner. */
function Bubbles({ gap }: { gap: number }) {
  const { colors } = usePageTheme();
  return (
    <View style={{ gap }}>
      {BUBBLES.map((b, i) => (
        <View
          key={i}
          style={[
            styles.bubble,
            b.me ? styles.tailMe : styles.tailThem,
            { width: `${b.width * 100}%`, height: b.height, alignSelf: b.me ? "flex-end" : "flex-start" },
            { backgroundColor: b.me ? colors.bubble.meBg : colors.bubble.themBg },
          ]}
        />
      ))}
    </View>
  );
}

/** The message box at the foot: the chrome's colour with its hairline, a round send at its end. */
function MessageBox({ colors }: { colors: Colors }) {
  return (
    <View style={[styles.box, { backgroundColor: colors.bg.chrome, borderColor: colors.border.subtle }]}>
      <View style={[styles.send, { backgroundColor: colors.accent.solid }]} />
    </View>
  );
}

/** A computer: the app's window, its rail and sidebar beside the chat. */
function WindowPreview({ name }: { name: string }) {
  const { colors, isDark, frame } = usePageTheme();
  const line = withAlpha(colors.text.primary, isDark ? 0.14 : 0.1);
  const framed = {
    backgroundColor: frame,
    borderColor: colors.separator,
    ...(COMPUTER ? ({ backdropFilter: frameFilter(frame), WebkitBackdropFilter: frameFilter(frame) } as object) : null),
  };
  return (
    <View
      style={[
        styles.window,
        {
          backgroundColor: colors.bg.canvas === "transparent" ? colors.bg.surface : colors.bg.canvas,
          borderColor: colors.border.strong,
          boxShadow: isDark ? "0 12px 32px -16px rgba(0,0,0,0.7)" : "0 12px 32px -18px rgba(20,24,40,0.35)",
        },
      ]}
    >
      <Behind />
      <View style={styles.windowBody}>
        {/* the rail: the app's icons down the side */}
        <View style={[styles.rail, framed]}>
          <View style={styles.lights}>
            {["#FF5F57", "#FEBC2E", "#28C840"].map((c) => (
              <View key={c} style={[styles.light, { backgroundColor: c }]} />
            ))}
          </View>
          <View style={[styles.railItem, { backgroundColor: colors.accent.subtle }]} />
          {[0, 1, 2, 3].map((n) => (
            <View key={n} style={[styles.railItem, { backgroundColor: line }]} />
          ))}
        </View>
        {/* the sidebar: the chats */}
        <View style={[styles.side, framed]}>
          <View style={[styles.sideTitle, { backgroundColor: withAlpha(colors.text.primary, isDark ? 0.5 : 0.4) }]} />
          <View style={[styles.sideRow, { backgroundColor: colors.bg.muted }]} />
          <View style={[styles.sideLine, { backgroundColor: line, width: "70%" }]} />
          <View style={[styles.sideLine, { backgroundColor: line, width: "55%" }]} />
        </View>
        {/* the chat */}
        <View style={styles.chat}>
          <Top name={name} scale={0.55} />
          {/* the newest bubble sits right over the message box, as in the chat; with a large avatar the oldest goes under it */}
          <View style={styles.thread}>
            <Bubbles gap={6} />
          </View>
          <View style={styles.chatFoot}>
            <MessageBox colors={colors} />
          </View>
        </View>
      </View>
    </View>
  );
}

/** A phone: the top of one, its island and the header's two round buttons beside your Sylo. */
function PhonePreview({ name }: { name: string }) {
  const { colors } = usePageTheme();
  const button = <View style={[styles.circle, { backgroundColor: colors.bg.chrome, borderColor: colors.border.subtle }]} />;
  return (
    <View
      style={[styles.phone, { borderColor: colors.border.strong, backgroundColor: colors.bg.canvas === "transparent" ? colors.bg.surface : colors.bg.canvas }]}
    >
      <Behind />
      <View style={[styles.island, { backgroundColor: "#000" }]} />
      <View style={styles.phoneTop}>
        <View style={styles.circles}>
          {button}
          {button}
        </View>
        <Top name={name} scale={0.75} />
      </View>
      <View style={styles.thread}>
        <Bubbles gap={8} />
      </View>
      <View style={styles.phoneFoot}>
        <MessageBox colors={colors} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { alignItems: "center", paddingTop: BLOCK_AIR, paddingBottom: 4 },
  top: { alignItems: "center" },
  pill: { paddingHorizontal: 10, paddingVertical: 3, borderRadius: radius.full, maxWidth: "80%" },
  name: { fontWeight: "600" },
  bubble: { borderRadius: 14, borderCurve: "continuous" },
  tailMe: { borderBottomRightRadius: 4 },
  tailThem: { borderBottomLeftRadius: 4 },
  box: {
    height: 26,
    borderRadius: radius.full,
    borderWidth: StyleSheet.hairlineWidth,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "flex-end",
    paddingHorizontal: 4,
  },
  send: { width: 18, height: 18, borderRadius: 9 },

  // a computer's window
  window: {
    width: "100%",
    maxWidth: WINDOW.width,
    aspectRatio: 1 / WINDOW.ratio,
    borderRadius: WINDOW.corner,
    borderCurve: "continuous",
    borderWidth: StyleSheet.hairlineWidth,
    overflow: "hidden",
  },
  windowBody: { flex: 1, flexDirection: "row" },
  rail: { width: WINDOW.rail, alignItems: "center", gap: 7, paddingTop: 8, borderRightWidth: StyleSheet.hairlineWidth },
  lights: { flexDirection: "row", gap: 2, marginBottom: 4 },
  light: { width: 5, height: 5, borderRadius: 2.5 },
  railItem: { width: 16, height: 16, borderRadius: 5 },
  side: { width: WINDOW.side, paddingTop: 12, paddingHorizontal: 8, gap: 7, borderRightWidth: StyleSheet.hairlineWidth },
  sideTitle: { width: 34, height: 6, borderRadius: 3, marginBottom: 2 },
  sideRow: { height: 16, borderRadius: 6 },
  sideLine: { height: 5, borderRadius: 2.5, marginLeft: 4 },
  chat: { flex: 1, paddingTop: 12, paddingHorizontal: 16 },
  // the bubbles above the message box: anchored at its top, clipped at the avatar's foot where there is no room for all three
  thread: { flex: 1, minHeight: 0, justifyContent: "flex-end", overflow: "hidden", marginTop: 10 },
  chatFoot: { paddingTop: 8, paddingBottom: 10 },

  // a phone
  phone: {
    width: PHONE.width,
    height: PHONE.height,
    borderWidth: PHONE.rim,
    borderBottomWidth: 0,
    borderTopLeftRadius: PHONE.corner,
    borderTopRightRadius: PHONE.corner,
    borderCurve: "continuous",
    overflow: "hidden",
    paddingHorizontal: 12,
  },
  island: { alignSelf: "center", width: 62, height: 18, borderRadius: 9, marginTop: 8 },
  phoneTop: { marginTop: 8 },
  circles: { ...StyleSheet.absoluteFill, flexDirection: "row", justifyContent: "space-between", alignItems: "flex-start", paddingTop: 4 },
  circle: { width: 24, height: 24, borderRadius: 12, borderWidth: StyleSheet.hairlineWidth },
  phoneFoot: { paddingTop: 10, paddingBottom: 10 },
});
