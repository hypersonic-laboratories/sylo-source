/**
 * The parts of Code's sidebar a pointer uses (./CodeSidebarColumn.tsx lays them out; ./CodeSidebarParts.tsx is a phone's): a group's head that folds it, with its tools
 * shown while the pointer is over it, the tools' menus (a row may open a menu of its own beside it), and a session dragged from one group into another.
 *
 *   Recents ›                                   ⚙ ✎     the head: its name folds the group; its tools show on hover (always to a keyboard, and while a menu is open)
 *   ┌ Organize sidebar  › ┐┌ By project   ✓ ┐
 *   │ Sort by           › ││ In one list    │
 *   │ ─────────────────── │└────────────────┘
 *   │ + New section       │
 *   └─────────────────────┘
 */
import { type CSSProperties, type DragEvent, type ReactElement, type ReactNode, type RefObject, useEffect, useRef, useState } from "react";
import { FloatScope, face, typeScale, useTheme } from "@/design";
import { injectCSS } from "@/fx/injectCSS.web";
import { codeSidebar } from "./code-sidebar";

// the app takes no @types/react-dom: the one call this makes, typed where it is used (as nav/TitleRow.web.tsx reads it)
const { createPortal } = require("react-dom") as { createPortal: (children: ReactNode, container: Element) => ReactNode };

/** What a dragged session carries. */
const DRAG_TYPE = "application/x-sylo-session";

const CSS = `
.cs-head { position: relative; display: flex; align-items: center; gap: 4px; min-height: 34px; margin-top: 10px; padding: 0 4px 0 12px; font-family: var(--cs-font); }
.cs-fold { display: flex; align-items: center; gap: 4px; min-width: 0; padding: 4px 0; border: 0; background: transparent; color: var(--cs-fg); cursor: pointer; outline: none;
  font: 500 ${typeScale.subheadline.fontSize}px/${typeScale.subheadline.lineHeight}px var(--cs-font); text-align: start; }
.cs-fold span { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.cs-fold svg { flex: none; transition: transform 160ms cubic-bezier(.2,.8,.2,1); }
.cs-fold[aria-expanded="true"] svg { transform: rotate(90deg); }
:root[data-reduce-motion] .cs-fold svg { transition: none; }
.cs-fold:focus-visible, .cs-tool:focus-visible, .cs-item:focus-visible { box-shadow: 0 0 0 2px var(--cs-focus); border-radius: 6px; }
.cs-tools { margin-inline-start: auto; display: flex; gap: 2px; opacity: 0; transition: opacity 120ms ease; }
.cs-head:hover .cs-tools, .cs-head:focus-within .cs-tools, .cs-tools[data-open="true"] { opacity: 1; }
@media (hover: none) { .cs-tools { opacity: 1; } }
.cs-tool { width: 28px; height: 28px; padding: 0; border: 0; border-radius: 7px; background: transparent; color: var(--cs-fg); display: flex; align-items: center;
  justify-content: center; cursor: pointer; outline: none; }
.cs-tool[aria-expanded="true"] { background: var(--cs-on); }
@media (hover: hover) and (pointer: fine) { .cs-tool:hover, .cs-item:not(:disabled):hover, .cs-item[data-open="true"] { background: var(--cs-on); } }
.cs-empty { padding: 4px 12px 8px; color: var(--cs-off); font: 400 ${typeScale.subheadline.fontSize}px/${typeScale.subheadline.lineHeight}px var(--cs-font); }
.cs-menu { position: fixed; z-index: 1000; min-width: 220px; padding: 6px; box-sizing: border-box; border-radius: 14px; background: var(--cs-card); border: 1px solid var(--cs-line);
  box-shadow: 0 14px 36px rgba(0,0,0,.32), 0 1px 3px rgba(0,0,0,.18); font-family: var(--cs-font); animation: cs-in 120ms cubic-bezier(.2,.8,.2,1) both; }
@keyframes cs-in { from { opacity: 0; transform: translateY(-3px); } to { opacity: 1; transform: none; } }
:root[data-reduce-motion] .cs-menu { animation: none; }
.cs-menu.cs-static { position: relative; z-index: auto; min-width: 210px; }
.cs-item[data-danger="true"] > svg, .cs-item[data-danger="true"] > div { color: var(--cs-danger); }
.cs-item { display: flex; align-items: center; gap: 10px; width: 100%; height: 36px; padding: 0 10px; border: 0; border-radius: 8px; background: transparent; color: var(--cs-ink);
  font: 400 ${typeScale.subheadline.fontSize}px/${typeScale.subheadline.lineHeight}px var(--cs-font); text-align: start; cursor: pointer; outline: none; }
.cs-item:disabled { color: var(--cs-off); cursor: default; }
.cs-item > svg { flex: none; color: var(--cs-fg); }
.cs-item:disabled > svg { color: var(--cs-off); }
.cs-item span { flex: 1; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.cs-item[data-danger="true"] { color: var(--cs-danger); }
.cs-note { font-style: normal; color: var(--cs-off); margin-inline-start: 8px; }
.cs-key { flex: none; font: 400 ${typeScale.footnote.fontSize}px/1 var(--cs-font); color: var(--cs-off); }
.cs-sep { height: 1px; margin: 6px 8px; background: var(--cs-line); }
.cs-drop { border-radius: 10px; transition: background-color 100ms ease, box-shadow 100ms ease; }
.cs-drop[data-over="true"] { background: var(--cs-hover); box-shadow: inset 0 0 0 1px var(--cs-focus); }
.cs-row[data-over="true"] { box-shadow: 0 -2px 0 0 var(--cs-accent); border-radius: 2px; }
.cs-row[data-dragging="true"] { opacity: .45; }
`;

