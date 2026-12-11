// biome-ignore-all lint/security/noSecrets: Spanish and Korean words, not secrets.
import { type Voice, voiceOf } from "./proactive-words.ts";

/** What blocked a task, as a class the message is written from; "other" when no refusal says. Never a code, and never the task's or a device's words. */
export type BlockerClass = "mac_in_use" | "signed_out" | "declined" | "site_blocked" | "unavailable" | "other";

/** The next step a failed task's message ends with, one fixed line per class and language: never the task's or a device's words. */
const NEXT_STEP: Readonly<Record<Voice, Readonly<Record<BlockerClass, string>>>> = Object.freeze({
  en: {
    mac_in_use: "I'll do it as soon as you step off your Mac.",
    signed_out: "It needs you signed in there first.",
    site_blocked: "The site wouldn't load, so it's worth another go later.",
    unavailable: "It couldn't get started just now. Say the word and I'll try again.",
    declined: "Say the word and I'll try again.",
    other: "Say the word and I'll try again.",
  },
  es: {
    mac_in_use: "Lo haré en cuanto te alejes de tu Mac.",
    signed_out: "Necesita que inicies sesión allí primero.",
    site_blocked: "El sitio no cargó, así que vale la pena probar de nuevo más tarde.",
    unavailable: "No pudo arrancar ahora mismo. Dime y lo intento de nuevo.",
    declined: "Dime y lo intento de nuevo.",
    other: "Dime y lo intento de nuevo.",
  },
  ko: {
    mac_in_use: "Mac에서 손을 떼시면 바로 할게요.",
    signed_out: "거기에 먼저 로그인이 필요해요.",
    site_blocked: "사이트가 열리지 않았어요. 나중에 다시 해 보는 게 좋겠어요.",
    unavailable: "지금은 시작되지 않았어요. 말씀해 주시면 다시 해 볼게요.",
    declined: "말씀해 주시면 다시 해 볼게요.",
    other: "말씀해 주시면 다시 해 볼게요.",
  },
});

const LEAD: Readonly<Record<Voice, (title: string) => string>> = Object.freeze({
  en: (title) => `I couldn't finish ${title}.`,
  es: (title) => `No pude terminar ${title}.`,
  ko: (title) => `"${title}" 작업을 끝내지 못했어요.`,
});

/** What a failed conversation turn did not finish, where there is no task title to name: "that". */
const TURN_LEAD: Readonly<Record<Voice, string>> = Object.freeze({
  en: "I couldn't finish that.",
  es: "No pude terminar eso.",
  ko: "그 일을 끝내지 못했어요.",
});

const TITLE_MOST = 80;

/** A task's title as the object of "I couldn't finish": one line, no stop of its own (it would add a sentence), the first word in lower case when it is an ordinary one. */
function titleInSentence(title: string, voice: Voice): string {
  const line = title
    .replace(/\s+/gu, " ")
    .replace(/[.!?…]+(?=\s|$)/gu, "")
    .trim();
  const cut = line.length > TITLE_MOST ? `${line.slice(0, TITLE_MOST - 1).trimEnd()}…` : line;
  return voice === "en" ? cut.replace(/^(\p{Lu})(\p{Ll}+)(?=\s|$)/u, (_, first: string, rest: string) => `${first.toLowerCase()}${rest}`) : cut;
}

/**
 * Lab's message for a task that ended not done: what is not done and one next step for the class of what blocked it, two sentences, written here and never by the
 * model. No source is named under it: it is not a reply the writer reads.
 */
export function failureMessage(title: string, blocker: BlockerClass, language?: string): string {
  const voice = voiceOf(language);
  const named = titleInSentence(title, voice);
  const lead = LEAD[voice](named);
  return `${lead} ${NEXT_STEP[voice][blocker]}`;
}

/**
 * Lab's message for a conversation turn that tried a browser or Mac command and could not finish it: the same two sentences as a task's, written here and never by
 * the model. No source is named under it.
 */
