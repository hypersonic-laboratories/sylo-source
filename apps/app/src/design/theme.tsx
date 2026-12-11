/**
 * Theme: System by default, dark is the hero theme.
 *
 * useTheme() returns resolved semantic tokens for the active scheme. The preference is persisted and
 * mirrored into UIKit/Android with Appearance.setColorScheme() in the same tick, so native chrome
 * (sheets, glass, menus, alerts) follows the app, not just RN views.
 *
 * The chat theme (Settings → Appearance, state/look.ts) is laid over the scheme's colours here, once
 * (chatTheme.ts): everything that reads the accent, your bubble or a link through useTheme() follows it.
 */
import { createContext, type ReactNode, use, useEffect, useMemo } from "react";
import { Appearance, Platform, useColorScheme } from "react-native";
import { create } from "zustand";
import { persist } from "zustand/middleware";

import { useLook } from "../state/look";
import { zustandStorage } from "../state/storage";
import {
  type Background,
  type Appearance as Chosen,
  chooseMode,
  DEFAULT_APPEARANCE,
  drawnBackground,
  fromPreference,
  lookOf,
  type Mode,
  type ModeChoice,
  nativeScheme,
  readAppearance,
  readUnderneath,
  schemeOf,
  type ThemePreference,
  toPreference,
  type Underneath,
  wantsDark,
} from "./appearance";
import { panelChoiceOf } from "./backdrop/panels";
import { type BackdropPhoto, hasLight, useBackdrop } from "./backdrop-store";
import { applyChatTheme, type ChatThemeId, pictureColour, resolveChatTheme } from "./chatTheme";
import type { GradientStops } from "./color";
import { paintDocument } from "./documentScheme";
import { useDrawnPhoto } from "./drawn-photo";
import type { SkyState, SkyTone } from "./sky";
import { useSky, useSkyClock } from "./sky-store";
import { frameOver, type PanelsOver, photoColors, skyColors, skyElevation, skyFloatColors } from "./sky-theme";
import { type Colors, colors, type ElevationToken, elevation, type Scheme, syloLight, type WashIntensity } from "./tokens";
import { useMoreContrast, useReduceTransparency } from "./useReducedMotion";

export type { Appearance, Background, Mode, ModeChoice, ThemePreference } from "./appearance";

/**
 * The appearance chosen: a mode and a background (./appearance.ts). `preference` and `setPreference` are the old single choice, kept for what still
 * asks by it; they read and write the same two.
 */
type ThemePrefState = Chosen & {
  preference: ThemePreference;
  /** What was behind the app before the sky was put on (./appearance.ts `chooseMode`): what leaving the sky brings back. */
  under: Underneath;
  setMode: (mode: Mode) => void;
  setBackground: (background: Background) => void;
  setPreference: (p: ThemePreference) => void;
  /** A choice on Settings' Mode control: Light, Dark, Auto or the sky (./appearance.ts `chooseMode`). */
  chooseMode: (choice: ModeChoice) => void;
};

const withPreference = (a: Chosen) => ({ ...a, preference: toPreference(a) });

export const useThemePreference = create<ThemePrefState>()(
  persist(
    (set) => ({
      ...withPreference(DEFAULT_APPEARANCE),
      under: "none",
      setMode: (mode) => set((s) => withPreference({ mode, background: s.background })),
      setBackground: (background) => set((s) => withPreference({ mode: s.mode, background })),
      setPreference: (preference) => set(withPreference(fromPreference(preference))),
      chooseMode: (choice) =>
        set((s) => {
          const next = chooseMode({ mode: s.mode, background: s.background }, s.under, choice);
          return { ...withPreference(next.appearance), under: next.under };
        }),
    }),
    {
      name: "sylo.theme",
      storage: zustandStorage,
      version: 1,
      // the two choices and what the sky stands over are kept; what was kept before them (`{ preference }`, version 0) is read as them
      partialize: (s) => ({ mode: s.mode, background: s.background, under: s.under }),
      migrate: (kept) => ({ ...readAppearance(kept), under: readUnderneath(kept) }),
      merge: (kept, current) => ({ ...current, ...withPreference(readAppearance(kept)), under: readUnderneath(kept) }),
    },
  ),
);

