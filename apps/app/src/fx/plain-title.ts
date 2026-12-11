// A title as every surface draws it: the words alone, on one line. A title is made by the model (a task's, a side chat's, a routine's) and no surface of
// the app shows an emoji in one (a task's emoji is its own field), nor a mark of its Markdown, nor a stray symbol at an end. Pure.
//
// This is the one display function for a title: a surface that draws a model's title says it through `titleWords`, and
// `features/things/title-surfaces.guard.test.ts` fails a title surface that draws a raw one. The washing itself is the protocol's `plainTitle`, the
// same function the producers apply where a title is made and kept, so what a producer kept and what a screen draws agree.
import { t } from "@lingui/core/macro";
import { plainTitle } from "@sylo/protocol/client/plain-title";
import { plainLine } from "./markdown";

/** What a surface draws for a title that was only a picture or a mark: it never draws a blank. */
export const UNTITLED = "Untitled";

/** `title` without emoji, Markdown marks or stray symbols, on one line, with no space at either end; "" when none of it was a word. For a caller with a fallback of its own. */
export function washedTitle(title: string): string {
  return plainTitle(plainLine(title));
}

/** `washedTitle`, and `fallback` when nothing of it was a word: the one way a surface draws a title, so none is ever empty. */
export function titleWords(title: string, fallback: string = t`Untitled`): string {
  return washedTitle(title) || fallback;
}
