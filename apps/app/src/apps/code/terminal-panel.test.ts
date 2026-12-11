import { beforeEach, describe, expect, it } from "vitest";

import { folderHere } from "./panel-dock";
import {
  closeTerminalPanel,
  newTerminal,
  nextNumber,
  openTerminal,
  readSettings,
  removeTerminal,
  shellStarted,
  TERMINAL_DEFAULTS,
  useTerminalPanel,
} from "./terminal-panel";

describe("the Terminal pane's tabs", () => {
  beforeEach(() => useTerminalPanel.setState({ open: false, full: false, tabs: {}, active: {} }));

  it("opens with a first terminal, and keeps each session's apart", () => {
    openTerminal("s1");
    const s = useTerminalPanel.getState();
    expect(s.open).toBe(true);
    expect(s.tabs.s1?.map((t) => t.n)).toEqual([1]);
    expect(s.active.s1).toBe(s.tabs.s1?.[0]?.key);
    expect(s.tabs.s2).toBeUndefined();
  });

  it("numbers a new terminal one past the highest open, and shows it", () => {
    openTerminal("s1");
    newTerminal("s1");
    newTerminal("s1");
    const tabs = useTerminalPanel.getState().tabs.s1 ?? [];
    expect(tabs.map((t) => t.n)).toEqual([1, 2, 3]);
    expect(useTerminalPanel.getState().active.s1).toBe(tabs[2]?.key);
    expect(nextNumber([{ key: "a", n: 4, shell: undefined }])).toBe(5);
  });

  it("closing a tab gives back its shell, shows the one beside it, and the last puts the pane away", () => {
    openTerminal("s1");
    newTerminal("s1");
    const [one, two] = useTerminalPanel.getState().tabs.s1 ?? [];
    if (!one || !two) throw new Error("two tabs");
    shellStarted("s1", two.key, 7);
    expect(removeTerminal("s1", two.key)).toBe(7);
    expect(useTerminalPanel.getState().active.s1).toBe(one.key);
    expect(useTerminalPanel.getState().open).toBe(true);
    removeTerminal("s1", one.key);
    expect(useTerminalPanel.getState().open).toBe(false);
    openTerminal("s1");
    expect(useTerminalPanel.getState().tabs.s1?.map((t) => t.n)).toEqual([1]);
  });

  it("keeps the tabs while the pane is put away", () => {
    openTerminal("s1");
    closeTerminalPanel();
    openTerminal("s1");
    expect(useTerminalPanel.getState().tabs.s1).toHaveLength(1);
  });

  it("reads the kept settings back, anything unknown as the default", () => {
    expect(readSettings(undefined)).toEqual(TERMINAL_DEFAULTS);
    expect(readSettings("{")).toEqual(TERMINAL_DEFAULTS);
    expect(readSettings(JSON.stringify({ cursorStyle: "bar", cursorBlink: false, copyOnSelect: true, scrollback: 50_000 }))).toEqual({
      cursorStyle: "bar",
      cursorBlink: false,
      copyOnSelect: true,
      scrollback: 50_000,
    });
    expect(readSettings(JSON.stringify({ cursorStyle: "beam", scrollback: 7 }))).toEqual(TERMINAL_DEFAULTS);
  });
});

describe("the session's folder on this computer", () => {
  it("is the session's when it runs here, or when either computer is not known; none when it runs on another", () => {
    expect(folderHere("~/app", "mac-1", "mac-1")).toBe("~/app");
    expect(folderHere("~/app", undefined, "mac-1")).toBe("~/app");
    expect(folderHere("~/app", "mac-1", undefined)).toBe("~/app");
    expect(folderHere("~/app", "mac-2", "mac-1")).toBeUndefined();
  });
});
