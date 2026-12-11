/**
 * The Terminal as a pane of the session's right-hand panel (the desktop app; ./PanelDock.web.tsx): the person's own shell on this computer, in the session's
 * folder when this computer has it, drawn by xterm.js. Each tab is a shell (./terminal-panel.ts); a hidden tab stays drawn and reading, and the tab on show takes
 * the keyboard. What the shell prints is read from the desktop app by offset (core/desktop/terminal.ts), so a pane drawn again rejoins its shells.
 *
 *   ┌ [>_ Terminal 1 ×] [>_ Terminal 2 ×]  +                      ⋯  ⤢  ✕ ┐
 *   │ hamed@mac sylo-cloud % _                                             │
 *
 * As the terminal beside a design in the person's other app has it: keys go in the order typed, the size follows the pane (fitted, told to the shell 80 ms after
 * the last change), the settings change live without a new shell.
 */
import "@xterm/xterm/css/xterm.css";
import { t } from "@lingui/core/macro";
import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import { type CSSProperties, useEffect, useRef, useState } from "react";
import { sheet, sheetIn } from "@/boot/sheets";
import { closeShell, openShell, readShell, sizeShell, typeInto } from "@/core/desktop/terminal";
import { writeDeviceClipboard } from "@/core/platform/device-clipboard";
import { face, typeScale, useTheme } from "@/design";
import { injectCSS } from "@/fx/injectCSS.web";
import { count } from "@/i18n/format";
import { useLanguageUpdates } from "@/i18n/updates";
import { type MenuItem, MenuTool } from "./CodeSidebarParts";
import { setDockMenu } from "./panel-dock";
import {
  newTerminal,
  removeTerminal,
  SCROLLBACK,
  setTerminalSettings,
  shellStarted,
  type TerminalSettings,
  type TerminalTab,
  useTerminalPanel,
} from "./terminal-panel";

const CSS = `
.termp { display: flex; flex-direction: column; height: 100%; min-height: 0; color: var(--termp-ink); font-family: var(--termp-font); font-size: ${typeScale.footnote.fontSize}px; }
.termp-body { flex: 1; min-height: 0; position: relative; }
.termp-view { position: absolute; inset: 0; padding: 8px 6px 4px 12px; box-sizing: border-box; }
.termp-view[data-on="false"] { visibility: hidden; }
.termp-view .xterm { height: 100%; }
.termp-view .xterm-viewport { background: transparent !important; }
.termp-view .xterm .xterm-screen { outline: none; }
.termp-note { position: absolute; inset: 12px 12px auto; margin: 0; color: var(--termp-danger); }
`;

const ICON = {
  more: (
    <svg viewBox="0 0 24 24" width={18} height={18} aria-hidden fill="currentColor">
      <circle cx="5.5" cy="12" r="1.6" />
      <circle cx="12" cy="12" r="1.6" />
      <circle cx="18.5" cy="12" r="1.6" />
    </svg>
  ),
};

/** How long to wait before reading again (ms): soon while the shell is printing, longer while it is quiet, longer still for a tab not on show. */
const READ_BUSY = 16;
const READ_QUIET = 120;
const READ_HIDDEN = 400;
/** How long after the last change of size the shell is told it (ms). */
const RESIZE_WAIT = 80;

/** The Terminal's options (./PanelDock.web.tsx draws them in the panel's head while a terminal is on show): the cursor, copying and how much it keeps. */
export function TerminalTools() {
  useLanguageUpdates();
  const settings = useTerminalPanel((s) => s.settings);
  const lines = (n: number) => {
    const many = count(n);
    return t`${many} lines`;
  };
  const menu: MenuItem[] = [
    {
      key: "cursor",
      label: t`Cursor style`,
      items: [
        { key: "block", label: t`Block`, checked: settings.cursorStyle === "block", run: () => setTerminalSettings({ cursorStyle: "block" }) },
        { key: "bar", label: t`Bar`, checked: settings.cursorStyle === "bar", run: () => setTerminalSettings({ cursorStyle: "bar" }) },
        { key: "underline", label: t`Underline`, checked: settings.cursorStyle === "underline", run: () => setTerminalSettings({ cursorStyle: "underline" }) },
      ],
    },
    { key: "blink", label: t`Blink cursor`, checked: settings.cursorBlink, run: () => setTerminalSettings({ cursorBlink: !settings.cursorBlink }) },
    { key: "copy", label: t`Copy on select`, checked: settings.copyOnSelect, run: () => setTerminalSettings({ copyOnSelect: !settings.copyOnSelect }) },
    {
      key: "scrollback",
      label: t`Scrollback`,
      items: SCROLLBACK.map((n) => ({
        key: String(n),
        label: lines(n),
        checked: settings.scrollback === n,
        run: () => setTerminalSettings({ scrollback: n }),
      })),
    },
  ];
  return <MenuTool icon={ICON.more} label={t`Terminal options`} items={menu} onOpen={setDockMenu} />;
}