export type Theme = {
  scheme: Scheme;
  isDark: boolean;
  /** The "Sylo" appearance: the page is clear over the time-of-day sky (ui/SkyBackdrop draws it; ./sky-store.ts has its colours). False inside a
   * floating layer (`FloatScope`), whose ground is its own; `preference === "sylo"` still says the sky's tints apply there. */
  sky: boolean;
  colors: Colors;
  /** RN `boxShadow` strings for this scheme. */
  elevation: Record<ElevationToken, string>;
  /** Sylo Light resolved for this scheme (stops precomputed in oklab). */
  light: {
    signature: GradientStops;
    ring: GradientStops;
    /** The ring as a beam stroke (light uses the deeper beam lilac). */
    beam: GradientStops;
    soft: GradientStops;
    deepCta: GradientStops; // the `label` stops (carries text)
    washes: Record<WashIntensity, readonly number[]>;
    glow: { cta: string; picked: string };
  };
  preference: ThemePreference;
  setPreference: (p: ThemePreference) => void;
  /** The two choices `preference` stands for (./appearance.ts). `background` is the one drawn: none where a picture was chosen and is not there. */
  mode: Mode;
  background: Background;
  /** The tone of the words and glass over a background (the sky's by the hour; a picture's by its look), null with no background. */
  tone: SkyTone | null;
  /**
   * The ground of the rail and the sidebar: `colors.bg.surface`, except over a person's picture on a computer, where it is as see-through as they
   * chose (./sky-theme.ts `frameOver`). A see-through one blurs what it covers (./backdrop/panels.ts `seeThrough`).
   */
  frame: string;
};

function buildTheme(
  scheme: Scheme,
  preference: ThemePreference,
  setPreference: (p: ThemePreference) => void,
  chatTheme: string,
  tone: SkyTone | null = null,
  floating = false,
  mode: Mode = preference === "sylo" ? "system" : preference,
  background: Background = preference === "sylo" ? "sky" : "none",
  panels: Panels | null = null,
): Theme {
  const i = scheme === "dark" ? 1 : 0;
  // the sky's glass takes its tone; before the clock's first look (one render), the scheme's nearest
  const sylo = preference === "sylo";
  const glass: SkyTone = tone ?? (scheme === "dark" ? "night" : "ink");
  const base = applyChatTheme(colors[scheme], chatTheme, scheme);
  const elev = Object.fromEntries(Object.entries(elevation).map(([k, v]) => [k, v[scheme]])) as Record<ElevationToken, string>;
  // a picture: the page is clear and every surface is the scheme's own, solid, in the picture's colour as far as a computer's person asked
  // (./sky-theme.ts `photoColors`); a layer floating over it is the scheme's
  const over = sylo && background === "photo" && !floating;
  const palette = !sylo
    ? base
    : background === "photo"
      ? floating
        ? base
        : photoColors(base, glass, panels)
      : floating
        ? skyFloatColors(base, glass)
        : skyColors(base, glass);
  return {
    scheme,
    isDark: scheme === "dark",
    sky: sylo && !floating,
    colors: palette,
    frame: over && panels !== null && panels.choice.clear > 0 ? frameOver(palette, glass, panels.choice.clear) : palette.bg.surface,
    elevation: sylo && background !== "photo" ? skyElevation(elev, glass) : elev,
    light: {
      signature: syloLight.signature[scheme],
      ring: syloLight.ring[scheme],
      beam: syloLight.beam[scheme],
      soft: syloLight.soft[scheme],
      deepCta: syloLight.deepCta.label,
      washes: {
        hero: syloLight.washes.hero[scheme],
        section: syloLight.washes.section[scheme],
        panel: syloLight.washes.panel[scheme],
      },
      glow: { cta: syloLight.glow.cta[i], picked: syloLight.glow.picked[i] },
    },
    preference,
    setPreference,
    mode,
    background,
    tone: sylo ? glass : null,
  };
}

const ThemeContext = createContext<Theme | null>(null);
/** The page's own theme, which a floating layer's (FloatScope) does not replace: what a preview of the page inside one draws in (`usePageTheme`). */
const PageThemeContext = createContext<Theme | null>(null);

