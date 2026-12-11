// The words a person reads for a storage refusal, written once (Drive spec 5.3; D7). Every surface that says a full Drive, a file too big, an item gone, a wait or a place that is
// away takes its words from here and keeps none of its own, so the same refusal reads the same on the Drive screen, in a save, in the chat's attach chip and on a picture. A
// refusal arrives from your Sylo as a typed code (`drive_full`, `too_large`, `not_found`, `rate_limited`, `unavailable`); the frame families keep the codes they have and each
// screen maps its own to one of these five. The words say nothing of agents, bots or workers and hold no dash (`storage-words.test.ts` pins both).

/** The five codes of a storage refusal. */
import { t } from "@lingui/core/macro";

export type StorageCode = "drive_full" | "too_large" | "not_found" | "rate_limited" | "unavailable";

/** What the words need beyond the code. Sizes arrive already written ("100 MB"): this module knows no byte formatter and no screen. */
export interface StorageFacts {
  /** `drive_full`: the app that has used all the room it may, by name; none is the person's Drive. */
  readonly app?: string;
  /** `too_large`: the limit of the one item, written as a size. */
  readonly limit?: string;
  /** `unavailable`: the place that is away, by the person's own word for it. */
  readonly place?: string;
  /** `unavailable`: the place is away (connect it), else the Drive cannot be reached. */
  readonly away?: boolean;
  /** `rate_limited`: how long it will last, in seconds; the words show only past `RATE_SHOWN_AFTER_S`. */
  readonly waitS?: number;
}

/** A wait is said only when it lasts past this many seconds; a shorter one is retried quietly and shows nothing. */
export const RATE_SHOWN_AFTER_S = 30;

/** The words of a full Drive when it is the person's: the title, and what to do about it. The body differs by where the room comes from. */
export const driveFullTitle = (): string => t`Your Drive is full.`;
export const driveNearlyFullTitle = (): string => t`Your Drive is nearly full.`;
export const driveNearlyFullBody = (): string => t`Free up space so new files can be saved.`;

/** What to do about a full Drive: add Sparks where a balance carries the room past the plan, give a computer more room, or add storage. */
export function driveFullBody(options: { readonly pod?: boolean; readonly past?: boolean } = {}): string {
  if (options.past === true) {
    return t`Free up space or add Sparks.`;
  }
  return options.pod === true ? t`Free up space or give it more room.` : t`Free up space or add storage.`;
}

/** The words for a refusal, or undefined where a screen should show nothing. */
export function storageWords(code: StorageCode, facts: StorageFacts = {}): string | undefined {
  switch (code) {
    case "drive_full": {
      if (facts.app === undefined) {
        const title = driveFullTitle();
        const body = driveFullBody();
        return t`${title} ${body}`;
      }
      const app = facts.app;
      return t`${app} has used all the room it may.`;
    }
    case "too_large": {
      if (facts.limit === undefined) {
        return t`That file is too big to keep.`;
      }
      const limit = facts.limit;
      return t`That file is too big to keep (${limit} at most).`;
    }
    case "not_found":
      return undefined;
    case "rate_limited":
      return facts.waitS !== undefined && facts.waitS > RATE_SHOWN_AFTER_S ? t`Too many at once. Trying again shortly.` : undefined;
    case "unavailable": {
      if (facts.away !== true) {
        return t`Can’t reach your Drive right now.`;
      }
      const place = facts.place ?? t`another place`;
      return t`On ${place}. Connect it to open.`;
    }
  }
}

/** A few words for a chip that has little room: the same refusals, shortened. */
export function storageShort(code: StorageCode): string | undefined {
  switch (code) {
    case "drive_full":
      return t`Drive is full`;
    case "too_large":
      return t`Too big`;
    case "unavailable":
      return t`Can’t reach your Drive`;
    case "not_found":
    case "rate_limited":
      return undefined;
  }
}
