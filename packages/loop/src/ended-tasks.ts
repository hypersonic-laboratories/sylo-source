// The tasks that ended a moment ago, as a line after the person's message. The prompt lists only the tasks going, so a task the person stopped from its card, or one
// that finished, reads there as no task at all, and a model that had said "it's running" decided it had said something false. This line is the record: it was started, and
// how it ended (a task that failed at once, or was stopped while it queued, is still one that was started). It also says that what the task ended with is already in
// the chat, so a question about it ("is it done?", "what did it find?") is answered from that reply and never starts the task again, and it quotes the first words of
// that reply: a turn that read only "finished" said "I never gathered them" or "I can't run that search here" of a task that had (change `status-not-restart`). Ours, in a message turn only and never in the prompt prefix, so it costs the prompt nothing and the prefix stays the same from turn to turn.
import { fitTokens } from "@sylo/protocol/tokens";

/** A task that ended, as the line says it. Its title is the task's own words, cut and put on one line like the list of tasks going. */
export interface EndedTask {
  /** Its run's id, for the host alone: no line says it. None for a task of another chat (`elsewhere`). */
  readonly id?: string;
  readonly title: string;
  readonly status: "done" | "failed" | "stopped";
  /** Milliseconds since the Unix epoch. */
  readonly endedAt: number;
  /** It ran for another chat than the one the turn answers in: the line counts it and never says its title, as the list of tasks going does. */
  readonly elsewhere?: boolean;
  /** It ran for a side chat and the turn answers in the main chat of a mode that coordinates its chats: named like the chat's own, tagged with the chat's title (empty: none). */
  readonly chat?: string;
  /** The first words of what it said in its chat (its reply, else its closing line), cut short; none for a task of another chat, or one whose words aren't known here. */
  readonly said?: string;
  /**
   * The acts its commands ran, or may have run (`<namespace> <action>`, each once, from `AgentRunResult.acts` and `pressed`): a send, a payment, a calendar change, a call,
   * an app's action, a task started, a press or typing in a page or on a screen. Empty when it ran none; absent when that isn't known here (it ended before this object
   * woke, another way than its own run's end, or under a stand-in for its run).
   */
  readonly carried?: readonly string[];
}

/** How long after it ends a task is still said: the length of a conversation about it. */
export const ENDED_LATELY_MS = 30 * 60_000;
/** The most tasks the line names: the newest. */
export const ENDED_LATELY_MAX = 3;
/** The most a title may take in the line, in estimated tokens. */
export const ENDED_TITLE_MAX_TOKENS = 9;
/** The most the first words of a task's reply may take in the line, in estimated tokens. */
export const ENDED_SAID_MAX_TOKENS = 24;

/** How a task that ended is said, here and in the refusal of words passed on to one (`task_ended`). */
export const ENDED_WORDS: Readonly<Record<EndedTask["status"], string>> = Object.freeze({ done: "finished", failed: "could not finish", stopped: "stopped" });

const oneLine = (text: string): string => text.replace(/[\p{Cc}\p{Cf}\s]+/gu, " ").trim();

/** How long ago a task ended, as the line and a refused start say it. */
export function endedAgo(ms: number): string {
  const minutes = Math.max(0, Math.round(ms / 60_000));
  return minutes < 1 ? "just now" : `${minutes} min ago`;
}

/** The tasks `endedTasksLine` names, newest first. */
export const endedLately = (tasks: readonly EndedTask[], now: number): readonly EndedTask[] =>
  tasks
    .filter((task) => task.elsewhere !== true && now - task.endedAt <= ENDED_LATELY_MS)
    .sort((a, b) => b.endedAt - a.endedAt)
    .slice(0, ENDED_LATELY_MAX);

/** The tasks `endedSinceLine` names, newest first. */
export const endedSince = (tasks: readonly EndedTask[], since: number): readonly EndedTask[] =>
  tasks
    .filter((task) => task.elsewhere !== true && task.endedAt >= since)
    .sort((a, b) => b.endedAt - a.endedAt)
    .slice(0, ENDED_LATELY_MAX);

/**
 * The line for the tasks that ended in the last `ENDED_LATELY_MS`, newest first, or undefined when none did. Only this chat's tasks are named: one of
 * another chat (`elsewhere`) is counted and never described, whatever title it came with, as its title is written from what the person said there.
 */
