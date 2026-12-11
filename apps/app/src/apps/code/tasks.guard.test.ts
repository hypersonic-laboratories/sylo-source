/**
 * Remote's header circle opens the session's background tasks and nothing else: no Board, no mission control board. A task's row says what the Sylo desktop app's
 * panel says, its page opens with what was said to it (cut, with "Show the whole brief") and what it did in the chat's own rows. Nothing Sylo shows calls a task a worker.
 */
import { describe, expect, it } from "vitest";
import { filePathOf } from "../../../test-support/file-path";

const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as {
  readFileSync(path: string, encoding: "utf8"): string;
  existsSync(path: string): boolean;
  readdirSync(path: string): string[];
};
const here = filePathOf(new URL("./", import.meta.url));
const read = (path: string) => fs.readFileSync(`${here}${path}`, "utf8");
const sheet = read("TasksSheet.tsx");
const thread = read("thread/ThreadView.tsx");
const lines = read("useTaskLines.ts");
const transcript = read("TaskTranscript.tsx");
const tasks = read("tasks.ts");

describe("Remote's background tasks", () => {
  it("has no Board: no folder, no button, no screen, no file it reads", () => {
    expect(fs.existsSync(`${here}board`)).toBe(false);
    for (const source of fs.readdirSync(here).filter((name) => /\.(ts|tsx)$/.test(name) && !name.endsWith(".guard.test.ts"))) {
      expect(read(source), source).not.toMatch(/\/board\/|BoardButton|BoardScreen|coordinator\/board/);
    }
    expect(thread).not.toMatch(/Board/);
    // the session's tasks open from the session's menu: a pane of the right-hand panel on a wide window
    expect(thread).toMatch(/tasksPanel=\{wide \? openTasksPanel : undefined\}/);
  });

  it("keeps the Background tasks sheet mounted in every session, its row in the session's options once the host names a task, never left out", () => {
    const body = sheet.slice(sheet.indexOf("export const SessionTasks = memo("), sheet.indexOf("function useSteadyTally"));
    expect(body).toContain("<TasksCircle");
    // no early return before the circle: a header without it is a variant of the chat's
    expect(body.slice(0, body.indexOf("<TasksCircle"))).not.toMatch(/return null/);
    expect(body).not.toMatch(/steady\.any|tasks === undefined/);
    // the header's circle on a phone (one SessionTasks), the right-hand panel's pane on a wide window, kept for the session whether or not it lists a task
    expect(thread.match(/<SessionTasks /g)).toHaveLength(1);
    expect(thread).toContain("<PanelDock session={session} tasks={tasks} host={host} />");
    expect(thread).toContain("{sheets}");
  });

  it("lists the tasks grouped Running then Finished with their counts, a row saying model, duration, tokens and tool uses, a dot and a word, and a chevron", () => {
    expect(sheet).toMatch(/<Group\s+id="running"\s+title=\{t`Running`\}/);
    expect(sheet).toMatch(/<Group\s+id="finished"\s+title=\{t`Finished`\}/);
    expect(sheet).toContain("factsLine(task, now)");
    expect(sheet).toContain("stateWords(task.state)");
    expect(sheet).toContain("CHEVRON_RIGHT");
    expect(tasks).toMatch(/tokens`/);
    expect(tasks).toMatch(/\{ one: "# tool use", other: "# tool uses" \}/);
  });

  it("opens a task to its title, a way back to all tasks, its status line, then its transcript as the chat's own list and rows", () => {
    expect(sheet).toContain("accessibilityLabel={t`All tasks`}");
    expect(sheet).toContain("<StatusLine");
    expect(sheet).toContain("<TaskTranscript");
    // the chat's transcript, its rows and its history pipeline: no list or row of Remote's own
    expect(transcript).toMatch(/<Transcript\b/);
    expect(transcript).toMatch(/<UserBubble item=\{item\} thumbs \/>/);
    expect(transcript).toMatch(/<AssistantTurn id=\{item\.id\} \/>/);
    expect(transcript).toContain("useHeldRows(");
    // the heights measured off screen for a page read from above, behind the task's own shelf of heights (./task-paint.guard.test.ts)
    expect(transcript).toContain("knownSize={knownSize}");
    expect(transcript).toContain("knownRowSize(item, index)");
    expect(transcript).toContain("useEarlier(");
    // the first line of a sub-agent's own lines is its brief, read from the start; the lines above are read by the host's own line the window begins at, and the lines after
    // by the host's own cursor: never by a count of the lines held, which is no number of the host's (./task-repeat.test.ts)
    expect(lines).toMatch(/\{ after: 0 \}/);
    expect(lines).toMatch(/\{ before: aboveOf\(win\) \}/);
    expect(lines).toMatch(/\{ after: win\.cursor \}/);
    expect(lines).not.toMatch(/after: endOf\(/);
    expect(lines).not.toMatch(/before: win\.top/);
  });

  it("has no button to load earlier lines, and no list of the task's steps of its own", () => {
    for (const source of [sheet, lines, transcript, read("SheetBody.tsx")])
      expect(source).not.toMatch(/Show earlier|showEarlier\s*=\s*\{|onPress=\{read\.showEarlier\}/);
    expect(sheet).not.toMatch(/<Button\b/);
    expect(fs.existsSync(`${here}TaskSteps.tsx`)).toBe(false);
    expect(fs.existsSync(`${here}taskRows.ts`)).toBe(false);
  });

  it("expands only as the side panel (a phone's sheet has its own drag), and never as a sheet of its own", () => {
    // the docked panel fills the page up to the sidebar on Expand, and comes back to its dragged width; a phone draws no Expand
    expect(sheet).toMatch(/const aside = phone \? undefined : \(/);
    expect(sheet).toContain("code-tasks-expand");
    expect(sheet).toMatch(/expanded=\{expanded\}/);
    expect(sheet).toMatch(/<SheetBody phone=\{phone\} full=\{false\}/);
  });

  it("clears finished tasks from the list only, never a running one", () => {
    expect(sheet).toMatch(/isRunning\(x\) \|\| !cleared\.has\(x\.id\)/);
    expect(sheet).toContain("code-tasks-clear");
  });

  it("draws the circle from the steady tally, and a task's title at subheadline over its facts at footnote", () => {
    expect(sheet).toContain("steady.tally");
    expect(sheet).not.toContain("tallyOf(");
    expect(sheet).not.toContain("TASK_TITLE");
    const row = sheet.slice(sheet.indexOf("function TaskRow"), sheet.indexOf("function StatusLine"));
    expect(row).toMatch(/variant="subheadline\.strong"[^>]*numberOfLines=\{2\}/);
    expect(row).toMatch(/variant="footnote" color="tertiary" style=\{styles\.tabular\} testID=\{`code-task-facts-/);
  });

  it("never says a task is a worker", () => {
    for (const source of [sheet, lines, tasks]) {
      const copy = [...source.matchAll(/(["`])((?:\\.|(?!\1)[^\\])*)\1/g)].map((match) => match[2] ?? "").join("\n");
      expect(copy).not.toMatch(/\bworkers?\b/i);
    }
    expect(sheet.replace(/\/\*[\s\S]*?\*\//g, "")).not.toMatch(/>\s*[^<>{}]*\bWorkers?\b[^<>{}]*</);
  });

  it("opens a task from memory alone: the kept copy is put there by the press, never unsealed while drawing, and no layout effect sets state for it", () => {
    expect(sheet).toMatch(/primeTask\(/);
    const hook = lines.slice(lines.indexOf("export function useTaskLines"));
    expect(hook).not.toMatch(/useLayoutEffect|useMemo\(\(\) => \(stored/);
    expect(hook.slice(0, hook.indexOf("useEffect"))).not.toContain("keptEntry(");
  });

  it("forgets the tasks' lines when Coding sessions are turned off and when the shelf is wiped", () => {
    const off = read("turnedOff.ts");
    expect(off).toMatch(/forgetKeptTasks\(stillOff\)/);
    expect(off).toMatch(/forgetTasks\(\)/);
    expect(lines).toMatch(/onCacheWipe\(forgetTasks\)/);
  });

  it("reads a command's older output as the top comes near, with no cap and no effect that runs every render", () => {
    const command = sheet.slice(sheet.indexOf("function CommandPage"), sheet.indexOf("function Output"));
    expect(sheet).not.toContain("COMMAND_PAGES");
    expect(command).not.toMatch(/useEffect\(/);
    expect(command).toMatch(/showEarlier\(\)/);
    expect(command).toMatch(/onContentSizeChange/);
  });

  it("draws a task's transcript on the chat's own canvas, so Sylo's bubble does not sink into the sheet", () => {
    expect(transcript).toMatch(/backgroundColor: colors\.bg\.canvas/);
  });
  it("keeps the tasks list on a phone's screen until the page of a picked task has drawn its rows, and takes the list's place without making the page again", () => {
    // held: the page is mounted out of sight and the header is the list's own until it tells the sheet it is drawn
    expect(sheet).toMatch(/const heldTask = Platform\.OS === "android" && task\?\.kind === "agent" && drawn !== task\.id \? task : undefined;/);
    expect(sheet).toMatch(/const page = held === undefined \? task : undefined;/);
    expect(sheet).toMatch(/held: \{ position: "absolute"[^}]*opacity: 0 \}/);
    // the page is one element at one place in the tree, held or shown (a second place would make its list again: the rows after the first commit are what the hold waits for)
    expect(sheet.match(/<TaskPage sessionKey=\{sessionKey\} task=\{task\} onDrawn=\{onDrawn\} \/>/g)).toHaveLength(1);
    // the transcript says when it is drawn, and a page with nothing to draw does not keep the list on screen, and no new timer bounds the hold (the list's own PLACING_MAX_MS does)
    expect(transcript).toMatch(/onDrawn=\{onDrawn\}\s+landsInFirstFrame/);
    expect(transcript).toMatch(/const noRows = items\.length === 0;\s+useEffect\(\(\) => \{\s+if \(noRows\) onDrawn\?\.\(\);/);
    expect(transcript).not.toMatch(/setTimeout\(onDrawn/);
  });
});