/** Ends a terminal: its tab goes (the one beside it comes on show) and its shell is closed. */
export function endTerminal(sessionKey: string, key: string): void {
  const shell = removeTerminal(sessionKey, key);
  if (shell !== undefined) void closeShell(shell);
}

/**
 * The session's terminals, the one on show in front (the panel's tab strip holds their tabs: ./PanelDock.web.tsx). `folder`: the session's folder when this
 * computer has it (the shells start there), else undefined (the home folder).
 */
export function TerminalPane({ sessionKey, folder }: { sessionKey: string; folder: string | undefined }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  useEffect(() => injectCSS("terminal-pane", CSS), []);
  // xterm's sheet is not in the page's <head> (scripts/web-preload.mjs): the terminals are drawn once it is in, never unstyled
  const [styled, setStyled] = useState(() => sheetIn("xterm"));
  useEffect(() => {
    if (!styled) void sheet("xterm").then(() => setStyled(true));
  }, [styled]);
  const tabs = useTerminalPanel((s) => s.tabs[sessionKey]) ?? NO_TABS;
  const active = useTerminalPanel((s) => s.active[sessionKey]);
  const settings = useTerminalPanel((s) => s.settings);
  // a session shown with the pane open and no terminal of its own yet gets its first
  const none = tabs.length === 0;
  useEffect(() => {
    if (none) newTerminal(sessionKey);
  }, [none, sessionKey]);
  const style = {
    "--termp-ink": colors.text.primary,
    "--termp-fg": colors.text.secondary,
    "--termp-line": colors.separator,
    "--termp-on": colors.bg.muted,
    "--termp-focus": colors.accent.border,
    "--termp-danger": colors.status.dangerText,
    "--termp-font": face("400").fontFamily,
  } as CSSProperties;
  return (
    <div className="termp" style={style} data-testid="terminal-pane">
      <div className="termp-body">
        {styled &&
          tabs.map((tab) => <TerminalView key={tab.key} sessionKey={sessionKey} tab={tab} folder={folder} settings={settings} active={tab.key === active} />)}
      </div>
    </div>
  );
}

const NO_TABS: readonly TerminalTab[] = [];

/** Why a shell didn't start, in words. */
function openFailure(code: string): string {
  if (code === "ERR_FULL") return t`Eight terminals are open. Close one to start another.`;
  if (code === "ERR_UNSUPPORTED") return t`Terminals aren’t available on this computer yet.`;
  return t`The terminal couldn’t start.`;
}

