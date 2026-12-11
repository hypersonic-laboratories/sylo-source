/**
 * Back, Forward and the sidebar's button at the start of a page's header on a wide window (./page-steps.ts says who has them). Plain glyphs on the header's own
 * colour, as a window's toolbar has them: a soft square under the one a pointer is on, the sidebar's lit while it is open, and Back or Forward faded while there
 * is nowhere to go. A dot on the sidebar's button says something waits in it (another session needs you).
 *
 *   (‹) (›) (▯)
 */
import { t } from "@lingui/core/macro";
import { type CSSProperties, type ReactElement, type ReactNode, useEffect, useRef, useState } from "react";
import { useWindowDimensions } from "react-native";
import { SidebarGlyph } from "@/ui/SidebarGlyph";

// the app takes no @types/react-dom: the one call this makes, typed where it is used (as ui/side-panel/SidePanel.web.tsx reads it)
const { createPortal } = require("react-dom") as { createPortal: (children: ReactNode, container: Element) => ReactNode };

import { FloatScope, face, typeScale, useTheme } from "@/design";
import { toggleSidebar, useSidebarOpen } from "@/features/sidechats/toggle";
import { injectCSS } from "@/fx/injectCSS.web";
import { useLanguageUpdates } from "@/i18n/updates";
import { useLook } from "@/state/look";
import { useShell } from "./accessory/store";
import { besidePage, toggleChatBeside, useBesideShown } from "./chat-beside";
import { DESKTOP } from "./desktop";
import { stepBack, stepForward, useHistorySteps } from "./history-steps.web";
import { STEP } from "./page-steps";
import { ariaKeys, chord, SHORTCUTS } from "./shortcuts";
import { hasRail } from "./sylonav/layout";

const CSS = `
.ps-row { display: flex; flex-direction: row; align-items: center; gap: ${STEP.gap}px; }
.ps-btn { position: relative; width: ${STEP.size}px; height: ${STEP.size}px; padding: 0; border: 0; border-radius: 9px; background: transparent; color: var(--ps-fg);
  display: flex; align-items: center; justify-content: center; cursor: pointer; outline: none; -webkit-tap-highlight-color: transparent; touch-action: manipulation; }
.ps-btn:disabled { color: var(--ps-off); cursor: default; }
.ps-btn[aria-expanded="true"] { background: var(--ps-on); }
@media (hover: hover) and (pointer: fine) { .ps-btn:not(:disabled):hover { background: var(--ps-on); } }
.ps-btn:focus-visible { box-shadow: 0 0 0 2px var(--ps-focus); }
.ps-dot { position: absolute; top: 5px; inset-inline-end: 5px; width: 7px; height: 7px; border-radius: 4px; background: var(--ps-dot); box-shadow: 0 0 0 1.5px var(--ps-bg); }
.ps-title { display: flex; flex-direction: row; align-items: baseline; gap: 8px; min-width: 0; max-width: 100%; height: ${STEP.size}px; padding: 0 8px; border: 0;
  border-radius: 9px; background: transparent; cursor: pointer; outline: none; font-family: var(--ps-font); text-align: start; align-items: center; }
@media (hover: hover) and (pointer: fine) { .ps-title:hover { background: var(--ps-on); } }
.ps-title:focus-visible { box-shadow: 0 0 0 2px var(--ps-focus); }
.ps-name { color: var(--ps-ink); font-size: ${typeScale.subheadline.fontSize}px; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0; flex-shrink: 1; }
.ps-chev { color: var(--ps-fg); flex: none; display: flex; }
/* the name that edits in place: a text cursor over it, a field once pressed; ⌄ is a button of its own beside it */
.ps-titlebox { display: flex; align-items: center; gap: 2px; min-width: 0; max-width: 100%; font-family: var(--ps-font); }
.ps-name-btn { display: flex; min-width: 0; height: ${STEP.size}px; align-items: center; padding: 0 8px; border: 0; border-radius: 9px; background: transparent; cursor: text;
  outline: none; font-family: var(--ps-font); }
.ps-edit { height: ${STEP.size - 4}px; min-width: 0; max-width: 100%; padding: 0 8px; margin: 0 2px; box-sizing: border-box; border: 1px solid var(--ps-focus); border-radius: 8px;
  background: var(--ps-bg); color: var(--ps-ink); font: 600 ${typeScale.subheadline.fontSize}px/${typeScale.subheadline.lineHeight}px var(--ps-font); outline: none; box-shadow: 0 0 0 3px color-mix(in srgb, var(--ps-focus) 30%, transparent); }
.ps-chev-btn { flex: none; width: 26px; height: 26px; padding: 0; border: 0; border-radius: 7px; background: transparent; color: var(--ps-fg); display: flex; align-items: center;
  justify-content: center; cursor: pointer; outline: none; }
.ps-titlebox .ps-line { margin-inline-start: 6px; }
@media (hover: hover) and (pointer: fine) { .ps-chev-btn:hover, .ps-chev-btn[aria-expanded="true"] { background: var(--ps-on); } }
.ps-name-btn:focus-visible, .ps-chev-btn:focus-visible { box-shadow: 0 0 0 2px var(--ps-focus); }
.ps-line { color: var(--ps-off); font-size: ${typeScale.caption.fontSize}px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0; flex-shrink: 3; }
.tm { position: fixed; z-index: 1000; min-width: 232px; padding: 6px; box-sizing: border-box; border-radius: 14px; background: var(--tm-bg); border: 1px solid var(--tm-line);
  box-shadow: 0 10px 30px rgba(0,0,0,.30), 0 1px 3px rgba(0,0,0,.18); font-family: var(--ps-font); transform-origin: top right; animation: tm-in 120ms cubic-bezier(.2,.8,.2,1); }
@keyframes tm-in { from { opacity: 0; transform: scale(.97) translateY(-2px); } to { opacity: 1; transform: none; } }
:root[data-reduce-motion] .tm { animation: none; }
.tm-item { display: flex; align-items: center; gap: 10px; width: 100%; height: 34px; padding: 0 10px; border: 0; border-radius: 8px; background: transparent;
  color: var(--ps-ink); font: inherit; font-family: var(--ps-font); font-size: ${typeScale.subheadline.fontSize}px; text-align: start; cursor: pointer; outline: none; box-sizing: border-box; }
.tm-item:focus-visible, .tm-item:hover { background: var(--ps-on); }
.tm-ic { flex: none; width: 18px; height: 18px; display: flex; align-items: center; justify-content: center; color: var(--ps-fg); }
.tm-label { flex: 1; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.tm-key { flex: none; color: var(--ps-off); font-size: ${typeScale.footnote.fontSize}px; }
@media (forced-colors: active) { .tm { border-color: CanvasText; } }
@media (forced-colors: active) { .ps-btn:focus-visible { outline: 2px solid Highlight; } .ps-btn[aria-expanded="true"] { outline: 1px solid ButtonText; } }
`;