export function turnFailureMessage(blocker: BlockerClass, language?: string): string {
  const voice = voiceOf(language);
  return `${TURN_LEAD[voice]} ${NEXT_STEP[voice][blocker]}`;
}

/** The class of a command error by its code, set once where a result is made (`SyloToolDetails.blocker`): by the code the command answered with, never by the words of its text. */
const BLOCKER_OF_CODE: Readonly<Record<string, BlockerClass>> = Object.freeze({
  person_active: "mac_in_use",
  held: "mac_in_use",
  hand_over: "signed_out",
  code_required: "signed_out",
  missing_code: "signed_out",
  signed_out: "signed_out",
  declined: "declined",
  not_allowed: "declined",
  browser_unreachable: "unavailable",
  load_failed: "site_blocked",
  blocked: "site_blocked",
  timeout: "site_blocked",
  unavailable: "unavailable",
  box_unavailable: "unavailable",
  needs_permission: "unavailable",
  paused: "unavailable",
  locked: "unavailable",
  failed: "other",
  internal_error: "other",
  interrupted: "other",
});

/** The class a command's error code stands for, or undefined when it is not the tool failing (a wrong flag, a missing item, a stale reference). */
export function blockerOfCode(code: string | undefined): BlockerClass | undefined {
  return code === undefined ? undefined : BLOCKER_OF_CODE[code];
}

/** The tools a failure is read for: a task started with one reads only its commands, any other work reads all three families. */
export type FailureTool = "browser" | "mac" | "computer";
const TOOLS: ReadonlySet<string> = new Set<FailureTool>(["browser", "mac", "computer"]);

/** One command of a turn or a task as `failureOf` reads it: its action ("browser click"), whether it came back an error, and the class its code stands for. */
export interface CommandOutcome {
  readonly action: string;
  readonly error: boolean;
  readonly blocker?: BlockerClass | undefined;
}

interface ToolResultLike {
  readonly role: "toolResult";
  readonly isError: boolean;
  readonly details?: unknown;
}

function isToolResult(message: { readonly role: string }): message is ToolResultLike {
  return message.role === "toolResult";
}

/** The commands among a conversation's messages, as `failureOf` reads them: one per result, with the action and the blocker class its details carry. The one reading a turn and a task share. */
export function commandsOf(messages: readonly { readonly role: string }[]): CommandOutcome[] {
  return messages.filter(isToolResult).map((message) => {
    const details = typeof message.details === "object" && message.details !== null ? message.details : undefined;
    const action: unknown = details === undefined ? undefined : Reflect.get(details, "action");
    const blocker: unknown = details === undefined ? undefined : Reflect.get(details, "blocker");
    return {
      action: typeof action === "string" ? action : "",
      error: message.isError,
      blocker: typeof blocker === "string" && blocker in NEXT_STEP.en ? (blocker as BlockerClass) : undefined,
    };
  });
}

const toolOf = (command: CommandOutcome): string => command.action.split(" ", 1)[0] ?? "";

/**
 * The class that blocked work that ended on a failure, read from the fields its commands carry. A task started with a tool (`tool`) failed when one of that tool's commands came back an error
 * with a class and none of that tool's commands worked in the whole run, whatever other commands did. A turn, and a task with no tool, failed when the last command of the three tools came back
 * an error with a class and no command worked after it. The one function that decides, for a turn and for a task.
 */
export function failureOf(commands: readonly CommandOutcome[], tool?: FailureTool): BlockerClass | undefined {
  if (tool !== undefined) {
    const own = commands.filter((each) => toolOf(each) === tool);
    return own.some((each) => !each.error) ? undefined : own.findLast((each) => each.error && each.blocker !== undefined)?.blocker;
  }
  const last = commands.findLastIndex((each) => TOOLS.has(toolOf(each)));
  const failing = commands[last];
  if (failing === undefined || !failing.error || failing.blocker === undefined) {
    return undefined;
  }
  return commands.slice(last + 1).some((each) => !each.error) ? undefined : failing.blocker;
}
