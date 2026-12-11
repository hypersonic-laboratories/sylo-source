/**
 * The box for your words on the call screen. Its purpose is never worked out from what the person does with the keyboard; it is one of two
 * things, and the person's own action chooses:
 *
 *   - a private note to your Sylo. This is what the box always is. Nothing typed in it, however it arrives (keys, paste, dictation, cut and
 *     paste back) and whatever the call is doing meanwhile, ever reaches the business.
 *   - an answer to the business's question, only after the person taps "Type an answer" on that question's own block. The box then shows, in full
 *     and unmistakably, that it is an answer to that question, and it turns back into a note after that one send, when the person goes back
 *     to a note, or when the question closes.
 *
 *   const here: Place = { call: held.call.callId, ask: card.ask?.id };   // the call on screen, and the question it holds
 *   const box = settle(typed, here);                                      // the box as it is for THIS call and question
 *   setBox(typing(box, text, here));                                      // the words change, never the purpose
 *   setBox(answering(box, here));                                         // "Type an answer" on the question's block
 *   const next = send(box, here, { answer, tell });                       // on send: the box after, with every word delivered or kept
 *   const cue = cueOf(box, here, sylo);                                   // the line shown over the box
 *
 * An answer is bound to its call and its question number together (numbers restart on every call, so a number alone names nothing). Words
 * are never lost and never sent to the business by accident:
 *   - an answer whose question is gone when it is sent (the chat no longer holds it) goes to your Sylo as a note, and the box says so;
 *   - an answer whose question closes, or whose call leaves the screen, while it is being written falls back into the note, kept in the box,
 *     and the box says so;
 *   - a note typed on a call that is no longer on screen stays in the box as a note for the call that is, and the box says so;
 *   - words over the limit are held, never cut: the box says to shorten them, and sends nothing until they are.
 */

import { t } from "@lingui/core/macro";
import { i18n } from "@/i18n";

/** The answer being written: the call and the question it is for, and its words. */
export type Answer = { readonly call: string; readonly ask: number; readonly text: string };
/** The call on screen, and the question it holds (its number within the call; they restart at 1 on every call). */
export type Place = { readonly call: string; readonly ask: number | undefined };
/** What the box has to say about where its words are: one line, until the words go or are emptied. */
export type Notice =
  /** An answer's question closed while it was written: the words are now a note. */
  | "passed"
  /** The call on screen changed while words were in the box: they are now a note for the new one. */
  | "moved"
  /** An answer was sent after its question went: the words went to your Sylo as a note. */
  | "told";
export type Box = {
  /** The call the note was typed on. */
  readonly call: string | null;
  /** The private note being written. */
  readonly note: string;
  /** The answer being written, once the person chose to answer; otherwise null and the box is a note. */
  readonly answer: Answer | null;
  readonly notice: Notice | null;
};
export type Mode = "note" | "answer";

export const EMPTY: Box = { call: null, note: "", answer: null, notice: null };
/** The most a note holds, and an answer (the protocol's limits, rules 704 and 706, in characters). */
export const NOTE_MAX = 500;
export const ANSWER_MAX = 1000;

const length = (text: string) => [...text.trim()].length;
const join = (a: string, b: string) => (a.trim() === "" ? b : b.trim() === "" ? a : `${a.replace(/\s+$/, "")} ${b.trim()}`);

/**
 * The box as it is for the call and question on screen. An answer whose call or question is not the one on screen is not an answer any
 * more: its words fall back into the note, kept. A note typed on another call stays, for this one. Either way the box says so.
 */
export function settle(box: Box, place: Place): Box {
  let { note, answer, notice } = box;
  const moved = box.call !== null && box.call !== place.call && (note.trim() !== "" || (answer !== null && answer.text.trim() !== ""));
  if (answer !== null && (answer.call !== place.call || answer.ask !== place.ask)) {
    if (answer.text.trim() !== "") {
      note = join(note, answer.text);
      notice = answer.call !== place.call ? "moved" : "passed";
    }
    answer = null;
  }
  if (moved) notice = "moved";
  else if (notice === "told" && box.call !== place.call) notice = null;
  if (note.trim() === "" && answer === null && notice !== "told") notice = null;
  if (box.call === place.call && answer === box.answer && note === box.note && notice === box.notice) return box;
  return { call: place.call, note, answer, notice };
}

/** What the box is now: the answer to the open question, or a note. */
export function modeOf(box: Box, place: Place): Mode {
  return settle(box, place).answer === null ? "note" : "answer";
}

/** The words the box shows: the answer while one is being written, else the note. */
export function textOf(box: Box, place: Place): string {
  const own = settle(box, place);
  return own.answer === null ? own.note : own.answer.text;
}

/** The person chose to answer the question that is open: the box becomes an answer to it, empty, its own words apart from the note's. */
export function answering(box: Box, place: Place): Box {
  const own = settle(box, place);
  if (place.ask === undefined) return own;
  if (own.answer !== null) return own;
  return { ...own, answer: { call: place.call, ask: place.ask, text: "" }, notice: null };
}

