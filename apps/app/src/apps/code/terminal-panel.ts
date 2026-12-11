/**
 * The Terminal pane's state (the desktop app: ./TerminalPane.web.tsx draws it, core/desktop/terminal.ts runs the shells): whether it is open, each session's
 * terminals as tabs ("Terminal 1", "Terminal 2", …) and the one on show, and how a terminal looks and behaves, kept on this device.
 *
 *   [>_ Terminal 1 ×][>_ Terminal 2 ×] +                 ⋯  ⤢  ✕      ⋯: Cursor style › Block · Bar · Underline, Blink cursor, Copy on select, Scrollback ›
 *
 * A tab's shell keeps running while the pane is put away, or another session is on show; closing the tab ends it. The last tab closed puts the pane away.
 */
import { create } from "zustand";

import { kv } from "@/state/storage";

export type CursorStyle = "block" | "bar" | "underline";

export interface TerminalSettings {
  readonly cursorStyle: CursorStyle;
  readonly cursorBlink: boolean;
  readonly copyOnSelect: boolean;
  readonly scrollback: number;
}

export const TERMINAL_DEFAULTS: TerminalSettings = { cursorStyle: "block", cursorBlink: true, copyOnSelect: false, scrollback: 10_000 };
/** The scrollback lengths offered. */
export const SCROLLBACK = [1000, 5000, 10_000, 50_000] as const;

export interface TerminalTab {
  readonly key: string;
  /** Its number in its name, "Terminal 2". */
  readonly n: number;
  /** The shell the desktop app runs for it, once started. */
  readonly shell: number | undefined;
}

interface TerminalState {
  readonly open: boolean;
  readonly full: boolean;
  /** Each session's terminals, by the session's key. */
  readonly tabs: Readonly<Record<string, readonly TerminalTab[]>>;
  readonly active: Readonly<Record<string, string | undefined>>;
  readonly settings: TerminalSettings;
}

const KEY = "sylo.code.terminal";

/** The kept settings read back: anything not recognized is the default's. */
export function readSettings(text: string | undefined): TerminalSettings {
  if (!text) return TERMINAL_DEFAULTS;
  try {
    const raw = JSON.parse(text) as Partial<TerminalSettings>;
    return {
      cursorStyle: raw.cursorStyle === "bar" || raw.cursorStyle === "underline" ? raw.cursorStyle : "block",
      cursorBlink: typeof raw.cursorBlink === "boolean" ? raw.cursorBlink : TERMINAL_DEFAULTS.cursorBlink,
      copyOnSelect: typeof raw.copyOnSelect === "boolean" ? raw.copyOnSelect : TERMINAL_DEFAULTS.copyOnSelect,
      scrollback: SCROLLBACK.includes(raw.scrollback as (typeof SCROLLBACK)[number]) ? (raw.scrollback as number) : TERMINAL_DEFAULTS.scrollback,
    };
  } catch {
    return TERMINAL_DEFAULTS;
  }
}

// the device's storage through guards: a store that can't be read (a test's stand-in) starts with the defaults
const readStored = (): string | undefined => {
  try {
    return kv.getString(KEY);
  } catch {
    return undefined;
  }
};

export const useTerminalPanel = create<TerminalState>(() => ({ open: false, full: false, tabs: {}, active: {}, settings: readSettings(readStored()) }));

let made = 0;
const tabKey = (): string => {
  made += 1;
  return `term-${made}`;
};

/** The next tab's number: one past the highest open (Terminal 1 again once all are closed). */
export function nextNumber(tabs: readonly TerminalTab[]): number {
  return tabs.reduce((n, tab) => Math.max(n, tab.n), 0) + 1;
}

/** A new terminal for `sessionKey`, on show. */
export function newTerminal(sessionKey: string): void {
  useTerminalPanel.setState((s) => {
    const list = s.tabs[sessionKey] ?? [];
    const tab: TerminalTab = { key: tabKey(), n: nextNumber(list), shell: undefined };
    return { tabs: { ...s.tabs, [sessionKey]: [...list, tab] }, active: { ...s.active, [sessionKey]: tab.key } };
  });
}

/** Opens the pane on `sessionKey`'s terminals, starting one when it has none. */
export function openTerminal(sessionKey: string): void {
  if ((useTerminalPanel.getState().tabs[sessionKey] ?? []).length === 0) newTerminal(sessionKey);
  useTerminalPanel.setState({ open: true });
}

export function closeTerminalPanel(): void {
  useTerminalPanel.setState({ open: false, full: false });
}

export function toggleTerminal(sessionKey: string): void {
  if (useTerminalPanel.getState().open) closeTerminalPanel();
  else openTerminal(sessionKey);
}

export function toggleTerminalFull(): void {
  useTerminalPanel.setState((s) => ({ full: !s.full }));
}

export function selectTerminal(sessionKey: string, key: string): void {
  useTerminalPanel.setState((s) => ({ active: { ...s.active, [sessionKey]: key } }));
}

/** The shell a tab started: kept so the tab, drawn again, rejoins it. */
export function shellStarted(sessionKey: string, key: string, shell: number): void {
  useTerminalPanel.setState((s) => ({
    tabs: { ...s.tabs, [sessionKey]: (s.tabs[sessionKey] ?? []).map((tab) => (tab.key === key ? { ...tab, shell } : tab)) },
  }));
}

/** Takes a tab away (its shell is ended by the caller); the one beside it comes on show, and the pane goes with the last. Returns the tab's shell. */
export function removeTerminal(sessionKey: string, key: string): number | undefined {
  const s = useTerminalPanel.getState();
  const list = s.tabs[sessionKey] ?? [];
  const at = list.findIndex((tab) => tab.key === key);
  if (at < 0) return undefined;
  const rest = list.filter((tab) => tab.key !== key);
  const active = s.active[sessionKey] === key ? (rest[Math.min(at, rest.length - 1)]?.key ?? undefined) : s.active[sessionKey];
  useTerminalPanel.setState({ tabs: { ...s.tabs, [sessionKey]: rest }, active: { ...s.active, [sessionKey]: active } });
  if (rest.length === 0) closeTerminalPanel();
  return list[at]?.shell;
}

export function setTerminalSettings(patch: Partial<TerminalSettings>): void {
  const settings = { ...useTerminalPanel.getState().settings, ...patch };
  useTerminalPanel.setState({ settings });
  try {
    kv.set(KEY, JSON.stringify(settings));
  } catch {
    // kept for this run only
  }
}