function useVars(): CSSProperties {
  const { colors } = useTheme();
  useEffect(() => injectCSS("code-sidebar", CSS), []);
  return {
    "--cs-ink": colors.text.primary,
    "--cs-fg": colors.text.secondary,
    "--cs-off": colors.text.tertiary,
    "--cs-on": colors.bg.muted,
    "--cs-hover": colors.bg.muted,
    "--cs-card": colors.bg.surfaceRaised,
    "--cs-line": colors.separator,
    "--cs-focus": colors.accent.border,
    "--cs-accent": colors.accent.solid,
    "--cs-danger": colors.status.dangerText,
    "--cs-font": face("400").fontFamily,
  } as CSSProperties;
}

const stroke = (inner: ReactElement, size = 18) => (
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
    {inner}
  </svg>
);

export const CS_ICON = {
  chevron: stroke(<path d="m10 7 5 5-5 5" />, 15),
  more: stroke(
    <>
      <circle cx="6" cy="12" r="1" fill="currentColor" />
      <circle cx="12" cy="12" r="1" fill="currentColor" />
      <circle cx="18" cy="12" r="1" fill="currentColor" />
    </>,
  ),
  plus: stroke(<path d="M12 5.5v13M5.5 12h13" />),
  compose: stroke(<path d="M12 4.5H6.5a2 2 0 0 0-2 2v11a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2V12M17.8 4.7a1.7 1.7 0 0 1 2.5 2.5l-7.6 7.6-3.3.8.8-3.3 7.6-7.6Z" />),
  sliders: stroke(<path d="M4 8h9m4 0h3M4 16h3m4 0h9M15 6v4M9 14v4" />),
  sidebar: stroke(
    <>
      <rect x="3.75" y="5" width="16.5" height="14" rx="3" />
      <path d="M9.5 5v14" />
    </>,
  ),
  order: stroke(<path d="M8 4v16m0 0-3.5-3.5M8 20l3.5-3.5M16 20V4m0 0-3.5 3.5M16 4l3.5 3.5" />),
  folder: stroke(<path d="M3.5 7.5a2 2 0 0 1 2-2h3.8l2 2h7.2a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2v-9Z" />),
  list: stroke(<path d="M9 7h11M9 12h11M9 17h11M4.5 7h.01M4.5 12h.01M4.5 17h.01" />),
  calendar: stroke(
    <>
      <rect x="4" y="5.5" width="16" height="14" rx="2.5" />
      <path d="M4 10h16M8.5 3.5v3M15.5 3.5v3" />
    </>,
  ),
  grip: stroke(
    <>
      <circle cx="9" cy="6" r="1" fill="currentColor" />
      <circle cx="15" cy="6" r="1" fill="currentColor" />
      <circle cx="9" cy="12" r="1" fill="currentColor" />
      <circle cx="15" cy="12" r="1" fill="currentColor" />
      <circle cx="9" cy="18" r="1" fill="currentColor" />
      <circle cx="15" cy="18" r="1" fill="currentColor" />
    </>,
  ),
  gear: stroke(
    <>
      <circle cx="12" cy="12" r="3" />
      <path d="M12 3.5v2M12 18.5v2M3.5 12h2M18.5 12h2M6 6l1.4 1.4M16.6 16.6 18 18M6 18l1.4-1.4M16.6 7.4 18 6" />
    </>,
  ),
  check: stroke(<path d="m5 12.5 4.5 4.5L19 7.5" />),
  archive: stroke(<path d="M4 7.5h16v-2H4v2Zm1 0v10a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-10M10 12h4" />),
  close: stroke(<path d="M6.5 6.5l11 11M17.5 6.5l-11 11" />),
};

