/**
 * The chat lines your Sylo writes when a model can't be reached (client protocol, rules 925 and 926). They are plain Sylo messages, so the thread draws
 * them as any message; what the app adds is the way from them to Model settings, under the line that says one is needed:
 *
 *   Having trouble reaching Claude (out of credits). Falling back to Sylo for now.     → [ Model settings › ]
 *   Having trouble reaching the model (overloaded). Try again in a moment.             → [ Model settings › ]
 *
 * Read off the line's words, which are fixed text with a provider and a reason from closed lists (apps/edge own-model.ts, packages/loop turns.ts), so
 * nothing a provider said can make a line pass for one. The recovery line ("Claude is answering again.") is a quiet message and gets no link.
 *
 * The link is only there when Model settings can help (`linksToModelSettings`): the person's own model's trouble, or Sylo stepping in for it. A line
 * about "the model" on Sylo's own model is Sylo's trouble to fix (its provider, its account), and nothing on that page changes it.
 */

/** The providers' names as the line says them (the protocol's closed list, as the app names them). */
const WHO = "Claude|OpenAI|Gemini|Grok|OpenRouter";

const FELL_BACK = new RegExp(`^Having trouble reaching (?:${WHO}) \\([^)]{1,40}\\)\\. Falling back to Sylo for now\\.$`);
const UNREACHABLE = /^Having trouble reaching (the|your) model(?: \([^)]{1,40}\))?\. [^\n]{1,160}$/;

/** Sylo stepped in for the person's model; the person's own model failed; a model failed, the person's own or Sylo's, as the line doesn't say which. */
export type ModelNotice = "fell_back" | "your_model" | "the_model";

/** Which of the model-trouble lines a message is, or undefined for any other. */
export function modelNoticeOf(text: string | undefined): ModelNotice | undefined {
  if (text === undefined) return undefined;
  const line = text.trim();
  if (FELL_BACK.test(line)) return "fell_back";
  const unreachable = UNREACHABLE.exec(line);
  if (unreachable !== null) return unreachable[1] === "your" ? "your_model" : "the_model";
  return undefined;
}

/**
 * Whether a model-trouble line gets the way to Model settings: only when the person's own model is in it, since switching back to Sylo or fixing
 * their key is theirs to do. `ownModel` is whether their settings say their own key answers; unknown reads as Sylo's.
 */
export function linksToModelSettings(notice: ModelNotice | undefined, ownModel: boolean): boolean {
  return notice === "fell_back" || notice === "your_model" || (notice === "the_model" && ownModel);
}
