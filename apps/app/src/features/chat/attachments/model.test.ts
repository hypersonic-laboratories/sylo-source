import type { AttachmentRef } from "@sylo/protocol/client/attachments";
import { describe, expect, it } from "vitest";

import { keepSent, previewOf, refsOf, resetDesk, sourceOf, useDesk } from "./desk";
import {
  attachmentLabel,
  dragCloses,
  fileCard,
  fitted,
  missingWords,
  nearby,
  noTextWords,
  pageAt,
  pictureLayout,
  splitRefs,
  startIndex,
  stepIndex,
} from "./model";

const pic = (id: string, w?: number, h?: number): AttachmentRef => ({
  id,
  kind: "image",
  name: `${id}.jpg`,
  mime: "image/jpeg",
  size: 1000,
  ...(w === undefined ? {} : { w, h }),
});
const doc = (id: string, name = "Budget.pdf", mime = "application/pdf", size = 3_400_000, pages?: number): AttachmentRef => ({
  id,
  kind: "file",
  name,
  mime,
  size,
  ...(pages === undefined ? {} : { pages }),
});

describe("a message's attachments", () => {
  it("splits pictures from files, each in order", () => {
    const refs = [pic("a"), doc("b"), pic("c"), doc("d")];
    expect(splitRefs(refs).pictures.map((r) => r.id)).toEqual(["a", "c"]);
    expect(splitRefs(refs).files.map((r) => r.id)).toEqual(["b", "d"]);
  });

  it("draws one picture in its own shape, up to 240 wide", () => {
    const { columns, tiles } = pictureLayout([pic("a", 1000, 500)]);
    expect(columns).toBe(1);
    expect(tiles[0]).toMatchObject({ width: 240, height: 120 });
    expect(pictureLayout([pic("a", 100, 50)]).tiles[0]).toMatchObject({ width: 100, height: 50 });
  });

  it("keeps a tall single picture under the height cap, in shape", () => {
    const tile = pictureLayout([pic("a", 1000, 4000)]).tiles[0];
    expect(tile?.height).toBe(300);
    expect(tile?.width).toBe(75);
  });

  it("draws a long screenshot or a panorama as a tile that can be seen and pressed, cropped, never a sliver", () => {
    // a full-page screenshot, as the device shrinks it to 2048 on its long edge
    expect(pictureLayout([pic("a", 120, 2048)]).tiles[0]).toMatchObject({ width: 75, height: 300 });
    expect(pictureLayout([pic("a", 2048, 100)]).tiles[0]).toMatchObject({ width: 240, height: 60 });
  });

  it("draws a picture of unknown size in a plain frame", () => {
    expect(pictureLayout([pic("a")]).tiles[0]).toMatchObject({ width: 240, height: 180 });
  });

  it("draws several as square tiles in two or three columns within 240", () => {
    for (const [count, columns] of [
      [2, 2],
      [3, 3],
      [4, 2],
      [5, 3],
      [6, 3],
    ] as const) {
      const layout = pictureLayout(Array.from({ length: count }, (_, i) => pic(`p${i}`, 800, 600)));
      expect(layout.columns).toBe(columns);
      const side = layout.tiles[0]?.width ?? 0;
      expect(layout.tiles.every((t) => t.width === side && t.height === side)).toBe(true);
      expect(side * columns + 4 * (columns - 1)).toBeLessThanOrEqual(240);
    }
  });

  it("makes a file's card from its kind word, size and pages", () => {
    expect(fileCard(doc("b"))).toEqual({ name: "Budget.pdf", word: "PDF", detail: "PDF · 3.4 MB" });
    expect(fileCard(doc("b", "Plan.docx", "application/octet-stream", 90_000, 1))).toEqual({ name: "Plan.docx", word: "Doc", detail: "Doc · 90 KB · 1 page" });
    expect(fileCard(doc("b", "Deck.pptx", "application/vnd.openxmlformats-officedocument.presentationml.presentation", 1_200_000, 12)).detail).toBe(
      "Slides · 1.2 MB · 12 pages",
    );
  });

  it("labels each for a screen reader", () => {
    expect(attachmentLabel(pic("a"))).toBe("Photo, a.jpg");
    expect(attachmentLabel(doc("b"))).toBe("PDF, Budget.pdf, 3.4 MB");
  });

  it("says what is missing in plain words, never leaving a tile blank", () => {
    expect(missingWords("gone")).toBe("No longer available");
    expect(missingWords("unavailable")).toBe("No preview");
    expect(missingWords("failed")).toBe("Couldn’t load");
    expect(noTextWords("unavailable")).toBe("No text to show");
    expect(noTextWords("gone")).toBe("No longer available");
    expect(noTextWords("failed")).toBe("Couldn’t open it");
  });
});

