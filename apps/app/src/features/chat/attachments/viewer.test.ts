import { ATTACH_PART_BYTES } from "@sylo/protocol/client/attachments";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { type Picked, type Prepared, Staging } from "./staging";
import { chipRowRests, pressOf } from "./viewer";

const photo = (name: string, preview: string | null = `blob:${name}`): Picked => ({
  name,
  mime: "image/jpeg",
  size: 500_000,
  kind: "image",
  source: name,
  w: 4000,
  h: 3000,
  ...(preview === null ? {} : { preview }),
});
const pdf = (name: string): Picked => ({ name, mime: "application/pdf", size: 20_000, kind: "file", source: name });

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

function composer() {
  let n = 0;
  const staging = new Staging({
    newId: () => `id${++n}`,
    takes: () => true,
    put: () => {},
    prepare: async (chip): Promise<Prepared> => ({ bytes: new Uint8Array(ATTACH_PART_BYTES).fill(1), name: chip.name, mime: chip.mime }),
    sent: () => {},
  });
  const chips = () => staging.getSnapshot().chips;
  const idOf = (name: string) => chips().find((chip) => chip.name === name)?.id ?? "";
  return { staging, chips, idOf };
}

describe("pressing a chip over the composer", () => {
  it("opens a staged picture large, while it is still queued, among the other staged pictures", async () => {
    const c = composer();
    c.staging.add([photo("a.jpg"), pdf("b.pdf"), pdf("d.pdf"), pdf("e.pdf"), photo("c.jpg")]);
    await vi.advanceTimersByTimeAsync(0);
    // four go up side by side: the fifth is still queued
    expect(c.chips().map((chip) => chip.phase)).toEqual(["uploading", "uploading", "uploading", "uploading", "queued"]);
    expect(pressOf(c.chips(), c.idOf("c.jpg"))).toEqual({
      open: "pictures",
      pictures: [
        { id: c.idOf("a.jpg"), name: "a.jpg", uri: "blob:a.jpg" },
        { id: c.idOf("c.jpg"), name: "c.jpg", uri: "blob:c.jpg" },
      ],
      startId: c.idOf("c.jpg"),
    });
  });

  it("opens a staged file's preview", () => {
    const c = composer();
    c.staging.add([pdf("plan.pdf")]);
    const pressed = pressOf(c.chips(), c.idOf("plan.pdf"));
    expect(pressed.open).toBe("file");
  });

  it("tries a failed chip again when trying again could help, and opens nothing for one that cannot", async () => {
    const c = composer();
    c.staging.add([photo("a.jpg"), photo("b.jpg")]);
    await vi.advanceTimersByTimeAsync(0);
    const [a, b] = c.chips();
    const failed = [
      { ...a, phase: "failed" as const, failure: "refused" as const },
      { ...b, phase: "failed" as const, failure: "too_big" as const },
    ];
    expect(pressOf(failed as never, c.idOf("a.jpg"))).toEqual({ open: "retry", id: c.idOf("a.jpg") });
    expect(pressOf(failed as never, c.idOf("b.jpg"))).toEqual({ open: "nothing" });
  });

  it("leaves a failed picture out of the viewer", async () => {
    const c = composer();
    c.staging.add([photo("a.jpg"), photo("b.jpg"), photo("c.jpg")]);
    await vi.advanceTimersByTimeAsync(0);
    const [a, b, d] = c.chips();
    const chips = [a, { ...b, phase: "failed" as const, failure: "refused" as const }, d];
    const pressed = pressOf(chips as never, c.idOf("c.jpg"));
    expect(pressed).toMatchObject({ open: "pictures", startId: c.idOf("c.jpg") });
    expect(pressed.open === "pictures" ? pressed.pictures.map((each) => each.name) : []).toEqual(["a.jpg", "c.jpg"]);
  });

  it("opens nothing for a picture with nothing to draw it from, or a chip that is gone", () => {
    const c = composer();
    c.staging.add([photo("a.jpg", null)]);
    expect(pressOf(c.chips(), c.idOf("a.jpg"))).toEqual({ open: "nothing" });
    expect(pressOf(c.chips(), "gone")).toEqual({ open: "nothing" });
  });
});

describe("where the chip row rests", () => {
  it("starts at the first chip when the row comes up with several at once", () => {
    expect(chipRowRests(0, 1)).toBe("start");
    expect(chipRowRests(0, 5)).toBe("start");
  });
  it("brings a chip added to a row that already shows some into view at the far end", () => {
    expect(chipRowRests(2, 3)).toBe("end");
    expect(chipRowRests(1, 4)).toBe("end");
  });
  it("leaves the row where it is when no chip was added (one changing phase, or one removed)", () => {
    expect(chipRowRests(3, 3)).toBe("stay");
    expect(chipRowRests(3, 2)).toBe("stay");
    expect(chipRowRests(0, 0)).toBe("stay");
  });
});
