import { t } from "@lingui/core/macro";
// The composer's rules (./Composer.tsx): what its one trailing slot offers, and what a desktop key in the field does (the slot's look is ./slot-look.ts). Apart from the views so they're tested without a screen.

/** The trailing slot: send (quiet with nothing typed, ink with words), or stop while your Sylo works. */
export type Mode = "idle" | "send" | "stop";

/** Words in the field win; then stop while your Sylo works, until you've asked it to (the square gives way at once, not a round trip later). */
export function slotMode(hasText: boolean, working: boolean, stopAsked: boolean): Mode {
  return hasText ? "send" : working && !stopAsked ? "stop" : "idle";
}

/**
 * Whether a thread's port (Remote's) takes the words in the field: never while it is `disabled` (a session that takes no words now: the field keeps its draft and
 * nothing is sent), else when there are words and what is staged is ready. `hasText` is whether it has something to send (`portHasSomething`).
 */
export function portTakes(port: { readonly disabled?: boolean; readonly attachAlone?: boolean }, hasText: boolean, stagedReady: boolean): boolean {
  return port.disabled !== true && hasText && stagedReady;
}

/** Whether a port has something to send: words, or pictures and files staged where the thread takes them with no words (`attachAlone`). */
export function portHasSomething(port: { readonly attachAlone?: boolean }, hasText: boolean, carriedCount: number): boolean {
  return hasText || (port.attachAlone === true && carriedCount > 0);
}

/** What a thread says under pictures staged with no words, when it needs words with them (`chipsNeedWords`). */
export const CHIPS_NEED_WORDS = (): string => t`Add a few words to send these here.`;

/**
 * Whether a port says pictures or files cannot go alone: they are staged and ready to go, there are no words, the thread takes pictures at all (`attaches`) and
 * is open for words, but its connection does not say `remote_attach_alone`. Send stays dimmed then, and the composer says why in one line.
 */
export function chipsNeedWords(
  port: { readonly disabled?: boolean; readonly attachAlone?: boolean },
  attaches: boolean,
  carriedCount: number,
  hasText: boolean,
): boolean {
  return attaches && carriedCount > 0 && !hasText && port.disabled !== true && port.attachAlone !== true;
}

export { type FieldKey, fieldKey } from "./field-key.ts";

/** A recording written down joins what is already in the field, one space between, and fills an empty field as it is. */
export function withWords(draft: string, words: string): string {
  return draft.trim() === "" ? words : `${draft.replace(/\s+$/u, "")} ${words}`;
}

/**
 * Whether the composer draws the "+": the main chat always does, a thread whose port takes pictures and files does, and one that takes none now (`attachOff`, its
 * reason) draws it dimmed. Only a port that says nothing of it leaves it out, so what a connection or a session's state says never makes it come and go.
 */
export function plusDrawn(port: { attach?: boolean; attachOff?: string; lead?: unknown } | undefined): boolean {
  return port === undefined || port.attach === true || port.attachOff !== undefined || port.lead !== undefined;
}
