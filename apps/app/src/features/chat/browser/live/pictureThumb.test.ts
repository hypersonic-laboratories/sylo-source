import { describe, expect, it } from "vitest";

import type { Picture } from "@/core/browser/sealed";

import { KEEP_EVERY_MS, pictureAddress, pictureThumbs } from "./pictureThumb";

const picture = (seq: number): Picture => ({ jpeg: new Uint8Array([0xff, 0xd8, 0xff, seq]), width: 1280, height: 800, seq, doc: "d", at: 0 });

describe("the last picture of the person's own Chrome, kept as its task's still", () => {
  it("is a data address of the picture's own bytes", () => {
    expect(pictureAddress(new Uint8Array([0xff, 0xd8, 0xff, 1]))).toBe("data:image/jpeg;base64,/9j/AQ==");
  });

  it("keeps one picture, then no more for a task until the least time has passed, and a task's own", () => {
    let now = 1000;
    const kept: [string, string, number][] = [];
    const keep = pictureThumbs({ now: () => now, set: (run, uri, meta) => void kept.push([run, uri, meta.at]) });
    keep("run-1", picture(1));
    keep("run-1", picture(2));
    now += KEEP_EVERY_MS - 1;
    keep("run-1", picture(3));
    keep("run-2", picture(4));
    expect(kept.map(([run, , at]) => [run, at])).toEqual([
      ["run-1", 1000],
      ["run-2", 2999],
    ]);
    now += 1;
    keep("run-1", picture(5));
    expect(kept.at(-1)).toEqual(["run-1", pictureAddress(picture(5).jpeg), 3000]);
  });

  it("tells the picture's own size, which a list draws it in", () => {
    const metas: { w: number; h: number }[] = [];
    pictureThumbs({ now: () => 1, set: (_run, _uri, meta) => void metas.push(meta) })("run-1", picture(1));
    expect(metas).toEqual([{ at: 1, w: 1280, h: 800 }]);
  });
});
