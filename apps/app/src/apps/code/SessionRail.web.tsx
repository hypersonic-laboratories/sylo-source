/**
 * The session rail (web, a wide window): the right column beside a coding session, shown and hidden from the toolbar's list button (./CodeHeader.tsx). Its
 * state and what it lists are ./rail-state.ts's.
 *
 *   Environment
 *   ▭  MacBook · Claude Code
 *   ▢  sylo-app · ~/Developer            the folder: a press opens it in the file view (hover: the whole path)
 *   ✦  Opus ⌄                            the model: a press opens the model list (only where the session offers one)
 *   ──────────
 *   Outputs
 *   </> RailFoot.web.tsx                 the files the session wrote or changed, newest first: a press opens the file
 *   ──────────
 *   Background tasks
 *   ▣  pnpm dev --port 4310    3m 23s    the running ones: a press opens the Background tasks panel on that task, beside this rail
 *   ◇  9 finished                        the rest: a press opens the panel
 *
 * A section with nothing in it is not drawn (a session that wrote nothing has no Outputs). Every word that names a file or a task is the computer's.
 */
import { plural, t } from "@lingui/core/macro";
import { type CSSProperties, memo, type ReactElement, useEffect, useRef, useState } from "react";
import { face, typeScale, useTheme } from "@/design";
import type { FileLinkOpener } from "@/fx/file-link";
import { injectCSS } from "@/fx/injectCSS.web";
import { useLanguageUpdates } from "@/i18n/updates";
import { folderName } from "./model";
import { type Output, RAIL_WIDTH } from "./rail-state";
import type { CodeTask } from "./source";
import { groupsOf, ranFor } from "./tasks";

const SHOWN_OUTPUTS = 6;

const CSS = `
.rr { width: ${RAIL_WIDTH}px; flex: none; box-sizing: border-box; height: 100%; overflow-y: auto; border-inline-start: 1px solid var(--rr-line);
  background: var(--rr-bg); padding: 0 16px 24px; font-family: var(--rr-font); }
/* no room beside the thread: a card over it, under the toolbar's button */
.rr[data-pop] { position: absolute; z-index: 20; inset-inline-end: 12px; height: auto; max-height: calc(100% - 24px); border: 1px solid var(--rr-line); border-radius: 14px;
  box-shadow: 0 16px 40px rgba(0,0,0,.34), 0 1px 3px rgba(0,0,0,.2); padding: 2px 16px 8px; animation: rr-in 140ms cubic-bezier(.2,.8,.2,1) both; }
@keyframes rr-in { from { opacity: 0; transform: translateY(-4px); } to { opacity: 1; transform: none; } }
:root[data-reduce-motion] .rr[data-pop] { animation: none; }
.rr-sec { padding: 14px 0; border-bottom: 1px solid var(--rr-line); display: flex; flex-direction: column; gap: 2px; }
.rr-sec:last-child { border-bottom: 0; }
.rr-h { color: var(--rr-ink); font-size: ${typeScale.footnote.fontSize}px; font-weight: 600; padding: 0 8px 6px; }
.rr-row { display: flex; flex-direction: row; align-items: center; gap: 10px; min-height: 34px; padding: 0 8px; border: 0; border-radius: 8px; background: transparent;
  color: var(--rr-ink); font-family: var(--rr-font); font-size: ${typeScale.footnote.fontSize}px; text-align: start; width: 100%; box-sizing: border-box; }
button.rr-row { cursor: pointer; outline: none; }
@media (hover: hover) and (pointer: fine) { button.rr-row:hover { background: var(--rr-on); } }
button.rr-row:focus-visible { box-shadow: 0 0 0 2px var(--rr-focus); }
.rr-ic { flex: none; width: 18px; height: 18px; color: var(--rr-fg); display: flex; align-items: center; justify-content: center; }
.rr-t { flex: 1; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.rr-q { color: var(--rr-off); }
.rr-end { flex: none; color: var(--rr-off); font-size: ${typeScale.caption.fontSize}px; font-variant-numeric: tabular-nums; }
.rr-more { color: var(--rr-off); }
@media (forced-colors: active) { .rr { border-inline-start-color: CanvasText; } button.rr-row:focus-visible { outline: 2px solid Highlight; } }
`;

const svg = (body: ReactElement) => (
  <svg viewBox="0 0 24 24" width={18} height={18} aria-hidden fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round">
    {body}
  </svg>
);
const ICON = {
  computer: svg(<path d="M5 6.5h14v9H5zM3 18.5h18" />),
  folder: svg(<path d="M3.5 7.5a2 2 0 0 1 2-2h4l2 2h7a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z" />),
  model: svg(<path d="M12 4l1.8 4.7L18.5 10l-4.7 1.8L12 16.5l-1.8-4.7L5.5 10l4.7-1.3zM18 16l.8 2 2 .8-2 .8-.8 2-.8-2-2-.8 2-.8z" />),
  code: svg(<path d="M9 7l-5 5 5 5M15 7l5 5-5 5" />),
  shell: svg(<path d="M4 5.5h16v13H4zM7.5 10l2.5 2-2.5 2M12.5 14.5h4" />),
  agent: svg(<path d="M8 6l-5 6 5 6M13 6l-5 6 5 6M16 6l5 6-5 6" />),
  done: svg(<path d="M7 6l-5 6 5 6M12 6l-5 6 5 6M17 6l5 6-5 6" />),
} as const;

/** The clock the running tasks' times read: once a second while any runs. */
function useTick(on: boolean): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!on) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [on]);
  return now;
}