/** Whether the header draws them: a window wide enough for the rail. */
export function usePageSteps(): boolean {
  return hasRail(useWindowDimensions().width);
}

/** The colours the toolbar's pieces read, as CSS variables on each piece (one theme read per piece, no stylesheet per theme). */
function useVars(): CSSProperties {
  const { colors } = useTheme();
  return {
    "--ps-fg": colors.text.secondary,
    "--ps-ink": colors.text.primary,
    "--ps-off": colors.text.tertiary,
    "--ps-on": colors.bg.muted,
    "--ps-dot": colors.accent.solid,
    "--ps-bg": colors.bg.canvas,
    "--ps-focus": colors.accent.border,
    // a button's text takes the browser's own face unless it is told: the app's
    "--ps-font": face("400").fontFamily,
  } as CSSProperties;
}

/** Where a pressed element stands in the window, for a menu hung from it. */
const frameOf = (el: Element) => {
  const r = el.getBoundingClientRect();
  return { x: r.left, y: r.top, width: r.width, height: r.height };
};

/**
 * The page's name at the toolbar's start, a menu's way in (Code: the session's options), with a quiet line after it (where it runs and how it stands).
 *
 *   Fix the sync bug ⌄  Claude Code on MacBook · Needs you
 */
export function ToolbarTitle({
  name,
  line,
  hint,
  onPress,
  onRename,
  editSignal = 0,
}: {
  name: string;
  line?: string;
  hint: string;
  /** The session's options, hung from ⌄ (or from the whole name where it can't be renamed in place). */
  onPress: (frame: ReturnType<typeof frameOf>) => void;
  /** Keeps the name typed in place: the name is then a field a click opens, with ⌄ a button of its own. */
  onRename?: (typed: string) => void;
  /** Counts the times something else asked for the name to be edited (the menu's Rename): each change opens the field. */
  editSignal?: number;
}) {
  useLanguageUpdates();
  const style = useVars();
  useEffect(() => injectCSS("page-steps", CSS), []);
  const [typed, setTyped] = useState<string | null>(null);
  const field = useRef<HTMLInputElement>(null);
  const first = useRef(editSignal);
  useEffect(() => {
    if (editSignal !== first.current && onRename) setTyped(name);
    // a signal opens the field; the name it opens with is the one shown then
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editSignal]);
  useEffect(() => {
    if (typed === null) return;
    field.current?.focus();
    field.current?.select();
    // the field opens once; typing keeps it open
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [typed === null]);
  const chevron = (
    <svg viewBox="0 0 24 24" width={14} height={14} fill="none" aria-hidden>
      <path d="m7 10 5 5 5-5" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
  if (!onRename) {
    return (
      <button
        type="button"
        className="ps-title"
        style={style}
        aria-label={line ? `${name}, ${line}` : name}
        aria-haspopup="menu"
        data-tip={hint}
        data-tip-side="bottom"
        onClick={(e) => onPress(frameOf(e.currentTarget))}
        data-testid="code-session-pill"
      >
        <span className="ps-name">{name}</span>
        <span className="ps-chev">{chevron}</span>
        {line ? <span className="ps-line">{line}</span> : null}
      </button>
    );
  }
  // Enter or leaving the field keeps what was typed; Escape puts the name back
  const done = (keep: boolean) => {
    if (typed === null) return;
    const text = typed.trim();
    setTyped(null);
    if (keep && text !== name) onRename(text);
  };
  return (
    <div className="ps-titlebox" style={style} data-testid="code-session-pill">
      {typed === null ? (
        <button type="button" className="ps-name-btn" data-tip={t`Rename`} data-tip-side="bottom" aria-label={t`Rename ${name}`} onClick={() => setTyped(name)}>
          <span className="ps-name">{name}</span>
        </button>
      ) : (
        <input
          ref={field}
          className="ps-edit"
          value={typed}
          aria-label={t`Session name`}
          spellCheck={false}
          maxLength={200}
          style={{ width: `${Math.min(Math.max(typed.length, 8) + 2, 60)}ch` }}
          onChange={(e) => setTyped(e.currentTarget.value)}
          onBlur={() => done(true)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              done(true);
            } else if (e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              done(false);
            }
          }}
        />
      )}
      <button
        type="button"
        className="ps-chev-btn"
        aria-label={t`More options for ${name}`}
        data-tip={t`More options for ${name}`}
        data-tip-side="bottom"
        aria-haspopup="menu"
        onClick={(e) => onPress(frameOf(e.currentTarget))}
        data-testid="remote-session-options"
      >
        {chevron}
      </button>
      {line ? <span className="ps-line">{line}</span> : null}
    </div>
  );
}

