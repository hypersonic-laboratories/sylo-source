/**
 * The Browser panel (the desktop app alone: a browser tab has its own browser): web pages beside a coding session, in the right side panel, opened from the toolbar's
 * globe. The page draws the frame, the tabs and the address bar; the window puts each page, a web view of its own, over the frame's empty middle
 * (core/desktop/browser.ts, apps/desktop/src-tauri/src/browser.rs). Its state is ./browser-panel.ts's.
 *
 *   ┌ (the panel's tabs: [▣ Sylo ×] [▣ YouTube ×] +, ./PanelDock.web.tsx) ┐
 *   │ ‹  ›  ⟳  [ www.youtube.com                                    ] ⋯ │
 *   │                                                                │
 *   │                 the page (a web view of the window's)          │
 *   └────────────────────────────────────────────────────────────────┘
 *
 * A web view is drawn over the page, never under it: while a menu of the panel is open the web view steps aside and a picture of the page stands in its place
 * (as the browser in the person's other app does), so the menu is in sight and the page stays. A new tab has no web view until an address is typed. Pages load the web on the internet only: never the app, another scheme, or this computer's network (the window refuses those).
 */
import { t } from "@lingui/core/macro";
import { type CSSProperties, type ReactElement, useEffect, useRef, useState } from "react";
import { clearBrowsing, goTab, hideTabs, openOutside, openTab, pictureOf, readTabs, showTab, zoomTab } from "@/core/desktop/browser";
import { addressOf, type Frame } from "@/core/desktop/browser-shared";
import { writeDeviceClipboard } from "@/core/platform/device-clipboard";
import { face, typeScale, useTheme } from "@/design";
import { injectCSS } from "@/fx/injectCSS.web";
import { useLanguageUpdates } from "@/i18n/updates";
import { pageFrame, pagesRead, setViewport, tabOpened, useBrowserPanel, type Viewport, zoomSet, zoomStep } from "./browser-panel";
import { type MenuItem, MenuTool } from "./CodeSidebarParts";
import { usePanelDock } from "./panel-dock";

/** How often the open panel asks the window what its pages are now, and whether the frame moved. */
const READ_MS = 500;

const CSS = `
.bp { display: flex; flex-direction: column; height: 100%; min-height: 0; color: var(--bp-ink); font-family: var(--bp-font); font-size: ${typeScale.footnote.fontSize}px; }
.bp-btn { flex: none; width: 30px; height: 30px; padding: 0; border: 0; border-radius: 8px; background: transparent; color: var(--bp-fg); display: flex;
  align-items: center; justify-content: center; cursor: pointer; outline: none; }
.bp-btn:disabled { color: var(--bp-off); cursor: default; }
.bp-btn[aria-expanded="true"] { background: var(--bp-on); }
@media (hover: hover) and (pointer: fine) { .bp-btn:not(:disabled):hover { background: var(--bp-on); } }
.bp-btn:focus-visible, .bp-url:focus-visible { box-shadow: 0 0 0 2px var(--bp-focus); }
.bp-bar { flex: none; display: flex; align-items: center; gap: 2px; height: 48px; padding: 0 10px; border-bottom: 1px solid var(--bp-line); }
.bp-url { flex: 1; min-width: 0; height: 32px; margin-inline: 6px 4px; padding: 0 12px; border: 0; border-radius: 9px; background: var(--bp-on); color: var(--bp-ink);
  font: inherit; font-family: var(--bp-font); text-align: center; outline: none; }
.bp-url:focus { text-align: start; }
.bp-url::placeholder { color: var(--bp-off); }
.bp-view { flex: 1; min-height: 0; position: relative; }
.bp-view[data-viewport="true"] { background: var(--bp-on); }
.bp-shot { position: absolute; top: 0; height: 100%; object-fit: fill; pointer-events: none; user-select: none; }
.bp-new { position: absolute; inset: 0; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 6px; padding: 24px; text-align: center; color: var(--bp-fg); }
.bp-new b { color: var(--bp-ink); font-size: ${typeScale.body.fontSize}px; font-weight: 600; margin-top: 6px; }
.bp-note { color: var(--bp-danger); font-size: ${typeScale.caption.fontSize}px; margin-top: 6px; }
@media (forced-colors: active) { .bp-btn:focus-visible { outline: 2px solid Highlight; } }
`;

