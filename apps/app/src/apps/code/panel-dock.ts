/**
 * The side panel of a coding session (./PanelDock.web.tsx draws it): panels of tabs. What opens beside a session (Changes, the Browser, Files, the Terminal,
 * Background tasks) is a tab; a panel holds tabs and shows one at a time, and the panels share the side panel in rows or in columns.
 *
 *   one panel, three tabs                 two panels (Move took the Terminal out)
 *   ┌ [Google ×][Terminal ×][Files ×] + ┐   ┌ [Google ×] + ──────┬ [Terminal ×][Files ×] + ┐
 *   │ the tab on show                   │   │ the page           │ the shell               │
 *   └───────────────────────────────────┘   └────────────────────┴─────────────────────────┘
 *
 * A kind of tab lives in one panel: a browser tab or a terminal opened from another panel's + joins the panel that already holds the Browser or the Terminal,
 * and Changes, Files or Background tasks opened again comes forward where it is. Move puts the tab on show in a panel of its own at a side (left or right:
 * columns; top or bottom: rows), or brings every panel back into one; Fill gives a panel the side panel; Share shares it again.
 *
 * Whether each kind is open stays its own store's (./browser-panel.ts, ./files-panel.ts, ./terminal-panel.ts, ./changes-panel.ts, the tasks pane below), as
 * the file links, the session rail and the keys open them; `placed` puts what is open into panels.
 */
import { create } from "zustand";

import { thisMachine } from "@/core/desktop/this-machine";

export type Pane = "changes" | "browser" | "files" | "tasks" | "terminal";
export type Spot = "left" | "right" | "top" | "bottom";

/** The order the side panel's list and a panel's + offer them in. */
export const PANES: readonly Pane[] = ["changes", "browser", "files", "terminal", "tasks"];

export interface Panel {
  readonly id: string;
  /** Its kinds of tab, in the order their tabs stand. */
  readonly panes: readonly Pane[];
  /** The kind whose tab is on show. */
  readonly active: Pane | null;
}

export interface Dock {
  readonly panels: readonly Panel[];
  readonly layout: "rows" | "columns";
  /** The panel that takes the whole side panel while others are open; null: they share it. */
  readonly fill: string | null;
  /** Where a kind opened from a panel's + (or the list) goes when no panel holds it yet: a panel's id, "new" for a panel of its own, null for the first. */
  readonly target: string | null;
  /** The side panel is open with nothing in it: the list of what can open. */
  readonly launcher: boolean;
  /** The side panel takes the page (Expand). */
  readonly full: boolean;
  /** The panels as they were when the side panel was put away, for its button to bring back. */
  readonly kept: readonly Panel[];
  /** A menu of the panel is open: the browser's page (drawn over the app by the window) steps aside so the menu is in sight. */
  readonly menu: boolean;
}

type Shape = Pick<Dock, "panels" | "layout" | "fill" | "target">;

let seq = 0;
const panelId = () => `p${++seq}`;

export const usePanelDock = create<Dock>(() => ({
  panels: [],
  layout: "rows",
  fill: null,
  target: null,
  launcher: false,
  full: false,
  kept: [],
  menu: false,
}));

export function panelOf(panels: readonly Panel[], pane: Pane): Panel | undefined {
  return panels.find((p) => p.panes.includes(pane));
}

/**
 * The panels with what is open placed in them: a kind that closed leaves its panel (and a panel with nothing left goes); a kind that opened joins the target
 * panel (or a panel of its own, or the first) and comes on show there.
 */
export function placed<S extends Shape>(dock: S, open: Readonly<Record<Pane, boolean>>): S {
  let panels = dock.panels
    .map((p) => {
      const panes = p.panes.filter((pane) => open[pane]);
      const active = p.active !== null && panes.includes(p.active) ? p.active : (panes.at(-1) ?? null);
      return panes.length === p.panes.length && active === p.active ? p : { ...p, panes, active };
    })
    .filter((p) => p.panes.length > 0);
  for (const pane of PANES) {
    if (!open[pane] || panelOf(panels, pane)) continue;
    const into = dock.target === "new" ? undefined : (panels.find((p) => p.id === dock.target) ?? panels[0]);
    if (into === undefined) panels = [...panels, { id: panelId(), panes: [pane], active: pane }];
    else panels = panels.map((p) => (p.id === into.id ? { ...p, panes: [...p.panes, pane], active: pane } : p));
  }
  const fill = dock.fill !== null && panels.length > 1 && panels.some((p) => p.id === dock.fill) ? dock.fill : null;
  const same = panels.length === dock.panels.length && panels.every((p, i) => p === dock.panels[i]);
  return same && fill === dock.fill ? dock : { ...dock, panels, fill };
}

/** `pane` brought forward in the panel that holds it. */
export function shown<S extends Shape>(dock: S, pane: Pane): S {
  const at = panelOf(dock.panels, pane);
  if (at === undefined || at.active === pane) return dock;
  return { ...dock, panels: dock.panels.map((p) => (p.id === at.id ? { ...p, active: pane } : p)) };
}

/** The dock after `pane` is moved to `spot`: in a panel of its own (taken out of the one it shared), first for the left or the top, last for the right or the bottom. */
export function moved<S extends Shape>(dock: S, pane: Pane, spot: Spot): S {
  const from = panelOf(dock.panels, pane);
  if (from === undefined) return dock;
  const layout = spot === "left" || spot === "right" ? "columns" : "rows";
  const own: Panel = from.panes.length === 1 ? from : { id: panelId(), panes: [pane], active: pane };
  const rest = dock.panels
    .map((p) => {
      if (p.id !== from.id || own === from) return p;
      const panes = p.panes.filter((x) => x !== pane);
      return { ...p, panes, active: p.active === pane ? (panes.at(-1) ?? null) : p.active };
    })
    .filter((p) => p.id !== own.id && p.panes.length > 0);
  const panels = spot === "left" || spot === "top" ? [own, ...rest] : [...rest, own];
  return { ...dock, layout, panels, fill: null };
}