export function endedTasksLine(tasks: readonly EndedTask[], now: number): string | undefined {
  const own = endedLately(tasks, now);
  const away = tasks.filter((task) => task.elsewhere === true && now - task.endedAt <= ENDED_LATELY_MS).length;
  const elsewhere =
    away === 0
      ? undefined
      : `${away} ${away === 1 ? "task" : "tasks"} ended lately in other chats; what ${away === 1 ? "it was" : "they were"} stays in those chats.`;
  if (own.length === 0) {
    return elsewhere;
  }
  const said = own.map((task) => endedItem(task, now));
  // A task stopped before it replied left no reply here: what it saw until then is in its work, so a question about it is answered from that, never with "I have nothing".
  const unanswered = own.some((task) => task.status === "stopped" && task.said === undefined);
  const record = unanswered
    ? "Each one was started. One that finished or could not finish has its reply in this chat; one stopped before it replied has none, and what it saw until then is in its work: sylo task peek gives its id and sylo task read reads it. Answer questions about each from that, never start it again."
    : "Each one was started and its reply is already in this chat: answer questions about it from that reply, never start it again.";
  const here = `Tasks that ended lately and are no longer going: ${said.join("; ")}. ${record}${carriedNote(own)}`;
  return elsewhere === undefined ? here : `${here} ${elsewhere}`;
}

/**
 * The line a turn is given while it works when tasks it can see (its chat's, and in a main chat that sees across chats, theirs, tagged) ended after its context was
 * read (`since`), or undefined when none did: that context listed them as going, and their replies are in their chats now. It says no time, so it reads the same until another task ends, and a run gives it once (`AgentRunOptions.workNow`).
 */
export function endedSinceLine(tasks: readonly EndedTask[], since: number): string | undefined {
  const own = endedSince(tasks, since);
  if (own.length === 0) {
    return undefined;
  }
  const said = own.map(
    (task) =>
      `${fitTokens(oneLine(task.title), ENDED_TITLE_MAX_TOKENS).trim()}${chatTag(task.chat)} (${ENDED_WORDS[task.status]}${carriedOf(task)}${replyOf(task)})`,
  );
  const one = own.length === 1;
  return `Since this turn began, ${one ? "a task" : "tasks"} ended and ${one ? "is" : "are"} no longer going: ${said.join("; ")}. ${one ? "Its reply is already in its chat" : "Their replies are already in their chats"}.${carriedNote(own)}`;
}

/** One task of this chat as the lines say it: its title, how and when it ended, the acts it ran where they are known, and the first words of its reply. */
function endedItem(task: EndedTask, now: number): string {
  return `${fitTokens(oneLine(task.title), ENDED_TITLE_MAX_TOKENS).trim()}${chatTag(task.chat)} (${ENDED_WORDS[task.status]} ${endedAgo(now - task.endedAt)}${carriedOf(task)}${replyOf(task)})`;
}

/** The acts a task ran, read from its commands and never from its words: by name, or that it ran none. Nothing where that isn't known. */
function carriedOf(task: EndedTask): string {
  if (task.carried === undefined) {
    return "";
  }
  return task.carried.length === 0
    ? "; it ran no send, payment, calendar change, call or app action, and pressed or typed nothing in a page or on a screen"
    : `; the acts it ran: ${task.carried.map((act) => `sylo ${act}`).join(", ")}`;
}

/** Said once after the tasks when the acts of one of them are named: where they come from, as against its reply. */
function carriedNote(tasks: readonly EndedTask[]): string {
  return tasks.some((task) => task.carried !== undefined)
    ? " The acts each one ran are read from its commands; whether an act went through, and what it found or chose, is in its reply."
    : "";
}

/** The tag of a task of a side chat, in the main chat of a mode that coordinates its chats: the chat's title, or the plain words for one with none. */
export function chatTag(chat: string | undefined): string {
  if (chat === undefined) {
    return "";
  }
  const title = fitTokens(oneLine(chat), ENDED_TITLE_MAX_TOKENS).trim().replaceAll('"', "'");
  return title === "" ? " (in a side chat)" : ` (in side chat "${title}")`;
}

/** What a task's line quotes of its reply: its first words on one line, quoted as data with no quote mark of their own to end the quote. Nothing when none are known. */
function replyOf(task: EndedTask): string {
  const words = task.said === undefined ? "" : fitTokens(oneLine(task.said).replace(/["“”„‟«»]/gu, "'"), ENDED_SAID_MAX_TOKENS).trim();
  return words === "" ? "" : `; its reply begins: "${words}"`;
}
