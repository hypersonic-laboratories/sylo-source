// The Drive's breakdown (client protocol, rule 780): five parts that always add up to what is counted, however the claims fall, a class for every kind of
// record the store writes, and the app a task's storage belongs to.
import { DRIVE_CLASSES, MEMORY_KINDS } from "@sylo/protocol/client/drive";
import { describe, expect, it } from "vitest";
import { APP_KV_KIND } from "../sealed-app-kv.ts";
import { recordKinds } from "../sealed-store.ts";
import { appLines, appsTotal, classOfMedia, driveAppOf, driveParts, OTHER_KINDS, withAppData } from "./drive-usage.ts";

/** A small deterministic stream of numbers, so the cases below are the same on every run. */
function sequence(seed: number): () => number {
  let state = seed;
  return () => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    return state;
  };
}

describe("the parts of the bar", () => {
  it("add up to what is counted, in the bar's order, whatever each part claims", () => {
    const next = sequence(7);
    for (let round = 0; round < 500; round++) {
      const used = next() % 5_000_000_000;
      const claims = { files: next() % 3_000_000_000, photos: next() % 3_000_000_000, apps: next() % 3_000_000_000, memory: next() % 3_000_000_000 };
      const parts = driveParts(used, claims);
      expect(parts.map((part) => part.class)).toEqual([...DRIVE_CLASSES]);
      expect(parts.reduce((sum, part) => sum + part.bytes, 0)).toBe(used);
      expect(parts.every((part) => Number.isInteger(part.bytes) && part.bytes >= 0)).toBe(true);
    }
  });

  it("gives each part what it claims while the claims fit, and the rest to Other", () => {
    expect(driveParts(1000, { files: 100, photos: 200, apps: 300, memory: 50 }).map((part) => part.bytes)).toEqual([100, 200, 300, 50, 350]);
    expect(driveParts(0, { files: 5, photos: 5, apps: 5, memory: 5 }).map((part) => part.bytes)).toEqual([0, 0, 0, 0, 0]);
  });

  it("cuts a claim past what is counted instead of adding to it, the earlier parts first", () => {
    expect(driveParts(250, { files: 100, photos: 200, apps: 300, memory: 50 }).map((part) => part.bytes)).toEqual([100, 150, 0, 0, 0]);
  });

  it("takes a size that is no whole number or below zero as what it can be, never a part below zero", () => {
    const parts = driveParts(99.9, { files: -5, photos: 10.7, apps: Number.NaN, memory: Number.POSITIVE_INFINITY });
    expect(parts.reduce((sum, part) => sum + part.bytes, 0)).toBe(99);
    expect(parts.every((part) => part.bytes >= 0)).toBe(true);
  });
});

describe("what a part is read from", () => {
  it("puts a picture and a video in Photos and video, and anything else in Files", () => {
    expect(["image/png", "IMAGE/JPEG", "video/mp4"].map(classOfMedia)).toEqual(["photos", "photos", "photos"]);
    expect(["application/pdf", "text/plain", "audio/mpeg", "application/octet-stream", ""].map(classOfMedia)).toEqual([
      "files",
      "files",
      "files",
      "files",
      "files",
    ]);
  });

  it("counts an app's saved items in the apps class and leaves them out of Other", () => {
    expect(APP_KV_KIND).toBe("app-kv");
    expect((OTHER_KINDS as readonly string[]).includes(APP_KV_KIND)).toBe(false);
    expect((MEMORY_KINDS as readonly string[]).includes(APP_KV_KIND)).toBe(false);
  });

  it("has a class for every kind of record this store writes, so a new kind is a choice and never a silent Other", () => {
    const kinds = Object.values(recordKinds).sort();
    expect([...MEMORY_KINDS, ...OTHER_KINDS].sort()).toEqual(kinds);
  });
});

describe("the apps' lines", () => {
  it("list each app's files and saved items apart with its count of items, the largest first, and leave out an app with nothing", () => {
    const rows = [
      { app: "b-app", files: 100, data: 0, count: 1 },
      { app: "a-app", files: 40, data: 60, count: 2 },
      { app: "c-app", files: 0, data: 500, count: 1 },
      { app: "empty-app", files: 0, data: 0, count: 0 },
    ];
    expect(appLines(rows)).toEqual([
      { app: "c-app", files: 0, data: 500, count: 1 },
      { app: "a-app", files: 40, data: 60, count: 2 },
      { app: "b-app", files: 100, data: 0, count: 1 },
    ]);
    expect(appsTotal(rows)).toBe(700);
  });

  it("break a tie by the app's id, so the order never changes between two looks", () => {
    const rows = [
      { app: "zeta", files: 10, data: 0, count: 1 },
      { app: "alpha", files: 10, data: 0, count: 1 },
    ];
    expect(appLines(rows).map((line) => line.app)).toEqual(["alpha", "zeta"]);
  });

  it("list at most 50 apps while the total counts every app", () => {
    const rows = Array.from({ length: 60 }, (_, index) => ({ app: `app-${String(index).padStart(2, "0")}`, files: 10, data: 0, count: 1 }));
    expect(appLines(rows)).toHaveLength(50);
    expect(appsTotal(rows)).toBe(600);
  });
});

describe("an app's saved items in its line", () => {
  it("drive.usage-app-data: adds the bytes of the app's saved items to its data and each item to its count, makes a line for an app that keeps only those, and counts them in the apps class", () => {
    const rows = withAppData(
      [{ app: "a-app", files: 40, data: 0, count: 2 }],
      [
        { app: "a-app", bytes: 4096, count: 3 },
        { app: "only-data", bytes: 8192, count: 5 },
      ],
    );
    expect(appLines(rows)).toEqual([
      { app: "only-data", files: 0, data: 8192, count: 5 },
      { app: "a-app", files: 40, data: 4096, count: 5 },
    ]);
    expect(appsTotal(rows)).toBe(40 + 4096 + 8192);
    // With no saved items (after a Remove) the lines are as they were.
    expect(withAppData([{ app: "a-app", files: 40, data: 0, count: 2 }], [])).toEqual([{ app: "a-app", files: 40, data: 0, count: 2 }]);
  });
});

describe("the app a task's storage belongs to", () => {
  it("is the one the task's source names, when a Hub app's call started it", () => {
    expect(driveAppOf({ app: "a-price-watch", by: "app", action: "watch" })).toBe("price-watch");
  });

  it("is none for the person's own work, a routine, a remote or an id the Drive's lines cannot carry", () => {
    for (const source of [
      undefined,
      { app: "chat", by: "person" } as const,
      { app: "remote", by: "app" } as const,
      { app: "a-Not_An_App", by: "app" } as const,
    ]) {
      expect(driveAppOf(source)).toBeUndefined();
    }
  });
});