/** The toolbar's glyphs, by name. */
export type ToolbarIcon = "tasks" | "files" | "browser" | "terminal" | "changes" | "more" | "background" | "options" | "side";

const ICONS: Readonly<Record<ToolbarIcon, ReactElement>> = {
  // a list: what runs in the background, as a column of rows
  tasks: (
    <svg viewBox="0 0 24 24" width={18} height={18} aria-hidden fill="none">
      <path d="M9 7h11M9 12h11M9 17h11" stroke="currentColor" strokeWidth={1.7} strokeLinecap="round" />
      <circle cx="4.75" cy="7" r="1.1" fill="currentColor" />
      <circle cx="4.75" cy="12" r="1.1" fill="currentColor" />
      <circle cx="4.75" cy="17" r="1.1" fill="currentColor" />
    </svg>
  ),
  // a globe: the built-in browser (the desktop app's)
  browser: (
    <svg
      viewBox="0 0 24 24"
      width={18}
      height={18}
      aria-hidden
      fill="none"
      stroke="currentColor"
      strokeWidth={1.7}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM3 12h18M12 3c2.5 2.5 3.8 5.5 3.8 9s-1.3 6.5-3.8 9c-2.5-2.5-3.8-5.5-3.8-9S9.5 5.5 12 3z" />
    </svg>
  ),
  // a prompt: the terminal (the desktop app's own shell)
  terminal: (
    <svg
      viewBox="0 0 24 24"
      width={18}
      height={18}
      aria-hidden
      fill="none"
      stroke="currentColor"
      strokeWidth={1.7}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="m5 7 5 5-5 5M12.5 17H19" />
    </svg>
  ),
  // plus over minus: the changes in the session's folder
  changes: (
    <svg viewBox="0 0 24 24" width={18} height={18} aria-hidden fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinecap="round">
      <path d="M12 4.5v8M8 8.5h8M8 18.5h8" />
    </svg>
  ),
  // a folder: the session's files
  files: (
    <svg viewBox="0 0 24 24" width={18} height={18} aria-hidden fill="none">
      <path
        d="M3.5 7.5a2 2 0 0 1 2-2h4l2 2h7a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z"
        stroke="currentColor"
        strokeWidth={1.7}
        strokeLinejoin="round"
      />
    </svg>
  ),
  // two diamonds, one behind the other: work going on in the background
  background: (
    <svg viewBox="0 0 24 24" width={18} height={18} aria-hidden fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinejoin="round">
      <path d="M8.5 5.5 15 12l-6.5 6.5L2 12z" />
      <path d="M13 5.5 19.5 12 13 18.5" />
    </svg>
  ),
  // a window with a column at its right: the side panel (Code's tabs: the browser, the terminal, files, changes)
  side: (
    <svg
      viewBox="0 0 24 24"
      width={18}
      height={18}
      aria-hidden
      fill="none"
      stroke="currentColor"
      strokeWidth={1.7}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <rect x="3.5" y="5" width="17" height="14" rx="2.5" />
      <path d="M15 8.5v7" />
    </svg>
  ),
  // three sliders: the session's own options
  options: (
    <svg viewBox="0 0 24 24" width={18} height={18} aria-hidden fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round">
      <path d="M4 7h9M17 7h3M4 17h3M11 17h9M15 5v4M9 15v4" />
    </svg>
  ),
  more: (
    <svg viewBox="0 0 24 24" width={18} height={18} aria-hidden fill="currentColor">
      <circle cx="5.5" cy="12" r="1.6" />
      <circle cx="12" cy="12" r="1.6" />
      <circle cx="18.5" cy="12" r="1.6" />
    </svg>
  ),
};

