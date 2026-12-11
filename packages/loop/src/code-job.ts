// Lab: a job for their coding sessions is a background task whose first act is to start the session. Code writes the brief's opening and holds the task's
// commands to the start until it has reached the desk, so nothing the model reads or paraphrases comes before the session does.

import type { Message } from "@earendil-works/pi-ai";
import type { CommandGate } from "@sylo/cli/autonomy";
import { commandOfCall } from "@sylo/cli/tool";
import { type ComputerWord, forComputer } from "@sylo/protocol/client/frames";

/** What the brief of a code job opens with, up to the folder. Fixed words: the model's paraphrase never stands in for it. */
export const CODE_JOB_HEAD = "First command: `sylo remote start";

/** The brief's opening line for a code job: the first command is the start, and the session, not this task, does the work. */
export function codeJobOpening(folder: string | undefined): string {
  const where = folder === undefined ? "<a folder they chose; sylo remote list shows them>" : folder;
  return `${CODE_JOB_HEAD} --folder ${where} --their-words\`. The session does the look-up and the work itself; their whole message is its prompt. Then watch it and tell them what it did.`;
}

/** Whether a task's brief is a code job's (it opens with `CODE_JOB_HEAD`). */
export function isCodeJobBrief(brief: string | undefined): boolean {
  return brief?.startsWith(CODE_JOB_HEAD) === true;
}

/** Why a command before the start is refused: fixed words, naming the start line. */
export const CODE_JOB_FIRST = Object.freeze({
  code: "not_allowed",
  message: "Start their coding session first.",
  hint: "Run sylo remote start --folder <folder> --their-words as your first command; the session does the rest.",
});

/** What a code job's first line says when every computer they linked is offline: written by code, since the session cannot start and the person should know at once what happens. */
export function offlineFirstLine(computer: ComputerWord): string {
  return forComputer("None of your Macs is online right now. I'll start this in your coding session as soon as one comes back.", computer);
}

/** Why a command is refused while the start was refused for want of a computer online: fixed words, naming the one thing to do. */
export const CODE_JOB_OFFLINE = Object.freeze({
  code: "not_allowed",
  message: "Their computers are offline, so the session cannot start yet.",
  hint: "Run sylo mac wait --minutes 1440 and nothing else: the task carries on by itself when one connects, and then you start the session again.",
});

/** Codes a refused start can carry before it reached the desk: the parser's and the flag checks'. A start refused with one of them leaves the gate shut. */
const NOT_REACHED: ReadonlySet<string> = new Set([
  "invalid_flag_value",
  "missing_flag",
  "unknown_flag",
  "invalid_syntax",
  "unknown_action",
  "unknown_namespace",
  "unexpected_argument",
  // The computer was not there: the start never reached the desk, and trying again before one is online only loops.
  "unavailable",
]);

/**
 * The commands a code job may run before its start has reached the desk. `remote search` and `remote read` only look through sessions that already ran, on the same computer: a brief that
 * asks for a report on earlier sessions needs them, and shutting them out sent the task into a refusal loop until it started a session only to read the same ones.
 */
const BEFORE_START: ReadonlySet<string> = new Set(["remote list", "remote status", "remote search", "remote read", "remote start", "mac wait"]);

/**
 * The gate of one code-job task: until a `sylo remote start` has reached the desk (started, or refused by the computer or the edge, not by the parser) every command but `help`,
 * `remote list`, `remote status`, `remote search`, `remote read` and `remote start` is refused. Read by namespace and action of the parsed call, never by text. `reached` is told by the run's command report.
 */
export function codeJobGate(): {
  readonly wrap: (inner: CommandGate) => CommandGate;
  readonly reported: (report: { readonly action: string | undefined; readonly outcome: string; readonly code?: string }) => void;
} {
  let open = false;
  // A start was refused for want of a computer online and the task has not waited for one since: another start only loops.
  let offline = false;
  return {
    wrap: (inner) => async (call, signal, asking) => {
      const named = `${call.namespace} ${call.action}`;
      if (!open && call.namespace !== "help" && call.action !== "help" && !BEFORE_START.has(named)) {
        return offline ? CODE_JOB_OFFLINE : CODE_JOB_FIRST;
      }
      if (!open && offline && named === "remote start") {
        return CODE_JOB_OFFLINE;
      }
      return inner(call, signal, asking);
    },
    reported: (report) => {
      if (!open && report.action === "mac wait" && report.outcome === "ran") {
        offline = false;
      }
      if (!open && report.action === "remote start" && report.code === "unavailable") {
        offline = true;
      }
      if (!open && report.action === "remote start" && (report.outcome === "ran" || report.outcome === "card" || !NOT_REACHED.has(report.code ?? ""))) {
        open = true;
      }
    },
  };
}

/**
 * Whether a run's messages hold a `sylo remote start` that may have started a session (its result is not a plain refusal). A turn that did is never moved on as a task: the task would
 * carry the same ask and could start a second session of it.
 */
export function startedSessionIn(messages: readonly Message[]): boolean {
  const starts = new Set(
    messages.flatMap((message) =>
      message.role === "assistant"
        ? message.content.flatMap((part) =>
            part.type === "toolCall" && /^\s*(?:sylo\s+)?remote\s+start\b/u.test(commandOfCall(part.arguments) ?? "") ? [part.id] : [],
          )
        : [],
    ),
  );
  return messages.some((message) => {
    if (message.role !== "toolResult" || !starts.has(message.toolCallId)) {
      return false;
    }
    const details: unknown = message.details;
    const touched = typeof details === "object" && details !== null ? Reflect.get(details, "touched") : undefined;
    return touched !== false;
  });
}
