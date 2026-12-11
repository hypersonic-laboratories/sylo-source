/**
 * How a sticker moment is shown, as data (./moment.test.ts). A sticker earned by finished work (the Everyday pack: a task done, an email
 * sent, a purchase made) arrives while the person is reading the reply they waited for, so it is a small note (the app's own Banner, from the
 * top, away from the reply and the composer; ./CelebrationNote): it never dims, blurs or locks the app under it, and lets go by itself. Every other moment (the guide's hello,
 * a connected Mac, a Mepedia page, the summary of what was earned while away) is the card (./Celebration), which asks for the whole screen.
 */
import { t } from "@lingui/core/macro";
import { stickerFor } from "@sylo/protocol/client/stickers";

import { CELEBRATION_WORDS, wordsFor } from "../../../core/stickers/words";
import { type Show, showStickers } from "./queue";

export type Presentation = "card" | "note";

/** What a moment is shown as: a note when finished work is in it, the card for the rest. */
export function presentationOf(show: Show): Presentation {
  if (show.kind === "summary") return "card";
  return showStickers(show).some((each) => stickerFor(each.id)?.pack === "everyday") ? "note" : "card";
}

/** Whether the app under the moment is blurred, hidden from screen readers and inert: the card does, the note never. */
export function coversApp(showing: { readonly presentation: Presentation } | null): boolean {
  return showing !== null && showing.presentation === "card";
}

/** What the note says: the small word over it (the first said first, the rest counted) and its one line, the sticker's own. */
export function noteWords(show: Show): { readonly label: string; readonly title: string } {
  if (show.kind === "summary") return { label: CELEBRATION_WORDS.first, title: "" };
  const { line } = wordsFor(show.sticker.id, "earned");
  const label = show.first ? CELEBRATION_WORDS.first : t`New sticker`;
  if (show.kind !== "fan") return { label, title: line };
  const more = show.rest.length;
  return { label: show.first ? t`${label} Plus ${more} more` : t`${label} and ${more} more`, title: line };
}
