// What the storage screens draw: the five parts and the apps by name, the room, the words for a Drive near its limit, the largest things to look at, and the
// sample situations the screens are looked at in (each adds up, and Clear takes an app's bytes out of the total and nothing else).
import { describe, expect, it } from "vitest";
import { DRIVE_CLASSES, type DriveUsage, withBreakdown } from "@/core/files/drive-usage";
import { readFileSync } from "../../../ui/headlessChrome";

import type { LibraryItem } from "../types";
import { sizeOf } from "../words";
import { appName, appRowOf, freeWords, installedIn, makeRoom, noticeOf, overageWords, partLabel, planWords, roomWords, usedWords, viewOf } from "./model";
import { SAMPLE_SCENARIOS, sampleClear, sampleFolder, sampleUsage, setSampleScenario } from "./sample";

const usage: DriveUsage = {
  used: 1000,
  limit: 5000,
  parts: [
    { class: "files", bytes: 100 },
    { class: "photos", bytes: 400 },
    { class: "apps", bytes: 300 },
    { class: "memory", bytes: 100 },
    { class: "other", bytes: 100 },
  ],
  apps: [
    { app: "price-watch", files: 100, data: 20, count: 4 },
    { app: "trip-planner", files: 150, data: 30, count: 9 },
  ],
};

const file = (id: string, title: string, bytes: number, kind: LibraryItem["kind"] = "document") =>
  ({ id, title, kind, file: { bytes } }) as unknown as LibraryItem;

describe("the view", () => {
  it("names the parts and the apps, and the room left", () => {
    const view = viewOf(usage, "Free");
    expect(view.parts?.map((p) => partLabel(p.id))).toEqual(["Files", "Photos and video", "Apps", "Memory and Journal", "Other"]);
    expect(view.apps.map((a) => a.name)).toEqual(["Price watch", "Trip planner"]);
    expect(view.free).toBe(4000);
    expect(planWords(view.plan ?? "")).toBe("Free plan");
    expect(usedWords(view)).toBe("1\u00A0KB of 5\u00A0KB used");
  });

  it("says who gives the room on a Pod, in place of a plan", () => {
    const view = viewOf({ ...usage, places: [{ id: "d", kind: "disk", role: "store", used: 1000, capacity: 5000, state: "ready", name: "This Mac" }] }, "Free");
    expect(view.givenBy).toBe("This Mac");
    expect(view.plan).toBeUndefined();
  });

  it("has no parts for a Sylo that sent two numbers", () => {
    expect(viewOf({ used: 1, limit: 2 }).parts).toBeUndefined();
  });

  it("names an app the registry does not ship from its id, and an unlisted one as the developer's own", () => {
    expect(appName("podcast-clips")).toBe("Podcast clips");
    expect(appName("dev")).toBe("Your own apps");
  });
});

describe("the words near the limit", () => {
  it("are the typed drive_full words, and none while there is room", () => {
    expect(roomWords("ok", false)).toBeUndefined();
    expect(roomWords("near", false)?.title).toBe("Your Drive is nearly full.");
    expect(roomWords("full", false)).toEqual({ title: "Your Drive is full.", body: "Free up space or add storage." });
    expect(roomWords("full", true)?.body).not.toMatch(/storage/u);
  });

  it("never name the being as an agent, an assistant or a bot, and carry no dash", () => {
    for (const room of ["near", "full"] as const) {
      for (const pod of [true, false]) {
        const words = roomWords(room, pod);
        expect(`${words?.title} ${words?.body}`).not.toMatch(/agent|assistant|bot|—|–/iu);
      }
    }
  });
});

describe("storage kept past the plan", () => {
  const MB = 1_000_000;
  const paid = { bytes: 15 * MB, monthly: 112_500, balance: 40_000_000, held: false };
  const unpaid = { bytes: 15 * MB, monthly: 112_500, balance: 0, held: true };

  it("says it in three strings: paid, unpaid, and the notice that asks for Sparks", () => {
    expect(overageWords(paid)).toBe("15\u00A0MB over your plan, about 112K Sparks a month");
    expect(overageWords(unpaid)).toBe("15\u00A0MB over your plan. New saves wait until you add Sparks or free up space.");
    expect(overageWords(undefined)).toBeUndefined();
    const view = viewOf({ ...usage, used: 5000 + 15 * MB, overage: unpaid });
    expect(noticeOf(view, [])).toMatchObject({ room: "full", title: "Your Drive is full.", body: "Free up space or add Sparks." });
  });

  it("calls a Drive past its plan full only while saves wait, and keeps the typed words for one that is simply full", () => {
    expect(viewOf({ ...usage, used: 6000, overage: paid }).room).toBe("ok");
    expect(noticeOf(viewOf({ ...usage, used: 6000, overage: paid }), [])).toBeUndefined();
    expect(viewOf({ ...usage, used: 6000, overage: unpaid }).room).toBe("full");
    expect(noticeOf(viewOf({ ...usage, used: 6000 }), [])?.body).toBe("Free up space or add storage.");
    expect(roomWords("full", false, true)?.title).toBe("Your Drive is full.");
  });

  it("carries no dash and never names the being, and is read from the frame whole or not at all", () => {
    for (const words of [overageWords(paid), overageWords(unpaid), roomWords("full", false, true)?.body]) {
      expect(words).not.toMatch(/agent|assistant|bot|—|–/iu);
    }
    expect(withBreakdown({ used: 6000, limit: 5000 }, { overage: paid }).overage).toEqual(paid);
    expect(withBreakdown({ used: 6000, limit: 5000 }, { overage: { ...paid, bytes: 0 } }).overage).toBeUndefined();
    expect(withBreakdown({ used: 6000, limit: 5000 }, { overage: { ...paid, held: "yes" } }).overage).toBeUndefined();
    expect(withBreakdown({ used: 6000, limit: 5000 }, {})).toEqual({ used: 6000, limit: 5000 });
  });
});