export interface MenuItem {
  readonly key: string;
  readonly label: string;
  readonly icon?: ReactElement;
  readonly checked?: boolean;
  readonly disabled?: boolean;
  /** A line above it, setting it apart. */
  readonly apart?: boolean;
  /** A menu of its own, beside this one. */
  readonly items?: readonly MenuItem[];
  readonly run?: () => void;
  /** The letter that picks it while the menu is open (shown at its end). */
  readonly letter?: string;
  /** The keys that do the same anywhere (⌘U), shown at its end; words only, the keys are the caller's. */
  readonly keys?: string;
  /** Said in the danger colour (Delete). */
  readonly danger?: boolean;
  /** Said on hover: why it is off, where it is disabled. */
  readonly hint?: string;
  /** Said quietly after its name: what goes on in it now ("running"). */
  readonly note?: string;
}

/** A group's head: its name (with ›, turning down while open) folds it, and its tools stand at its end. */
export function GroupHead({
  label,
  open,
  onToggle,
  tools,
  testID,
}: {
  label: string;
  open: boolean;
  onToggle: () => void;
  tools?: ReactNode;
  testID?: string;
}) {
  const style = useVars();
  return (
    <div className="cs-head" style={style} data-testid={testID}>
      <button type="button" className="cs-fold" aria-expanded={open} onClick={onToggle}>
        <span>{label}</span>
        {CS_ICON.chevron}
      </button>
      {tools}
    </div>
  );
}

/** The tools at a head's end, held on show while one of their menus is open. */
export function Tools({ children, open }: { children: ReactNode; open: boolean }) {
  return (
    <div className="cs-tools" data-open={open}>
      {children}
    </div>
  );
}

/** A tool that runs at once (the head's compose: a new session). */
export function Tool({ icon, label, onPress }: { icon: ReactElement; label: string; onPress: () => void }) {
  return (
    <button type="button" className="cs-tool" aria-label={label} title={label} onClick={onPress}>
      {icon}
    </button>
  );
}

/** A tool that opens a menu under it; `onOpen` says when its menu opens and shuts (the head keeps its tools on show meanwhile). */
export function MenuTool({ icon, label, items, onOpen }: { icon: ReactElement; label: string; items: readonly MenuItem[]; onOpen?: (open: boolean) => void }) {
  const button = useRef<HTMLButtonElement>(null);
  const [at, setAt] = useState<{ top: number; left: number } | null>(null);
  const shut = () => {
    setAt(null);
    onOpen?.(false);
  };
  return (
    <>
      <button
        ref={button}
        type="button"
        className="cs-tool"
        aria-label={label}
        title={label}
        aria-haspopup="menu"
        aria-expanded={at !== null}
        onClick={() => {
          if (at) return shut();
          const r = button.current?.getBoundingClientRect();
          if (!r) return;
          setAt({ top: Math.round(r.bottom + 4), left: Math.round(r.left) });
          onOpen?.(true);
        }}
      >
        {icon}
      </button>
      {at ? <FloatingMenu items={items} at={at} label={label} onClose={shut} anchor={button} /> : null}
    </>
  );
}

/** Floats over the page: on the Sylo sky it takes its own opaque ground (FloatScope), so the page never shows through it. */
export function FloatingMenu(props: Parameters<typeof FloatingMenuLayer>[0]) {
  return (
    <FloatScope>
      <FloatingMenuLayer {...props} />
    </FloatScope>
  );
}

/**
 * A menu at `at` (window place); a row with `items` opens its own menu beside it on hover or press. Closes with a press elsewhere, Escape or a pick. `above`: it
 * stands over `at` (its bottom there), as a menu of a composer at the foot of the window does.
 */
