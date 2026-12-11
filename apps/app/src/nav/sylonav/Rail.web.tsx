/**
 * The rail (web, a window wide enough for the sidebar beside the page: nav/sylonav/desk.ts): the shell's navigation down the left edge, in place of the
 * bar. The same apps in the same order the bar has them (useBar.ts, nav/dock.ts), as a column.
 *
 *   ┌────┐
 *   │ ☰  │   the sidebar: put away and brought back (⌘\). Not while Code is in front: its header holds it, with Back and Forward
 *   │ ▣  │   the docked apps, in the bar's order (the record's tab places), from the top
 *   │ ▣  │
 *   │ ── │   a divider
 *   │ ▣  │   the apps that are not docked (the sidebar's, the Hub, the one opened last), stacked as the bar's slot is after its divider
 *   │    │
 *   │ ⬇  │   the desktop app's update, while it has one (RailFoot.web.tsx)
 *   │ ◔  │   this week's Sparks: a press opens Plan & Sparks
 *   │ =  │   the menu: Your Sylo, Keyboard shortcuts, Report an issue, Help, Settings (./RailMenu.web.tsx)
 *   └────┘
 *
 * How many apps it docks is its height's (rail-fit.ts, which the CSS below is drawn from): the docked apps run down from the face as far as fit with the divider
 * and one place below it still showing, a Pin past that sends the last docked app below the divider, and a window too short for the record's docked apps scrolls them.
 * The rail is always there while the window is wide, whichever app is in front, so ☰ is at its top for every app whose page has none of its own. The top's and
 * the update's room are kept while they are not drawn, so the apps never move with the app in front and the dock never changes with a version arriving.
 *
 * The rail is where its apps are sorted (Manage apps is the phone's): hold an app and drag it up or down, across the divider too (./useRailDrag.web.ts,
 * ./rail-drag.ts); a right click or the menu key opens its menu (Pin or Unpin, Hide, Close for the slot's app; the menu key adds Move up and Move down, the
 * keyboard's drag); a right click on the rail where no app is lists the hidden apps, any of which comes back with a press. A finger's long press opens the menu.
 * The same links as the bar's (Item), so middle-click, `aria-current` and the glyphs' motion are the same.
 *
 * Hover (polish #21): one highlight under the apps follows the pointer (./RailHighlight.web.tsx), its edges on `snap` and `settle`, gone 200 ms after the
 * pointer leaves, and still for 300 ms after the sidebar (or the chat beside a page) opens or closes; the app in front wears `accent.subtle`, a layer of
 * its own. The top's and the foot's buttons take the same ink on hover, without the fade they had.
 */

import { t } from "@lingui/core/macro";
import { type CSSProperties, type MouseEvent, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useWindowDimensions } from "react-native";
import { cssCurve, knockout, nav, useReducedMotion, useTheme, withAlpha } from "@/design";
import { frameFilter } from "@/design/backdrop/panels";
import { appLabel } from "@/features/apps/label";
import { injectCSS } from "@/fx/injectCSS.web";
import { useLanguageUpdates } from "@/i18n/updates";
import { isToolOnly } from "@/nav/apps";
import { useBesideShown } from "@/nav/chat-beside";
import { pageHoldsSidebar } from "@/nav/page-steps";
import { ariaKeys, chord, SHORTCUTS } from "@/nav/shortcuts";
import type { AppId } from "@/nav/tabs";
import { useTitleRow } from "@/nav/title-row";
import { useWebsiteWide } from "@/nav/website";
import { useLook } from "@/state/look";
import { Toast, toastOver } from "@/ui/Toast";
import type { BarMenuItem } from "./BarMenu";
import { BarMenu } from "./BarMenu";
import { desk } from "./desk";
import { MENU_PLAY, SPARKS_PLAY } from "./foot-play.web";
import { useNavInset } from "./gesture-inset";
import { hasRail } from "./layout";
import { barMenuItems } from "./menuItems";
import { Item } from "./NavItem.web";
import { NAV_CSS } from "./navCss.web";
import { navVars } from "./navVars.web";
import { RailSparks, RailUpdate } from "./RailFoot.web";
import { highlightCss, useRailHighlight } from "./RailHighlight.web";
import { RailMenu } from "./RailMenu.web";
import { landings, type RailColumn, sameLanding, startOf } from "./rail-drag";
import { CELL, FACE, FOOT_GAP, GAP, LIST_PAD, PAD_BOTTOM, PAD_TOP, RULE, RULE_AIR, RULE_WIDTH, TOP } from "./rail-fit";
import { type BarEntry, useBar } from "./useBar";
import { useRailDrag } from "./useRailDrag.web";

