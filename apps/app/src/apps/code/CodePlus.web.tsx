/**
 * The Code composer's "+" on a wide window (the chat's own "+" stands there elsewhere): a small menu over it, and the slash commands' menu over the composer.
 *
 *   ┌ 📎 Add files or photos   ⌘U ┐      pictures and files staged as the chat's "+" stages them (where the session takes them)
 *   │ 📁 Add folder             › │      a folder of the session's, put in the words as "@path/" (Claude Code reads it)
 *   │ ⁄  Slash commands           │      a "/" in the field, which opens the commands' menu
 *   └─────────────────────────────┘
 *   (+)  /co_
 *
 *   ┌ compact          ┐ ┌ Summarize the conversation… ┐    typing "/" opens it, the words filter it; ↑ ↓ move, Return or Tab picks, Esc puts it away
 *   │ context          │
 *   └──────────────────┘
 */
import { t } from "@lingui/core/macro";
import { type CSSProperties, type ReactElement, useEffect, useMemo, useRef, useState } from "react";
import { reportError } from "@/core/errors/reporting";
import { face, typeScale, useTheme } from "@/design";
import { say } from "@/features/chat/attachments/notes";
import { pickFiles } from "@/features/chat/attachments/pick";
import { settle } from "@/features/chat/attachments/settle";
import { type AttachRoute, useCanAttach, useStaged } from "@/features/chat/attachments/state";
import { take } from "@/features/chat/attachments/take";
import { useDraftFact } from "@/features/chat/draft";
import { useThreadDraft } from "@/features/chat/thread-scope";
import { injectCSS } from "@/fx/injectCSS.web";
import { useLanguageUpdates } from "@/i18n/updates";
import { chord } from "@/nav/shortcuts";
import { FloatingMenu, type MenuItem } from "./CodeSidebarParts";
import { matchCommands, type SlashCommand, slashQuery } from "./slash-commands";

// the app takes no @types/react-dom: the one call this makes, typed where it is used (as nav/TitleRow.web.tsx reads it)
const { createPortal } = require("react-dom") as { createPortal: (children: unknown, container: Element) => ReactElement };

const CSS = `
.cp-plus { width: 34px; height: 34px; margin: 5px; padding: 0; border: 0; border-radius: 17px; background: var(--cp-disc); color: var(--cp-fg); display: flex;
  align-items: center; justify-content: center; cursor: pointer; outline: none; }
.cp-plus[aria-expanded="true"] { color: var(--cp-ink); }
.cp-plus:focus-visible { box-shadow: 0 0 0 2px var(--cp-focus); }
.cp-slash { position: fixed; z-index: 1000; width: 300px; max-height: 360px; overflow-y: auto; padding: 6px; box-sizing: border-box; border-radius: 14px; background: var(--cp-card);
  border: 1px solid var(--cp-line); box-shadow: 0 14px 36px rgba(0,0,0,.32), 0 1px 3px rgba(0,0,0,.18); font-family: var(--cp-font); }
.cp-cmd { display: flex; align-items: center; width: 100%; height: 34px; padding: 0 12px; border: 0; border-radius: 8px; background: transparent; color: var(--cp-ink);
  font: 400 ${typeScale.subheadline.fontSize}px/${typeScale.subheadline.lineHeight}px var(--cp-font); text-align: start; cursor: pointer; outline: none; }
.cp-cmd[data-on="true"] { background: var(--cp-on); }
.cp-tip { position: fixed; z-index: 1001; max-width: 260px; padding: 7px 11px; border-radius: 8px; background: var(--cp-tip); color: var(--cp-tip-ink); pointer-events: none;
  font: 400 ${typeScale.footnote.fontSize}px/${typeScale.footnote.lineHeight}px var(--cp-font); }
`;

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
const ICON = {
  plus: stroke(<path d="M12 5v14M5 12h14" />),
  clip: stroke(<path d="m20 11.5-8.2 8.2a5 5 0 0 1-7.1-7.1l8.6-8.6a3.4 3.4 0 0 1 4.8 4.8l-8.6 8.6a1.7 1.7 0 0 1-2.4-2.4l7.9-7.9" />),
  folder: stroke(<path d="M3.5 7.5a2 2 0 0 1 2-2h4l2 2h7a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z" />),
  slash: stroke(
    <>
      <rect x="4" y="4" width="16" height="16" rx="3" />
      <path d="m14 8-4 8" />
    </>,
  ),
};