/** The say a person has over the surfaces over their picture: a computer's only (a phone's are glass and solid as they are). */
type Panels = PanelsOver;
const PANELS_HERE = Platform.OS === "web";

/** A computer's surfaces over a picture whose own colour is `hue`: the tint and the see-through the person chose (none while transparency is reduced). */
function panelsOver(hue: string | null, tint: unknown, clear: unknown, reduceTransparency: boolean): Panels | null {
  if (hue === null || !PANELS_HERE) return null;
  const choice = panelChoiceOf(tint, clear);
  return { hue, choice: reduceTransparency ? { ...choice, clear: 0 } : choice };
}

/**
 * The colours the app gives what lies over a picture, in its `look`: the highlight the person chose and, on a computer,
 * the surfaces' tint. For a preview of the picture that is not the one on show yet (features/settings/background/EditorPreview.tsx), so its bubbles
 * and message box are the app's, never the plain tokens'.
 */
export function usePhotoColors(photo: BackdropPhoto, look: Scheme): Colors {
  const ground = photo.ground;
  // the highlight, where it is the picture's: the one nearest this picture's own colour
  const chatTheme = resolveChatTheme(
    useLook((s) => s.chatTheme),
    pictureColour(photo),
  );
  const panelTint = useLook((s) => s.panelTint);
  const panelClear = useLook((s) => s.panelClear);
  const reduceTransparency = useReduceTransparency();
  return useMemo(
    () =>
      photoColors(
        applyChatTheme(colors[look], chatTheme, look),
        look === "light" ? "ink" : "night",
        panelsOver(ground, panelTint, panelClear, reduceTransparency),
      ),
    [ground, look, chatTheme, panelTint, panelClear, reduceTransparency],
  );
}
/** The web paints the page behind the app (./documentScheme.ts); a phone has no page. */
const PAINTS_DOCUMENT = Platform.OS === "web";

/** Dev, on the web: `?appearance=sylo` shows the Sylo sky without choosing it in Settings (to look at it, and for screenshots). */
const DEV_SKY = __DEV__ && Platform.OS === "web" && typeof location !== "undefined" && new URLSearchParams(location.search).get("appearance") === "sylo";

/**
 * The highlight as it is drawn: the one chosen, or where "From your picture" is, the theme nearest the background picture's own colour (as it is
 * drawn, ./drawn-photo.ts: it changes with the picture, and is the default with none).
 */
export function useChatTheme(): ChatThemeId {
  const choice = useLook((s) => s.chatTheme);
  // only a picture that is the background: one left in memory under None or the sky gives nothing (and after a launch there is none)
  const onPicture = useThemePreference((s) => s.background === "photo");
  const colour = useDrawnPhoto((p) => (choice === "picture" && onPicture && p !== null ? pictureColour(p) : null));
  return resolveChatTheme(choice, colour);
}