type Frame = { x: number; y: number; width: number; height: number };

const ICON = {
  hide: { ios: "eye.slash", android: "visibility_off", web: "visibility_off" },
  show: { ios: "eye", android: "visibility", web: "visibility" },
  up: { ios: "arrow.up", android: "arrow_upward", web: "arrow_upward" },
  down: { ios: "arrow.down", android: "arrow_downward", web: "arrow_downward" },
} as const satisfies Record<string, BarMenuItem["icon"]>;

const CSS = `
.sr-rail { position: absolute; top: 0; bottom: 0; inset-inline-start: 0; width: ${desk.rail}px; z-index: 41; box-sizing: border-box; display: flex; flex-direction: column;
  align-items: center; padding: calc(var(--title-row, 0px) + ${PAD_TOP}px) 0 ${PAD_BOTTOM}px; background: var(--sr-bg); border-inline-end: 1px solid var(--sr-line); --sn-dir: 1;
  backdrop-filter: var(--sr-blur, none); -webkit-backdrop-filter: var(--sr-blur, none); }
.sr-rail[dir="rtl"] { --sn-dir: -1; }
/* the Mac window's title row: the rail is the window's chrome, one surface with the row, no line at its edge (the body's own edge is the line) */
:root[data-title-row] .sr-rail { border-inline-end: 0; }
.sr-top { flex: none; display: flex; justify-content: center; min-height: ${TOP}px; }
/* no ☰ at all (the title row's, or the website's page holds the sidebar's button): no room kept for one, so the apps start under the lights */
.sr-top[hidden] { display: none; }
/* the apps run down from the top; a short window scrolls them rather than cutting them */
.sr-mid { flex: 1; min-height: 0; width: 100%; overflow-y: auto; scrollbar-width: none; display: flex; flex-direction: column; }
.sr-mid::-webkit-scrollbar { display: none; }
.sr-list { position: relative; margin: 0 0 auto; padding: ${LIST_PAD}px 0; list-style: none; display: flex; flex-direction: column; align-items: center; gap: ${GAP}px; }
.sr-list > li { width: ${CELL}px; height: ${CELL}px; display: flex; transition: transform 240ms ${cssCurve.out}; }
/* sorting (./useRailDrag.web.ts): the carried app rides the pointer, lifted a little over the rest, which part for it and glide back as it lands */
.sr-list > li.sr-lifted { position: relative; z-index: 2; transition: none; }
.sr-list .sn-item { transition: transform 180ms ${cssCurve.out}, box-shadow 180ms ease, background-color 180ms ease; }
.sr-list > li.sr-lifted .sn-item { transform: scale(1.1); background: var(--sn-ind); box-shadow: 0 10px 26px rgba(0, 0, 0, .34), var(--sn-ind-rim); }
.sr-list.sr-sorting, .sr-list.sr-sorting .sn-item { cursor: grabbing; }
.sr-list.sr-sorting .sn-item::before { transition: none; }
.sr-list > li.sr-rule { transition: transform 240ms ${cssCurve.out}, opacity 160ms ease; }
:root[data-reduce-motion] .sr-list > li, :root[data-reduce-motion] .sr-list .sn-item { transition: none; }
.sr-list[data-reduced] > li, .sr-list[data-reduced] .sn-item { transition: none; }
.sr-list > li.sr-rule { width: ${RULE_WIDTH}px; height: ${RULE}px; margin: ${RULE_AIR}px 0; background: var(--sn-sep); }
.sr-rail .sn-item { flex: none; width: ${CELL}px; height: ${CELL}px; border-radius: 14px; }
.sr-rail .sn-item::before { inset: 0; border-radius: 14px; }
.sr-foot { flex: none; display: flex; flex-direction: column; align-items: center; gap: ${FOOT_GAP}px; }
.sr-face { flex: none; display: flex; align-items: center; justify-content: center; min-height: ${FACE}px; }
/* the menu's button: naked as the foot's others, the hover's ink on hover and the indicator's while its menu is open */
.sr-more { position: relative; width: ${CELL}px; height: ${CELL}px; padding: 0; border: 0; border-radius: 14px; background: transparent; display: flex; align-items: center;
  justify-content: center; color: var(--sn-fg1); cursor: pointer; outline: none; -webkit-tap-highlight-color: transparent; touch-action: manipulation; }
.sr-more[aria-expanded="true"] { background: var(--sn-ind); box-shadow: var(--sn-ind-rim); }
/* the foot's hover motion, as the apps' glyphs have theirs (./GlyphMotion.web.tsx): once per arrival, to its end. The menu's two lines part and
   slide past each other, a menu opening; the week's Sparks run once round their ring */
.sr-more[data-play] .rm-top { animation: rm-top ${MENU_PLAY}ms cubic-bezier(.45,0,.55,1) both; }
.sr-more[data-play] .rm-bot { animation: rm-bot ${MENU_PLAY}ms cubic-bezier(.45,0,.55,1) both; }
@keyframes rm-top { 0%, 100% { transform: none; } 22% { transform: translateY(-2px); } 48% { transform: translate(2.5px, -2px); } 74% { transform: translate(0, -1px); } }
@keyframes rm-bot { 0%, 100% { transform: none; } 22% { transform: translateY(2px); } 48% { transform: translate(-2.5px, 2px); } 74% { transform: translate(0, 1px); } }
.sr-sparks[data-play] .sr-arc { animation: sr-arc ${SPARKS_PLAY}ms cubic-bezier(.65,0,.35,1) both; }
@keyframes sr-arc { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }
:root[data-reduce-motion] .sr-more .rm-top, :root[data-reduce-motion] .sr-more .rm-bot, :root[data-reduce-motion] .sr-sparks .sr-arc { animation: none; }
.sr-more:focus-visible { box-shadow: 0 0 0 2px var(--sn-focus); outline: 2px solid transparent; outline-offset: 2px; }
.sr-menu, .sr-sparks, .sr-update { position: relative; width: ${CELL}px; height: ${CELL}px; padding: 0; border: 0; border-radius: 14px; background: transparent; display: flex; align-items: center;
  justify-content: center; color: var(--sn-fg1); cursor: pointer; outline: none; -webkit-tap-highlight-color: transparent; touch-action: manipulation; }
.sr-menu[aria-expanded="true"] { background: var(--sn-ind); box-shadow: var(--sn-ind-rim); }
@media (hover: hover) and (pointer: fine) {
  .sr-menu[aria-expanded="false"]:hover, .sr-sparks:hover { background: var(--sr-hl); }
  .sr-more[aria-expanded="false"]:hover { background: var(--sr-hl); }
  .sr-update:not(:disabled):hover { filter: brightness(1.08); }
  /* the apps' hover is the one highlight that follows the pointer (./RailHighlight.web.tsx), not a fill on each */
  .sr-rail .sn-item:not([aria-current]):hover::before { opacity: 0; }
}
/* the app in front: the accent's own tint, a layer apart from the hover's ink */
.sr-rail .sn-item[aria-current="page"]::before { background: var(--sr-cur); box-shadow: none; }
.sr-update { width: 36px; height: 36px; margin: 4px; border-radius: 18px; background: var(--sr-accent); color: #fff; }
.sr-update:disabled { opacity: .55; cursor: default; }
.sr-menu:focus-visible, .sr-sparks:focus-visible, .sr-update:focus-visible { box-shadow: 0 0 0 2px var(--sn-focus); outline: 2px solid transparent; outline-offset: 2px; }
.sr-menu .sn-badge { top: 9px; inset-inline-end: 9px; inset-inline-start: auto; background: var(--sn-accent); box-shadow: 0 0 0 ${knockout.dot}px var(--sr-bg); }
${highlightCss(CELL)}
@media (forced-colors: active) {
  .sr-rail { border-inline-end-color: CanvasText; }
  .sr-menu:focus-visible, .sr-sparks:focus-visible, .sr-update:focus-visible, .sr-more:focus-visible { outline: 2px solid Highlight; }
  .sr-update { border: 1px solid ButtonText; }
}
`;

