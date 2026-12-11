/**
 * Dev triggers for the celebration, on any route of a dev build (the host reads them):
 *
 *   ?sticker=link-mac        that sticker (an id this build doesn't know plays as "A newer sticker")
 *   ?stickers=3              the first three of a sample run, one burst: one card with "+2 more"
 *   ?stickers=quiet          seven quiet ones: the summary card; ?stickers=quiet-2 two
 *   &first=1                 as if the book weren't introduced yet: "Your first sticker!" (the recovery words then wait
 *                            for a sticker that introduces it; quiet ones do too during onboarding, and past it are the summary that does)
 *   &pace=0                  forget the cooldown and the day's count first (bursts are paced as in the app: one card, then 90 s)
 *   &rm=1                    Reduce Motion (the calm crossfade); &rm=0 forces it off
 *
 * Each replays, even a sticker already celebrated this session. Plain data, tested (./dev.test.ts).
 */
import { STICKERS } from "@sylo/protocol/client/stickers";

import type { QueuedSticker } from "./queue";

/** A sample run: onboarding's first, then a spread of packs and finishes, then the rest of what is still awarded. */
const SAMPLE: readonly string[] = (() => {
  const lead = ["hello-connected", "hello-imported", "day-sent", "day-routine", "mem-noted", "mem-page-one", "link-mac", "day-done"];
  return [...lead, ...STICKERS.map((each) => each.id).filter((id) => !lead.includes(id))];
})();

/** The most a dev trigger queues. */
const MOST = SAMPLE.length;

/** What the dev params ask to celebrate, earned at `now` (in order, a millisecond apart). */
export function devStickers(sticker: string | undefined, stickers: string | undefined, now: number): QueuedSticker[] {
  if (sticker) return [{ id: sticker, at: now }];
  if (!stickers) return [];
  const quiet = /^quiet(?:-(\d+))?$/.exec(stickers);
  const n = quiet ? Number(quiet[1] ?? 7) : Number(stickers);
  if (!Number.isInteger(n) || n < 1) return [];
  return SAMPLE.slice(0, Math.min(n, MOST)).map((id, i) => (quiet ? { id, at: now + i, quiet: true } : { id, at: now + i }));
}
