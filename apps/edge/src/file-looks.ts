// The picture of a person's file their Sylo is shown (`sylo files look`, the commands spec, rule 257; capability `files-look`): the bytes made a still WebP
// within a browser look's 150,000 bytes by the image engine (`Services.images`), which decodes them outside the isolate that holds the person's keys, as an
// attachment's are. Each transform asks the account's day before it is made and is booked after under `images`. What is logged is a code and a count, never a byte.
import type { FileLook, FileLooks } from "@sylo/cli/context";
import { makeLookImage, transformCostOf } from "@sylo/loop/attachment-image";
import type { ImageEngine } from "@sylo/loop/feed-image-check";
import { type Log, logEvent } from "./log.ts";
import type { SpendGuard } from "./model/spend.ts";

const ENGINE_CALL_MS = 15_000;

/** One work's looks. `guard` is the work's own `books("images")`. */
export function fileLooksFor(engine: ImageEngine | undefined, guard: () => SpendGuard, log?: Log): FileLooks {
  return {
    // A work looks as often as it likes; each look still asks the account's day in `room` and `charge`.
    take: () => true,
    room: () => {
      if (engine === undefined) {
        return "unavailable";
      }
      return guard().allows() ? "ok" : "limit";
    },
    async picture(bytes): Promise<FileLook> {
      if (engine === undefined) {
        return { ok: false, why: "unavailable" };
      }
      const spend = guard();
      const made = await makeLookImage(bytes, engine, {
        charge: () => {
          if (!spend.allows()) {
            return false;
          }
          spend.record(transformCostOf(engine), 1);
          return true;
        },
        callMs: ENGINE_CALL_MS,
      });
      (log ?? logEvent)("files.look", { ok: made.ok, transforms: made.transforms, ...(made.ok ? { size: made.data.length } : { code: made.code }) });
      if (made.ok) {
        return { ok: true, data: made.data, w: made.w, h: made.h };
      }
      switch (made.code) {
        case "not_allowed_type":
          return { ok: false, why: "not_a_picture" };
        case "budget":
          return { ok: false, why: "limit" };
        case "too_big":
          return { ok: false, why: "too_big" };
        default:
          return { ok: false, why: "unreadable" };
      }
    },
  };
}