export const SessionRail = memo(function SessionRail({
  top,
  hostName,
  hostStatus,
  program,
  folder,
  model,
  onModel,
  outputs,
  tasks,
  openFile,
  onOpenTask,
  onDismiss,
}: {
  /** The toolbar's height: the rail starts under it. */
  top: number;
  /**
   * Floating over the thread rather than beside it (the page has no room for it: a panel beside the page): a card hung under the toolbar's button, gone with a
   * press elsewhere or Escape, through this.
   */
  onDismiss?: () => void;
  hostName: string;
  /** How the computer stands when it is away ("Offline", "Asleep", "Not answering"); none while it answers. */
  hostStatus?: string | undefined;
  program: string;
  folder: string;
  /** The model the session is on, as the composer's line names it; absent where the computer has not said. */
  model?: string | undefined;
  /** The model list, where the session offers one. */
  onModel?: (() => void) | undefined;
  outputs: readonly Output[];
  tasks: readonly CodeTask[];
  openFile: FileLinkOpener;
  /** Opens the Background tasks panel, on a task when one is named. */
  onOpenTask: (task?: string) => void;
}) {
  useLanguageUpdates();
  const { colors } = useTheme();
  useEffect(() => injectCSS("session-rail", CSS), []);
  const [allOutputs, setAllOutputs] = useState(false);
  const { running, finished } = groupsOf(tasks);
  const now = useTick(running.length > 0);
  const pop = onDismiss !== undefined;
  const aside = useRef<HTMLElement>(null);
  // the card goes with a press anywhere else (the toolbar's button toggles it itself) or Escape
  useEffect(() => {
    if (!onDismiss) return;
    const outside = (e: PointerEvent) => {
      const target = e.target as Element;
      if (aside.current?.contains(target) || target.closest?.('[data-testid="session-rail-toggle"]')) return;
      onDismiss();
    };
    const keys = (e: KeyboardEvent) => {
      if (e.key === "Escape") onDismiss();
    };
    window.addEventListener("pointerdown", outside, true);
    window.addEventListener("keydown", keys);
    return () => {
      window.removeEventListener("pointerdown", outside, true);
      window.removeEventListener("keydown", keys);
    };
  }, [onDismiss]);
  const style = {
    top: pop ? top + 8 : undefined,
    paddingTop: pop ? undefined : top,
    "--rr-bg": pop ? colors.bg.surface : colors.bg.canvas,
    "--rr-line": colors.separator,
    "--rr-ink": colors.text.primary,
    "--rr-fg": colors.text.secondary,
    "--rr-off": colors.text.tertiary,
    "--rr-on": colors.bg.muted,
    "--rr-focus": colors.accent.border,
    "--rr-font": face("400").fontFamily,
  } as CSSProperties;
  const parent = folder.includes("/") ? folder.slice(0, folder.lastIndexOf("/")) || "/" : "";
  const shownOutputs = allOutputs ? outputs : outputs.slice(0, SHOWN_OUTPUTS);
  return (
    <aside ref={aside} className="rr" style={style} aria-label={t`Session details`} data-testid="session-rail" {...(pop ? { "data-pop": "" } : null)}>
      <section className="rr-sec">
        <div className="rr-h">{t`Environment`}</div>
        <div className="rr-row">
          <span className="rr-ic">{ICON.computer}</span>
          <span className="rr-t">
            {hostName}
            <span className="rr-q">{` · ${program}`}</span>
          </span>
          {hostStatus !== undefined ? <span className="rr-end">{hostStatus}</span> : null}
        </div>
        <button type="button" className="rr-row" title={t`Working folder: ${folder}`} onClick={() => openFile(folder, undefined, { folder: true })}>
          <span className="rr-ic">{ICON.folder}</span>
          <span className="rr-t">
            {folderName(folder)}
            {parent !== "" ? <span className="rr-q">{` · ${parent}`}</span> : null}
          </span>
        </button>
        {model !== undefined ? (
          onModel ? (
            <button type="button" className="rr-row" title={t`Choose the model`} onClick={onModel}>
              <span className="rr-ic">{ICON.model}</span>
              <span className="rr-t">{model}</span>
            </button>
          ) : (
            <div className="rr-row">
              <span className="rr-ic">{ICON.model}</span>
              <span className="rr-t">{model}</span>
            </div>
          )
        ) : null}
      </section>
      {outputs.length > 0 ? (
        <section className="rr-sec">
          <div className="rr-h">{t`Outputs`}</div>
          {shownOutputs.map((o) => (
            <button key={o.path} type="button" className="rr-row" title={o.path} onClick={() => openFile(o.path)}>
              <span className="rr-ic">{ICON.code}</span>
              <span className="rr-t">{o.name}</span>
            </button>
          ))}
          {outputs.length > SHOWN_OUTPUTS ? (
            <button type="button" className="rr-row rr-more" onClick={() => setAllOutputs((v) => !v)}>
              {allOutputs ? t`Show less` : t`Show more`}
            </button>
          ) : null}
        </section>
      ) : null}
      {tasks.length > 0 ? (
        <section className="rr-sec">
          <div className="rr-h">{t`Background tasks`}</div>
          {running.map((task) => (
            <button key={task.id} type="button" className="rr-row" title={task.text} onClick={() => onOpenTask(task.id)}>
              <span className="rr-ic">{task.kind === "shell" ? ICON.shell : ICON.agent}</span>
              <span className="rr-t">{task.text}</span>
              <span className="rr-end">{ranFor(task, now) ?? ""}</span>
            </button>
          ))}
          {finished.length > 0 ? (
            <button type="button" className="rr-row" onClick={() => onOpenTask()}>
              <span className="rr-ic">{ICON.done}</span>
              <span className="rr-t">{plural(finished.length, { one: "# finished", other: "# finished" })}</span>
            </button>
          ) : null}
        </section>
      ) : null}
    </aside>
  );
});
