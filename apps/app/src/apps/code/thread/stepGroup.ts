/**
 * A run of tool calls in a session, as a summary line and a card of steps (./Row.tsx `StepsRow`): what each call was, by kind, in words a person reads.
 *
 *   Ran 5 commands, created RailFoot.web.tsx ›        the run, by kind, in the order each kind first came
 *   Read 2 files, running a command ›                 a call still running is said last, in the present
 *
 *   │ Ran      pnpm typecheck                     › │  the card: one row a call, a quiet verb and what it was on
 *   │ Created  RailFoot.web.tsx          +104     › │  a change's lines added and taken away, where the computer sent its diff
 *
 * Pure: words from the steps and nothing else, so it is tested as it is.
 */
import { plural, t } from "@lingui/core/macro";

import { type Step, toolLabel } from "../data/rows";

/** What a call was, from its program's tool name (Claude Code's; an MCP tool or any other is `other`). */
export type StepKind = "command" | "read" | "edit" | "write" | "search" | "web" | "agent" | "plan" | "other";

const KINDS: Readonly<Record<string, StepKind>> = {
  Bash: "command",
  BashOutput: "command",
  KillShell: "command",
  KillBash: "command",
  Read: "read",
  Edit: "edit",
  MultiEdit: "edit",
  NotebookEdit: "edit",
  Write: "write",
  Grep: "search",
  Glob: "search",
  LS: "search",
  WebFetch: "web",
  WebSearch: "web",
  Task: "agent",
  Agent: "agent",
  TodoWrite: "plan",
};

export function stepKind(name: string): StepKind {
  return KINDS[name] ?? "other";
}

/** The file a call worked on, by its own name: the detail of a read, an edit or a write is the path's last part or two. */
export function fileName(detail: string): string {
  const parts = detail.split("/").filter((p) => p !== "");
  return parts[parts.length - 1] ?? detail;
}

/** The first letter up, for the head of a line built from parts. */
const head = (words: string): string => (words === "" ? words : words.charAt(0).toLocaleUpperCase() + words.slice(1));

/** A finished kind's part of the line: how many there were, or the one file by name. */
function donePart(kind: StepKind, steps: readonly Step[]): string {
  const n = steps.length;
  const files = new Set(steps.map((s) => fileName(s.detail)));
  const one = files.size === 1 ? [...files][0] : undefined;
  switch (kind) {
    case "command":
      return plural(n, { one: "ran a command", other: "ran # commands" });
    case "read":
      return one !== undefined && one !== "" ? t`read ${one}` : plural(files.size, { one: "read a file", other: "read # files" });
    case "edit":
      return one !== undefined && one !== "" ? t`edited ${one}` : plural(files.size, { one: "edited a file", other: "edited # files" });
    case "write":
      return one !== undefined && one !== "" ? t`created ${one}` : plural(files.size, { one: "created a file", other: "created # files" });
    case "search":
      return plural(n, { one: "searched once", other: "searched # times" });
    case "web":
      return plural(n, { one: "looked something up on the web", other: "looked # things up on the web" });
    case "agent":
      return plural(n, { one: "ran a subagent", other: "ran # subagents" });
    case "plan":
      return t`updated the plan`;
    case "other": {
      const tool = toolLabel(steps[0]?.name ?? "");
      if (n === 1) return t`used ${tool}`;
      const times = plural(n, { one: "once", other: "# times" });
      return t`used ${tool} ${times}`;
    }
  }
}

/** A running call's part of the line, in the present. */
function runningPart(s: Step): string {
  const file = fileName(s.detail);
  switch (stepKind(s.name)) {
    case "command":
      return t`running a command`;
    case "read":
      return file === "" ? t`reading a file` : t`reading ${file}`;
    case "edit":
      return file === "" ? t`editing a file` : t`editing ${file}`;
    case "write":
      return file === "" ? t`creating a file` : t`creating ${file}`;
    case "search":
      return t`searching`;
    case "web":
      return t`looking it up on the web`;
    case "agent":
      return t`running a subagent`;
    case "plan":
      return t`updating the plan`;
    case "other": {
      const tool = toolLabel(s.name);
      return t`using ${tool}`;
    }
  }
}

export interface StepsSummary {
  /** The line: the finished calls by kind, then the one running. */
  readonly words: string;
  /** How many failed: said after the line, in the danger tone. */
  readonly failed: number;
  readonly running: boolean;
}

/** The summary line of a run of calls. Calls of other tools than the kinds above are told apart by tool, each kind once, in the order it first came. */
export function summarize(steps: readonly Step[]): StepsSummary {
  const groups = new Map<string, { kind: StepKind; steps: Step[] }>();
  const running: Step[] = [];
  for (const s of steps) {
    if (s.running) {
      running.push(s);
      continue;
    }
    const kind = stepKind(s.name);
    const key = kind === "other" ? `other:${toolLabel(s.name)}` : kind;
    const group = groups.get(key);
    if (group) group.steps.push(s);
    else groups.set(key, { kind, steps: [s] });
  }
  const parts = [...groups.values()].map((g) => donePart(g.kind, g.steps));
  // the newest call that runs is the one said: an earlier that still runs is in the card
  const now = running[running.length - 1];
  if (now !== undefined) parts.push(runningPart(now));
  return { words: head(parts.join(", ")), failed: steps.filter((s) => s.error === true).length, running: now !== undefined };
}

export interface StepLine {
  /** The quiet verb at the row's start: "Ran", "Read", "Edited"… */
  readonly verb: string;
  /** What it was on: the command, the file, the pattern; empty where there is nothing to say. */
  readonly detail: string;
}

/** One row of the card. */
export function stepLine(s: Step): StepLine {
  const on = s.running === true;
  const kind = stepKind(s.name);
  const file = fileName(s.detail);
  switch (kind) {
    case "command":
      return { verb: on ? t`Running` : t`Ran`, detail: s.detail };
    case "read":
      return { verb: on ? t`Reading` : t`Read`, detail: s.detail };
    case "edit":
      return { verb: on ? t`Editing` : t`Edited`, detail: file };
    case "write":
      return { verb: on ? t`Creating` : t({ message: "Created", context: "a step a coding session took" }), detail: file };
    case "search":
      return { verb: on ? t`Searching` : t`Searched`, detail: s.detail };
    case "web":
      return { verb: s.name === "WebFetch" ? (on ? t`Opening` : t`Opened`) : on ? t`Searching the web` : t`Searched the web`, detail: s.detail };
    case "agent":
      return { verb: on ? t`Running subagent` : t`Ran subagent`, detail: s.detail };
    case "plan":
      return { verb: on ? t`Updating the plan` : t`Updated the plan`, detail: "" };
    case "other": {
      const tool = toolLabel(s.name);
      return { verb: on ? t`Using` : t({ message: "Used", context: "a step a coding session took" }), detail: s.detail === "" ? tool : `${tool}  ${s.detail}` };
    }
  }
}
