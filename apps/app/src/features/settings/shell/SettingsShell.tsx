/**
 * SettingsShell: where Settings' pages are drawn (the founder: "a beautiful pop overlay modal").
 *
 *   Web, a window ≥ 840 × 520:                     Web, narrower: the phone's pages, full-window.
 *   ░░░░░░░░░░░░░ the app, dimmed ░░░░░░░░░░░░░░    iOS and Android: the native sheet (this is a
 *   ░░ ┌ Settings ──────┬ General ───────── ⊗ ┐ ░░   pass-through that only provides the context).
 *   ░░ │ ⚙ General      │ ┌ Account …      ↗ ┐ │ ░░
 *   ░░ │ ⧉ Connectors   │ │ …                 │ │ ░░
 *   ░░ │ ▭ Wallet …     │ (the page scrolls    │ ░░
 *   ░░ │ ⎋ Sign out      │  inside the pane)    │ ░░
 *   ░░ └────────────────┴──────────────────────┘ ░░
 *
 * - One tree at every width: the card, the sidebar's slot and the pane keep their places, so a window
 *   crossing 840 never remounts a page (a draft survives a resize).
 * - Drawn through react-native-web's Modal: a portal above the app, focus held inside, Escape closes
 *   the top layer only (a dialog over Settings takes Escape and focus, then gives them back), and
 *   focus returns to what opened it.
 * - In: the backdrop fades (250 ms), the card rises 8 pt from .96, a fade only
 *   under Reduce Motion. Out: one fade, 150 ms, then the route goes. Tab switches don't animate.
 * - The report opened alone (the web shell's menu: /settings/report) lays over the app, not Settings:
 *   the card stays out of sight under it and closing the report closes everything. So does the connect sheet opened from outside Settings
 *   (a to-do's Connect email) with no page of Settings beneath it, and so does Add Sylo to your Chrome opened from Computers.
 */
import { t } from "@lingui/core/macro";
import { type Href, router, useNavigation, usePathname, useRootNavigationState } from "expo-router";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { Modal, Platform, StyleSheet, useWindowDimensions, View } from "react-native";
import Animated from "react-native-reanimated";
import { SafeAreaProvider } from "react-native-safe-area-context";

import { cssEase, duration, FloatScope, ms, radius, useReducedMotion, useTheme } from "@/design";
import { useVault } from "@/features/vault/store";
import { useLanguageUpdates } from "@/i18n/Provider";
import { useActiveLocale } from "@/i18n/updates";
import { Backdrop } from "@/ui";
import { PageInsets, useSheetMetrics } from "@/ui/page-insets";
import { closeSettings, findRoute, leaveSettingsFor, type NavState, SettingsShellContext, type SettingsShell as Shell, useWideSettings } from "./context";
import { Sidebar, tabElementId } from "./Sidebar";
import { NO_TAB_ROUTES, OVERLAY_ROUTES, type SettingsTabId, tabOfRoute } from "./tabs";

/** The card's size at most (the founder's reference, ~940 × 700) and its least margin to the window. */
const CARD = { width: 940, height: 700, margin: 32 } as const;

export function SettingsShell({ children }: { children: ReactNode }) {
  // Settings lies over the app (a card on the web, the native sheet on a phone): on the Sylo sky it takes its own opaque ground, so the app under
  // it never shows through its rows
  return <FloatScope>{Platform.OS === "web" ? <WebShell>{children}</WebShell> : <NativeShell>{children}</NativeShell>}</FloatScope>;
}

/**
 * The phone: the native sheet draws everything; the shell says how to close it and how to leave it, and gives the sheet its own safe area. On iOS the
 * sheet stands under the status bar, so its pages measure their insets inside it (top 0) and not the window's: with the window's, every page of Settings
 * began a status bar's height below the sheet's top, an empty band over the title. From the sheet's own insets from the first frame (ui/page-insets
 * `useSheetMetrics`), so nothing jumps as the sheet rises.
 */
