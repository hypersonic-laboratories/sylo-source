// What the page copied while the person held control, on its way to this device's clipboard, and the small word that says so. The text is held here only when
// the device would not take it yet (a web page may write the clipboard only in answer to the person's own tap): until they tap Copy, a few seconds at most.
// Never stored, logged or sent anywhere else.
import { create } from "zustand";
import type { PageCopy } from "@/core/browser/copy-gate";

export type CopyNote = "copied" | "ready" | "long";

/** How long each word stays up: "Copied" is a confirmation, "Tap to copy" waits for a tap. */
export const NOTE_MS: Readonly<Record<CopyNote, number>> = { copied: 2200, ready: 10_000, long: 3500 };

/** Writes `text` to the device's clipboard; true when it was written. A web page refuses it unless the person's tap is recent. */
export type ClipboardWriter = (text: string) => Promise<boolean>;

interface State {
  readonly note: CopyNote | undefined;
  /** Which note this is, so the same word shown twice is seen to change. */
  readonly seq: number;
}

export const useCopyNote = create<State>(() => ({ note: undefined, seq: 0 }));

let waiting: string | undefined;
/** Bumped each time the note is cleared, so a write that was under way when the hold ended does not bring its text or word back. */
let generation = 0;
let timer: ReturnType<typeof setTimeout> | undefined;

function show(note: CopyNote | undefined): void {
  clearTimeout(timer);
  useCopyNote.setState((state) => ({ note, seq: state.seq + 1 }));
  if (note !== undefined) {
    timer = setTimeout(() => clearCopyNote(), NOTE_MS[note]);
  }
}

/** The note goes, and so does any text it was holding. */
export function clearCopyNote(): void {
  generation += 1;
  waiting = undefined;
  clearTimeout(timer);
  if (useCopyNote.getState().note !== undefined) {
    useCopyNote.setState((state) => ({ note: undefined, seq: state.seq + 1 }));
  }
}

/** What the page copied reaches the clipboard now if the device lets it, else waits for the person's tap on the note. */
export async function deliverCopy(copy: PageCopy, write: ClipboardWriter): Promise<void> {
  if ("tooLong" in copy) {
    waiting = undefined;
    show("long");
    return;
  }
  const was = generation;
  const written = await write(copy.text).catch(() => false);
  if (generation !== was) {
    return;
  }
  if (written) {
    waiting = undefined;
    show("copied");
    return;
  }
  waiting = copy.text;
  show("ready");
}

/** The person tapped the note: the text it holds goes to the clipboard now, in answer to their tap. */
export async function confirmCopy(write: ClipboardWriter): Promise<void> {
  const text = waiting;
  if (text === undefined) {
    return;
  }
  const written = await write(text).catch(() => false);
  waiting = undefined;
  show(written ? "copied" : undefined);
}
