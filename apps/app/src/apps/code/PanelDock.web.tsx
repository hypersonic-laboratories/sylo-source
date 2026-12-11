/**
 * The side panel of a coding session on a wide window: panels of tabs, as ./panel-dock.ts keeps them. Each panel has a strip of tabs (a browser tab, a terminal,
 * Files, Changes, Background tasks) with a + that opens another, the tab on show's own tools, and Expand (a pointer resting on it offers Move, Fill and Share).
 * Opened with nothing in it, the side panel lists what can open. In the Mac window the panel reaches the title row and its top panels' heads stand in it (their
 * empty parts drag the window).
 *
 *   ┌ Code's toolbar (the title row) ──────┬ [▣ Google ×][>_ Terminal ×] +        ⋯  ⤢  ▯ ┐
 *   │ the thread                           │ ‹ › ⟳ [ www.google.com                    ] ⋯ │
 *   │                                      │ the tab on show                              │
 *   └──────────────────────────────────────┴──────────────────────────────────────────────┘
 */
import { t } from "@lingui/core/macro";
import { type CSSProperties, type ReactElement, type ReactNode, useEffect, useRef, useState } from "react";
import { face, typeScale, useFloatColors, useTheme } from "@/design";
import { injectCSS } from "@/fx/injectCSS.web";
import { useLanguageUpdates } from "@/i18n/updates";
import { DESKTOP } from "@/nav/desktop";
import { chord, shiftChord } from "@/nav/shortcuts";
import { useTitleRow } from "@/nav/title-row";
import { SidePanel } from "@/ui/side-panel/SidePanel";
import { BrowserPane, BrowserTabIcon } from "./BrowserPanel";
import { closeBrowser, closeBrowserTab, newTab, openBrowser, selectTab, tabName, useBrowserPanel } from "./browser-panel";
import { ChangesPane } from "./ChangesPane";
import { type MenuItem, MenuTool } from "./CodeSidebarParts";
import { closeChanges, openChanges, useChangesPanel } from "./changes-panel";
import { useBackEntry } from "./data/historyEntry";
import { FilesPane } from "./FilesPanel";
import { closeFilesPanel, openFilesPanel, useFilesPanel } from "./files-panel";
import type { Host, Session } from "./model";
import {
  bringForward,
  type Dock,
  dragRegion,
  fillPanel,
  folderHere,
  joinPanels,
  keepPanels,
  movePane,
  openFrom,
  PANES,
  type Pane,
  type Panel,
  panelOf,
  panelsShown,
  type Spot,
  selectPane,
  setDockMenu,
  sharePanels,
  showLauncher,
  spotOf,
  syncPanels,
  takeKept,
  tasksPane,
  toggleDockFull,
  usePanelDock,
  useTasksPane,
} from "./panel-dock";
import type { CodeTask } from "./source";
import { TasksPane, TasksTools } from "./TasksPane";
import { endTerminal, TerminalPane, TerminalTools } from "./TerminalPane";
import { isRunning } from "./tasks";
import { closeTerminalPanel, newTerminal, openTerminal, selectTerminal, useTerminalPanel } from "./terminal-panel";

// the app takes no @types/react-dom: the one call this makes, typed where it is used (as nav/TitleRow.web.tsx reads it)
const { createPortal } = require("react-dom") as { createPortal: (children: ReactNode, container: Element) => ReactNode };