/** One of the toolbar's glyph buttons: what it does in words (its label and tooltip), lit while what it opens is open, a dot when something waits in it. */
export function ToolbarButton({
  label,
  onPress,
  expanded,
  dot = false,
  menu = false,
  testID,
  icon,
  keys,
}: {
  label: string;
  onPress: (frame: ReturnType<typeof frameOf>) => void;
  expanded?: boolean;
  dot?: boolean;
  menu?: boolean;
  testID?: string;
  icon: ToolbarIcon;
  /** The keys that do the same, said after the label in its tooltip ("Changes ⇧⌘D"). */
  keys?: string;
}) {
  const style = useVars();
  useEffect(() => injectCSS("page-steps", CSS), []);
  return (
    <button
      type="button"
      className="ps-btn"
      style={style}
      aria-label={label}
      data-tip={label}
      data-tip-keys={keys}
      data-tip-side="bottom"
      aria-expanded={expanded}
      aria-haspopup={menu ? "menu" : undefined}
      onClick={(e) => onPress(frameOf(e.currentTarget))}
      data-testid={testID}
    >
      {ICONS[icon]}
      {dot ? <span className="ps-dot" /> : null}
    </button>
  );
}

export interface ToolbarMenuItem {
  readonly key: string;
  readonly label: string;
  readonly icon: ToolbarIcon;
  /** The keys that pick it, shown at the row's end (⌘; …); words only, the keys are the caller's. */
  readonly shortcut?: string;
  readonly onPress: () => void;
}

/** Floats over the page: on the Sylo sky it takes its own opaque ground (FloatScope), so the page never shows through it. */
export function ToolbarMenu(props: Parameters<typeof ToolbarMenuLayer>[0]) {
  return (
    <FloatScope>
      <ToolbarMenuLayer {...props} />
    </FloatScope>
  );
}

/**
 * A toolbar button's small menu, hung under it and aligned to its end: tight rows of a glyph, the words and a shortcut, on the app's card with a hairline and a soft
 * shadow. Escape, a press elsewhere or a pick puts it away; the arrows move between its rows.
 */