export function ThemeProvider({ children }: { children: ReactNode }) {
  const chosenMode = useThemePreference((s) => s.mode);
  const chosenBackground = useThemePreference((s) => s.background);
  // the picture, when the background is one. Chosen and not there (never loaded, lost, unreadable): no background, never a blank app
  // (the picture as it is drawn, ./drawn-photo.ts: on the web a new one is read before its look and colours reach the words and the panels)
  const hasPhoto = useDrawnPhoto((p) => p !== null);
  // (where the device asks for more contrast, a light look that would not read at that strength is no light look: the picture is drawn dark)
  const strict = useMoreContrast();
  const photoHasLight = useDrawnPhoto((p) => p !== null && hasLight(p, strict));
  const devPhoto = useBackdrop((s) => s.dev && s.photo !== null);
  const appearance: Chosen = useMemo(() => {
    const wanted: Background = devPhoto ? "photo" : DEV_SKY ? "sky" : chosenBackground;
    return { mode: chosenMode, background: drawnBackground(wanted, hasPhoto) };
  }, [chosenMode, chosenBackground, hasPhoto, devPhoto]);
  const preference = toPreference(appearance);
  const setPreference = useThemePreference((s) => s.setPreference);
  const system = useColorScheme();
  const chatTheme = useChatTheme();
  // a computer's say over its surfaces over a picture: the picture's own colour, the tint and the see-through (none while transparency is reduced)
  const hue = useDrawnPhoto((p) => (PANELS_HERE ? (p?.ground ?? null) : null));
  const panelTint = useLook((s) => s.panelTint);
  const panelClear = useLook((s) => s.panelClear);
  const reduceTransparency = useReduceTransparency();
  const panels: Panels | null = useMemo(
    () => (appearance.background !== "photo" ? null : panelsOver(hue, panelTint, panelClear, reduceTransparency)),
    [hue, appearance.background, panelTint, panelClear, reduceTransparency],
  );

  // The Sylo sky: its clock runs, its daylight dim when the mode is dark (the device's own dark mode on "match the device"), and the scheme is the one its
  // words need (the tone changes a few times a day, at dawn and dusk, so the whole app is drawn again only then; the sky's colours move in their own store)
  const sylo = appearance.background === "sky";
  const systemDark = system !== "light";
  useSkyClock(sylo, wantsDark(appearance.mode, systemDark));
  const skyTone = useSky((st) => st.sky?.tone ?? null);
  // A picture: its look follows the mode (its dark one where it has no light one), and its words and glass take that look's tone
  const look = lookOf(appearance.mode, systemDark, photoHasLight);
  const tone: SkyTone | null = sylo ? skyTone : appearance.background === "photo" ? (look === "light" ? "ink" : "night") : null;
  const scheme: Scheme = schemeOf(appearance, system === "light", skyTone, look);

  // Native appearance follows a forced Light or Dark, so native chrome stays in sync. On the sky it stays the phone's own: the sky reads the
  // phone's dark mode (`systemDark`, through useColorScheme), and forcing the window to the sky's scheme made useColorScheme report that
  // instead, so on a light-mode iPhone by day the sky flipped bright, dim, bright… and never settled. What draws in the sky's scheme takes it
  // itself (the status bar, Glass and the tab bar get `scheme`).
  useEffect(() => {
    if (Platform.OS === "web") return;
    Appearance.setColorScheme(nativeScheme(appearance, look));
  }, [appearance, look]);
  // The web has no Appearance to set: the page's own chrome is painted to the choice instead. On the sky or a picture, the page behind the app (the
  // overscroll, the browser's own bar, a window's edge while it is resized) takes its top colour, read live: the sky moves every few minutes and a
  // new picture can keep the same look, and either left the bar on the colour of hours (or a picture) before. A string each: this draws again only
  // when the colour itself moves, and the theme below is not built again for it.
  const skyTop = useSky((st) => (PAINTS_DOCUMENT && sylo ? (st.sky?.colors[0] ?? null) : null));
  const photoTop = useDrawnPhoto((p) => (PAINTS_DOCUMENT && appearance.background === "photo" ? (p?.colors[look].top ?? null) : null));
  useEffect(() => {
    if (!PAINTS_DOCUMENT || typeof document === "undefined") return;
    paintDocument(document, scheme, skyTop ?? photoTop ?? colors[scheme].bg.canvas);
  }, [scheme, skyTop, photoTop]);
  const theme = useMemo(
    () => buildTheme(scheme, preference, setPreference, chatTheme, tone, false, appearance.mode, appearance.background, panels),
    [scheme, preference, setPreference, chatTheme, tone, appearance.mode, appearance.background, panels],
  );
  return (
    <PageThemeContext value={theme}>
      <ThemeContext value={theme}>{children}</ThemeContext>
    </PageThemeContext>
  );
}

/**
 * A preview's own theme: the page's, under a picture's other look (Settings' Light | Dark peek, features/settings/ChatPreview.tsx), with the
 * picture's own highlight and panels; or under the Sylo sky at another hour (Settings' time of day). Only what is drawn inside it reads it;
 * nothing is chosen. `look` and `sky` null: the page's own, as it is.
 */
