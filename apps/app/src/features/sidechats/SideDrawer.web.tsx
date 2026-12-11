import { t } from "@lingui/core/macro";
import { type CSSProperties, Fragment, type ReactNode, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { StyleSheet, useWindowDimensions, View } from "react-native";
import Animated, { FadeIn, FadeInLeft, FadeOut, FadeOutLeft } from "react-native-reanimated";
import { cssCurve, ease, FloatScope, isReducedMotion, ms, useReducedMotion, useTheme } from "@/design";
import { frameFilter } from "@/design/backdrop/panels";
import { closeYourSylo, useSyloPanel } from "@/features/sylo/open";
import { injectCSS } from "@/fx/injectCSS.web";
import { useLanguageUpdates } from "@/i18n/Provider";
import { useActiveLocale } from "@/i18n/updates";
import { useShell } from "@/nav/accessory/store";
import { swipesSidebar } from "@/nav/app-sidebar";
import { besideNow, besidePage, OVER_PAGE_W, toggleChatBeside, useBesideShown } from "@/nav/chat-beside";
import { AsideToggle } from "@/nav/sylonav/AsideToggle.web";
import { crowdsPanel, desk, deskStart, isSidebarChord } from "@/nav/sylonav/desk";
import { focusWhenReady } from "@/nav/sylonav/focus-ready";
import { holdInert } from "@/nav/sylonav/inert";
import { panel as yourSylo } from "@/nav/sylonav/layout";
import { MAIN_ID } from "@/nav/sylonav/target";
import { HAS_TAB_BAR } from "@/nav/tabs";
import { TITLE_ROW_H, titleRowOn, useTitleRow } from "@/nav/title-row";
import { RELEASE } from "@/release";
import { useLook } from "@/state/look";
import { Backdrop } from "@/ui";
import { useEscape } from "@/ui/escape";
import { SearchHost } from "../search/SearchHost";
import { DeskEdge } from "./DeskEdge";
import { setDeskSidebar, useDeskSidebar } from "./deskSidebar";
import { escapeClosesPanel } from "./escape-closes";
import { SidebarBody } from "./SidebarBody";
import { useSideChats } from "./store";
import { touchScreen, useWebSwipe } from "./web-swipe";

const PANEL_W = 300;
const panelDialog = () => `[role="dialog"][aria-label="${t`Chats`}"]`;

export function SideDrawer({ children }: { children: ReactNode }) {
  const open = useSideChats((s) => s.drawer);
  // the compiler keeps a word it made once for the life of the component; a new language starts the sidebar over (it costs nothing the rest of the time)
  const locale = useActiveLocale();
  const { width } = useWindowDimensions();
  const tab = useShell((s) => s.tab);
  const page = useRef<View>(null);
  const docked = deskStart(width, true) !== null;
  const beside = useBesideShown();
  const openFromSwipe = useCallback(() => useSideChats.getState().setDrawer(true), []);
  // the chats over a page are the chat-beside's: when the chat stops standing beside the page (its ▯ put it away, the person left the page) they go with it,
  // and the flag with them, so it never stays set behind a docked window (Chat would read every reply as away, and its ▯ would press on nothing)
  const besideWas = useRef(beside);
  useEffect(() => {
    if (besideWas.current && !beside && docked && useSideChats.getState().drawer) useSideChats.getState().setDrawer(false);
    besideWas.current = beside;
  }, [beside, docked]);
  // a touch screen: a rightward swipe anywhere on Chat or Remote opens the panel, as the phone's does (the web has no swipe to reply to compete with)
  const swipes = RELEASE.chat.sideChats && !docked && touchScreen() && (!HAS_TAB_BAR || swipesSidebar(tab));
  useWebSwipe(page, 1, swipes && !open, openFromSwipe);
  // the browser's own swipe back to the last page starts from the same sideways move; the page is not its to take while the swipe is ours
  useEffect(() => {
    if (!swipes) return;
    const root = document.documentElement.style;
    const before = root.overscrollBehaviorX;
    root.overscrollBehaviorX = "none";
    return () => {
      root.overscrollBehaviorX = before;
    };
  }, [swipes]);
  if (!RELEASE.chat.sideChats) {
    return (
      <View style={styles.fill}>
        {children}
        <SearchHost />
      </View>
    );
  }
  return (
    // pan-y: a sideways move is ours, not the browser's own pan or its swipe back to the last page (a sideways-scrolling block keeps its own)
    <View ref={page} style={swipes ? [styles.fill, styles.panY] : styles.fill}>
      {children}
      {docked ? <DeskSidebar key={locale} /> : null}
      {/* over the page: a phone-width window's chats panel, and the website's chats while the main chat stands beside a page (nav/chat-beside.ts), for a pick */}
      {open && (!docked || beside) ? (
        // keyed apart from the sidebar beside it (both start over with the language, as their own `locale` key does)
        <Fragment key="panel">
          <Panel key={locale} start={docked ? desk.rail : 0} />
        </Fragment>
      ) : null}
      <SearchHost />
    </View>
  );
}

const DESK_CSS = `
/* its slot, past the rail: a sidebar put away slides out under the rail, and what is drawn in the rail's strip is clipped here, not left to a hidden state that a child can override */
.sd-desk-slot { position: absolute; top: var(--title-row, 0px); bottom: 0; inset-inline-start: ${desk.rail}px; width: var(--desk-w, ${desk.width}px); z-index: 40; overflow: hidden; pointer-events: none; }
.sd-desk { position: absolute; top: 0; bottom: 0; inset-inline-start: 0; width: var(--desk-w, ${desk.width}px); pointer-events: auto; box-sizing: border-box; display: flex;
  flex-direction: column; padding: 12px; background: var(--sd-bg); border-inline-end: 1px solid var(--sd-line); --sd-dir: 1;
  backdrop-filter: var(--sd-blur, none); -webkit-backdrop-filter: var(--sd-blur, none);
  transition: transform ${desk.ms}ms ${cssCurve.out}, visibility 0s; }
.sd-desk[dir="rtl"] { --sd-dir: -1; }
/* the Mac window's title row: the sidebar is the start of the window's body, its corner the body's */
:root[data-title-row] .sd-desk-slot { border-start-start-radius: 12px; }
:root[data-title-row] .sd-desk { border-start-start-radius: 12px; border-top: 1px solid var(--sd-line); border-inline-start: 1px solid var(--sd-line); }
/* put away: it slides out past the window's edge, and once there it's hidden (inert from the start) */
.sd-desk[data-open="false"] { transform: translateX(calc(-100% * var(--sd-dir))); visibility: hidden;
  transition: transform ${desk.ms}ms ${cssCurve.out}, visibility 0s linear ${desk.ms}ms; }
/* Reduce Motion: it fades in, and leaves at once: the page takes its room in that same frame, and a fade would show the two through each other */
.sd-desk[data-rm="true"] { transform: none; transition: opacity ${desk.ms}ms ${cssCurve.out}, visibility 0s; }
.sd-desk[data-rm="true"][data-open="false"] { opacity: 0; transition: none; }
/* its edge: dragged to make it narrower or wider (nothing drawn at rest, the cursor finds it; a line while it is hovered or dragged) */
.sd-edge { position: absolute; top: 0; bottom: 0; inset-inline-end: 0; width: 9px; z-index: 2; cursor: col-resize; pointer-events: auto; touch-action: none; outline: none; }
.sd-edge::after { content: ''; position: absolute; top: 0; bottom: 0; inset-inline-end: 0; width: 2px; background: transparent; transition: background-color 120ms ease; }
.sd-edge[data-dragging="true"]::after { background: var(--sd-accent); }
@media (hover: hover) and (pointer: fine) { .sd-edge:hover::after { background: var(--sd-accent); } }
.sd-edge:focus-visible::after { background: var(--sd-focus); width: 3px; }
.sd-desk[data-open="false"] ~ .sd-edge { display: none; }
:root[data-desk-resizing], :root[data-desk-resizing] * { cursor: col-resize !important; user-select: none !important; }
/* while the edge is dragged the page keeps to it exactly: none of the ease it takes for Your Sylo's panel, which would leave it trailing the edge */
:root[data-desk-resizing] #${MAIN_ID} { transition: none !important; }
/* the page makes room on the same beat, on transform alone: its padding snaps to the new room and its content slides from where it was (setDesk's FLIP), so
   the whole page is laid out once, not on every frame of the move (this rule outranks Your Sylo's padding ease while the sidebar moves). The content moves,
   not <main>: on the Mac <main> is the window's body, and slid whole its top line fell short of the window's right edge for the length of the slide */
#${MAIN_ID}[data-desk="move"][data-desk] { transition: none; }
#${MAIN_ID}[data-desk="move"] > :first-child { transition: transform ${desk.ms}ms ${cssCurve.out}; }
:root[data-reduce-motion] .sd-desk { transition: opacity ${desk.ms}ms ${cssCurve.out}, visibility 0s; }
:root[data-reduce-motion] .sd-desk[data-open="false"] { transform: none; opacity: 0; transition: none; }
:root[data-reduce-motion] #${MAIN_ID}[data-desk] > :first-child { transition: none; }
@media (forced-colors: active) { .sd-desk { border-inline-end-color: CanvasText; } }
`;

let roomTimer: ReturnType<typeof setTimeout> | undefined;
/**
 * The page's content as the sidebar moves (FLIP: First, Last, Invert, Play): the centre it stood at before its room changed. Its centre, not its edge: a page
 * beside the sidebar keeps its column centred in the room it has (nav/frame.ts, Chat's column), so the column travels half the sidebar's way, as it did when
 * the padding eased. Slid by its edge it stood half a sidebar the wrong way on the first frame, then travelled twice as far.
 */
let flip: { page: HTMLElement; first: number } | null = null;
const centre = (el: HTMLElement) => {
  const b = el.getBoundingClientRect();
  return (b.left + b.right) / 2;
};

/**
 * The page put back where it stood and eased to its new place. A layout effect of the sidebar calls it, in the commit that gives the page its new room and
 * before that frame is drawn, however React schedules the commit (a frame's callback could come before it, and the page then jumped).
 */
function playFlip() {
  const f = flip;
  if (!f) return;
  flip = null;
  const { page } = f;
  // where the new room puts it: measured with no slide on it (one that hasn't finished would count)
  page.style.transition = "none";
  page.style.transform = "none";
  const d = f.first - centre(page);
  if (Math.abs(d) >= 0.5) {
    page.style.transform = `translateX(${d}px)`;
    // the start is in the page's style before the ease is turned back on, or it would jump straight to its end
    void getComputedStyle(page).transform;
  }
  page.style.transition = "";
  page.style.transform = "";
}
/** A side chat's menu and its dialogs (react-native-web's Modal), and the keyboard shortcuts' dialog. */
const MODAL = 'dialog[open], [aria-modal="true"]';
/** The sidebar's search, which opens the app's one search: what takes the focus when the sidebar is brought back. */
const searchButton = () => `[aria-label="${t`Search`}"]`;

/**
 * Opens or puts away the desktop window's sidebar. The page's <main> is marked first, so its content slides on the sidebar's beat, and
 * focus inside a sidebar going away goes to the page. Where the window can't keep Your Sylo beside the page too, Your Sylo steps aside
 * first: left open it would turn into a layer over the page, and take the page's focus under its scrim.
 */
function setDesk(open: boolean, reduced: boolean, nav: HTMLElement | null, keep = true) {
  const main = document.getElementById(MAIN_ID);
  if (open && useSyloPanel.getState().open && crowdsPanel(window.innerWidth, yourSylo)) closeYourSylo();
  const page = main?.firstElementChild instanceof HTMLElement ? main.firstElementChild : null;
  // where the page's content stands now (a slide still under way included), to slide it from there once its room has changed; only a change moves it
  if (main && page && !reduced && useDeskSidebar.getState().open !== open) {
    flip = { page, first: centre(page) };
    clearTimeout(roomTimer);
    main.dataset.desk = "move";
    roomTimer = setTimeout(() => {
      delete main.dataset.desk;
      page.style.transform = "";
      flip = null;
    }, desk.ms + 50);
  }
  if (!open && nav?.contains(document.activeElement)) main?.focus({ preventScroll: true });
  if (keep) setDeskSidebar(open);
  else useDeskSidebar.setState({ open });
}

/**
 * The fold on the pages the chat stands beside (nav/ChatBesideToggle.web.tsx): the sidebar goes as one of them comes up and comes back as it leaves,
 * on the same beat as ⌘\ (the page's room eases with it, focus inside it moves to the page, Your Sylo gives way where there is no room), but not as
 * the person's choice: the saved one is untouched.
 */
export function foldDeskSidebar(open: boolean) {
  setDesk(open, isReducedMotion(), document.querySelector<HTMLElement>(".sd-desk"), false);
}

/** Puts the wide window's sidebar away (the bar's ☰ when it is open), on the same beat as ⌘\. */
export function hideDeskSidebar() {
  setDesk(false, isReducedMotion(), document.querySelector<HTMLElement>(".sd-desk"));
}

/** The wide window's sidebar: the phone's sidebar body beside the page (see the header). */
function DeskSidebar() {
  useLanguageUpdates();
  const { colors, frame } = useTheme();
  const reduced = useReducedMotion();
  const open = useDeskSidebar((s) => s.open);
  const drawer = useSideChats((s) => s.drawer);
  const shortcuts = useLook((s) => s.keyboardShortcuts);
  const nav = useRef<HTMLElement>(null);
  const focusSearch = useRef(false);
  const [dir] = useState<"ltr" | "rtl">(() => (document.documentElement.dir === "rtl" ? "rtl" : "ltr"));

  useEffect(() => injectCSS("sylo-desk", DESK_CSS), []);

  // Chat's ≡ Chats (shown while the sidebar is away) brings it back, with focus in its search, as the chats panel opened. Already here, the
  // window grew past the chats panel while that was open: this is its place now, and the search takes the focus it held
  useEffect(() => {
    // the website's chat beside a page opens the chats over the page instead (`Panel`): the drawer flag is that panel's then
    if (!drawer || besideNow()) return;
    useSideChats.getState().setDrawer(false);
    if (useDeskSidebar.getState().open) return void nav.current?.querySelector<HTMLElement>(searchButton())?.focus();
    focusSearch.current = true;
    setDesk(true, reduced, nav.current);
  }, [drawer, reduced]);

  // the window shrank to a phone's while focus was in here: it goes to the page, not nowhere. A layout effect's cleanup runs while the
  // sidebar is still in the page
  useLayoutEffect(() => {
    const el = nav.current;
    return () => {
      if (el?.contains(document.activeElement)) document.getElementById(MAIN_ID)?.focus({ preventScroll: true });
    };
  }, []);

  // the page's content slides from where it stood (setDesk's FLIP), in the commit that gave it its new room
  useLayoutEffect(playFlip, [open]);

  // once it's in reach (no longer inert), not before: an inert field can't take focus
  useLayoutEffect(() => {
    if (!open || !focusSearch.current) return;
    focusSearch.current = false;
    nav.current?.querySelector<HTMLElement>(searchButton())?.focus();
  }, [open]);

  // ⌘\ (Ctrl+\): away and back, as a Mac app's sidebar; off with the rest of the shortcuts (Look). A chord is never text, so it works in a
  // field: caught on the way down, as react-native-web's fields stop their keys. Not while a menu or dialog is open, which holds the keys
  useEffect(() => {
    if (!shortcuts) return;
    const onKey = (e: KeyboardEvent) => {
      if (!isSidebarChord(e) || e.repeat || document.querySelector(MODAL)) return;
      e.preventDefault();
      // the Mac window on Tasks, Feed, Ideas, Mepedia or Drive: ⌘\ does what its title row's ▯ does there, the chat beside the page (nav/PageSteps.web.tsx)
      if (titleRowOn() && besidePage(useShell.getState().tab)) return toggleChatBeside();
      setDesk(!useDeskSidebar.getState().open, reduced, nav.current);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [shortcuts, reduced]);

  return (
    <div className="sd-desk-slot" dir={dir}>
      <nav
        ref={nav}
        className="sd-desk"
        aria-label={t`Chats`}
        dir={dir}
        data-open={open}
        data-rm={reduced}
        inert={!open}
        style={{ "--sd-bg": frame, "--sd-blur": frameFilter(frame), "--sd-line": colors.separator } as CSSProperties}
      >
        <SidebarBody open={open} docked />
      </nav>
      <DeskEdge />
    </div>
  );
}

/** Floats over the page: on the Sylo sky it takes its own opaque ground (FloatScope), so the page never shows through it. */
export function Panel(props: Parameters<typeof PanelLayer>[0]) {
  return (
    <FloatScope>
      <PanelLayer {...props} />
    </FloatScope>
  );
}

/** The chats panel, over whatever page is up: the Hub's, which stands over the app this drawer is under. */
function PanelLayer({ start = 0 }: { start?: number }) {
  useLanguageUpdates();
  const { colors, elevation } = useTheme();
  const reduced = useReducedMotion();
  // beside the rail (the website's chats over a page): the rail's own column stays, and the panel needs no ☰ of the bar's to put it away
  const besideRail = start > 0;
  // over the page beside the rail it is as wide as Background tasks over the page (nav/chat-beside.ts); a narrow window's drawer keeps its own
  const panelW = besideRail ? OVER_PAGE_W : PANEL_W;
  // the Mac window's title row stays the window's (its ▯ and its drag): the panel and its scrim start under it
  const top = useTitleRow() ? TITLE_ROW_H : 0;
  const close = () => useSideChats.getState().setDrawer(false);
  // a touch screen: a leftward swipe puts the panel away, on it or on the page it stands over
  useWebSwipe(
    null,
    -1,
    touchScreen(),
    useCallback(() => useSideChats.getState().setDrawer(false), []),
  );

  // Esc, from the search field too: the panel, and nothing under it (@/ui/escape, which hears it on the way down). A side chat's menu or a dialog
  // over it takes its own Esc first (the Modal closes itself on keyup)
  useEscape(true, () => {
    if (!escapeClosesPanel(document.querySelectorAll(MODAL), document.querySelector(panelDialog()))) return;
    close();
  });

  // a modal panel: what's behind it is out of reach while it's open, and focus goes back to what opened it
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    const main = document.getElementById(MAIN_ID);
    // held, not set: Your Sylo's panel over a narrow window holds the page inert too, and it stays so while that's open
    const release = main ? holdInert(main) : null;
    // the bar (which held the focus) goes inert with the page: focus moves into the panel, to its ☰ (or its first control where the window has no strip).
    // The panel fades in and is `visibility: hidden` until it has begun to show, and a hidden control ignores focus(): asked each frame until it landed
    const stopFocus = focusWhenReady(
      () => {
        const dialog = document.querySelector<HTMLElement>(panelDialog());
        (dialog?.querySelector<HTMLElement>('[data-mode="aside"] button') ?? dialog?.querySelector<HTMLElement>("button, [href], input"))?.focus({
          preventScroll: true,
        });
        return !!dialog?.contains(document.activeElement);
      },
      (cb) => {
        const id = requestAnimationFrame(cb);
        return () => cancelAnimationFrame(id);
      },
    );
    return () => {
      stopFocus();
      // inert first: an inert element can't take focus
      release?.();
      // the opener is gone when the window grew into the desktop window's sidebar (≡ Chats hides beside it): the page, not nowhere
      if (opener?.isConnected) opener.focus({ preventScroll: true });
      else main?.focus({ preventScroll: true });
    };
  }, []);

  return (
    // why no wrapper: Reanimated's web exit clones a view into its offsetParent, and a wrapper unmounting with it took the clone along
    <>
      <Animated.View
        entering={FadeIn.duration(ms(160)).easing(ease.out)}
        exiting={FadeOut.duration(ms(120)).easing(ease.out)}
        style={[StyleSheet.absoluteFill, { start: start + panelW, top }]}
      >
        <Backdrop color={colors.bg.scrim} onPress={close} />
      </Animated.View>
      <Animated.View
        entering={reduced ? FadeIn.duration(ms(160)).easing(ease.out) : FadeInLeft.duration(ms(220)).easing(ease.drawer)}
        exiting={reduced ? FadeOut.duration(ms(120)).easing(ease.out) : FadeOutLeft.duration(ms(160)).easing(ease.out)}
        role="dialog"
        aria-label={t`Chats`}
        aria-modal
        style={[styles.panel, { start, top, width: panelW, backgroundColor: colors.bg.surface, boxShadow: elevation.lift, borderColor: colors.separator }]}
      >
        {/* the phone's sidebar, whole: the tabs (at any width, the icon rail or not), the side chats, and Settings, search and compose in its footer */}
        {/* beside the rail its apps are the rail's: the panel lists the chats alone, as the docked sidebar does */}
        <SidebarBody open docked={besideRail} />
        {/* the bar is under the panel: ☰ stands in the strip the panel leaves and puts it away (nav/sylonav/AsideToggle.web.tsx); in the dialog, so it is in reach of the keyboard and the screen reader */}
        {besideRail ? null : <AsideToggle start={PANEL_W} onClose={close} />}
      </Animated.View>
    </>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  panY: { touchAction: "pan-y" } as object,
  panel: { position: "absolute", top: 0, bottom: 0, paddingTop: 14, paddingBottom: 12, paddingHorizontal: 12, borderEndWidth: StyleSheet.hairlineWidth },
});