const stroke = (body: ReactElement, size = 18) => (
  <svg
    viewBox="0 0 24 24"
    width={size}
    height={size}
    aria-hidden
    fill="none"
    stroke="currentColor"
    strokeWidth={1.7}
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    {body}
  </svg>
);
const ICON = {
  back: stroke(<path d="M19 12H5m0 0 6-6m-6 6 6 6" />),
  forward: stroke(<path d="M5 12h14m0 0-6-6m6 6-6 6" />),
  reload: stroke(<path d="M19.5 12a7.5 7.5 0 1 1-2.2-5.3M19.5 4.5v4.2h-4.2" />),
  more: (
    <svg viewBox="0 0 24 24" width={18} height={18} aria-hidden fill="currentColor">
      <circle cx="5.5" cy="12" r="1.6" />
      <circle cx="12" cy="12" r="1.6" />
      <circle cx="18.5" cy="12" r="1.6" />
    </svg>
  ),
  tabGlobe: stroke(
    <path d="M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM3 12h18M12 3c2.5 2.5 3.8 5.5 3.8 9s-1.3 6.5-3.8 9c-2.5-2.5-3.8-5.5-3.8-9S9.5 5.5 12 3z" />,
    15,
  ),
  globe: stroke(<path d="M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM3 12h18M12 3c2.5 2.5 3.8 5.5 3.8 9s-1.3 6.5-3.8 9c-2.5-2.5-3.8-5.5-3.8-9S9.5 5.5 12 3z" />, 28),
};

/** A browser tab's mark in the panel's tab strip: the page's own icon, else a globe (pulsing while it loads). */
export function BrowserTabIcon({ icon, loading }: { icon?: string | undefined; loading: boolean }) {
  return icon && !loading ? (
    <img className="pdt-fav" src={icon} alt="" aria-hidden draggable={false} />
  ) : (
    <span className="pdt-globe" data-loading={loading} aria-hidden>
      {ICON.tabGlobe}
    </span>
  );
}

function Btn({
  label,
  onPress,
  icon,
  disabled,
  expanded,
  className = "bp-btn",
}: {
  label: string;
  onPress: () => void;
  icon: ReactElement;
  disabled?: boolean;
  expanded?: boolean;
  className?: string;
}) {
  return (
    <button type="button" className={className} aria-label={label} title={label} disabled={disabled} aria-expanded={expanded} onClick={onPress}>
      {icon}
    </button>
  );
}

/** Why a page didn't open, in words: the address refused (this computer, its network, another scheme), a full set of tabs, or the window not opening it. */
function openFailure(code: string): string {
  if (code === "ERR_INVALID") return t`That address can’t open here. Pages on this computer or its network don’t open in the built-in browser.`;
  if (code === "ERR_FULL") return t`Close a tab to open another.`;
  return t`The page couldn’t open. Try again.`;
}

const frameOf = (el: HTMLElement): Frame => {
  const r = el.getBoundingClientRect();
  return { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) };
};

/** The Browser as a tab of the session's side panel (./PanelDock.web.tsx): the tab on show (the panel's tab strip holds the browser's tabs), its address row and page. */
export function BrowserPane() {
  useLanguageUpdates();
  const { colors } = useTheme();
  useEffect(() => injectCSS("browser-panel", CSS), []);
  const style = {
    "--bp-ink": colors.text.primary,
    "--bp-fg": colors.text.secondary,
    "--bp-off": colors.text.tertiary,
    "--bp-line": colors.separator,
    "--bp-on": colors.bg.muted,
    "--bp-card": colors.bg.surface,
    "--bp-danger": colors.status.dangerText,
    "--bp-focus": colors.accent.border,
    "--bp-font": face("400").fontFamily,
  } as CSSProperties;
  return (
    <div className="bp" style={style} data-testid="browser-panel">
      <Panel />
    </div>
  );
}