/** The person chose not to answer after all: any words written for the answer are kept, as part of the note. */
export function noteAgain(box: Box, place: Place): Box {
  const own = settle(box, place);
  if (own.answer === null) return own;
  return { ...own, note: join(own.note, own.answer.text), answer: null, notice: null };
}

/** The box after its text changes, by key, cut, paste or dictation alike: the words change, never the purpose. */
export function typing(box: Box, text: string, place: Place): Box {
  const own = settle(box, place);
  const notice = own.notice === "told" || text.trim() === "" ? null : own.notice;
  if (own.answer !== null) return { ...own, answer: { ...own.answer, text }, notice };
  return { ...own, note: text, notice };
}

/** What a send would do right now: nothing (nothing to send, or too long to send), a note, or an answer to the open question. */
export function route(
  box: Box,
  place: Place,
): { readonly to: "note"; readonly words: string } | { readonly to: "answer"; readonly words: string; readonly ask: number } | undefined {
  const own = settle(box, place);
  if (own.answer !== null) {
    const words = own.answer.text.trim();
    return words && length(words) <= ANSWER_MAX ? { to: "answer", words, ask: own.answer.ask } : undefined;
  }
  const words = own.note.trim();
  return words && length(words) <= NOTE_MAX ? { to: "note", words } : undefined;
}

/** What a send reaches. `answer` says whether the chat still held that question and took the words. */
export type Outlets = {
  readonly answer: (words: string, ask: number) => boolean;
  readonly tell: (words: string) => void;
};

/**
 * Sends the box and returns the box after. An answer goes only for the very question it was written for. If the chat has no such question
 * by now, the words go to your Sylo as a note and the box says so; if they are too long for a note they are kept in the box, to be shortened.
 * After a send the box is a note again.
 */
export function send(box: Box, place: Place, outlets: Outlets): Box {
  const own = settle(box, place);
  const sending = route(own, place);
  if (!sending) return own;
  if (sending.to === "note") {
    outlets.tell(sending.words);
    return { ...own, note: "", notice: null };
  }
  if (outlets.answer(sending.words, sending.ask)) return { ...own, answer: null, notice: null };
  // the question went between the screen and the send
  if (length(sending.words) > NOTE_MAX) return { ...own, note: join(own.note, sending.words), answer: null, notice: "passed" };
  outlets.tell(sending.words);
  return { ...own, answer: null, notice: "told" };
}

/** What the box says over itself. `warn`: words that cannot be sent as they are (too long) or that changed where they are going. */
export type Cue = { readonly mode: Mode; readonly words: string; readonly warn: boolean };

/** The line over the box while it holds a line (words, an answer being written, or something to say), in full: the placeholder is hidden behind the words. */
export function cueOf(box: Box, place: Place, sylo: string): Cue | undefined {
  const own = settle(box, place);
  const mode: Mode = own.answer === null ? "note" : "answer";
  const text = mode === "answer" ? (own.answer?.text ?? "") : own.note;
  const limit = mode === "answer" ? ANSWER_MAX : NOTE_MAX;
  if (length(text) > limit) {
    const amount = i18n.number(limit);
    return {
      mode,
      warn: true,
      words:
        mode === "answer"
          ? t`That is over ${amount} characters. Shorten it to send the answer.`
          : t`A note holds ${limit} characters, and this is longer. Shorten it to send it to ${sylo}.`,
    };
  }
  if (own.notice === "told") return { mode, warn: true, words: t`That question had passed. Your words went to ${sylo} as a private note.` };
  if (mode === "answer") return { mode, warn: false, words: t`Your answer to the question above. ${sylo} tells them.` };
  if (own.notice === "passed") return { mode, warn: true, words: t`That question has passed. Your words are kept here as a private note to ${sylo}.` };
  if (own.notice === "moved") return { mode, warn: true, words: t`The call on screen changed. Your words are now a private note for this call.` };
  if (text.trim() === "") return undefined;
  return { mode, warn: false, words: t`Private note. Only ${sylo} hears this.` };
}

/** What a screen reader has last been told about the box. */
export type Heard = { readonly mode: Mode; readonly notice: Notice | null };

/** What the box is, for a screen reader: its mode and the one line it has about where words went. */
export function heardOf(box: Box, place: Place): Heard {
  const own = settle(box, place);
  return { mode: own.answer === null ? "note" : "answer", notice: own.notice };
}

/**
 * What to say aloud now that the box is as it is, given what was last said: nothing while the person just types, but a new notice (the
 * question passed, the call changed, the answer went as a note) and a change of mode (into an answer, or back to a note) are said, once,
 * in the same words the box shows. iOS does not read a live region, so the screen says these through `announce`.
 */
export function saying(prev: Heard, box: Box, place: Place, sylo: string): string | undefined {
  const now = heardOf(box, place);
  const cue = cueOf(box, place, sylo);
  if (now.notice !== null && now.notice !== prev.notice) return cue?.words;
  if (now.mode !== prev.mode) return now.mode === "answer" ? cue?.words : t`Back to a private note. Only ${sylo} hears this.`;
  return undefined;
}