describe("the picture viewer", () => {
  const pictures = [{ id: "a" }, { id: "b" }, { id: "c" }];

  it("opens on the picture tapped", () => {
    expect(startIndex(pictures, "b")).toBe(1);
    expect(startIndex(pictures, "zzz")).toBe(0);
  });

  it("steps between pictures and stops at the ends", () => {
    expect(stepIndex(0, 3, -1)).toBe(0);
    expect(stepIndex(0, 3, 1)).toBe(1);
    expect(stepIndex(2, 3, 1)).toBe(2);
    expect(stepIndex(0, 0, 1)).toBe(0);
  });

  it("finds the page a swipe settled on", () => {
    expect(pageAt(0, 400, 3)).toBe(0);
    expect(pageAt(390, 400, 3)).toBe(1);
    expect(pageAt(5000, 400, 3)).toBe(2);
    expect(pageAt(100, 0, 3)).toBe(0);
  });

  it("closes on a long pull down or a quick flick, not a small drag", () => {
    expect(dragCloses(130, 0)).toBe(true);
    expect(dragCloses(60, 1200)).toBe(true);
    expect(dragCloses(60, 300)).toBe(false);
    expect(dragCloses(20, 2000)).toBe(false);
  });

  it("loads the full picture on screen and its neighbours", () => {
    expect(nearby(0, 3)).toEqual([0, 1]);
    expect(nearby(1, 3)).toEqual([1, 2, 0]);
    expect(nearby(0, 1)).toEqual([0]);
  });
});

describe("what was just sent", () => {
  it("remembers the local picture of each attachment for its bubble, by id", () => {
    resetDesk();
    keepSent([{ ref: pic("a", 10, 10), preview: "blob:one" }, { ref: doc("b") }]);
    expect(previewOf("a")).toBe("blob:one");
    expect(previewOf("b")).toBeUndefined();
    expect(refsOf(["b", "zzz", "a"]).map((r) => r.id)).toEqual(["b", "a"]);
  });

  it("remembers a sent file's own handle, so its bubble opens the real preview on the device that sent it, and a picture's none", () => {
    resetDesk();
    keepSent([
      { ref: doc("plan.pdf"), kind: "file", source: "file:///cache/plan.pdf" },
      { ref: pic("a", 10, 10), kind: "image", source: "file:///cache/a.jpg", preview: "blob:one" },
    ]);
    expect(sourceOf("plan.pdf")).toBe("file:///cache/plan.pdf");
    expect(sourceOf("a")).toBeUndefined();
  });

  it("lets the oldest go past its room", () => {
    resetDesk();
    for (let at = 0; at < 130; at++) keepSent([{ ref: pic(`p${at}`), preview: `blob:${at}` }]);
    expect(previewOf("p0")).toBeUndefined();
    expect(previewOf("p129")).toBe("blob:129");
    expect(Object.keys(useDesk.getState().held)).toHaveLength(120);
  });
});

describe("where a picture lies in the viewer", () => {
  const frame = { top: 64, bottom: 80, width: 400, height: 800 };

  it("is fitted whole between the chrome above and below it, centred", () => {
    // wider than the room: touches the sides, centred in the 656 between the chrome
    expect(fitted({ width: 800, height: 400 }, frame)).toEqual({ x: 0, y: 64 + (656 - 200) / 2, width: 400, height: 200 });
    // taller than the room: touches the chrome, centred across
    const tall = fitted({ width: 300, height: 1312 }, frame);
    expect(tall.height).toBe(656);
    expect(tall.y).toBe(64);
    expect(tall.x).toBeCloseTo((400 - 300 * (656 / 1312)) / 2);
  });

  it("is never larger than the room: a small picture is scaled up to it, as `contain` draws it", () => {
    const small = fitted({ width: 40, height: 20 }, frame);
    expect(small.width).toBe(400);
    expect(small.height).toBe(200);
  });

  it("falls back to the whole room for a size that is not one", () => {
    expect(fitted({ width: 0, height: 0 }, frame)).toEqual({ x: 0, y: 64, width: 400, height: 656 });
  });
});
