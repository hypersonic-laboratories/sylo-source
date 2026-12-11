// Dictation tools (Wispr Flow) paste into whatever was focused when you began talking, so the composer must hold focus or take the paste.
// Both rules are pure (no DOM globals), so they are tested in node; ./useComposerCatch.web.ts applies them to the page.

export type PasteTarget = {
  tagName?: string;
  isContentEditable?: boolean;
  /** Inside a dialog or sheet: its own paste, not the composer's. */
  inDialog?: boolean;
};

const EDITABLE = new Set(["INPUT", "TEXTAREA", "SELECT"]);

/** Does this element take typed text itself? */
export function isEditable(target: PasteTarget | null | undefined): boolean {
  if (!target) return false;
  return !!target.isContentEditable || EDITABLE.has((target.tagName ?? "").toUpperCase());
}

/** The text the composer takes from a paste, or null to leave the paste to the page. */
export function strayPasteText(o: {
  target: PasteTarget | null | undefined;
  types: ArrayLike<string> | null | undefined;
  text: string;
  /** The composer is on screen and takes words. */
  composerReady: boolean;
  defaultPrevented?: boolean;
}): string | null {
  if (o.defaultPrevented || !o.composerReady) return null;
  if (isEditable(o.target) || o.target?.inDialog) return null;
  // files and pictures have their own handler (./attachments/paste.ts)
  if (Array.from(o.types ?? []).includes("Files")) return null;
  return o.text.length > 0 ? o.text : null;
}

/** Focus the composer only where there is a keyboard to type on, and never over a field or dialog that already has it. */
export function shouldAutofocus(o: { finePointer: boolean; active: PasteTarget | null | undefined; composerReady: boolean }): boolean {
  if (!o.finePointer || !o.composerReady) return false;
  return !isEditable(o.active) && !o.active?.inDialog;
}

/** A text paste aimed at the composer, as it looked when its event fired and again once the browser's paste had finished. */
export type PasteWatch = {
  /** The text/plain the paste event carried. */
  text: string;
  /** Someone took the paste (the file handler, the stray-paste catch) or refused its beforeinput. */
  prevented: boolean;
  /** An input event said the paste went in. */
  inserted: boolean;
  /** The field's value at the paste event, and after the paste was done. */
  before: string;
  after: string;
};

/**
 * The words to put in when the browser took a text paste and then inserted nothing, or null.
 *
 * Chrome on macOS before M157 (crbug.com/568453825) drops a paste whose clipboard changed just before Cmd+V: its own clipboard-change task
 * re-mints the sequence token mid-paste, so Blink sees a "changed" clipboard and returns. The paste event carries the text, beforeinput says
 * insertFromPaste with no data and no input follows. A dictation tool that writes the pasteboard and sends Cmd+V at once hits it most.
 */
export function droppedPasteText(w: PasteWatch): string | null {
  if (w.prevented || w.inserted || w.text.length === 0) return null;
  // a browser that inserts without saying insertFromPaste still changes the field
  return w.after === w.before ? w.text : null;
}

/** The field after typing `text` over the selection start..end (clamped to the value), and where the caret goes. */
export function insertAt(value: string, start: number, end: number, text: string): { value: string; caret: number } {
  const a = Math.max(0, Math.min(start, value.length));
  const b = Math.max(a, Math.min(end, value.length));
  return { value: value.slice(0, a) + text + value.slice(b), caret: a + text.length };
}
