/**
 * SyloNav (web): the app shell's one floating bar, in CSS: the same bar as the phone's (SyloNav.tsx), the same rules (useBar.ts, nav/dock.ts).
 *
 *   [pill ·································]   presence (Undo, Needs you, Working, News, Sealed, Offline; never on Chat)
 *   [ docked apps ... │ slot's app ]          apps only: no ☰ here. A wide window has no bar: its rail (Rail.web.tsx) carries the apps.
 *
 * DESIGN INTENT
 *  1. One bar for every app on a phone-width window (a wide one has the rail), and it holds apps only: the sidebar opens from the top left of every
 *     page (Main chat's header, a tab's header row in nav/TabHeader.tsx, an app's own top). The docked apps (the person's record), a divider, and the
 *     app opened last that is not docked. `start` and `end` are what the page leaves at its edges (the sidebar's column, a panel beside the page): the
 *     bar floats over the page's own middle. No x on the bar and no shared header.
 *  2. A long press, a right click or the menu key on an icon opens a small menu (BarMenu): Unpin on a docked app, Pin and Close on the slot's. They are
 *     real links (middle-click and open-in-new-tab work, `aria-current="page"` on the one in front); the menu is `aria-haspopup`.
 *  3. The bar steps aside while a touch keyboard is up (nav/keyboard-up.web.ts) and returns when it goes.
 *  4. One glass recipe (navMaterial tokens) drawn as frost: `backdrop-filter: blur(22px) saturate(170%)` over the theme tint, a 1 px specular rim lit
 *     from the top-left (gradient border via mask-composite), a lifted shadow. Siblings, never nested glass; never more than 2 glass surfaces (bar,
 *     pill). Solid (tonal tint, no blur) under `prefers-reduced-transparency`, `prefers-contrast: more` and the in-app Look setting; `forced-colors` gets
 *     system colours, a border and Highlight focus outlines.
 *  5. The selected app has its own tinted pill behind its glyph (drawn where the app is, in the commit that selects it: nothing slides), and the filled
 *     glyph in the accent blue with the faintest turn to the brand's pink (nav/selectedInk.ts).
 *  6. Safari 26: the dock is absolutely positioned inside the app shell (not `position: fixed`), so Safari never samples it to tint its toolbar. The
 *     capsule sits above `env(safe-area-inset-bottom)` (navBottom).
 *  7. Keys: ⌘/Ctrl 1-5 switch to the docked apps in bar order, ⌘K searches the app on show, ⌘/ opens Keyboard shortcuts, ⌘, Settings (nav/shortcuts.ts); all off in the Look
 *     settings (WCAG 2.1.4). RTL: logical properties.
 *
 * Composition: div.dock(abs) > div.col > div.pill(glass > AccessoryContent) · nav.row > [button.menu(glass) · ul.capsule(glass) > li > a.item(glyph · badge)] ·
 *   BarMenu (a Modal) · ShortcutsDialog
 */

import { t } from "@lingui/core/macro";
import { type Href, router, useGlobalSearchParams, usePathname } from "expo-router";
import { type CSSProperties, useEffect, useRef, useState } from "react";
import { useWindowDimensions } from "react-native";
import { duration, FloatScope, useReducedMotion, useTheme } from "@/design";
import { injectCSS } from "@/fx/injectCSS.web";
import { useLanguageUpdates } from "@/i18n/updates";
import { AccessoryContent } from "@/nav/accessory/AccessoryContent";
import { useAccessoryShown, useHeldAccessoryView } from "@/nav/accessory/store";
import { runAppKey } from "@/nav/app-keys";
import { useBarYielded } from "@/nav/bar-yield";
import { useKeyboardUp } from "@/nav/keyboard-up";
import { isChord, MOD, SHORTCUTS } from "@/nav/shortcuts";
import type { AppId } from "@/nav/tab-table";
import { useLook } from "@/state/look";
import { Toast, toastOver } from "@/ui/Toast";
import { BarMenu } from "./BarMenu";
import { deskStart } from "./desk";
import { useNavBottom, useNavInset } from "./gesture-inset";
import { useLayer } from "./layer.web";
import { capsuleMax, hasRail } from "./layout";
import { useNavTier } from "./material";
import { barMenuItems } from "./menuItems";
import { Item } from "./NavItem.web";
import { NAV_CSS } from "./navCss.web";
import { navVars } from "./navVars.web";
import { ShellTip } from "./ShellTip.web";
import { ShortcutsDialog } from "./ShortcutsDialog.web";
import { useShortcutsAsk } from "./shortcuts-ask";
import { type BarEntry, useBar } from "./useBar";