const CSS = `
/* the thread's own colour (its toolbar and the title row's), so the panel's heads and the toolbar read as one strip */
.pd { display: flex; flex-direction: column; height: 100%; min-height: 0; font-family: var(--pd-font); color: var(--pd-ink); background: var(--pd-card); }
.pd[data-layout="columns"] { flex-direction: row; }
.pd-panel { flex: 1 1 0; min-width: 0; min-height: 0; display: flex; flex-direction: column; overflow: hidden; }
.pd-panel + .pd-panel { border-top: 1px solid var(--pd-line); }
.pd[data-layout="columns"] .pd-panel + .pd-panel { border-top: 0; border-inline-start: 1px solid var(--pd-line); }
.pd-head { flex: none; display: flex; align-items: center; gap: 2px; height: var(--pane-head, 48px); box-sizing: border-box; padding: 0 8px 0 10px; border-bottom: 1px solid var(--pd-line); }
.pd-tabs { flex: 1; min-width: 0; display: flex; align-items: center; gap: 4px; overflow-x: auto; scrollbar-width: none; }
.pd-tab { flex: 0 1 190px; min-width: 64px; display: flex; align-items: center; gap: 7px; height: 32px; padding: 0 4px 0 10px; box-sizing: border-box; border-radius: 9px;
  border: 1px solid transparent; color: var(--pd-fg); font-size: ${typeScale.footnote.fontSize}px; }
.pd-tab[data-on="true"] { background: var(--pd-on); border-color: var(--pd-line); color: var(--pd-ink); }
.pd-tab > svg, .pd-tab > .pdt-globe, .pd-tab > .pdt-fav { flex: none; }
.pd-tab-name { flex: 1; min-width: 0; border: 0; padding: 0; background: transparent; color: inherit; font: inherit; font-family: var(--pd-font); text-align: start;
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis; cursor: pointer; outline: none; }
.pd-x { flex: none; width: 22px; height: 22px; padding: 0; border: 0; border-radius: 6px; background: transparent; color: var(--pd-fg); display: flex; align-items: center;
  justify-content: center; cursor: pointer; outline: none; opacity: 0; }
.pd-tab[data-on="true"] .pd-x, .pd-tab:hover .pd-x, .pd-x:focus-visible { opacity: 1; }
@media (hover: none) { .pd-x { opacity: 1; } }
.pdt-fav { width: 16px; height: 16px; border-radius: 3px; object-fit: contain; }
.pdt-globe { display: flex; color: inherit; }
.pdt-globe[data-loading="true"] { animation: pd-pulse 900ms ease-in-out infinite alternate; }
@keyframes pd-pulse { from { opacity: .35; } to { opacity: 1; } }
:root[data-reduce-motion] .pdt-globe[data-loading="true"] { animation: none; }
.pd-tool, .pd-lb { flex: none; width: 30px; height: 30px; padding: 0; border: 0; border-radius: 8px; background: transparent; color: var(--pd-fg); display: flex;
  align-items: center; justify-content: center; cursor: pointer; outline: none; }
.pd-lb[aria-expanded="true"] { background: var(--pd-on); }
@media (hover: hover) and (pointer: fine) {
  .pd-tool:hover, .pd-lb:hover, .pd-x:hover, .pd-tab:not([data-on="true"]):hover, .pd-pick:not([aria-pressed="true"]):not(:disabled):hover, .pd-item:hover { background: var(--pd-on); }
}
.pd-tool:focus-visible, .pd-lb:focus-visible, .pd-x:focus-visible, .pd-tab-name:focus-visible, .pd-pick:focus-visible, .pd-item:focus-visible { box-shadow: 0 0 0 2px var(--pd-focus); }
.pd-body { flex: 1; min-height: 0; display: flex; flex-direction: column; }
.pd-body > * { flex: 1; min-height: 0; }
.pd-list { display: flex; flex-direction: column; justify-content: center; align-items: center; padding: 24px; }
.pd-list > div { width: min(100%, 360px); display: flex; flex-direction: column; gap: 2px; }
.pd-item { display: flex; align-items: center; gap: 10px; height: 40px; padding: 0 12px; border: 0; border-radius: 10px; background: transparent; color: var(--pd-ink);
  font: inherit; font-family: var(--pd-font); font-size: ${typeScale.subheadline.fontSize}px; text-align: start; cursor: pointer; outline: none; }
.pd-item > span { flex: 1; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.pd-item > span > i { font-style: normal; color: var(--pd-off); margin-inline-start: 8px; font-size: ${typeScale.footnote.fontSize}px; }
.pd-item > kbd { flex: none; font: inherit; font-family: var(--pd-font); font-size: ${typeScale.footnote.fontSize}px; color: var(--pd-off); letter-spacing: .04em; }
.pd-menu { position: fixed; z-index: 1000; width: 240px; padding: 12px 12px 10px; box-sizing: border-box; border-radius: 14px; background: var(--pd-card);
  border: 1px solid var(--pd-line); box-shadow: 0 14px 36px rgba(0,0,0,.32); font-family: var(--pd-font); color: var(--pd-ink); animation: pd-in 120ms ease-out both; }
@keyframes pd-in { from { opacity: 0; transform: translateY(-3px); } to { opacity: 1; transform: none; } }
:root[data-reduce-motion] .pd-menu { animation: none; }
.pd-cap { font-size: ${typeScale.caption.fontSize}px; color: var(--pd-off); margin: 0 2px 6px; }
.pd-row { display: flex; gap: 4px; margin-bottom: 10px; }
.pd-row:last-child { margin-bottom: 0; }
.pd-pick { width: 40px; height: 34px; padding: 0; border: 0; border-radius: 8px; background: transparent; color: var(--pd-fg); display: flex; align-items: center;
  justify-content: center; cursor: pointer; outline: none; }
.pd-pick[aria-pressed="true"] { background: var(--pd-on); color: var(--pd-ink); }
.pd-pick:disabled { color: var(--pd-off); opacity: .45; cursor: default; background: transparent; }
@media (forced-colors: active) { .pd-tab[data-on="true"] { outline: 1px solid Highlight; } }
`;

