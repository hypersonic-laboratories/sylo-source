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