export function PeekScope({
  look,
  photo,
  sky = null,
  children,
}: {
  look: Scheme | null;
  photo: BackdropPhoto | null;
  /** The Sylo sky at another hour (Settings' time of day): the words and glass that hour's sky takes, in place of `look`. */
  sky?: SkyState | null;
  children: ReactNode;
}) {
  const page = usePageTheme();
  const ground = photo?.ground ?? null;
  const chatTheme = resolveChatTheme(
    useLook((s) => s.chatTheme),
    photo === null ? null : pictureColour(photo),
  );
  const panelTint = useLook((s) => s.panelTint);
  const panelClear = useLook((s) => s.panelClear);
  const reduceTransparency = useReduceTransparency();
  const theme = useMemo(
    () =>
      sky !== null
        ? buildTheme(sky.tone === "ink" ? "light" : "dark", page.preference, page.setPreference, chatTheme, sky.tone, false, page.mode, "sky")
        : look === null
          ? null
          : buildTheme(
              look,
              page.preference,
              page.setPreference,
              chatTheme,
              look === "light" ? "ink" : "night",
              false,
              page.mode,
              "photo",
              panelsOver(ground, panelTint, panelClear, reduceTransparency),
            ),
    [sky, look, ground, page.preference, page.setPreference, page.mode, chatTheme, panelTint, panelClear, reduceTransparency],
  );
  if (theme === null) return children;
  return (
    <PageThemeContext value={theme}>
      <ThemeContext value={theme}>{children}</ThemeContext>
    </PageThemeContext>
  );
}

/**
 * The dark scheme under whatever the person chose, for a screen that is always dark (the browser's takeover): what reads the theme inside it
 * (the skeleton's bones, a tertiary word) is drawn for its dark ground, never for the light page it would sit on.
 */
export function DarkScope({ children }: { children: ReactNode }) {
  const outer = useTheme();
  const chatTheme = useChatTheme();
  // a screen that is always dark has its own ground: never the sky's clear page and glass under it
  const preference = outer.preference === "sylo" ? "dark" : outer.preference;
  const theme = useMemo(
    () => buildTheme("dark", preference, outer.setPreference, chatTheme, null, false, outer.mode, "none"),
    [preference, outer.setPreference, chatTheme, outer.mode],
  );
  return <ThemeContext value={theme}>{children}</ThemeContext>;
}

/** The colours a floating layer takes (FloatScope's), for a layer drawn by CSS that can't sit under the scope: the theme's own off the sky. */
export function useFloatColors(): Colors {
  const outer = useTheme();
  const chatTheme = useChatTheme();
  const on = outer.preference === "sylo" && outer.sky;
  return useMemo(
    () =>
      on ? buildTheme(outer.scheme, outer.preference, outer.setPreference, chatTheme, outer.tone, true, outer.mode, outer.background).colors : outer.colors,
    [on, outer, chatTheme],
  );
}

/**
 * A layer that floats over the page (Settings' card, a menu, a dialog, search, a sheet): on the Sylo sky, everything inside reads the floating
 * colours (./sky-theme.ts `skyFloatColors`), an opaque ground tinted to the hour, so the page under it never shows through. Elsewhere it changes
 * nothing.
 *
 *   <FloatScope><Glass style={styles.card}>…</Glass></FloatScope>
 */
export function FloatScope({
  off = false,
  children,
}: {
  /** The layer is part of the page here (a panel beside it): the sky's own colours. */
  off?: boolean;
  children: ReactNode;
}) {
  const outer = useTheme();
  const chatTheme = useChatTheme();
  const on = outer.preference === "sylo" && outer.sky && !off;
  const theme = useMemo(
    () => (on ? buildTheme(outer.scheme, outer.preference, outer.setPreference, chatTheme, outer.tone, true, outer.mode, outer.background) : outer),
    [on, outer, chatTheme],
  );
  return <ThemeContext value={theme}>{children}</ThemeContext>;
}

/**
 * The page's own theme, from anywhere: inside a floating layer (Settings over the app on a computer) it is still the page's, with its colours over
 * the sky or a picture. For a preview of the page drawn inside such a layer (features/settings/ChatPreview.tsx). Outside one it is `useTheme()`.
 */
export function usePageTheme(): Theme {
  const page = use(PageThemeContext);
  const here = useTheme();
  return page ?? here;
}

/** Resolved tokens for the active scheme. Must be under <ThemeProvider>. */
export function useTheme(): Theme {
  const t = use(ThemeContext);
  if (!t) throw new Error("useTheme() needs <ThemeProvider> above it");
  return t;
}