export interface CodePlusProps {
  /** Where staged chips go up (the composer's route); undefined: this session takes no pictures or files. */
  route: AttachRoute | undefined;
  /** The session's folders, one level down, for Add folder (names only); undefined: none to offer. */
  folders?: () => Promise<readonly string[]>;
  commands: readonly SlashCommand[];
  /** The composer's field: ⌘U and the commands' keys are read on it. */
  field: { current: unknown };
}

export function CodePlus({ route, folders, commands, field }: CodePlusProps) {
  useLanguageUpdates();
  const { colors } = useTheme();
  useEffect(() => injectCSS("code-plus", CSS), []);
  const draft = useThreadDraft();
  const linked = useCanAttach(route);
  const staged = useStaged();
  const canFiles = route !== undefined && linked;
  const button = useRef<HTMLButtonElement>(null);
  const [at, setAt] = useState<{ top: number; left: number } | null>(null);
  const [folderNames, setFolderNames] = useState<readonly string[] | "loading" | "failed">("loading");

  const pickNow = () => {
    if (!canFiles) return;
    void settle(pickFiles(staged.room), "files", { take, say, report: (error) => reportError(error, "attach.pick") });
  };
  const insert = (words: string) => draft.set((prev) => (prev === "" || /\s$/.test(prev) ? `${prev}${words}` : `${prev} ${words}`), { focus: true });

  const open = () => {
    const r = button.current?.getBoundingClientRect();
    if (!r) return;
    setAt({ top: Math.round(r.top - 8), left: Math.round(r.left) });
    if (folders) {
      setFolderNames("loading");
      folders().then(
        (names) => setFolderNames(names),
        () => setFolderNames("failed"),
      );
    }
  };

  const folderItems: MenuItem[] =
    folderNames === "loading"
      ? [{ key: "loading", label: t`Loading…`, disabled: true }]
      : folderNames === "failed"
        ? [{ key: "failed", label: t`The folders couldn’t be read`, disabled: true }]
        : folderNames.length === 0
          ? [{ key: "none", label: t`No folders here`, disabled: true }]
          : folderNames.slice(0, 40).map((name) => ({ key: `f:${name}`, label: name, icon: ICON.folder, run: () => insert(`@${name}/ `) }));
  const items: MenuItem[] = [
    { key: "files", label: t`Add files or photos`, icon: ICON.clip, keys: chord("U"), disabled: !canFiles, run: pickNow },
    ...(folders ? [{ key: "folder", label: t`Add folder`, icon: ICON.folder, items: folderItems }] : []),
    ...(commands.length > 0 ? [{ key: "slash", label: t`Slash commands`, icon: ICON.slash, run: () => draft.set("/", { focus: true }) }] : []),
  ];

  // the commands' menu: open while the words are a command being typed, until Esc puts it away for those words
  const query = useDraftFact((text) => slashQuery(text) ?? "\u0000", draft);
  const typing = query !== "\u0000";
  const matches = useMemo(() => (typing ? matchCommands(commands, query) : []), [typing, commands, query]);
  const [active, setActive] = useState(0);
  const [dismissed, setDismissed] = useState<string | null>(null);
  const slashOpen = typing && matches.length > 0 && dismissed !== query;
  useEffect(() => setActive(0), [query]);
  useEffect(() => {
    if (!typing) setDismissed(null);
  }, [typing]);
  const pick = (c: SlashCommand) => draft.set(`/${c.name} `, { focus: true });

  // ⌘U, and the commands' keys while their menu is open, read on the field itself (before the composer's own Return sends)
  const now = useRef({ slashOpen, matches, active, pickNow, pick, query });
  now.current = { slashOpen, matches, active, pickNow, pick, query };
  useEffect(() => {
    const el = field.current as HTMLElement | null;
    if (el === null || typeof el.addEventListener !== "function") return;
    const keys = (e: KeyboardEvent) => {
      const s = now.current;
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.code === "KeyU") {
        e.preventDefault();
        s.pickNow();
        return;
      }
      if (!s.slashOpen) return;
      const move = e.code === "ArrowDown" ? 1 : e.code === "ArrowUp" ? -1 : 0;
      if (move !== 0) {
        e.preventDefault();
        e.stopPropagation();
        setActive((a) => (a + move + s.matches.length) % s.matches.length);
      } else if ((e.code === "Enter" || e.code === "NumpadEnter" || e.code === "Tab") && !e.shiftKey) {
        const c = s.matches[s.active];
        if (!c) return;
        e.preventDefault();
        e.stopPropagation();
        s.pick(c);
      } else if (e.code === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setDismissed(s.query);
      }
    };
    el.addEventListener("keydown", keys, true);
    return () => el.removeEventListener("keydown", keys, true);
  }, [field]);

  const style = {
    "--cp-ink": colors.text.primary,
    "--cp-fg": colors.text.secondary,
    "--cp-disc": colors.bg.muted,
    "--cp-on": colors.bg.muted,
    "--cp-card": colors.bg.surfaceRaised,
    "--cp-line": colors.separator,
    "--cp-focus": colors.accent.border,
    "--cp-tip": colors.text.primary,
    "--cp-tip-ink": colors.bg.canvas,
    "--cp-font": face("400").fontFamily,
  } as CSSProperties;
  const r = slashOpen ? button.current?.getBoundingClientRect() : undefined;
  const list = useRef<HTMLDivElement>(null);
  const [tipTop, setTipTop] = useState<number | null>(null);
  // the tooltip stands beside the row on show (the one the arrows or the pointer are on)
  useEffect(() => {
    if (!slashOpen) return setTipTop(null);
    const row = list.current?.querySelector<HTMLElement>(`[data-index="${active}"]`);
    row?.scrollIntoView({ block: "nearest" });
    const box = row?.getBoundingClientRect();
    setTipTop(box ? Math.round(box.top + box.height / 2) : null);
  }, [slashOpen, active, matches]);
  const listBox = list.current?.getBoundingClientRect();
  return (
    <>
      <button
        ref={button}
        type="button"
        className="cp-plus"
        style={style}
        aria-label={t`Add to this message`}
        title={t`Add to this message`}
        aria-haspopup="menu"
        aria-expanded={at !== null}
        onClick={() => (at ? setAt(null) : open())}
        data-testid="code-plus"
      >
        {ICON.plus}
      </button>
      {at ? <FloatingMenu items={items} at={at} label={t`Add to this message`} onClose={() => setAt(null)} anchor={button} above /> : null}
      {slashOpen && r
        ? createPortal(
            <>
              <div
                ref={list}
                className="cp-slash"
                role="listbox"
                aria-label={t`Slash commands`}
                style={{ ...style, left: Math.round(r.left), bottom: Math.round(window.innerHeight - r.top + 14) }}
                data-testid="code-slash-menu"
              >
                {matches.map((c, i) => (
                  <button
                    key={c.name}
                    type="button"
                    role="option"
                    aria-selected={i === active}
                    className="cp-cmd"
                    data-on={i === active}
                    data-index={i}
                    // the field keeps the focus: a press picks without taking it
                    onMouseDown={(e) => e.preventDefault()}
                    onPointerMove={() => i !== active && setActive(i)}
                    onClick={() => pick(c)}
                  >
                    {c.name}
                  </button>
                ))}
              </div>
              {tipTop !== null && listBox && matches[active] ? (
                <div className="cp-tip" role="tooltip" style={{ ...style, left: Math.round(listBox.right + 10), top: tipTop, transform: "translateY(-50%)" }}>
                  {matches[active]?.about}
                </div>
              ) : null}
            </>,
            document.body,
          )
        : null}
    </>
  );
}
