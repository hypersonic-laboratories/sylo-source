import { describe, expect, it } from "vitest";
import { createKeptPlaces, KEPT_PLACE_KEY, SCROLL_TTL_MS, sanitizePath, sanitizePlace } from "./kept-place";
import { createResumePlace } from "./resume-place";

function memory() {
  const data = new Map<string, string>();
  return {
    data,
    getString: (k: string) => data.get(k),
    set: (k: string, v: string) => void data.set(k, v),
    remove: (k: string) => data.delete(k),
  };
}

describe("the address that is kept", () => {
  it("keeps a tab and a Code session by route name and opaque id", () => {
    expect(sanitizePath(["(app)", "feed"], "/feed")).toBe("/feed");
    expect(sanitizePath(["(app)", "code", "[id]"], "/code/s_9aF3-x")).toBe("/code/s_9aF3-x");
  });
  it("cuts the address before a segment that is not an id, so no title or name is kept", () => {
    expect(sanitizePath(["(app)", "mepedia", "[id]"], "/mepedia/Sam%20Altman")).toBe("/mepedia");
    expect(sanitizePath(["(app)", "code", "[id]"], "/code/my secret project")).toBe("/code");
    expect(sanitizePath(["(app)", "drive", "[id]"], "/drive/Taxes-2025")).toBe("/drive");
  });
  it("keeps nothing outside the tabs", () => {
    expect(sanitizePath(["settings"], "/settings")).toBeNull();
    expect(sanitizePath(["(app)"], "/")).toBeNull();
  });
});

describe("a reading place that is kept", () => {
  it("is a row's id and numbers only", () => {
    expect(sanitizePlace({ kind: "row", key: "card:abc_1", into: 12.4, size: 80, before: "a b", after: "title" })).toEqual({
      kind: "row",
      key: "card:abc_1",
      into: 12,
      size: 80,
    });
  });
  it("is dropped when the row's key is text", () => {
    expect(sanitizePlace({ kind: "row", key: "Lunch with Maria", into: 3 })).toBeNull();
  });
});

describe("kept places on the device", () => {
  it("come back after a restart: the address and a list's place", () => {
    const store = memory();
    const first = createKeptPlaces(store);
    first.keepPath(["(app)", "code", "[id]"], "/code/s1");
    first.keepScroll("feed", { kind: "row", key: "c-42", into: 30 });
    const second = createKeptPlaces(store);
    expect(second.kept().path).toBe("/code/s1");
    expect(second.kept().scrolls.feed?.place).toEqual({ kind: "row", key: "c-42", into: 30 });
  });
  it("writes once for a burst, and on flush", () => {
    const store = memory();
    const queue: (() => void)[] = [];
    const kept = createKeptPlaces(store, Date.now, (w) => queue.push(w));
    kept.keepPath(["(app)", "feed"], "/feed");
    kept.keepPath(["(app)", "ideas"], "/ideas");
    expect(queue).toHaveLength(1);
    expect(store.data.has(KEPT_PLACE_KEY)).toBe(false);
    kept.flush();
    expect(JSON.parse(store.data.get(KEPT_PLACE_KEY) ?? "{}").path).toBe("/ideas");
  });
  it("lets a list's place go stale", () => {
    const store = memory();
    let now = 1000;
    createKeptPlaces(store, () => now).keepScroll("feed", { kind: "top", offset: 10 });
    now += SCROLL_TTL_MS + 1;
    expect(createKeptPlaces(store, () => now).kept().scrolls).toEqual({});
  });
  it("forgets everything", () => {
    const store = memory();
    const kept = createKeptPlaces(store);
    kept.keepPath(["(app)", "feed"], "/feed");
    kept.forget();
    expect(store.data.size).toBe(0);
    expect(createKeptPlaces(store).kept().path).toBeNull();
  });
  it("stores no text of the person: only route names, ids and numbers", () => {
    const store = memory();
    const kept = createKeptPlaces(store);
    kept.keepPath(["(app)", "mepedia", "[id]"], "/mepedia/Birthday%20plans");
    kept.keepScroll("things", { kind: "row", key: "Dentist appointment", into: 1 });
    kept.keepScroll("feed", { kind: "row", key: "c-1", into: 1 });
    expect(store.data.get(KEPT_PLACE_KEY)).not.toMatch(/Birthday|Dentist|%20/);
  });
});

describe("a cold start with a kept address", () => {
  it("opens where the person was, as a root mounted again does, and a link or sign-out wins", () => {
    const place = createResumePlace({ launchPath: "/code/s1", keepPath: () => undefined, forget: () => undefined });
    place.mounted();
    expect(place.isAgain()).toBe(true);
    expect(place.again()).toBe("/code/s1");
    place.keep(["(app)", "feed"], "/feed");
    expect(place.isAgain()).toBe(false);
    place.forget();
    expect(place.again()).toBeNull();
  });
  it("opens as always with nothing kept", () => {
    const place = createResumePlace({ launchPath: null, keepPath: () => undefined, forget: () => undefined });
    place.mounted();
    expect(place.again()).toBeNull();
    expect(place.isAgain()).toBe(false);
  });
});

describe("a chat's place across a restart", () => {
  it("comes back as the message's id and px, with its neighbours, and a chat left at its end keeps none", () => {
    const store = memory();
    const first = createKeptPlaces(store);
    first.keepChat("main", { id: "m-40", offset: -12, last: "m-90", near: ["m-39", "m-41"], begins: { id: "m-41", offset: 20 } });
    first.keepChat("side-1", { id: "m-3", offset: 5, near: [] });
    first.keepChat("side-1", null);
    const second = createKeptPlaces(store).kept();
    expect(second.chats.main).toMatchObject({ id: "m-40", offset: -12, last: "m-90", near: ["m-39", "m-41"], begins: { id: "m-41", offset: 20 } });
    expect(second.chats["side-1"]).toBeUndefined();
  });
  it("lets a chat's place go stale after a week, not after a day", () => {
    const store = memory();
    let now = 1_000_000;
    createKeptPlaces(store, () => now).keepChat("main", { id: "m-1", offset: 0, near: [] });
    now += 2 * 24 * 60 * 60 * 1000;
    expect(createKeptPlaces(store, () => now).kept().chats.main?.id).toBe("m-1");
    now += 6 * 24 * 60 * 60 * 1000;
    expect(createKeptPlaces(store, () => now).kept().chats.main).toBeUndefined();
  });
  it("keeps no text: an id that is a sentence is refused, and forget wipes it", () => {
    const store = memory();
    const kept = createKeptPlaces(store);
    kept.keepChat("main", { id: "Dinner at eight with Sam", offset: 0, near: [] });
    kept.keepChat("side", { id: "m-1", offset: 0, last: "Okay see you there", near: ["fine thanks", "m-2"] });
    kept.flush();
    const raw = store.data.get(KEPT_PLACE_KEY) ?? "";
    expect(raw).not.toMatch(/Dinner|Okay|thanks/);
    expect(kept.kept().chats.side).toMatchObject({ id: "m-1", near: ["m-2"] });
    expect(kept.kept().chats.side?.last).toBeUndefined();
    kept.forget();
    expect(store.data.has(KEPT_PLACE_KEY)).toBe(false);
  });
});
