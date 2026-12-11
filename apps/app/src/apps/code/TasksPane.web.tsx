/**
 * Background tasks as a pane of the session's right-hand panel on a wide window (./PanelDock.web.tsx), at the Browser's and Files' size: its head in their style
 * (in the Mac window's title row when it is the top pane), the list or a task's page under it (./TasksSheet.tsx `TasksPaneBody`). Opened from the session rail
 * and from the toolbar's ⋯.
 *
 *   ┌ Background tasks  2                        🗑  ▤  ⤢  ✕ ┐     the list: Clear finished while any is finished, the layout button, Expand, Close
 *   ┌ ‹ All tasks   Map the panels                  ▤  ⤢  ✕ ┐     a task's page: back to the list, its name
 */
import { t } from "@lingui/core/macro";
import { type CSSProperties, type ReactElement, useEffect } from "react";
import { face, typeScale, useTheme } from "@/design";
import { injectCSS } from "@/fx/injectCSS.web";
import { useLanguageUpdates } from "@/i18n/updates";
import { tasksPane, useTasksPane } from "./panel-dock";
import type { CodeTask } from "./source";
import { clearFinished, TasksPaneBody, usePaneTasks } from "./TasksSheet";

const CSS = `
.tp { display: flex; flex-direction: column; height: 100%; min-height: 0; color: var(--tp-ink); font-family: var(--tp-font); }
.tp-head { flex: none; display: flex; align-items: center; gap: 4px; height: 40px; box-sizing: border-box; padding: 0 8px 0 10px; border-bottom: 1px solid var(--tp-line); }
.tp-title { flex: 1; min-width: 0; display: flex; align-items: center; gap: 8px; padding-inline-start: 6px; font: 600 ${typeScale.subheadline.fontSize}px/${typeScale.subheadline.lineHeight}px var(--tp-font); }
.tp-title span { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.tp-back { flex: none; display: flex; align-items: center; gap: 2px; height: 28px; padding: 0 8px 0 4px; border: 0; border-radius: 7px; background: transparent; color: var(--tp-fg);
  cursor: pointer; outline: none; font: 400 ${typeScale.footnote.fontSize}px/1 var(--tp-font); }
@media (hover: hover) and (pointer: fine) { .tp-back:hover { background: var(--tp-on); } }
.tp-back:focus-visible { box-shadow: 0 0 0 2px var(--tp-focus); }
.tp-body { flex: 1; min-height: 0; display: flex; flex-direction: column; }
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
  expand: stroke(<path d="M14 4h6v6M10 20H4v-6M20 4l-7 7M4 20l7-7" />),
  collapse: stroke(<path d="M20 4l-6 6M14 4v6h6M4 20l6-6M10 20v-6H4" />),
  trash: stroke(<path d="M4.5 7h15M9.5 7V5a1 1 0 0 1 1-1h3a1 1 0 0 1 1 1v2M6.5 7l1 12a1.5 1.5 0 0 0 1.5 1.4h6a1.5 1.5 0 0 0 1.5-1.4l1-12M10 11v6M14 11v6" />),
  back: stroke(<path d="m14 7-5 5 5 5" />, 15),
};

/** The panel's head tool while Background tasks is on show (./PanelDock.web.tsx): clear the finished ones, from the list. */
export function TasksTools({ sessionKey, tasks: named }: { sessionKey: string; tasks: readonly CodeTask[] }) {
  useLanguageUpdates();
  const tasks = usePaneTasks(sessionKey, named);
  const picked = useTasksPane((s) => s.picked);
  if (picked !== undefined || !tasks.some((x) => x.state !== "running")) return null;
  const label = t`Clear finished tasks`;
  // drawn in the panel's head, with its buttons' look (./PanelDock.web.tsx .pd-tool)
  return (
    <button type="button" className="pd-tool" aria-label={label} title={label} onClick={() => clearFinished(sessionKey, tasks)}>
      {ICON.trash}
    </button>
  );
}

/** Background tasks as a tab of the session's side panel (./PanelDock.web.tsx): the list, or one task's page with the way back to it. */
export function TasksPane({ sessionKey, tasks: named }: { sessionKey: string; tasks: readonly CodeTask[] }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  useEffect(() => injectCSS("tasks-pane", CSS), []);
  const tasks = usePaneTasks(sessionKey, named);
  const picked = useTasksPane((s) => s.picked);
  const task = picked === undefined ? undefined : tasks.find((x) => x.id === picked);
  const style = {
    "--tp-ink": colors.text.primary,
    "--tp-fg": colors.text.secondary,
    "--tp-line": colors.separator,
    "--tp-on": colors.bg.muted,
    "--tp-focus": colors.accent.border,
    "--tp-font": face("400").fontFamily,
  } as CSSProperties;
  return (
    <div className="tp" style={style} data-testid="tasks-pane">
      {task ? (
        <div className="tp-head">
          <button type="button" className="tp-back" onClick={() => tasksPane.pick(undefined)} data-testid="code-task-back">
            {ICON.back}
            {t`All tasks`}
          </button>
          <div className="tp-title">
            <span>{task.text}</span>
          </div>
        </div>
      ) : null}
      <div className="tp-body">
        <TasksPaneBody sessionKey={sessionKey} tasks={tasks} />
      </div>
    </div>
  );
}
