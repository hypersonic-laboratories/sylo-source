// A title the model writes for a thing the person sees (a task, a routine, a feed post): the words alone. It goes through the protocol's one normalizer
// where the command is read, so what is kept, signed and shown is the same plain title on every screen, and a title that was only a picture is the
// model's to write again.
import { plainDashes } from "@sylo/protocol/client/plain-dashes";
import { plainTitle } from "@sylo/protocol/client/plain-title";
import { CommandError } from "./command.ts";

/** What a model wrote for a card, a task or a document, with the em dash and the en dash made plain, as its replies are (`plainDashes` with `en`), before the command's own normalizer reads it. */
export function plainTitleDashes(raw: string): string {
  return plainDashes(raw, { en: true });
}

/** `raw` as a title: no emoji, Markdown mark, stray symbol or extra space. A title with no word left is refused, so the model names the thing in words. */
export function titleFlag(raw: string, flag = "--title"): string {
  const title = plainTitle(raw);
  if (title === "") {
    throw new CommandError({
      code: "invalid_flag_value",
      message: `${flag} needs a few plain words: an emoji or a mark alone is not a title.`,
      hint: "Name the thing in words, with no emoji or Markdown. A task's emoji goes in --emoji.",
    });
  }
  return title;
}