export function SyloNav({ tab, start = 0, end = 0 }: { tab: AppId | null; start?: number; end?: number }) {
  useLanguageUpdates();
  const { colors, isDark } = useTheme();
  const bottom = useNavBottom();
  const inset = useNavInset();
  const windowW = useWindowDimensions().width;
  // a wide window has its rail down the left edge and no bar: only the presence pill and the shortcuts stay here
  const rail = hasRail(windowW);
  const tier = useNavTier();
  const reduced = useReducedMotion();
  const keyboard = useKeyboardUp();
  const yielded = useBarYielded();
  const bar = useBar(tab);
  // the held view keeps its words while the pill fades out
  const view = useHeldAccessoryView();
  const active = useAccessoryShown();
  const shortcuts = useLook((s) => s.keyboardShortcuts);
  const pathname = usePathname();
  const [menu, setMenu] = useState<{ entry: BarEntry; frame: { x: number; y: number; width: number; height: number } } | null>(null);
  // the document's direction (set once by the app's locale; an SPA, so `document` exists at render)
  const [dir] = useState<"ltr" | "rtl">(() => (typeof document !== "undefined" && document.documentElement.dir === "rtl" ? "rtl" : "ltr"));

  // Keyboard shortcuts: the dialog (⌘/)
  const dialog = useLayer(duration.quick, reduced);
  const dialogOpen = dialog.shown && dialog.state === "open";
  // dev: `?shortcuts=1` opens the dialog once the page has laid out
  const dev = useGlobalSearchParams<{ shortcuts?: string }>();
  const openDialog = useRef(dialog.open);
  useEffect(() => {
    openDialog.current = dialog.open;
  });
  // the rail's menu asks for it (./shortcuts-ask.ts)
  const asked = useShortcutsAsk((s) => s.asked);
  useEffect(() => {
    if (asked > 0) openDialog.current();
  }, [asked]);
  useEffect(() => {
    if (!__DEV__ || dev.shortcuts !== "1") return;
    const t = setTimeout(() => openDialog.current(), 900);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // the rules go in before the first paint, not after it
  useState(() => injectCSS("sylo-nav", NAV_CSS));

  // ⌘/Ctrl 1-5 in bar order, ⌘/ the shortcuts, ⌘, Settings, ⌘K Search; all off in the Look settings. A ⌘ chord is never text, so it works while typing too.
  const toggleDialog = useRef(() => {});
  useEffect(() => {
    toggleDialog.current = dialogOpen ? dialog.close : dialog.open;
  });
  const { entries, go } = bar;
  useEffect(() => {
    if (!shortcuts) return;
    const onKey = (e: KeyboardEvent) => {
      // ⌘ on a Mac and Ctrl elsewhere, never both: Ctrl+K on a Mac is the system's "delete to the end of the line" in any field
      if ((MOD === "⌘" ? !e.metaKey : !e.ctrlKey) || e.altKey) return;
      // "/" and "," may need Shift on some layouts; a digit with Shift is a symbol, never an app
      if (e.key === SHORTCUTS.shortcuts.key) {
        e.preventDefault();
        // held down, the key repeats: one press opens or closes it once, never a flicker
        if (!e.repeat) toggleDialog.current();
        return;
      }
      // a dialog or a modal has the keys (its own ⌘/ above still closes the shortcuts one)
      if (document.querySelector('dialog[open], [aria-modal="true"]')) return;
      if (e.key === SHORTCUTS.settings.key) {
        e.preventDefault();
        if (!pathname.startsWith("/settings")) router.push("/settings" as Href);
        return;
      }
      // ⌘K: the app on show's own search, if it has one (nav/app-keys.ts); with none, nothing happens and the key is left to the page
      if (e.key.toLowerCase() === SHORTCUTS.search.key && !e.shiftKey) {
        if (runAppKey(tab, "search")) e.preventDefault();
        return;
      }
      const to = isChord(e) ? entries.find((x) => x.docked && x.spec.shortcut !== "" && x.spec.shortcut === e.key) : undefined;
      if (!to) return;
      e.preventDefault();
      if (to.id !== tab) go(to.id);
    };
    // the capture phase: a text field (the composer is react-native-web's TextInput) stops the key from bubbling, and a ⌘ chord is never text, so the
    // shortcuts work while typing, as the sidebar's ⌘\ does (features/sidechats/SideDrawer.web.tsx)
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [go, tab, shortcuts, pathname, entries]);

  const slot = entries.length > bar.dockedCount;
  // the chats panel lies over the page and this bar (a window narrower than the desktop sidebar's): the bar is out of reach under it, so it is out of
  // the tab order too, and ☰ stands over the panel's scrim (AsideToggle.web.tsx)
  const overlay = bar.sidebar.open && deskStart(windowW, true) === null;
  const row = capsuleMax(entries.length, slot);
  const vars = {
    ...navVars(colors, isDark),
    "--sn-row": rail ? undefined : `${row}px`,
    insetInlineStart: start,
    insetInlineEnd: end,
    bottom: bottom,
  } as CSSProperties;

  const front = entries.find((e) => e.selected);
  // not on Chat, and not while nothing is happening
  const showsAccessory = active && front !== undefined && front.spec.accessory;
  // it lies over the page: on the Sylo sky, its own opaque ground (FloatScope)
  const dialogEl = dialog.shown ? (
    <FloatScope>
      <ShortcutsDialog layer={dialog} reduced={reduced} dir={dir} />
    </FloatScope>
  ) : null;
  // the shell's tooltip stays mounted whatever the bar does: the rail and the title row keep their names while the keyboard is up or an app hides the bar
  const tipEl = <ShellTip reduced={reduced} />;
  // the keyboard has the screen: the bar is not drawn, and returns with the keyboard going
  // an app with its own bottom navigation is on show (../bar-yield.ts): no bar of ours over it
  if (keyboard || yielded)
    return (
      <>
        {dialogEl}
        {tipEl}
      </>
    );

  const openMenu = (entry: BarEntry, el: Element) => {
    const r = el.getBoundingClientRect();
    setMenu({ entry, frame: { x: r.left, y: r.top, width: r.width, height: r.height } });
  };

  return (
    <>
      <div className="sn-dock" data-mode="bar" dir={dir} style={vars} data-tier={tier} data-rm={reduced} inert={overlay}>
        <div className="sn-col">
          <div
            className="sn-pill sn-glass"
            data-visible={showsAccessory}
            // hidden: out of the tab order and the accessibility tree, and takes no clicks
            inert={!showsAccessory}
          >
            <AccessoryContent view={view} placement="regular" hidden={!showsAccessory} />
          </div>
          {rail ? null : (
            <nav className="sn-row" aria-label={t`Primary`}>
              <ul className="sn-capsule sn-glass sn-items" aria-label={t`Apps`} data-tip-group>
                {entries.map((entry, index) => (
                  <li key={entry.id} data-after-divider={index === bar.dockedCount && index > 0}>
                    <Item entry={entry} go={() => bar.go(entry.id)} onMenu={(el) => openMenu(entry, el)} reduced={reduced} shortcuts={shortcuts} inBar />
                  </li>
                ))}
              </ul>
            </nav>
          )}
        </div>
        {menu ? (
          <BarMenu
            anchor={menu.frame}
            label={menu.entry.spec.a11yLabel}
            items={barMenuItems(menu.entry.actions, menu.entry.spec.label, (action) => bar.run(menu.entry.id, action))}
            onClose={() => setMenu(null)}
          />
        ) : null}
      </div>
      {/* outside the dock: the dock takes no pointer (and is inert under an overlay), and the dialog inherited both, so only Esc worked in it */}
      {dialogEl}
      {/* the shell's icon buttons name themselves on hover and keyboard focus (./ShellTip.web.tsx), in place of the browser's `title` */}
      {tipEl}
      {/* what a menu action did that the bar does not show (a full dock giving a place up), above the bar */}
      <Toast message={bar.note} onDone={bar.clearNote} bottom={toastOver(inset(showsAccessory, !rail))} />
    </>
  );
}
