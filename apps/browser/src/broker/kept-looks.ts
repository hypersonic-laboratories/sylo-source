// The pictures `look` took in parts (the browser-box spec, rule 203), which `look_part` hands out: the cloud box and the person's own Chrome keep them alike.
import { encodeBase64url } from "@sylo/protocol/base64url";
import { LOOK_PART_BYTES } from "@sylo/protocol/box/ops";
import type { Looked } from "./browser.ts";
import { type RunningCall, refused } from "./calls.ts";

/** How many looks taken in parts are kept, and for how long (rule 203): a look's parts are taken right after it. */
const MAX_KEPT_LOOKS = 4;
const LOOK_KEPT_MS = 2 * 60_000;

/** The newest few looks, each kept a few minutes with the window it is of, under a look id never used twice in a start. */
export class KeptLooks {
  readonly #looks = new Map<string, { readonly bytes: Uint8Array; readonly at: number; readonly window: string }>();
  #count = 0;

  /** Keeps a look's picture and answers what rule 203 answers for it: twelve members, none of them the picture. */
  keep(window: string, tab: string, taken: Looked): string {
    const now = Date.now();
    for (const [id, each] of this.#looks) {
      if (now - each.at > LOOK_KEPT_MS) {
        this.#looks.delete(id);
      }
    }
    while (this.#looks.size >= MAX_KEPT_LOOKS) {
      const oldest = this.#looks.keys().next().value;
      if (oldest === undefined) {
        break;
      }
      this.#looks.delete(oldest);
    }
    this.#count += 1;
    const look = `k${this.#count}`;
    this.#looks.set(look, { bytes: taken.bytes, at: now, window });
    const { x, y, width, height } = taken.region;
    const size = taken.bytes.length;
    return JSON.stringify({ window, tab, x, y, width, height, w: taken.w, h: taken.h, type: "jpeg", look, size, parts: Math.ceil(size / LOOK_PART_BYTES) });
  }

  // A part of a kept look, as base64url, for a call of the window the look was of; `not_found` for a look never taken, let go of, past its time or of another
  // window, and for a part it has not. It reads nothing of a page: the checks were the look's.
  part(call: RunningCall, window: string | undefined): string {
    const kept = this.#looks.get(String(call.args.look));
    const part = Number(call.args.part);
    if (kept === undefined || Date.now() - kept.at > LOOK_KEPT_MS || kept.window !== window || (part - 1) * LOOK_PART_BYTES >= kept.bytes.length) {
      throw refused("not_found");
    }
    return encodeBase64url(kept.bytes.subarray((part - 1) * LOOK_PART_BYTES, part * LOOK_PART_BYTES));
  }

  forget(): void {
    this.#looks.clear();
  }
}