function Panel() {
  const tabs = useBrowserPanel((s) => s.tabs);
  const activeKey = useBrowserPanel((s) => s.active);
  const active = tabs.find((tab) => tab.key === activeKey);
  const view = useRef<HTMLDivElement>(null);
  const [ownMenu, setMenu] = useState(false);
  // the pane's layout menu (./PanelDock.web.tsx) hides the page too, as its own menu does: the window draws the page over the app
  const dockMenu = usePanelDock((s) => s.menu);
  const menu = ownMenu || dockMenu;
  const [typed, setTyped] = useState<string | undefined>(undefined);
  const [problem, setProblem] = useState<string | undefined>(undefined);
  const shown = useRef<string>("");
  const url = active?.page?.url ?? "";
  useEffect(() => {
    setTyped(undefined);
    setProblem(undefined);
  }, [activeKey]);

  const viewport = useBrowserPanel((s) => s.viewport);
  const zoom = useBrowserPanel((s) => (active?.native === undefined ? 1 : (s.zoom[active.native] ?? 1)));
  // the picture of the page that stands in its place while a menu covers it, with where it stands in the frame
  const [picture, setPicture] = useState<{ data: string; left: number; width: number } | undefined>(undefined);

  // The window's page in the frame: shown in its place (and again whenever the frame moves: the panel sliding in, its width dragged, Expand), stepping aside while a
  // menu is open (a picture of it taken first stands in its place) or while the tab has no page yet. The same tick reads what the pages are now.
  useEffect(() => {
    let alive = true;
    const place = () => {
      const el = view.current;
      if (el === null) return;
      if (menu || active?.native === undefined) {
        if (shown.current === "hidden" || shown.current === "picturing") return;
        if (menu && active?.native !== undefined && shown.current !== "") {
          // the picture first, while the page is still there; then the page steps aside
          shown.current = "picturing";
          const at = pageFrame(frameOf(el), viewport);
          const left = at.x - frameOf(el).x;
          void pictureOf(active.native).then((data) => {
            if (!alive) return;
            if (data) setPicture({ data, left, width: at.w });
            void hideTabs();
            shown.current = "hidden";
          });
          return;
        }
        void hideTabs();
        shown.current = "hidden";
        return;
      }
      const frame = pageFrame(frameOf(el), viewport);
      const key = `${active.native}:${frame.x},${frame.y},${frame.w},${frame.h}`;
      if (key === shown.current) return;
      shown.current = key;
      void showTab(active.native, frame).then(() => {
        if (alive) setPicture(undefined);
      });
    };
    place();
    const watch = new ResizeObserver(place);
    if (view.current) watch.observe(view.current);
    const timer = setInterval(() => {
      place();
      void readTabs().then((pages) => {
        if (alive) pagesRead(pages);
      });
    }, READ_MS);
    return () => {
      alive = false;
      watch.disconnect();
      clearInterval(timer);
    };
  }, [active?.native, menu, viewport]);
  // a tab shown again keeps the zoom it was given
  useEffect(() => {
    if (active?.native !== undefined && zoom !== 1) void zoomTab(active.native, zoom);
  }, [active?.native, zoom]);
  // the panel going away hides every page (they are kept for when it opens again)
  useEffect(
    () => () => {
      void hideTabs();
    },
    [],
  );

  const go = async (text: string) => {
    if (active === undefined || text.trim() === "") return;
    const address = addressOf(text);
    setTyped(undefined);
    setProblem(undefined);
    if (active.native !== undefined) {
      if (!(await goTab(active.native, address)))
        setProblem(t`That address can’t open here. Pages on this computer or its network don’t open in the built-in browser.`);
      return;
    }
    const el = view.current;
    if (el === null) return;
    const got = await openTab(address, frameOf(el));
    if ("tab" in got) {
      shown.current = "";
      tabOpened(active.key, got.tab, address);
    } else setProblem(openFailure(got.code));
  };

  const native = active?.native;
  const zoomTo = (step: -1 | 0 | 1) => {
    if (native === undefined) return;
    const scale = zoomStep(zoom, step);
    zoomSet(native, scale);
    void zoomTab(native, scale);
  };
  const percent = Math.round(zoom * 100);
  const sizes: { key: Viewport; label: string }[] = [
    { key: "responsive", label: t`Responsive` },
    { key: "tablet", label: t`Tablet` },
    { key: "mobile", label: t({ message: "Phone", context: "a screen size" }) },
  ];
  const menuItems: MenuItem[] = [
    { key: "outside", label: t`Open in your browser`, disabled: url === "", run: () => void openOutside(url) },
    { key: "copy", label: t`Copy link`, disabled: url === "", run: () => void writeDeviceClipboard(url) },
    { key: "reload", label: t`Reload`, disabled: native === undefined, run: () => native !== undefined && void goTab(native, "reload") },
    {
      key: "viewport",
      label: t`Viewport`,
      apart: true,
      items: sizes.map((v) => ({ key: v.key, label: v.label, checked: viewport === v.key, run: () => setViewport(v.key) })),
    },
    {
      key: "zoom",
      label: percent === 100 ? t`Zoom` : t`Zoom (${percent}%)`,
      disabled: native === undefined,
      items: [
        { key: "in", label: t`Zoom in`, run: () => zoomTo(1) },
        { key: "out", label: t`Zoom out`, run: () => zoomTo(-1) },
        { key: "actual", label: t`Actual size`, checked: percent === 100, run: () => zoomTo(0) },
      ],
    },
    {
      key: "clear",
      label: t`Clear browsing data`,
      apart: true,
      danger: true,
      disabled: !tabs.some((tab) => tab.native !== undefined),
      run: () => {
        void clearBrowsing().then((ok) => {
          if (!ok) setProblem(t`Browsing data couldn’t be cleared.`);
        });
      },
    },
  ];
  return (
    <>
      <div className="bp-bar">
        <Btn
          label={t`Back`}
          disabled={active?.native === undefined}
          onPress={() => active?.native !== undefined && void goTab(active.native, "back")}
          icon={ICON.back}
        />
        <Btn
          label={t`Forward`}
          disabled={active?.native === undefined}
          onPress={() => active?.native !== undefined && void goTab(active.native, "forward")}
          icon={ICON.forward}
        />
        <Btn
          label={t`Reload`}
          disabled={active?.native === undefined}
          onPress={() => active?.native !== undefined && void goTab(active.native, "reload")}
          icon={ICON.reload}
        />
        <input
          className="bp-url"
          value={typed ?? url}
          placeholder={t`Search or type an address`}
          aria-label={t`Address`}
          spellCheck={false}
          autoCapitalize="off"
          onFocus={(e) => e.currentTarget.select()}
          onChange={(e) => setTyped(e.currentTarget.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") void go(e.currentTarget.value);
            if (e.key === "Escape") setTyped(undefined);
          }}
          // biome-ignore lint/a11y/noAutofocus: a new tab is for typing an address, as every browser's is
          autoFocus={active?.native === undefined}
        />
        <MenuTool icon={ICON.more} label={t`Browser options`} items={menuItems} onOpen={setMenu} />
      </div>
      <div className="bp-view" ref={view} data-viewport={viewport !== "responsive" && active?.native !== undefined}>
        {active?.native === undefined ? (
          <div className="bp-new">
            {ICON.globe}
            <b>{t`New tab`}</b>
            <span>{t`Search, or type an address to open a page beside this session.`}</span>
            {problem ? <span className="bp-note">{problem}</span> : null}
          </div>
        ) : problem ? (
          <div className="bp-new">
            <span className="bp-note">{problem}</span>
          </div>
        ) : null}
        {picture && menu ? <img className="bp-shot" src={picture.data} alt="" aria-hidden style={{ left: picture.left, width: picture.width }} /> : null}
      </div>
    </>
  );
}
