// The storage in five parts as the screens take it: the parts always add up to what is used, a gap goes to Other, a frame that names more than is used is not
// drawn, the apps come largest first, and a Drive is nearly full from nine tenths.
import { describe, expect, it } from "vitest";

import { appTotal, DRIVE_CLASSES, readBreakdown, roomOf, withBreakdown } from "./drive-usage.ts";

const parts = (files: number, photos: number, apps: number, memory: number, other: number) =>
  DRIVE_CLASSES.map((cls, i) => ({ class: cls, bytes: [files, photos, apps, memory, other][i] }));
const sum = (list: readonly { bytes: number }[] | undefined) => (list ?? []).reduce((n, p) => n + p.bytes, 0);

describe("the five parts", () => {
  it("are the frame's, in the bar's order, adding up to used", () => {
    const got = readBreakdown({ parts: parts(1, 2, 3, 4, 5), apps: [] }, 15);
    expect(got?.parts.map((p) => p.class)).toEqual([...DRIVE_CLASSES]);
    expect(sum(got?.parts)).toBe(15);
  });

  it("put what no part names in Other, so the bar never claims less than used", () => {
    const got = readBreakdown({ parts: parts(1, 2, 3, 4, 5) }, 20);
    expect(got?.parts.at(-1)).toEqual({ class: "other", bytes: 10 });
    expect(sum(got?.parts)).toBe(20);
  });

  it("are dropped when they name more than used (the screens then show the one bar)", () => {
    expect(readBreakdown({ parts: parts(1, 2, 3, 4, 5) }, 14)).toBeUndefined();
  });

  it("are absent from a Sylo that sent none", () => {
    expect(readBreakdown({}, 10)).toBeUndefined();
    expect(withBreakdown({ used: 10, limit: 100 }, {})).toEqual({ used: 10, limit: 100 });
  });

  it("tell that the documents are held in the Drive only for the word true (docs_in_drive)", () => {
    expect(withBreakdown({ used: 10, limit: 100 }, { docsInDrive: true })).toEqual({ used: 10, limit: 100, docsInDrive: true });
    expect(withBreakdown({ used: 10, limit: 100 }, { docsInDrive: "yes" })).toEqual({ used: 10, limit: 100 });
  });

  it("take a class once, put a missing one at zero and ignore one they do not know", () => {
    const got = readBreakdown(
      {
        parts: [
          { class: "files", bytes: 4 },
          { class: "files", bytes: 6 },
          { class: "bogus", bytes: 9 },
          { class: "apps", bytes: -3 },
        ],
      },
      10,
    );
    expect(got?.parts.map((p) => p.bytes)).toEqual([10, 0, 0, 0, 0]);
  });
});

describe("the apps", () => {
  it("come largest first, and a line that is not numbers and a name is left out", () => {
    const got = readBreakdown(
      {
        parts: parts(0, 0, 100, 0, 0),
        apps: [
          { app: "small", files: 1, data: 1, count: 1 },
          { app: "big", files: 60, data: 30, count: 9 },
          { app: "", files: 1, data: 1, count: 1 },
          { app: "bad", files: "x", data: 1, count: 1 },
        ],
      },
      100,
    );
    expect(got?.apps.map((a) => a.app)).toEqual(["big", "small"]);
    expect(appTotal(got?.apps[0] ?? { app: "", files: 0, data: 0, count: 0 })).toBe(90);
  });
});

describe("the places a Pod gives its room from", () => {
  it("are read when whole and left out when not", () => {
    const got = readBreakdown(
      {
        parts: parts(0, 0, 0, 0, 5),
        places: [
          { id: "disk", kind: "disk", role: "store", used: 5, capacity: 100, state: "ready", name: "This Mac" },
          { id: "x", kind: "tape", role: "store", used: 1, capacity: 1, state: "ready" },
        ],
      },
      5,
    );
    expect(got?.places).toEqual([{ id: "disk", kind: "disk", role: "store", used: 5, capacity: 100, state: "ready", name: "This Mac" }]);
  });
});

describe("the room that is left", () => {
  it("is ok, nearly full from nine tenths, and full at the limit", () => {
    expect(roomOf(50, 100)).toBe("ok");
    expect(roomOf(89, 100)).toBe("ok");
    expect(roomOf(90, 100)).toBe("near");
    expect(roomOf(99, 100)).toBe("near");
    expect(roomOf(100, 100)).toBe("full");
    expect(roomOf(120, 100)).toBe("full");
    expect(roomOf(0, 100)).toBe("ok");
  });
});