function ToolbarMenuLayer({
  anchor,
  label,
  items,
  onClose,
}: {
  anchor: ReturnType<typeof frameOf>;
  label: string;
  items: readonly ToolbarMenuItem[];
  onClose: () => void;
}) {
  const { colors } = useTheme();
  const vars = useVars();
  const card = useRef<HTMLDivElement>(null);
  useEffect(() => injectCSS("page-steps", CSS), []);
  useEffect(() => {
    card.current?.querySelector<HTMLButtonElement>(".tm-item")?.focus({ preventScroll: true });
    const down = (e: PointerEvent) => {
      if (!card.current?.contains(e.target as Node)) onClose();
    };
    // the press that opened it is still on its way: listen from the next turn, not this one
    const timer = setTimeout(() => document.addEventListener("pointerdown", down), 0);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("pointerdown", down);
    };
  }, [onClose]);
  // the keys are the menu's own (its rows hold the focus): Escape puts it away, the arrows move between its rows
  const keys = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Escape") {
      e.preventDefault();
      onClose();
      return;
    }
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    const rows = [...(card.current?.querySelectorAll<HTMLButtonElement>(".tm-item") ?? [])];
    const at = rows.indexOf(document.activeElement as HTMLButtonElement);
    const next = rows[(at + (e.key === "ArrowDown" ? 1 : rows.length - 1)) % rows.length];
    e.preventDefault();
    next?.focus();
  };
  const style = {
    ...vars,
    "--tm-bg": colors.bg.surface,
    "--tm-line": colors.border.subtle,
    top: anchor.y + anchor.height + 6,
    right: Math.max(8, window.innerWidth - (anchor.x + anchor.width)),
  } as CSSProperties;
  return createPortal(
    <div ref={card} className="tm" role="menu" aria-label={label} style={style} onKeyDown={keys} data-testid="toolbar-menu">
      {items.map((item) => (
        <button
          key={item.key}
          type="button"
          role="menuitem"
          className="tm-item"
          onClick={() => {
            onClose();
            item.onPress();
          }}
        >
          <span className="tm-ic">{ICONS[item.icon]}</span>
          <span className="tm-label">{item.label}</span>
          {item.shortcut ? <span className="tm-key">{item.shortcut}</span> : null}
        </button>
      ))}
    </div>,
    document.body,
  );
}

const glyph = (d: string) => (
  <svg viewBox="0 0 24 24" width={18} height={18} aria-hidden fill="none">
    <path d={d} stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

export function PageSteps({ dot }: { dot: boolean }) {
  // the desktop app's alone: a browser has its own Back and Forward, and the website's sidebar is the rail's ☰, as Chat's is
  if (!DESKTOP) return null;
  return <Steps dot={dot} />;
}

function Steps({ dot }: { dot: boolean }) {
  useLanguageUpdates();
  const steps = useHistorySteps();
  const sidebarOpen = useSidebarOpen();
  // on Tasks, Feed, Ideas, Mepedia and Drive the ▯ is the chat beside the page, as the website's on the page is (./chat-beside.ts); Chat's and Code's open the sidebar
  const beside = besidePage(useShell((s) => s.tab));
  const chatShown = useBesideShown();
  const open = beside ? chatShown : sidebarOpen;
  const shortcuts = useLook((s) => s.keyboardShortcuts);
  useEffect(() => injectCSS("page-steps", CSS), []);
  const rtl = typeof document !== "undefined" && document.documentElement.dir === "rtl";
  const style = useVars();
  // in a right-to-left page Back points right: the glyphs follow the reading direction, the steps do not
  const left = "M14.5 6 8.5 12l6 6";
  const right = "M9.5 6l6 6-6 6";
  const sidebar = beside ? (chatShown ? t`Hide the chat` : t`Show the chat beside this page`) : open ? t`Hide sidebar` : t`Show sidebar`;
  return (
    <div className="ps-row" style={style} data-testid="page-steps" data-tip-group>
      <button type="button" className="ps-btn" aria-label={t`Back`} data-tip={t`Back`} data-tip-side="bottom" disabled={!steps.back} onClick={stepBack}>
        {glyph(rtl ? right : left)}
      </button>
      <button
        type="button"
        className="ps-btn"
        aria-label={t`Forward`}
        data-tip={t`Forward`}
        data-tip-side="bottom"
        disabled={!steps.forward}
        onClick={stepForward}
      >
        {glyph(rtl ? left : right)}
      </button>
      <button
        type="button"
        className="ps-btn"
        aria-label={dot ? t`${sidebar}, a session needs you` : sidebar}
        aria-expanded={open}
        aria-keyshortcuts={shortcuts ? ariaKeys(SHORTCUTS.sidebar.key) : undefined}
        data-tip={sidebar}
        data-tip-keys={shortcuts ? chord(SHORTCUTS.sidebar.key) : undefined}
        data-tip-side="bottom"
        onClick={beside ? toggleChatBeside : toggleSidebar}
        data-testid="page-steps-sidebar"
      >
        <SidebarGlyph size={18} rtl={rtl} />
        {dot ? <span className="ps-dot" /> : null}
      </button>
    </div>
  );
}