export function Rail({ tab }: { tab: AppId | null }) {
  useLanguageUpdates();
  const { colors, isDark, frame } = useTheme();
  const windowW = useWindowDimensions().width;
  const reduced = useReducedMotion();
  const inset = useNavInset();
  const shortcuts = useLook((s) => s.keyboardShortcuts);
  const bar = useBar(tab);
  // the desktop window on a Mac has its title row: the lights stand over the rail's top, and the sidebar's button is in the row (nav/TitleRow)
  const titleRow = useTitleRow();
  // the website opens the sidebar from the page itself (the sidebar's button in Chat's header and in Code's, nav/chat-beside.ts): the rail keeps no ☰
  const website = useWebsiteWide();
  const [menu, setMenu] = useState<{ entry: BarEntry; frame: Frame; via: "pointer" | "keyboard" } | null>(null);
  // the hidden apps, listed by a right click on the rail where no app is
  const [hiddenAt, setHiddenAt] = useState<Frame | null>(null);
  function openMenu(entry: BarEntry, el: Element, via: "pointer" | "keyboard") {
    const r = el.getBoundingClientRect();
    setMenu({ entry, frame: { x: r.left, y: r.top, width: r.width, height: r.height }, via });
  }
  const list = useRef<HTMLUListElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const rail = useRef<HTMLElement>(null);
  const highlight = useRef<HTMLDivElement>(null);
  // the column as the person sorts it: the docked apps, the ones below the divider the record places, then the Hub and the app opened last
  const dockedIds = bar.rail.docked.map((e) => e.id).join(" ");
  const extraIds = bar.rail.extras.map((e) => e.id).join(" ");
  const belowIds = bar.sort.below.join(" ");
  const column = useMemo<RailColumn>(() => {
    const below = new Set(belowIds.split(" "));
    const extras = extraIds === "" ? [] : extraIds.split(" ");
    return { docked: dockedIds === "" ? [] : dockedIds.split(" "), below: extras.filter((id) => below.has(id)), fixed: extras.filter((id) => !below.has(id)) };
  }, [dockedIds, extraIds, belowIds]);
  const drag = useRailDrag({
    list,
    scroller,
    column,
    drop: (id, landing) => bar.sort.move(id as AppId, landing.group, landing.at),
    onStillHold: (id, anchor) => {
      const entry = [...bar.rail.docked, ...bar.rail.extras].find((e) => e.id === id);
      if (entry) openMenu(entry, anchor, "pointer");
    },
  });
  // the record has answered a drop: every app glides from where it was drawn into its new place, before this frame is painted
  useLayoutEffect(() => drag.settle());
  // what opens and closes beside the rail (the sidebar, or the chat beside a page): hover waits for it to settle
  const beside = useBesideShown();
  useRailHighlight({
    on: hasRail(windowW),
    hl: highlight,
    mid: scroller,
    list,
    nav: rail,
    reduced,
    quietKey: `${bar.sidebar.open}|${beside}`,
    carrying: drag.dragging !== null,
  });
  const [dir] = useState<"ltr" | "rtl">(() => (document.documentElement.dir === "rtl" ? "rtl" : "ltr"));
  useState(() => injectCSS("sylo-nav", NAV_CSS));
  useEffect(() => injectCSS("sylo-rail", CSS), []);
  if (!hasRail(windowW)) return null;

  const hidden = bar.sort.hidden.filter((id) => !isToolOnly(id));
  const item = (entry: BarEntry) => (
    <li key={entry.id} data-rail-id={entry.id}>
      <Item
        entry={entry}
        go={() => bar.go(entry.id)}
        onMenu={(el, via) => openMenu(entry, el, via)}
        reduced={reduced}
        shortcuts={shortcuts}
        sortable={startOf(column, entry.id) !== null}
      />
    </li>
  );
  // an app's menu: the bar's actions, Hide for an app the record places, and (from the keyboard) the moves a pointer makes by dragging
  const menuItems = (entry: BarEntry, via: "pointer" | "keyboard"): BarMenuItem[] => {
    const items = barMenuItems(entry.actions, entry.spec.label, (action) => bar.run(entry.id, action));
    const start = startOf(column, entry.id);
    if (start && via === "keyboard") {
      const all = landings(column, entry.id);
      const at = all.findIndex((l) => sameLanding(l, start));
      const up = at > 0 ? all[at - 1] : undefined;
      const down = at >= 0 && at < all.length - 1 ? all[at + 1] : undefined;
      if (up) items.push({ key: "up", label: t`Move up`, icon: ICON.up, onPress: () => bar.sort.move(entry.id, up.group, up.at) });
      if (down) items.push({ key: "down", label: t`Move down`, icon: ICON.down, onPress: () => bar.sort.move(entry.id, down.group, down.at) });
    }
    if (start) items.push({ key: "hide-app", label: t`Hide`, icon: ICON.hide, onPress: () => bar.sort.hide(entry.id) });
    // the keyboard's way to the hidden apps (a pointer right-clicks the rail where no app is)
    if (via === "keyboard" && hidden.length > 0 && menu) {
      const frame = menu.frame;
      items.push({ key: "hidden", label: t`Hidden apps`, icon: ICON.show, onPress: () => setTimeout(() => setHiddenAt(frame), 0) });
    }
    return items;
  };
  // a right click on the rail where no app is (not an app, a button or the divider): the hidden apps, by the pointer
  const onRail = (e: MouseEvent<HTMLElement>) => {
    if ((e.target as Element).closest("a, button, [role='button'], li")) return;
    e.preventDefault();
    if (hidden.length === 0) {
      bar.say(t`No hidden apps. Right-click an app to hide it.`);
      return;
    }
    const r = e.currentTarget.getBoundingClientRect();
    setHiddenAt({ x: r.left, y: e.clientY - CELL / 2, width: r.width, height: CELL });
  };
  const style = {
    ...navVars(colors, isDark),
    // the surface, or over a person's picture on a computer as see-through as they chose, blurring what it covers (design/backdrop/panels.ts)
    "--sr-bg": frame,
    "--sr-blur": frameFilter(frame),
    "--sr-line": colors.separator,
    "--sr-accent": colors.accent.solid,
    // the hover's ink, a few percent of the words' colour; the app in front, the accent's tint
    "--sr-hl": withAlpha(colors.text.primary, isDark ? 0.09 : 0.07),
    "--sr-cur": colors.accent.subtle,
  } as CSSProperties;
  return (
    <>
      {/* a right click on empty rail is a pointer's way to the hidden apps; a keyboard's is any app's menu (the menu key) */}
      <nav ref={rail} className="sr-rail" aria-label={t`Primary`} dir={dir} style={style} onContextMenu={onRail} data-tip-group>
        <div className="sr-top" hidden={titleRow || website}>
          {titleRow || website || pageHoldsSidebar(tab) ? null : (
            <button
              type="button"
              className="sr-menu"
              aria-label={bar.sidebar.dot ? t`Sidebar, something new` : t`Sidebar`}
              aria-expanded={bar.sidebar.open}
              aria-keyshortcuts={shortcuts ? ariaKeys(SHORTCUTS.sidebar.key) : undefined}
              data-tip={t`Sidebar`}
              data-tip-keys={shortcuts ? chord(SHORTCUTS.sidebar.key) : undefined}
              onClick={bar.sidebar.toggle}
            >
              <svg viewBox="0 0 24 24" width={nav.icon} height={nav.icon} aria-hidden fill="none">
                <path d="M4 7h16M4 12h16M4 17h16" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" />
              </svg>
              {bar.sidebar.dot ? <span className="sn-badge" data-dot="true" /> : null}
            </button>
          )}
        </div>
        <div className="sr-mid" ref={scroller}>
          <div className="sr-hl" ref={highlight} aria-hidden />
          <ul ref={list} className="sr-list" aria-label={t`Apps`} onPointerDown={drag.onPointerDown} {...(reduced ? { "data-reduced": "" } : null)}>
            {bar.rail.docked.map(item)}
            {/* the divider: drawn while a drag is on with nothing below it too, so a docked app can be dropped under it */}
            {bar.rail.extras.length > 0 || drag.dragging !== null ? <li key="rule" className="sr-rule" data-rail-id="rule" aria-hidden /> : null}
            {bar.rail.extras.map(item)}
          </ul>
        </div>
        <div className="sr-foot">
          <RailUpdate />
          <RailSparks />
          {/* the menu (Your Sylo, Keyboard shortcuts, Report an issue, Help, Settings), in the face's old slot so the dock's arithmetic is the same */}
          <div className="sr-face">
            <RailMenu />
          </div>
        </div>
      </nav>
      {menu ? <BarMenu anchor={menu.frame} label={menu.entry.spec.a11yLabel} items={menuItems(menu.entry, menu.via)} onClose={() => setMenu(null)} /> : null}
      {hiddenAt && hidden.length > 0 ? (
        <BarMenu
          anchor={hiddenAt}
          label={t`Hidden apps`}
          items={hidden.map((id) => {
            const name = appLabel(id);
            return { key: id, label: t`Show ${name}`, icon: ICON.show, onPress: () => bar.sort.show(id) };
          })}
          onClose={() => setHiddenAt(null)}
        />
      ) : null}
      {/* what a menu action did that the rail does not show (a full dock giving a place up) */}
      <Toast message={bar.note} onDone={bar.clearNote} bottom={toastOver(inset(false, false))} />
    </>
  );
}