function NativeShell({ children }: { children: ReactNode }) {
  // the root stack's navigation for this route (this layout is its screen)
  const navigation = useNavigation();
  const shell: Shell = {
    wide: false,
    web: false,
    close: () => closeSettings(),
    // the sheet goes as a whole (its route, popped from the root), then the place opens in the app;
    // `navigate` alone would open it over Settings, which would stay under it
    leaveTo: (href) => {
      const popped = navigation.canGoBack();
      if (popped) navigation.goBack();
      leaveSettingsFor(href, popped);
    },
    tab: "general",
  };
  const sheet = useSheetMetrics();
  return (
    <SettingsShellContext value={shell}>
      <SafeAreaProvider initialMetrics={sheet}>
        <PageInsets>{children}</PageInsets>
      </SafeAreaProvider>
    </SettingsShellContext>
  );
}

type StackRoute = { name: string; params?: object };

/** Settings' own stack, as the root navigation state holds it (empty before it first mounts). */
function useSettingsRoutes(): StackRoute[] {
  const state = findRoute(useRootNavigationState(), "settings")?.state as NavState | undefined;
  const routes = (state?.routes ?? []) as StackRoute[];
  return routes.slice(0, (state?.index ?? routes.length - 1) + 1);
}

function WebShell({ children }: { children: ReactNode }) {
  useLanguageUpdates();
  // the tabs' words are kept by the compiler for the life of the component: the pane starts over when the language changes
  const locale = useActiveLocale();
  const theme = useTheme();
  const { colors } = theme;
  const reduced = useReducedMotion();
  const wide = useWideSettings();
  const { width: winW, height: winH } = useWindowDimensions();
  // the root stack's navigation for this route (this layout is its screen): closing pops it
  const navigation = useNavigation();
  const cards = useVault((s) => s.cards);

  const routes = useSettingsRoutes();
  // the page under any dialog or sheet: its tab is the lit one
  let below = routes.length - 1;
  while (below > 0 && OVERLAY_ROUTES.has(routes[below].name)) below--;
  const here = usePathname();
  // Settings opened straight onto a page from outside (a to-do's button) has no stack in the navigation state yet: its address names the page
  const page = routes[below] ?? (here.startsWith("/settings/") ? { name: here.split("/")[2] } : undefined);
  const top = routes[routes.length - 1];
  const tab: SettingsTabId = page
    ? tabOfRoute(page.name, (page as StackRoute).params as Record<string, unknown>, (id) => cards.some((c) => c.id === id))
    : "general";
  // a page no tab owns (the Kit, from Tasks) lights none of them
  const lit: SettingsTabId | null = page && NO_TAB_ROUTES.has(page.name) ? null : tab;
  // the report opened alone, or the connect sheet opened from a place outside Settings (Tasks' Connect email) with no page of Settings under it but the first
  const alone =
    (top?.name === "report" && !(top.params as { from?: string } | undefined)?.from) ||
    ((here === "/settings/connect-sheet" || here === "/settings/chrome") && routes.slice(0, -1).every((route) => route.name === "index"));

  // focus starts where you'd start: the lit tab in the modal, the header's button (Close or Back) on the phone's page;
  // never the backdrop, which react-native-web's trap would otherwise take first.
  // A page no tab owns (the Kit, opened from Tasks) starts on the pane itself: a tab or Close lit with a ring would read as selected there
  const pane = useRef<View>(null);
  useEffect(() => {
    if (alone) return;
    const t = setTimeout(() => {
      const el =
        lit === null
          ? (pane.current as unknown as HTMLElement | null)
          : wide
            ? document.getElementById(tabElementId(lit))
            : document.querySelector('[data-testid="settings-close"], [data-testid="settings-back"]');
      (el as HTMLElement | null)?.focus({ preventScroll: true });
    }, 30);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const [leaving, setLeaving] = useState(false);
  const closing = useRef(false);
  const close: Shell["close"] = ({ now = false } = {}) => {
    if (closing.current) return;
    closing.current = true;
    const go = () => {
      // pop Settings' whole route from the root stack; opened straight from a link there's nothing under it
      if (navigation.canGoBack()) navigation.goBack();
      else router.replace("/chat" as Href);
    };
    if (now) return go();
    setLeaving(true);
    setTimeout(go, ms(duration.quick));
  };

  const leaveTo: Shell["leaveTo"] = (href) => {
    if (closing.current) return;
    closing.current = true;
    setLeaving(true);
    // after the fade: Settings' route goes from the root stack, then the place opens in the app
    // (`navigate` alone opened it over Settings, which stayed mounted, invisible, under it)
    setTimeout(() => {
      const popped = navigation.canGoBack();
      if (popped) navigation.goBack();
      leaveSettingsFor(href, popped);
    }, ms(duration.quick));
  };

  // the entrance is chosen once, at the open: a window crossing 840 later restyles the card but never
  // replays its arrival (a new animation object would restart it)
  const [enter] = useState(() => (reduced ? ENTER_FADE : wide ? ENTER_CARD : ENTER_PAGE));

  const cardW = Math.min(CARD.width, winW - CARD.margin * 2);
  const cardH = Math.min(CARD.height, winH - CARD.margin * 2);
  const shell: Shell = { wide, web: true, close, leaveTo, tab };

  return (
    <SettingsShellContext value={shell}>
      <Modal transparent visible animationType="none" onRequestClose={() => close()} {...({ "aria-label": t`Settings` } as object)}>
        <Animated.View style={[styles.fill, FADE, { opacity: leaving ? 0 : 1 }]}>
          {/* the app, dimmed: a click on it closes Settings (never the only way: the X, Escape) */}
          <Animated.View style={[StyleSheet.absoluteFill, ENTER_BACKDROP]}>
            <Backdrop color={wide && !alone ? colors.bg.scrim : "transparent"} onPress={wide && !alone ? () => close() : undefined} />
          </Animated.View>
          <View style={wide ? styles.center : styles.fill} pointerEvents="box-none">
            <Animated.View
              style={[wide ? { width: cardW, height: cardH } : styles.fill, enter, alone && styles.hidden]}
              {...(alone ? ({ "aria-hidden": true } as object) : null)}
            >
              <View style={[styles.clip, wide && styles.cardClip, { backgroundColor: colors.bg.grouped }]}>
                {wide ? <Sidebar key={locale} tab={lit} height={cardH} /> : null}
                {wide ? <View style={[styles.seam, { backgroundColor: colors.separator }]} /> : null}
                <View ref={pane} tabIndex={-1} style={styles.pane} {...(wide ? ({ role: "tabpanel" } as object) : null)}>
                  {children}
                </View>
              </View>
              {/* the rim and the lift, drawn over the content (a page's own ground would hide an inset rim) */}
              {wide ? <View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.rim, { boxShadow: theme.elevation.lift }]} /> : null}
            </Animated.View>
          </View>
        </Animated.View>
      </Modal>
    </SettingsShellContext>
  );
}