/** Every panel's tabs in one panel again (the first's), `keep` on show. */
export function joined<S extends Shape>(dock: S, keep: Pane): S {
  const [first] = dock.panels;
  if (first === undefined || dock.panels.length < 2) return dock;
  return { ...dock, panels: [{ ...first, panes: dock.panels.flatMap((p) => p.panes), active: keep }], fill: null };
}

/** The spot a panel stands in among the panels, for its menu to mark: null while one fills the side panel, while it is alone, or in the middle of three. */
export function spotOf(dock: Pick<Dock, "panels" | "layout" | "fill">, id: string): Spot | null {
  if (dock.panels.length < 2 || dock.fill !== null) return null;
  const at = dock.panels.findIndex((p) => p.id === id);
  if (at === 0) return dock.layout === "columns" ? "left" : "top";
  if (at === dock.panels.length - 1) return dock.layout === "columns" ? "right" : "bottom";
  return null;
}

/** The panels on show: every one; one alone while it fills the side panel. */
export function panelsShown(dock: Pick<Dock, "panels" | "fill">): readonly Panel[] {
  const filled = dock.fill === null ? undefined : dock.panels.find((p) => p.id === dock.fill);
  return filled && dock.panels.length > 1 ? [filled] : dock.panels;
}

/** The panels made to hold what is open now (./PanelDock.web.tsx, as the kinds' stores change). */
export function syncPanels(open: Readonly<Record<Pane, boolean>>): void {
  usePanelDock.setState((s) => {
    const next = placed(s, open);
    const any = next.panels.length > 0;
    // what opened went where it was asked to; the list goes once something is open
    if (next === s && !(any && (s.launcher || s.target !== null))) return s;
    return { ...next, target: null, launcher: any ? false : s.launcher };
  });
}

/** Where the next kind opened from a panel's + goes, when no panel holds it yet (`from`: the panel, or "new" from the side panel's list). */
export function openFrom(from: string): void {
  usePanelDock.setState({ target: from });
}

export function bringForward(pane: Pane): void {
  usePanelDock.setState((s) => shown(s, pane));
}

export function selectPane(id: string, pane: Pane): void {
  usePanelDock.setState((s) => ({ panels: s.panels.map((p) => (p.id === id ? { ...p, active: pane } : p)) }));
}

export function movePane(pane: Pane, spot: Spot): void {
  usePanelDock.setState((s) => moved(s, pane, spot));
}

export function joinPanels(keep: Pane): void {
  usePanelDock.setState((s) => joined(s, keep));
}

export function fillPanel(id: string): void {
  usePanelDock.setState({ fill: id });
}

export function sharePanels(): void {
  usePanelDock.setState({ fill: null });
}

export function toggleDockFull(): void {
  usePanelDock.setState((s) => ({ full: !s.full }));
}

export function setDockMenu(open: boolean): void {
  usePanelDock.setState({ menu: open });
}

/** The side panel opened with nothing in it: the list of what can open. */
export function showLauncher(): void {
  usePanelDock.setState({ launcher: true, target: "new" });
}

/** The side panel put away: its panels kept for its button to bring back. */
export function keepPanels(): void {
  usePanelDock.setState((s) => ({ kept: s.panels.length > 0 ? s.panels : s.kept, launcher: false, full: false, target: null }));
}

/** The panels kept when the side panel was put away, taken back (the kinds in them are opened again by the caller). */
export function takeKept(): readonly Panel[] {
  const { kept } = usePanelDock.getState();
  usePanelDock.setState({ panels: kept, kept: [], launcher: false });
  return kept;
}

// ── the Background tasks pane: which session's, the task open on it, and the groups unfolded ──

export interface TasksPane {
  readonly open: boolean;
  readonly sessionKey: string | null;
  /** The task whose page is on show; undefined: the list. */
  readonly picked: string | undefined;
  readonly shown: { readonly running: boolean; readonly finished: boolean } | undefined;
}

export const useTasksPane = create<TasksPane>(() => ({ open: false, sessionKey: null, picked: undefined, shown: undefined }));

export const tasksPane = {
  /** Opens the pane on `sessionKey`'s tasks, on one task's page when `pick` names it. */
  open: (sessionKey: string, pick?: string) =>
    useTasksPane.setState((s) => ({ open: true, sessionKey, picked: pick, shown: s.sessionKey === sessionKey ? s.shown : undefined })),
  close: () => useTasksPane.setState({ open: false, picked: undefined }),
  pick: (picked: string | undefined) => useTasksPane.setState({ picked }),
  show: (shown: { readonly running: boolean; readonly finished: boolean }) => useTasksPane.setState({ shown }),
};

/**
 * The session's folder where this computer has it: the Terminal starts its shells there and Changes asks git about it. Undefined when the session runs on
 * another computer (its `machine` is not this window's); when either is not known, the desktop app looks for the folder and says if it is not here.
 */
export function folderHere(folder: string, hostMachine: string | undefined, here: string | undefined = thisMachine()): string | undefined {
  if (hostMachine !== undefined && here !== undefined && hostMachine !== here) return undefined;
  return folder;
}

/** The attribute that makes an element's empty parts drag the Mac window (the title row's own), where a pane's head stands in it. */
export const dragRegion = (on: boolean): Record<string, string> => (on ? { "data-tauri-drag-region": "" } : {});
