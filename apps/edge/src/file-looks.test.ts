// A picture file made the one the model is shown (`sylo files look`, the commands spec, rule 257): one transform by the image engine within a browser look's 150,000
// bytes, a second smaller one when the first is over, each asked of the account's day before it is made and booked after at the engine's price; no engine, no look;
// and what is logged is a code and counts, never a byte.

import { FILE_LOOKS_A_RUN } from "@sylo/cli/context";
import { transformCostOf } from "@sylo/loop/attachment-image";
import { webpChunks } from "@sylo/loop/feed-image-check";
import { describe, expect, it } from "vitest";
import { fileLooksFor } from "./file-looks.ts";
import { fakeImages } from "./images.ts";
import type { SpendGuard } from "./model/spend.ts";
import { pictureBytes } from "./test-image-engine.ts";

interface Guard extends SpendGuard {
  readonly booked: { usd: number; calls: number | undefined }[];
}

function guard(room = Number.POSITIVE_INFINITY): Guard {
  const booked: { usd: number; calls: number | undefined }[] = [];
  return {
    booked,
    allows: () => booked.length < room,
    record: (usd, calls) => {
      booked.push({ usd, calls });
    },
  };
}

describe("the picture of a file", () => {
  it("is one still WebP with nothing of the file but its pixels, its one transform asked of the day first and booked at the engine's price", async () => {
    const engine = fakeImages();
    const spend = guard();
    const logged: { event: string; fields: object }[] = [];
    const looks = fileLooksFor(
      engine,
      () => spend,
      (event, fields) => logged.push({ event, fields }),
    );
    const look = await looks.picture(pictureBytes("rotatedJpeg"));
    expect(look.ok).toBe(true);
    if (!look.ok) {
      return;
    }
    expect(look.data.length).toBeLessThanOrEqual(150_000);
    expect(webpChunks(look.data)?.filter((chunk) => ["EXIF", "XMP ", "ICCP"].includes(chunk))).toEqual([]);
    expect(engine.transforms).toEqual([expect.objectContaining({ width: 1280, quality: 75 })]);
    expect(spend.booked).toEqual([{ usd: transformCostOf(engine), calls: 1 }]);
    expect(logged).toEqual([{ event: "files.look", fields: { ok: true, transforms: 1, size: look.data.length } }]);
  });

  it("is made once more at 1024 pixels when the first is over 150,000 bytes, each transform booked", async () => {
    const engine = fakeImages({ payload: (width) => (width === 1280 ? 160_000 : 4000) });
    const spend = guard();
    const look = await fileLooksFor(
      engine,
      () => spend,
      () => undefined,
    ).picture(pictureBytes("jpeg"));
    expect(look.ok).toBe(true);
    expect(engine.transforms.map((each) => each.width)).toEqual([1280, 1024]);
    expect(spend.booked).toHaveLength(2);
    const over = fakeImages({ payload: () => 160_000 });
    expect(
      await fileLooksFor(
        over,
        () => guard(),
        () => undefined,
      ).picture(pictureBytes("jpeg")),
    ).toEqual({ ok: false, why: "too_big" });
  });

  it("makes nothing when the day has no room, and nothing where there is no engine", async () => {
    const engine = fakeImages();
    const spend = guard(0);
    expect(
      await fileLooksFor(
        engine,
        () => spend,
        () => undefined,
      ).picture(pictureBytes("jpeg")),
    ).toEqual({ ok: false, why: "limit" });
    expect(engine.transforms).toEqual([]);
    expect(spend.booked).toEqual([]);
    expect(
      await fileLooksFor(
        undefined,
        () => guard(),
        () => undefined,
      ).picture(pictureBytes("jpeg")),
    ).toEqual({ ok: false, why: "unavailable" });
  });

  it("refuses bytes that are no picture before the engine sees them, and a picture the engine can't read, logging only the code", async () => {
    const engine = fakeImages();
    const logged: object[] = [];
    const looks = fileLooksFor(
      engine,
      () => guard(),
      (_event, fields) => logged.push(fields),
    );
    expect(await looks.picture(new TextEncoder().encode("%PDF-1.7 not a picture"))).toEqual({ ok: false, why: "not_a_picture" });
    expect(engine.infos).toEqual([]);
    expect(
      await fileLooksFor(
        fakeImages({ failTransform: true }),
        () => guard(),
        () => undefined,
      ).picture(pictureBytes("jpeg")),
    ).toEqual({
      ok: false,
      why: "unreadable",
    });
    expect(logged).toEqual([{ ok: false, transforms: 0, code: "not_allowed_type" }]);
  });
});

describe("what a work may look at", () => {
  it("takes any number of looks, while each still asks the account's day", () => {
    const open = guard(0);
    const looks = fileLooksFor(fakeImages(), () => open);
    for (let at = 0; at < FILE_LOOKS_A_RUN + 3; at++) {
      expect(looks.take()).toBe(true);
    }
    expect(looks.room()).toBe("limit");
  });

  it("says before the file is opened whether the day has room, and that there is none without an engine, booking nothing", () => {
    const spend = guard(0);
    expect(fileLooksFor(fakeImages(), () => spend).room()).toBe("limit");
    expect(fileLooksFor(fakeImages(), () => guard()).room()).toBe("ok");
    expect(fileLooksFor(undefined, () => guard()).room()).toBe("unavailable");
    expect(spend.booked).toEqual([]);
  });

  it("refuses a photo over 40 megapixels as too big, never as damaged, before any transform", async () => {
    const engine = fakeImages({ size: { width: 10_000, height: 5_000 } });
    expect(await fileLooksFor(engine, () => guard()).picture(pictureBytes("jpeg"))).toEqual({ ok: false, why: "too_big" });
    expect(engine.transforms).toEqual([]);
  });
});
