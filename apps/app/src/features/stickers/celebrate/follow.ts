/**
 * The celebration follows the sticker book, and this is the one place it does: whatever stickers source this build reads (../source: the
 * live one on the chat's connection, the pretend one in the sample-data build and the dev states), its earned-and-unseen stickers are
 * queued for their celebration, the ones it says another device celebrated leave the queue, its `introduced` is the store's, and a card
 * kept tells the source they're seen (and, for the card that introduced the book, that it has been introduced). The source does the rest:
 * the live one sends `stickers_seen` until your Sylo answers (../live.ts), the pretend one marks its own book. The root host
 * (./CelebrationHost) follows the source this build reads; the onboarding walk test follows a stand-in pod with the same code.
 *
 *   const stop = followStickers(thisBuildsStickers);
 *
 * - Only a book that has reached this device counts (`ready`): a book still on its way says nothing, least of all "not introduced".
 * - A book that goes away (signed out, unlinked, or a Sylo older than the book) takes its queue with it (`resetCelebrations`): one
 *   account's stickers never play under another's, and the card on show then is never said seen to the next one.
 * - `introduced` is followed as it changes, never on every change of the book: once a card has introduced the book here, a book that
 *   arrives before your Sylo has heard so (still saying false) doesn't take it back; a book wiped (your Sylo says false again after true)
 *   does, so the next sticker introduces it again.
 * - A quit before Keep it sends nothing: the stickers are still unseen in the book, so the next launch queues them again (and the
 *   introduction is still the introduction).
 * Plain functions over the source's interface and the store, with no React, so the walk test runs it as the app does.
 */
import { isRetired } from "@sylo/protocol/client/stickers";

import type { StickersBook, StickersSource } from "../source";
import type { QueuedSticker } from "./queue";
import { celebrate, forgetCelebrated, onStickersSeen, resetCelebrations, setIntroduced } from "./store";

/** The book's stickers still waiting for a celebration: earned and not yet seen on any device, with the look each was earned in (history). */
export function unseenOf(book: StickersBook): QueuedSticker[] {
  if (!book.ready) return [];
  // a retired sticker is never celebrated: it was earned before, and stays in the book as it was
  return book.earned
    .filter((each) => !each.seen && !isRetired(each.id))
    .map((each) => ({ id: each.id, at: each.at, species: each.species, ...(each.quiet ? { quiet: true } : {}) }));
}

/** Follow `source`: queue what it says is unseen, take its `introduced` as it changes, and tell it what is kept. Returns the way to stop. */
export function followStickers(source: StickersSource): () => void {
  let introduced: boolean | undefined;
  let ready = false;
  const read = () => {
    const book = source.read();
    if (!book.ready) {
      if (ready) resetCelebrations();
      ready = false;
      introduced = undefined;
      return;
    }
    ready = true;
    if (book.introduced !== introduced) {
      introduced = book.introduced;
      setIntroduced(book.introduced);
    }
    const seen = book.earned.filter((each) => each.seen).map((each) => each.id);
    if (seen.length > 0) forgetCelebrated(seen);
    const unseen = unseenOf(book);
    if (unseen.length > 0) celebrate(unseen);
  };
  const stopSeen = onStickersSeen((ids, o) => source.markSeen(ids, o.introduced || undefined));
  const stopBook = source.subscribe(read);
  read();
  return () => {
    stopBook();
    stopSeen();
  };
}
