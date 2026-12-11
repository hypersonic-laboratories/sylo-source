/**
 * Whether what the person just sent is a reply from Muse to the app's own prompt, or a message for their Sylo. Pure, and run on this device before
 * anything is sent.
 *
 *   classifyPaste(text, { now, importCardShown, assistantOpenedAt })   // "import" | "ask" | "message"
 *
 * A send is a message: what a typed text says (its length, its lists, its words) never takes it out of the chat. The one thing read is a format
 * the app's own prompt defines: Muse's reply starts each memory file at a line like `=== ~/MEMORY.md ===` (`MUSE_FILE`), which nothing a person
 * types for their Sylo is written with. A text that holds one is imported with context (the Import card is in the conversation, or an AI app was
 * opened from here in the last 30 minutes) and asked about without. Any other text goes to the chat as it was typed; a dump from another app
 * is brought in from the Import card.
 */
export type PasteClass = "import" | "ask" | "message";

export type PasteContext = {
  /** The time now (ms). */
  now: number;
  /** An Import card is in the conversation on screen. */
  importCardShown?: boolean;
  /** When an AI app was last opened from here (features/mepedia/assistant-apps `assistantAppOpenedAt`), if it was. */
  assistantOpenedAt?: number;
};

/** How long after opening an AI app a paste is read as coming back from it. */
export const CONTEXT_MS = 30 * 60_000;

/** What the check saw, for the tests and for anyone asking why. */
export type PasteReading = {
  verdict: PasteClass;
  context: boolean;
  /** It holds the start of one of Muse's memory files, which its prompt asks for (`MUSE_FILE`). */
  files?: true;
};

export function classifyPaste(text: string, ctx: PasteContext): PasteClass {
  return readPaste(text, ctx).verdict;
}

export function pasteContext(ctx: PasteContext): boolean {
  if (ctx.importCardShown === true) return true;
  const opened = ctx.assistantOpenedAt;
  return opened !== undefined && ctx.now >= opened && ctx.now - opened <= CONTEXT_MS;
}

export function readPaste(text: string, ctx: PasteContext): PasteReading {
  const context = pasteContext(ctx);
  if (MUSE_FILE.test(text.trim())) return { verdict: context ? "import" : "ask", context, files: true };
  return { verdict: "message", context };
}

/**
 * The line Muse's prompt asks it to write where each file starts: `=== ~/MEMORY.md ===`, `=== ~/memory/2026-10-19.md ===`, `=== ~/docs/memory.md ===`.
 * Only a path of Markdown in its home directory counts, with the marks Muse's own formatting may put round the line.
 */
export const MUSE_FILE = /^[\s*_`>#]*={3}[ \t]*~\/[\w.\-/ ]{1,120}\.md[ \t]*={3}[\s*_`]*$/mu;