function FloatingMenuLayer({
  items,
  at,
  label,
  onClose,
  anchor,
  flipTo,
  above = false,
}: {
  items: readonly MenuItem[];
  at: { top: number; left: number };
  label: string;
  onClose: () => void;
  anchor: RefObject<HTMLElement | null>;
  /** A row's own menu: the left edge of the menu it comes from, where it opens instead when the window has no room for it on the right. */
  flipTo?: number;
  above?: boolean;
}) {
  const style = useVars();
  const box = useRef<HTMLDivElement>(null);
  const [sub, setSub] = useState<{ key: string; top: number; left: number; flipTo: number } | null>(null);
  // kept inside the window: a menu that would run off its right or bottom edge moves back in once measured
  const [shift, setShift] = useState({ x: 0, y: 0 });
  useEffect(() => {
    const r = box.current?.getBoundingClientRect();
    if (!r) return;
    const over = r.right > window.innerWidth - 8;
    // a row's menu with no room on the right opens on the left of the menu it comes from, never over it
    const x = over && flipTo !== undefined ? Math.max(8, flipTo - 6 - r.width) - r.left : Math.min(0, window.innerWidth - 8 - r.right);
    setShift({ x, y: above ? Math.max(8 - r.top, -r.height) : Math.min(0, window.innerHeight - 8 - r.bottom) });
  }, [flipTo, above]);
  useEffect(() => {
    const outside = (e: PointerEvent) => {
      const target = e.target as Node;
      if (anchor.current?.contains(target)) return;
      if ((target as Element).closest?.(".cs-menu")) return;
      onClose();
    };
    const keys = (e: KeyboardEvent) => {
      // a row's letter picks it (never with a modifier: ⌘R stays the window's)
      if (e.key.length === 1 && !e.metaKey && !e.ctrlKey && !e.altKey) {
        const item = items.find((i) => i.letter !== undefined && i.letter.toLowerCase() === e.key.toLowerCase() && !i.disabled);
        if (item?.run) {
          e.preventDefault();
          e.stopPropagation();
          item.run();
          onClose();
        }
        return;
      }
      if (e.key !== "Escape") return;
      e.stopPropagation();
      onClose();
      anchor.current?.focus();
    };
    window.addEventListener("pointerdown", outside, true);
    window.addEventListener("keydown", keys, true);
    return () => {
      window.removeEventListener("pointerdown", outside, true);
      window.removeEventListener("keydown", keys, true);
    };
  }, [onClose, anchor, items]);
  const open = (item: MenuItem, el: HTMLElement) => {
    const r = el.getBoundingClientRect();
    const menuLeft = box.current?.getBoundingClientRect().left ?? r.left;
    setSub({ key: item.key, top: Math.round(r.top - 6), left: Math.round(r.right + 10), flipTo: Math.round(menuLeft) });
  };
  const subItems = sub ? items.find((i) => i.key === sub.key)?.items : undefined;
  return createPortal(
    <>
      <div ref={box} className="cs-menu" role="menu" aria-label={label} style={{ ...style, top: at.top + shift.y, left: at.left + shift.x }}>
        {items.map((item) => (
          <div key={item.key}>
            {item.apart ? <div className="cs-sep" /> : null}
            <button
              type="button"
              role="menuitem"
              className="cs-item"
              data-danger={item.danger === true}
              aria-keyshortcuts={item.letter}
              disabled={item.disabled}
              title={item.hint}
              aria-haspopup={item.items ? "menu" : undefined}
              aria-expanded={item.items ? sub?.key === item.key : undefined}
              data-open={sub?.key === item.key}
              onPointerEnter={(e) => (item.items ? open(item, e.currentTarget) : setSub(null))}
              onClick={(e) => {
                if (item.items) return open(item, e.currentTarget);
                item.run?.();
                onClose();
              }}
            >
              {item.icon ?? null}
              <span>
                {item.label}
                {item.note ? <i className="cs-note">{item.note}</i> : null}
              </span>
              {item.items ? (
                CS_ICON.chevron
              ) : item.checked ? (
                CS_ICON.check
              ) : item.keys || item.letter ? (
                <kbd className="cs-key">{item.keys ?? item.letter}</kbd>
              ) : null}
            </button>
          </div>
        ))}
      </div>
      {sub && subItems ? (
        <FloatingMenu
          key={sub.key}
          items={subItems}
          at={{ top: sub.top, left: sub.left }}
          label={label}
          onClose={onClose}
          anchor={anchor}
          flipTo={sub.flipTo}
        />
      ) : null}
    </>,
    document.body,
  );
}