/** One tab's terminal: xterm drawn in the pane, its shell started (or rejoined), its output read while it is drawn. */
function TerminalView({
  sessionKey,
  tab,
  folder,
  settings,
  active,
}: {
  sessionKey: string;
  tab: TerminalTab;
  folder: string | undefined;
  settings: TerminalSettings;
  active: boolean;
}) {
  const { colors, isDark: dark } = useTheme();
  const host = useRef<HTMLDivElement>(null);
  const termRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const activeRef = useRef(active);
  activeRef.current = active;
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    const el = host.current;
    if (!el) return;
    let live = true;
    let id: number | undefined = tab.shell;
    const term = new Terminal({
      fontFamily: typeScale["mono.small"].fontFamily,
      fontSize: typeScale["mono.small"].fontSize - 1,
      lineHeight: 1.25,
      cursorStyle: settingsRef.current.cursorStyle,
      cursorBlink: settingsRef.current.cursorBlink,
      scrollback: settingsRef.current.scrollback,
      allowTransparency: true,
      macOptionIsMeta: true,
      theme: {
        background: "rgba(0,0,0,0)",
        foreground: colors.text.primary,
        cursor: colors.text.primary,
        cursorAccent: dark ? "#000000" : "#FFFFFF",
        selectionBackground: colors.accent.border,
      },
    });
    termRef.current = term;
    // copy on select: what is selected goes to the clipboard as the selection ends
    term.onSelectionChange(() => {
      const text = term.getSelection();
      if (settingsRef.current.copyOnSelect && text) void writeDeviceClipboard(text);
    });
    const fit = new FitAddon();
    fitRef.current = fit;
    term.loadAddon(fit);
    term.open(el);
    try {
      fit.fit();
    } catch {
      // not laid out yet: the observer fits it once it is
    }
    // keys in the order typed: each write waits for the one before
    let queue: Promise<unknown> = Promise.resolve();
    let pending = "";
    const flush = () => {
      if (!pending || id === undefined) return;
      const data = pending;
      const shell = id;
      pending = "";
      queue = queue.then(() => typeInto(shell, data));
    };
    term.onData((d) => {
      pending += d;
      queueMicrotask(flush);
    });
    let resizeTimer: ReturnType<typeof setTimeout> | undefined;
    const resized = new ResizeObserver(() => {
      if (el.clientWidth === 0 || el.clientHeight === 0) return;
      try {
        fit.fit();
      } catch {
        return;
      }
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => {
        if (id !== undefined) void sizeShell(id, term.cols, term.rows);
      }, RESIZE_WAIT);
    });
    resized.observe(el);

    let readTimer: ReturnType<typeof setTimeout> | undefined;
    let from = 0;
    let ended = false;
    const read = async () => {
      if (!live || id === undefined) return;
      const got = await readShell(id, from);
      if (!live) return;
      if ("gone" in got) {
        term.write(`\r\n\x1b[2m${t`This terminal’s shell is no longer running.`}\x1b[0m\r\n`);
        return;
      }
      if (got.data) term.write(got.data);
      from = got.next;
      if (got.exit !== null && !ended) {
        ended = true;
        term.write(`\r\n\x1b[2m${t`The shell ended.`}\x1b[0m\r\n`);
        return;
      }
      readTimer = setTimeout(read, got.data ? READ_BUSY : activeRef.current ? READ_QUIET : READ_HIDDEN);
    };

    void (async () => {
      if (id === undefined) {
        const made = await openShell(folder, term.cols, term.rows);
        if (!live) {
          // the tab went before its shell came: it is not left running
          if ("id" in made) void closeShell(made.id);
          return;
        }
        if ("code" in made) return setProblem(openFailure(made.code));
        id = made.id;
        shellStarted(sessionKey, tab.key, made.id);
      } else void sizeShell(id, term.cols, term.rows);
      if (activeRef.current) term.focus();
      flush();
      void read();
    })();

    return () => {
      live = false;
      resized.disconnect();
      clearTimeout(resizeTimer);
      clearTimeout(readTimer);
      termRef.current = null;
      fitRef.current = null;
      term.dispose();
    };
    // the terminal is made once for its tab: the settings and colours change on it below, never by making it again
  }, [tab.key]);

  // the settings change live, without a new shell
  useEffect(() => {
    const term = termRef.current;
    if (!term) return;
    term.options.cursorStyle = settings.cursorStyle;
    term.options.cursorBlink = settings.cursorBlink;
    term.options.scrollback = settings.scrollback;
  }, [settings.cursorStyle, settings.cursorBlink, settings.scrollback]);

  // and the colours with the theme
  useEffect(() => {
    const term = termRef.current;
    if (!term) return;
    term.options.theme = {
      background: "rgba(0,0,0,0)",
      foreground: colors.text.primary,
      cursor: colors.text.primary,
      cursorAccent: dark ? "#000000" : "#FFFFFF",
      selectionBackground: colors.accent.border,
    };
  }, [colors.text.primary, colors.accent.border, dark]);

  // a tab shown again was laid out while hidden: measured and drawn afresh before it takes the keyboard
  useEffect(() => {
    if (!active) return;
    const frame = requestAnimationFrame(() => {
      const term = termRef.current;
      if (!term) return;
      try {
        fitRef.current?.fit();
      } catch {
        // not laid out
      }
      term.refresh(0, term.rows - 1);
      term.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [active]);

  const n = tab.n;
  return (
    <div className="termp-view" data-on={active} role="tabpanel" aria-label={t`Terminal ${n}`}>
      <div ref={host} style={{ height: "100%" }} />
      {problem ? (
        <p className="termp-note" role="alert">
          {problem}
        </p>
      ) : null}
    </div>
  );
}