describe("make room", () => {
  it("lists the biggest things, apps and files together, largest first", () => {
    const view = viewOf(usage);
    const things = makeRoom(view, [file("a", "Big video", 900), file("b", "Small note", 5)], 3);
    expect(things.map((t) => t.name)).toEqual(["Big video", "Trip planner", "Price watch"]);
    expect(things[0]?.kind).toBe("item");
    expect(things[1]?.kind).toBe("app");
  });

  it("leaves out a link, which holds no bytes of its own", () => {
    const link = { id: "l", title: "Site", kind: "link" } as unknown as LibraryItem;
    expect(makeRoom(viewOf({ used: 0, limit: 1 }), [link])).toEqual([]);
  });
});

describe("the sample situations", () => {
  for (const scenario of SAMPLE_SCENARIOS) {
    it(`${scenario}: the five parts add up to used, the Apps part is the apps' own lines, and used fits the room unless it is full`, () => {
      setSampleScenario(scenario);
      const got = sampleUsage();
      const total = (got.parts ?? []).reduce((n, p) => n + p.bytes, 0);
      expect(total).toBe(got.used);
      expect(got.parts?.map((p) => p.class)).toEqual([...DRIVE_CLASSES]);
      expect(got.parts?.find((p) => p.class === "apps")?.bytes).toBe((got.apps ?? []).reduce((n, a) => n + a.files + a.data, 0));
      expect(got.used).toBeLessThanOrEqual(got.limit);
      expect((got.parts ?? []).every((p) => p.bytes > 0)).toBe(true);
    });
  }

  it("clearing an app takes exactly its bytes out of the total, and the parts still add up", () => {
    setSampleScenario("near");
    const before = sampleUsage();
    const line = before.apps?.find((a) => a.app === "price-watch");
    expect(sampleFolder("price-watch", 0)?.files.length).toBeGreaterThan(0);
    const cleared = sampleClear("price-watch");
    expect(cleared).toEqual({ freed: (line?.files ?? 0) + (line?.data ?? 0) });
    expect(sampleClear("price-watch")).toBeUndefined();
    const after = sampleUsage();
    expect(before.used - after.used).toBe((line?.files ?? 0) + (line?.data ?? 0));
    expect(after.apps?.some((a) => a.app === "price-watch")).toBe(false);
    expect((after.parts ?? []).reduce((n, p) => n + p.bytes, 0)).toBe(after.used);
    expect(sampleFolder("price-watch", 0)).toBeUndefined();
    setSampleScenario("ok");
  });

  it("a Pod gives the room of its disk, and the cloud backup sits outside the bar", () => {
    setSampleScenario("pod");
    const got = sampleUsage();
    expect(got.places?.[0]).toMatchObject({ kind: "disk", role: "store", name: "This Mac" });
    expect(got.places?.[1]).toMatchObject({ kind: "cloud", role: "backup" });
    expect(got.limit).toBe(got.places?.[0]?.capacity);
    setSampleScenario("ok");
  });
});

describe("an app page by id", () => {
  const view = viewOf(usage, "Free");
  // The person's record of apps: a built-in one of this build, and a Hub tool app they added that keeps nothing.
  const record = [{ app: "library" }, { app: "hub-notes" }];
  const has = (id: string) => installedIn(record, id);

  it("is the app's row when it keeps something, whatever its name", () => {
    expect(appRowOf(view, "price-watch", has)?.total).toBe(120);
  });

  it("is an empty folder for an app the person has, the person's own apps, and one the page saw keep something and was cleared", () => {
    expect(appRowOf(view, "library", has)).toMatchObject({ id: "library", total: 0, count: 0 });
    expect(appRowOf(view, "dev", has)?.total).toBe(0);
    expect(appRowOf(view, "podcast-clips", has, true)).toMatchObject({ id: "podcast-clips", total: 0 });
  });

  it("is an empty folder for a Hub app the person added that keeps nothing, which this build does not ship", () => {
    expect(appRowOf(view, "hub-notes", has)).toMatchObject({ id: "hub-notes", total: 0, count: 0 });
    // The same id with no record of it is not found: the build's registry no longer decides, the person's record does.
    expect(appRowOf(view, "hub-notes", installedIn.bind(null, []))).toBeUndefined();
  });

  it("is nothing for an app this build ships that the person never added, so the page says not found", () => {
    expect(appRowOf(view, "remote", has)).toBeUndefined();
  });

  it("is nothing for an id that is none of them, so the page says not found and no name is made up from it", () => {
    expect(appRowOf(view, "no-such-app", has)).toBeUndefined();
    expect(appRowOf(view, "price-watch-2", has)).toBeUndefined();
    expect(appRowOf(view, "", has)).toBeUndefined();
  });

  it("reads the person's record, never the build's registry, and keeps no ref written while it renders", () => {
    const model = readFileSync(new URL("./model.ts", import.meta.url), "utf8");
    const use = readFileSync(new URL("./use.ts", import.meta.url), "utf8");
    expect(model).not.toMatch(/\bappById\(id\) !== undefined/u);
    expect(use).toMatch(/useAppsRecord\(\)/u);
    expect(use).not.toMatch(/useRef/u);
    expect(use).not.toMatch(/\.current\s*=/u);
  });
});

describe("the room left", () => {
  it("says None when the Drive is full and its size otherwise", () => {
    expect(freeWords(0)).toBe("None");
    expect(freeWords(-5)).toBe("None");
    expect(freeWords(4000)).toBe(sizeOf(4000));
    expect(freeWords(viewOf({ used: 5000, limit: 5000 }).free)).toBe("None");
  });
});