/** Floats over the page: on the Sylo sky it takes its own opaque ground (FloatScope), so the page never shows through it. */
export function CompactMenu(props: Parameters<typeof CompactMenuLayer>[0]) {
  return (
    <FloatScope>
      <CompactMenuLayer {...props} />
    </FloatScope>
  );
}

/**
 * The same compact menu standing where its caller places it (not hung from a tool of its own): the session's options under the toolbar's name use it, so every
 * menu of a wide window reads alike. A row's letter picks it while the menu has the keyboard.
 */
function CompactMenuLayer({ items, label, onPick }: { items: readonly MenuItem[]; label: string; onPick: (item: MenuItem) => void }) {
  const style = useVars();
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    box.current?.querySelector<HTMLButtonElement>(".cs-item:not(:disabled)")?.focus({ preventScroll: true });
  }, []);
  return (
    <div
      ref={box}
      className="cs-menu cs-static"
      role="menu"
      aria-label={label}
      style={style}
      onKeyDown={(e) => {
        if (e.key.length !== 1 || e.metaKey || e.ctrlKey || e.altKey) return;
        const item = items.find((i) => i.letter !== undefined && i.letter.toLowerCase() === e.key.toLowerCase() && !i.disabled);
        if (!item) return;
        e.preventDefault();
        onPick(item);
      }}
    >
      {items.map((item) => (
        <div key={item.key}>
          {item.apart ? <div className="cs-sep" /> : null}
          <button
            type="button"
            role="menuitem"
            className="cs-item"
            data-danger={item.danger === true}
            aria-keyshortcuts={item.letter}
            disabled={item.disabled}
            title={item.hint}
            onClick={() => onPick(item)}
          >
            {item.icon ?? null}
            <span>{item.label}</span>
            {item.letter ? <kbd className="cs-key">{item.letter}</kbd> : null}
          </button>
        </div>
      ))}
    </div>
  );
}

/** A group's empty line ("Drop chats here"). */
export function Empty({ words }: { words: string }) {
  const style = useVars();
  return (
    <div className="cs-empty" style={style}>
      {words}
    </div>
  );
}

const keyOf = (e: DragEvent): string | null => (e.dataTransfer.types.includes(DRAG_TYPE) ? e.dataTransfer.getData(DRAG_TYPE) || null : null);

/** A group a session can be dropped on: lit while one is held over it. */
export function DropZone({ to, children }: { to: "pinned" | "recents" | { section: string }; children: ReactNode }) {
  const style = useVars();
  const [over, setOver] = useState(false);
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: a target for a dragged session only; a keyboard pins a session from its menu
    <div
      className="cs-drop"
      style={style}
      data-over={over}
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes(DRAG_TYPE)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "move";
        setOver(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false);
      }}
      onDrop={(e) => {
        setOver(false);
        const key = keyOf(e);
        if (key === null) return;
        e.preventDefault();
        codeSidebar.drop(key, to);
      }}
    >
      {children}
    </div>
  );
}

/** A session's row, dragged to another group, or onto another row of a group to stand before it (Recents: the person's own order). */
export function DragRow({ sessionKey, to, children }: { sessionKey: string; to: "pinned" | "recents" | { section: string }; children: ReactNode }) {
  const style = useVars();
  const [over, setOver] = useState(false);
  const [dragging, setDragging] = useState(false);
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: a dragged row and a drop target; the row's own button inside opens it, and its menu pins it
    <div
      className="cs-row"
      style={style}
      draggable
      data-over={over}
      data-dragging={dragging}
      onDragStart={(e) => {
        e.dataTransfer.setData(DRAG_TYPE, sessionKey);
        e.dataTransfer.effectAllowed = "move";
        setDragging(true);
      }}
      onDragEnd={() => setDragging(false)}
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes(DRAG_TYPE)) return;
        e.preventDefault();
        e.stopPropagation();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        setOver(false);
        const key = keyOf(e);
        if (key === null) return;
        e.preventDefault();
        e.stopPropagation();
        if (key !== sessionKey) codeSidebar.drop(key, to, sessionKey);
      }}
    >
      {children}
    </div>
  );
}