const line = (body: ReactElement, size = 16) => (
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
const MARK: Record<Pane, ReactElement> = {
  changes: line(
    <>
      <rect x="4" y="4" width="16" height="16" rx="3" />
      <path d="M12 7.5v5M9.5 10h5M9.5 16h5" />
    </>,
  ),
  browser: line(<path d="M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM3 12h18M12 3c2.5 2.5 3.8 5.5 3.8 9s-1.3 6.5-3.8 9c-2.5-2.5-3.8-5.5-3.8-9S9.5 5.5 12 3z" />),
  files: line(<path d="M3.5 7.5a2 2 0 0 1 2-2h4l2 2h7a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z" />),
  terminal: line(<path d="m5 7 5 5-5 5M12.5 17H19" />),
  tasks: line(
    <>
      <path d="M8.5 5.5 15 12l-6.5 6.5L2 12z" />
      <path d="M13 5.5 19.5 12 13 18.5" />
    </>,
  ),
};
const shape = (inner: ReactElement) => (
  <svg viewBox="0 0 24 24" width={20} height={20} aria-hidden fill="none" stroke="currentColor" strokeWidth={1.6}>
    <rect x="3.5" y="5" width="17" height="14" rx="2.5" />
    {inner}
  </svg>
);
const solid = { fill: "currentColor", stroke: "none" } as const;
const GLYPH = {
  left: shape(<rect x="5.5" y="7" width="5" height="10" rx="1" {...solid} />),
  right: shape(<rect x="13.5" y="7" width="5" height="10" rx="1" {...solid} />),
  top: shape(<rect x="5.5" y="7" width="13" height="4" rx="1" {...solid} />),
  bottom: shape(<rect x="5.5" y="13" width="13" height="4" rx="1" {...solid} />),
  join: shape(<path d="M15.5 5v14" />),
  fill: shape(<rect x="5.5" y="7" width="13" height="10" rx="1" {...solid} />),
  share: shape(
    <>
      <rect x="5.5" y="7" width="5.5" height="10" rx="1" {...solid} />
      <rect x="13" y="7" width="5.5" height="10" rx="1" {...solid} opacity={0.5} />
    </>,
  ),
  side: line(
    <>
      <rect x="3.5" y="5" width="17" height="14" rx="2.5" />
      <path d="M15 8.5v7" />
    </>,
    18,
  ),
  plus: line(<path d="M12 5v14M5 12h14" />, 18),
  x: line(<path d="M7 7l10 10M17 7 7 17" />, 14),
  grow: line(<path d="M14 4h6v6M10 20H4v-6M20 4l-7 7M4 20l7-7" />, 18),
  shrink: line(<path d="M20 4l-6 6M14 4v6h6M4 20l6-6M10 20v-6H4" />, 18),
};

/** What each kind is called, in its tab, the + and the list. */
export function paneName(pane: Pane): string {
  if (pane === "browser") return t`Browser`;
  if (pane === "files") return t`Files`;
  if (pane === "terminal") return t`Terminal`;
  if (pane === "changes") return t`Changes`;
  return t`Background tasks`;
}

/** The kinds a window can open: the desktop app's Browser, Terminal and Changes are its own (they reach this computer), Files and Background tasks every wide window's. */
export function panesHere(desktop: boolean = DESKTOP): readonly Pane[] {
  return PANES.filter((pane) => desktop || pane === "files" || pane === "tasks");
}

/** The side panel opens tight beside the thread (the person widens it by its edge, and their width is kept). */
const OPENS_AT = 400;

/** The keys that open each kind on the desktop app, as the + and the list say them (Background tasks has none). */
const KEYS: Partial<Record<Pane, string>> = { changes: shiftChord("D"), browser: shiftChord("B"), files: shiftChord("F"), terminal: chord("J") };

/** Whether each kind is open now for `session`, from the kinds' own stores. */
function openNow(session: Session): Record<Pane, boolean> {
  return {
    browser: DESKTOP && useBrowserPanel.getState().open,
    files: useFilesPanel.getState().open && useFilesPanel.getState().sessionKey === session.key,
    tasks: useTasksPane.getState().open && useTasksPane.getState().sessionKey === session.key,
    terminal: DESKTOP && useTerminalPanel.getState().open,
    changes: DESKTOP && useChangesPanel.getState().open,
  };
}

/**
 * Opens `pane`: a browser tab or a terminal more in the panel that holds them, Changes, Files or Background tasks brought forward where they are; a kind no panel
 * holds yet opens in `from` (a panel's id; "new": a panel of its own).
 */
export function openPane(pane: Pane, session: Session, from: string): void {
  const held = panelOf(usePanelDock.getState().panels, pane) !== undefined;
  if (!held) openFrom(from);
  if (pane === "browser") {
    if (useBrowserPanel.getState().open) newTab();
    else openBrowser();
  } else if (pane === "terminal") {
    if (useTerminalPanel.getState().open) newTerminal(session.key);
    else openTerminal(session.key);
  } else if (pane === "files") openFilesPanel(session);
  else if (pane === "changes") openChanges();
  else tasksPane.open(session.key);
  if (held) bringForward(pane);
}

function closePane(pane: Pane): void {
  if (pane === "browser") closeBrowser();
  else if (pane === "terminal") closeTerminalPanel();
  else if (pane === "files") closeFilesPanel();
  else if (pane === "changes") closeChanges();
  else tasksPane.close();
}

/** Puts the side panel away: everything in it closes (browser pages and shells are kept), and its panels are kept for its button to bring back. */
export function closeSidePanel(): void {
  keepPanels();
  for (const pane of PANES) closePane(pane);
}

/** Whether the side panel is open for `session`: something in it, or its list. */
export function sidePanelOpen(session: Session): boolean {
  return usePanelDock.getState().launcher || Object.values(openNow(session)).some(Boolean);
}

/** Whether the side panel is open for `session` (the toolbar's button is lit, and stands in the panel's head instead while it is). */
export function useSidePanelOpen(sessionKey: string): boolean {
  const launcher = usePanelDock((s) => s.launcher);
  const browser = useBrowserPanel((s) => DESKTOP && s.open);
  const files = useFilesPanel((s) => s.open && s.sessionKey === sessionKey);
  const tasks = useTasksPane((s) => s.open && s.sessionKey === sessionKey);
  const terminal = useTerminalPanel((s) => DESKTOP && s.open);
  const changes = useChangesPanel((s) => DESKTOP && s.open);
  return launcher || browser || files || tasks || terminal || changes;
}

/** The toolbar's side panel button: puts it away, or brings back what it held (the list, when it held nothing). */
export function toggleSidePanel(session: Session | undefined): void {
  if (session === undefined) return;
  if (sidePanelOpen(session)) {
    closeSidePanel();
    return;
  }
  const here = panesHere();
  const back = takeKept()
    .flatMap((p) => p.panes)
    .filter((pane) => here.includes(pane));
  if (back.length === 0) {
    showLauncher();
    return;
  }
  for (const pane of back) {
    if (pane === "browser") openBrowser();
    else if (pane === "terminal") openTerminal(session.key);
    else if (pane === "files") openFilesPanel(session);
    else if (pane === "changes") openChanges();
    else tasksPane.open(session.key);
  }
}

/** A key opens its kind (or brings it forward), and puts it away when it is already on show. */
function keyed(pane: Pane, session: Session): void {
  const dock = usePanelDock.getState();
  const at = panelOf(dock.panels, pane);
  if (at?.active === pane) closePane(pane);
  else openPane(pane, session, dock.panels.at(-1)?.id ?? "new");
}

/** The keys that open each kind (⇧⌘D Changes, ⇧⌘B Browser, ⇧⌘F Files, ⌘J Terminal), on the desktop app, as the + and the list say them. */
export function usePaneKeys(session: Session | undefined): void {
  const ref = useRef(session);
  ref.current = session;
  const on = DESKTOP && session !== undefined;
  useEffect(() => {
    if (!on) return;
    const keys = (e: KeyboardEvent) => {
      const now = ref.current;
      if (now === undefined || !(e.metaKey || e.ctrlKey) || e.altKey) return;
      const pane = paneOfKey(e.code, e.shiftKey);
      if (pane === undefined) return;
      e.preventDefault();
      keyed(pane, now);
    };
    window.addEventListener("keydown", keys);
    return () => window.removeEventListener("keydown", keys);
  }, [on]);
}

/** The kind a key opens with ⌘ (or Ctrl): ⇧D Changes, ⇧B Browser, ⇧F Files, J Terminal. */
export function paneOfKey(code: string, shift: boolean): Pane | undefined {
  if (!shift) return code === "KeyJ" ? "terminal" : undefined;
  if (code === "KeyD") return "changes";
  if (code === "KeyB") return "browser";
  if (code === "KeyF") return "files";
  return undefined;
}

export function PanelDock({ session, tasks, host }: { session: Session; tasks: readonly CodeTask[]; host: Host | undefined }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  useEffect(() => injectCSS("panel-dock", CSS), []);
  const browser = useBrowserPanel((s) => DESKTOP && s.open);
  const files = useFilesPanel((s) => s.open && s.sessionKey === session.key);
  // Back closes the Files tab before it leaves the session
  useBackEntry(files, closeFilesPanel);
  const taskPane = useTasksPane((s) => s.open && s.sessionKey === session.key);
  const terminal = useTerminalPanel((s) => DESKTOP && s.open);
  const changes = useChangesPanel((s) => DESKTOP && s.open);
  usePaneKeys(session);
  const dock = usePanelDock();
  const titleRow = useTitleRow();
  // what is open goes into the panels as it opens, and leaves them as it closes
  useEffect(() => {
    syncPanels({ browser, files, tasks: taskPane, terminal, changes });
  }, [browser, files, taskPane, terminal, changes]);
  const any = browser || files || taskPane || terminal || changes;
  if (!any && !dock.launcher) return null;
  const folder = folderHere(session.folder, host?.machine);
  const style = {
    "--pd-ink": colors.text.primary,
    "--pd-fg": colors.text.secondary,
    "--pd-off": colors.text.tertiary,
    "--pd-line": colors.separator,
    "--pd-on": colors.bg.muted,
    "--pd-card": colors.bg.surface,
    "--pd-focus": colors.accent.border,
    "--pd-font": face("400").fontFamily,
  } as CSSProperties;
  // nothing placed yet: the side panel's list (or, for a moment, what just opened on its way into a panel)
  const panels: readonly Panel[] = dock.panels.length > 0 ? panelsShown(dock) : [{ id: "new", panes: [], active: null }];
  const label =
    dock.panels
      .flatMap((p) => p.panes)
      .map(paneName)
      .join(", ") || t`Side panel`;
  const running = tasks.filter(isRunning).length;
  return (
    <SidePanel label={label} kind="detail" onDismiss={closeSidePanel} expanded={dock.full} reachesTitleRow opensAt={OPENS_AT}>
      <div className="pd" style={style} data-layout={panels.length > 1 ? dock.layout : "rows"} data-testid="panel-dock">
        {panels.map((panel, i) => {
          // a panel whose head stands in the Mac window's title row: the row's height, and its empty parts drag the window
          const inRow = titleRow && (i === 0 || dock.layout === "columns");
          // the side panel's own button stands at the top right: the first panel's head in rows, the last's in columns
          const corner = panels.length === 1 || (dock.layout === "columns" ? i === panels.length - 1 : i === 0);
          return (
            <div key={panel.id} className="pd-panel" style={{ "--pane-head": inRow ? "52px" : "48px" } as CSSProperties}>
              <PanelView
                panel={panel}
                dock={dock}
                session={session}
                tasks={tasks}
                running={running}
                folder={folder}
                drag={inRow}
                corner={corner}
                vars={style}
              />
            </div>
          );
        })}
      </div>
    </SidePanel>
  );
}

interface TabChip {
  readonly key: string;
  readonly name: string;
  readonly mark: ReactElement;
  readonly on: boolean;
  readonly select: () => void;
  readonly close: () => void;
}

/** A panel's tabs, in its kinds' order: each browser tab and each terminal of its own, Files, Changes and Background tasks one each. */
function useTabs(panel: Panel, session: Session): TabChip[] {
  useLanguageUpdates();
  const pages = useBrowserPanel((s) => s.tabs);
  const page = useBrowserPanel((s) => s.active);
  const shells = useTerminalPanel((s) => s.tabs[session.key]);
  const shell = useTerminalPanel((s) => s.active[session.key]);
  return panel.panes.flatMap((pane): TabChip[] => {
    const showing = panel.active === pane;
    if (pane === "browser")
      return pages.map((tab) => ({
        key: `b:${tab.key}`,
        name: tabName(tab, t`New tab`),
        mark: <BrowserTabIcon icon={tab.page?.icon} loading={tab.page?.loading === true} />,
        on: showing && tab.key === page,
        select: () => {
          selectPane(panel.id, pane);
          selectTab(tab.key);
        },
        close: () => closeBrowserTab(tab.key),
      }));
    if (pane === "terminal") {
      const list = shells ?? [];
      return list.map((tab) => {
        const n = tab.n;
        return {
          key: `t:${tab.key}`,
          name: list.length === 1 && n === 1 ? t`Terminal` : t`Terminal ${n}`,
          mark: MARK.terminal,
          on: showing && tab.key === shell,
          select: () => {
            selectPane(panel.id, pane);
            selectTerminal(session.key, tab.key);
          },
          close: () => endTerminal(session.key, tab.key),
        };
      });
    }
    return [{ key: pane, name: paneName(pane), mark: MARK[pane], on: showing, select: () => selectPane(panel.id, pane), close: () => closePane(pane) }];
  });
}

function PanelView({
  panel,
  dock,
  session,
  tasks,
  running,
  folder,
  drag,
  corner,
  vars,
}: {
  panel: Panel;
  dock: Dock;
  session: Session;
  tasks: readonly CodeTask[];
  running: number;
  folder: string | undefined;
  drag: boolean;
  corner: boolean;
  vars: CSSProperties;
}) {
  const tabs = useTabs(panel, session);
  const here = panesHere();
  const notes = useRunning(session.key, running);
  const add: MenuItem[] = here.map((pane, i) => ({
    key: pane,
    label: paneName(pane),
    icon: MARK[pane],
    ...(DESKTOP && KEYS[pane] ? { keys: KEYS[pane] } : {}),
    ...(notes[pane] ? { note: notes[pane] } : {}),
    ...(pane === "tasks" && i > 0 ? { apart: true } : {}),
    run: () => openPane(pane, session, panel.id),
  }));
  const active = panel.active;
  return (
    <>
      <div className="pd-head" {...dragRegion(drag)}>
        <div className="pd-tabs" role="tablist" aria-label={t`Tabs`} {...dragRegion(drag)}>
          {tabs.map((tab) => (
            <div key={tab.key} className="pd-tab" data-on={tab.on} title={tab.name}>
              {tab.mark}
              <button type="button" role="tab" aria-selected={tab.on} className="pd-tab-name" onClick={tab.select}>
                {tab.name}
              </button>
              <button type="button" className="pd-x" aria-label={t`Close ${tab.name}`} title={t`Close ${tab.name}`} onClick={tab.close}>
                {GLYPH.x}
              </button>
            </div>
          ))}
          <MenuTool icon={GLYPH.plus} label={t`Open a tab`} items={add} onOpen={setDockMenu} />
        </div>
        {active === "terminal" ? <TerminalTools /> : active === "tasks" ? <TasksTools sessionKey={session.key} tasks={tasks} /> : null}
        {active !== null ? <ExpandButton panel={panel} pane={active} dock={dock} vars={vars} /> : null}
        {corner ? (
          <button type="button" className="pd-tool" aria-label={t`Hide side panel`} title={t`Hide side panel`} onClick={closeSidePanel}>
            {GLYPH.side}
          </button>
        ) : null}
      </div>
      <div className="pd-body">
        {active === "browser" ? (
          <BrowserPane />
        ) : active === "files" ? (
          <FilesPane session={session} />
        ) : active === "terminal" ? (
          <TerminalPane key={session.key} sessionKey={session.key} folder={folder} />
        ) : active === "changes" ? (
          <ChangesPane key={session.key} sessionKey={session.key} folder={folder} />
        ) : active === "tasks" ? (
          <TasksPane sessionKey={session.key} tasks={tasks} />
        ) : (
          <Launcher panes={here} notes={notes} onPick={(pane) => openPane(pane, session, panel.id)} />
        )}
      </div>
    </>
  );
}

/**
 * What goes on in each kind now, said quietly after its name in the + and the list: the Browser with a page open, the Terminal with a shell started, and how many
 * background tasks run.
 */
function useRunning(sessionKey: string, tasks: number): Partial<Record<Pane, string>> {
  useLanguageUpdates();
  const pages = useBrowserPanel((s) => DESKTOP && s.tabs.some((tab) => tab.native !== undefined));
  const shells = useTerminalPanel((s) => DESKTOP && (s.tabs[sessionKey] ?? []).some((tab) => tab.shell !== undefined));
  return {
    ...(pages ? { browser: t`running` } : {}),
    ...(shells ? { terminal: t`running` } : {}),
    ...(tasks > 0 ? { tasks: t`${tasks} running` } : {}),
  };
}

/** The side panel opened with nothing in it: what can open, with its keys and what goes on in each now. */
function Launcher({ panes, notes, onPick }: { panes: readonly Pane[]; notes: Partial<Record<Pane, string>>; onPick: (pane: Pane) => void }) {
  return (
    <div className="pd-list" data-testid="panel-dock-list">
      <div role="menu" aria-label={t`Open in the side panel`}>
        {panes.map((pane) => (
          <button key={pane} type="button" role="menuitem" className="pd-item" onClick={() => onPick(pane)} data-testid={`panel-dock-open-${pane}`}>
            {MARK[pane]}
            <span>
              {paneName(pane)}
              {notes[pane] ? <i>{notes[pane]}</i> : null}
            </span>
            {DESKTOP && KEYS[pane] ? <kbd>{KEYS[pane]}</kbd> : null}
          </button>
        ))}
      </div>
    </div>
  );
}

/** How long a pointer rests on Expand before its menu comes up, and lingers off it and its menu before the menu goes (ms). */
const HOVER_OPEN = 250;
const HOVER_LEAVE = 220;

/**
 * A panel's Expand: a press gives the side panel the page (and brings it back); a pointer resting on it shows its menu: Move the tab on show into a panel of its
 * own at a side (or every panel back into one), Fill the side panel with this panel, or Share it again. With one panel, Fill is Expand.
 */
function ExpandButton({ panel, pane, dock, vars }: { panel: Panel; pane: Pane; dock: Dock; vars: CSSProperties }) {
  const float = useFloatColors();
  useLanguageUpdates();
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [at, setAt] = useState<{ top: number; right: number } | null>(null);
  const shown = at !== null;
  const several = dock.panels.length > 1;
  // a tab can be moved out while it shares a panel, or its panel moved while there are others
  const movable = several || panel.panes.length > 1;
  const wait = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  };
  const close = () => {
    wait();
    setAt(null);
    setDockMenu(false);
  };
  const show = () => {
    const r = button.current?.getBoundingClientRect();
    if (!r) return;
    setDockMenu(true);
    setAt({ top: Math.round(r.bottom + 6), right: Math.max(8, Math.round(window.innerWidth - r.right - 12)) });
  };
  const leaveSoon = () => {
    wait();
    timer.current = setTimeout(close, HOVER_LEAVE);
  };
  useEffect(() => {
    if (!shown) return;
    const outside = (e: PointerEvent) => {
      const target = e.target as Node;
      if (!menu.current?.contains(target) && !button.current?.contains(target)) close();
    };
    const keys = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      close();
      button.current?.focus();
    };
    window.addEventListener("pointerdown", outside, true);
    window.addEventListener("keydown", keys, true);
    return () => {
      window.removeEventListener("pointerdown", outside, true);
      window.removeEventListener("keydown", keys, true);
    };
  }, [shown]);
  // the menu goes with the panel, and the page it hid comes back
  useEffect(
    () => () => {
      wait();
      setDockMenu(false);
    },
    [],
  );
  const spot = spotOf(dock, panel.id);
  const name = paneName(pane);
  const filled = several ? dock.fill === panel.id : dock.full;
  const pick = (label: string, glyph: ReactElement, on: boolean, act: () => void, disabled = false) => (
    <button
      type="button"
      className="pd-pick"
      aria-label={label}
      title={label}
      aria-pressed={on}
      disabled={disabled}
      onClick={() => {
        act();
        close();
      }}
    >
      {glyph}
    </button>
  );
  const moveTo = (s: Spot) => movePane(pane, s);
  const label = dock.full ? t`Back to the side` : t`Expand`;
  return (
    <>
      <button
        ref={button}
        type="button"
        className="pd-lb"
        aria-label={label}
        title={shown ? undefined : label}
        aria-haspopup="menu"
        aria-expanded={shown}
        onPointerEnter={(e) => {
          if (e.pointerType !== "mouse") return;
          wait();
          if (!shown) timer.current = setTimeout(show, HOVER_OPEN);
        }}
        onPointerLeave={(e) => e.pointerType === "mouse" && leaveSoon()}
        // the keyboard's way to the menu: it comes up as Expand takes the focus from Tab, and Tab goes on into it
        onFocus={(e) => {
          if (e.currentTarget.matches(":focus-visible") && !shown) show();
        }}
        onClick={() => {
          close();
          toggleDockFull();
        }}
      >
        {dock.full ? GLYPH.shrink : GLYPH.grow}
      </button>
      {at
        ? createPortal(
            <div
              ref={menu}
              className="pd-menu"
              role="menu"
              aria-label={t`Arrange ${name}`}
              // it lies over the panel: on the Sylo sky, a floating layer's own opaque ground
              style={{ ...vars, "--pd-card": float.bg.surface, "--pd-line": float.separator, top: at.top, right: at.right } as CSSProperties}
              onPointerEnter={wait}
              onPointerLeave={leaveSoon}
            >
              <div className="pd-cap">{t`Move`}</div>
              <div className="pd-row">
                {pick(t`Move to the left`, GLYPH.left, spot === "left", () => moveTo("left"), !movable)}
                {pick(t`Move to the right`, GLYPH.right, spot === "right", () => moveTo("right"), !movable)}
                {pick(t`Move to the top`, GLYPH.top, spot === "top", () => moveTo("top"), !movable)}
                {pick(t`Move to the bottom`, GLYPH.bottom, spot === "bottom", () => moveTo("bottom"), !movable)}
                {pick(t`Bring into one panel`, GLYPH.join, !several, () => joinPanels(pane), !several)}
              </div>
              <div className="pd-cap">{t`Fill and arrange`}</div>
              <div className="pd-row">
                {pick(t`Fill the side panel`, GLYPH.fill, filled, () => (several ? fillPanel(panel.id) : !dock.full && toggleDockFull()))}
                {pick(t`Share the side panel`, GLYPH.share, !filled, () => (several ? sharePanels() : dock.full && toggleDockFull()))}
              </div>
            </div>,
            document.body,
          )
        : null}
    </>
  );
}