const FADE = { transitionProperty: "opacity", transitionDuration: duration.quick, transitionTimingFunction: cssEase.out } as const;
const ENTER_BACKDROP = {
  animationName: { from: { opacity: 0 }, to: { opacity: 1 } },
  animationDuration: duration.fast,
  animationTimingFunction: cssEase.out,
} as const;
const ENTER_CARD = {
  animationName: { from: { opacity: 0, transform: [{ translateY: 8 }, { scale: 0.96 }] }, to: { opacity: 1, transform: [{ translateY: 0 }, { scale: 1 }] } },
  animationDuration: duration.fast,
  animationTimingFunction: cssEase.out,
} as const;
/** Narrow: the page rises into place (no scale: it fills the window). */
const ENTER_PAGE = {
  animationName: { from: { opacity: 0, transform: [{ translateY: 8 }] }, to: { opacity: 1, transform: [{ translateY: 0 }] } },
  animationDuration: duration.fast,
  animationTimingFunction: cssEase.out,
} as const;
const ENTER_FADE = {
  animationName: { from: { opacity: 0 }, to: { opacity: 1 } },
  animationDuration: duration.crossfade,
  animationTimingFunction: cssEase.out,
} as const;

const styles = StyleSheet.create({
  fill: { flex: 1 },
  center: { flex: 1, alignItems: "center", justifyContent: "center" },
  hidden: { opacity: 0, pointerEvents: "none" },
  clip: { flex: 1, flexDirection: "row", overflow: "hidden" },
  cardClip: { borderRadius: radius.panel, borderCurve: "continuous" },
  rim: { borderRadius: radius.panel, borderCurve: "continuous" },
  seam: { width: StyleSheet.hairlineWidth },
  // focusable by script only (the start of a page no tab owns), never ringed
  pane: { flex: 1, minWidth: 0, outlineWidth: 0, outlineColor: "transparent" },
});
