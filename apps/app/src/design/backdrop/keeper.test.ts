import { describe, expect, it } from "vitest";

import { fixturePhoto } from "@/dev/backdrop-scenes";

import { base64Of, pictureType } from "./base64";
import { LIGHT_CAP, MAX_DIM } from "./derive";
import { Keeper, type PictureSeal, type PictureShelf } from "./keeper";
import { hintOf, type Kept, MOST_KEPT, NOTHING_KEPT, readHint, readKept, withAdded, withCurrent, withDark, withRemoved } from "./kept";
import { MOST_BLUR } from "./plan";
import { base64 } from "./png";

// Only the last four backgrounds used are shown.

/** A shelf in memory that can be looked into and broken. */
function shelf() {
  const held = new Map<string, Uint8Array>();
  let full = false;
  const it: PictureShelf = {
    read: (name) => held.get(name),
    write: (name, bytes) => {
      if (full) return false;
      held.set(name, bytes.slice());
      return true;
    },
    remove: (name) => {
      held.delete(name);
    },
    list: () => [...held.keys()],
    clear: () => held.clear(),
  };
  return { it, held, fill: (on: boolean) => (full = on) };
}

/** A seal that only its owner opens: the envelope is the owner's mark, the slot's name, then the bytes turned over. */
function seal(owner: number): PictureSeal {
  const tag = (slot: string) => [owner, ...new TextEncoder().encode(slot), 0];
  return {
    seal: (slot, plain) => new Uint8Array([...tag(slot), ...plain.map((b) => b ^ 0x5a)]),
    open: (slot, envelope) => {
      const head = tag(slot);
      for (let i = 0; i < head.length; i++) if (envelope[i] !== head[i]) return undefined;
      return envelope.slice(head.length).map((b) => b ^ 0x5a);
    },
  };
}

function record(scene = "sunset"): Omit<Kept, "id" | "at" | "soft"> {
  const photo = fixturePhoto(scene);
  if (photo === null) throw new Error("no scene");
  const { uri: _uri, original: _original, id: _id, ...rest } = photo;
  return rest;
}

const JPEG = (n: number) => new Uint8Array([0xff, 0xd8, 0xff, n, n + 1, n + 2]);

describe("a device's kept backgrounds", () => {
  it("keeps a picture sealed: nothing on the shelf is the picture or its record in the clear", () => {
    const s = shelf();
    const keeper = new Keeper(s.it, seal(7));
    const kept = keeper.add(record(), { original: JPEG(1), shown: JPEG(40) }, 1_000);
    expect(kept).not.toBeNull();
    if (kept === null) return;
    expect(kept.soft).toBe(true);
    expect([...s.held.keys()].sort()).toEqual(["list", `${kept.id}.original`, `${kept.id}.shown`].sort());
    const clear = [JPEG(1), JPEG(40), new TextEncoder().encode(kept.ground), new TextEncoder().encode("surround")];
    for (const bytes of s.held.values()) {
      const text = Array.from(bytes).join(",");
      for (const part of clear) expect(text).not.toContain(Array.from(part).join(","));
    }
    expect(keeper.list.current).toBe(kept.id);
    expect(keeper.shown(kept.id)).toEqual(JPEG(40));
    expect(keeper.original(kept.id)).toEqual(JPEG(1));
  });

  it("a picture that needed no softening is shown from its original: one file, not two", () => {
    const s = shelf();
    const keeper = new Keeper(s.it, seal(7));
    const kept = keeper.add(record("night"), { original: JPEG(9) }, 1_000);
    expect(kept?.soft).toBe(false);
    expect(s.held.size).toBe(2);
    expect(keeper.shown(kept?.id ?? "")).toEqual(JPEG(9));
  });

  it("the next launch reads back what was kept, under the same keys", () => {
    const s = shelf();
    const first = new Keeper(s.it, seal(7));
    const a = first.add(record("sunset"), { original: JPEG(1) }, 1_000);
    const b = first.add(record("snow"), { original: JPEG(2), shown: JPEG(3) }, 2_000);
    const again = new Keeper(s.it, seal(7));
    expect(again.list.items.map((it) => it.id)).toEqual([b?.id, a?.id]);
    expect(again.list.current).toBe(b?.id);
    expect(again.shown(b?.id ?? "")).toEqual(JPEG(3));
    expect(again.list.items[0]).toEqual(b);
  });

  it("after six are added, four remain: on the list and on the shelf", () => {
    const s = shelf();
    const keeper = new Keeper(s.it, seal(7));
    const ids: string[] = [];
    for (let n = 0; n < 6; n++) ids.push(keeper.add(record(), { original: JPEG(n), shown: JPEG(n + 100) }, 1_000 + n)?.id ?? "");
    expect(new Set(ids).size).toBe(6);
    expect(keeper.list.items.map((it) => it.id)).toEqual(ids.slice(2).reverse());
    expect(keeper.list.items).toHaveLength(MOST_KEPT);
    // the list, and two files for each of the four
    expect(s.held.size).toBe(1 + MOST_KEPT * 2);
    for (const gone of ids.slice(0, 2)) {
      expect(s.held.has(`${gone}.original`)).toBe(false);
      expect(s.held.has(`${gone}.shown`)).toBe(false);
      expect(keeper.shown(gone)).toBeUndefined();
    }
  });

  it("choosing an older one again makes it the newest, so the one used longest ago is the one that goes", () => {
    const s = shelf();
    const keeper = new Keeper(s.it, seal(7));
    const ids: string[] = [];
    for (let n = 0; n < 4; n++) ids.push(keeper.add(record(), { original: JPEG(n) }, 1_000 + n)?.id ?? "");
    expect(keeper.choose(ids[0] ?? "")).toBe(true);
    expect(keeper.list.current).toBe(ids[0]);
    expect(keeper.list.items[0]?.id).toBe(ids[0]);
    const fifth = keeper.add(record(), { original: JPEG(9) }, 2_000)?.id;
    expect(keeper.list.items.map((it) => it.id)).toEqual([fifth, ids[0], ids[3], ids[2]]);
    expect(s.held.has(`${ids[1]}.original`)).toBe(false);
    expect(keeper.choose("nosuchone")).toBe(false);
    expect(keeper.choose(null)).toBe(true);
    expect(keeper.list.current).toBeNull();
    expect(new Keeper(s.it, seal(7)).list.current).toBeNull();
  });

  it("another account's keys open none of it, and none of it stays", () => {
    const s = shelf();
    new Keeper(s.it, seal(7)).add(record(), { original: JPEG(1), shown: JPEG(2) }, 1_000);
    expect(s.held.size).toBe(3);
    const other = new Keeper(s.it, seal(8));
    expect(other.list).toEqual(NOTHING_KEPT);
    expect(s.held.size).toBe(0);
  });

  it("a deleted or damaged file never gives a picture that is not there: its record goes, and the others stay", () => {
    const s = shelf();
    const keeper = new Keeper(s.it, seal(7));
    const a = keeper.add(record(), { original: JPEG(1), shown: JPEG(2) }, 1_000)?.id ?? "";
    const b = keeper.add(record(), { original: JPEG(3), shown: JPEG(4) }, 2_000)?.id ?? "";
    // the one in use loses its file; the other's is damaged
    s.held.delete(`${b}.shown`);
    expect(keeper.shown(b)).toBeUndefined();
    expect(keeper.list.items.map((it) => it.id)).toEqual([a]);
    expect(keeper.list.current).toBeNull();
    expect(s.held.has(`${b}.original`)).toBe(false);
    s.held.set(`${a}.shown`, new Uint8Array([1, 2, 3]));
    expect(keeper.shown(a)).toBeUndefined();
    expect(keeper.list.items).toEqual([]);
    expect([...s.held.keys()]).toEqual(["list"]);
  });

  it("a damaged list is nothing, and what lay beside it goes", () => {
    const s = shelf();
    new Keeper(s.it, seal(7)).add(record(), { original: JPEG(1) }, 1_000);
    s.held.set("list", seal(7).seal("background-list", new TextEncoder().encode("{not a list")) as Uint8Array);
    expect(new Keeper(s.it, seal(7)).list).toEqual(NOTHING_KEPT);
    expect(s.held.size).toBe(0);
  });

  it("files no record names are swept as it opens", () => {
    const s = shelf();
    const first = new Keeper(s.it, seal(7));
    const kept = first.add(record(), { original: JPEG(1) }, 1_000);
    s.held.set("zzzz0000.shown", new Uint8Array([9]));
    s.held.set("stray", new Uint8Array([9]));
    new Keeper(s.it, seal(7));
    expect([...s.held.keys()].sort()).toEqual(["list", `${kept?.id}.original`].sort());
  });

  it("a list that could not be read this once sweeps nothing: the pictures are there at the next launch", () => {
    const s = shelf();
    let failing = false;
    const flaky: PictureShelf = {
      ...s.it,
      read: (name) => {
        if (failing && name === "list") throw new Error("EIO");
        return s.it.read(name);
      },
    };
    const first = new Keeper(flaky, seal(1));
    const a = first.add(record(), { original: JPEG(1), shown: JPEG(2) }, 1_000);
    first.add(record("night"), { original: JPEG(3) }, 2_000);
    const names = [...s.held.keys()].sort();
    expect(names).toHaveLength(4);
    failing = true;
    // nothing is listed in this run, and nothing on the shelf is touched
    expect(new Keeper(flaky, seal(1)).list).toEqual(NOTHING_KEPT);
    expect([...s.held.keys()].sort()).toEqual(names);
    failing = false;
    const again = new Keeper(flaky, seal(1));
    expect(again.list.items).toHaveLength(2);
    expect(a && again.shown(a.id)).toEqual(JPEG(2));
  });

  it("a disk with no room keeps nothing of the new picture and leaves the rest as it was", () => {
    const s = shelf();
    const keeper = new Keeper(s.it, seal(7));
    const a = keeper.add(record(), { original: JPEG(1) }, 1_000);
    const before = [...s.held.keys()].sort();
    s.fill(true);
    expect(keeper.add(record(), { original: JPEG(2), shown: JPEG(3) }, 2_000)).toBeNull();
    expect([...s.held.keys()].sort()).toEqual(before);
    expect(keeper.list.items.map((it) => it.id)).toEqual([a?.id]);
    expect(keeper.list.current).toBe(a?.id);
  });

  it("forgetting one takes its record and its files; clearing takes everything", () => {
    const s = shelf();
    const keeper = new Keeper(s.it, seal(7));
    const a = keeper.add(record(), { original: JPEG(1), shown: JPEG(2) }, 1_000)?.id ?? "";
    const b = keeper.add(record(), { original: JPEG(3) }, 2_000)?.id ?? "";
    keeper.remove(b);
    expect(keeper.list).toMatchObject({ current: null });
    expect(keeper.list.items.map((it) => it.id)).toEqual([a]);
    expect(s.held.has(`${b}.original`)).toBe(false);
    keeper.clear();
    expect(keeper.list).toEqual(NOTHING_KEPT);
    expect(s.held.size).toBe(0);
  });
});

// A second picture for Dark is optional, for people who want a day picture and a night picture.
describe("a picture for the device's dark mode", () => {
  const item = (id: string, at: number): Kept => ({ ...record(), id, at, soft: false });

  it("is one of the kept ones, named beside the one in use; none where there is no picture in use for it to stand in for", () => {
    const list = { current: "aaaaaa01", items: [item("aaaaaa01", 2), item("aaaaaa02", 1)] };
    expect(withDark(list, "aaaaaa02")).toEqual({ ...list, dark: "aaaaaa02" });
    // not kept: nothing changes
    expect(withDark(list, "zzzzzz99")).toEqual(list);
    expect(withDark({ current: null, items: list.items }, "aaaaaa02")).toEqual({ current: null, items: list.items });
    // none again
    expect(withDark({ ...list, dark: "aaaaaa02" }, null)).toEqual(list);
  });

  it("stays when another picture is put in use, and goes with itself or with the one it stood in for", () => {
    const list = { current: "aaaaaa01", items: [item("aaaaaa01", 3), item("aaaaaa02", 2), item("aaaaaa03", 1)], dark: "aaaaaa02" };
    expect(withCurrent(list, "aaaaaa03").dark).toBe("aaaaaa02");
    expect(withCurrent(list, "aaaaaa03").current).toBe("aaaaaa03");
    expect(withRemoved(list, "aaaaaa02")).toEqual({ current: "aaaaaa01", items: [list.items[0], list.items[2]] });
    expect(withRemoved(list, "aaaaaa03").dark).toBe("aaaaaa02");
    // the one in use removed: there is no picture, so none for dark either
    expect(withRemoved(list, "aaaaaa01")).toEqual({ current: null, items: [list.items[1], list.items[2]] });
  });

  it("a fifth picture never takes the one in use or the one for dark: the one used longest ago among the rest goes", () => {
    const items = [item("aaaaaa01", 4), item("aaaaaa02", 3), item("aaaaaa03", 2), item("aaaaaa04", 1)];
    // the oldest of the four is the one for dark, and the one in use is the next oldest
    const list = { current: "aaaaaa03", items, dark: "aaaaaa04" };
    const added = withAdded(list, item("aaaaaa05", 5), "dark");
    // added as the one for dark: the one in use stays in use, the old one for dark is now only one of the rest, and the oldest of the rest goes
    expect(added.list.current).toBe("aaaaaa03");
    expect(added.list.dark).toBe("aaaaaa05");
    expect(added.dropped.map((it) => it.id)).toEqual(["aaaaaa04"]);
    expect(added.list.items).toHaveLength(MOST_KEPT);
    const again = withAdded({ current: "aaaaaa03", items, dark: "aaaaaa04" }, item("aaaaaa06", 6));
    // added as the one in use: the one for dark is kept, and the old one in use (now one of the rest, and the oldest of them) goes
    expect(again.list.current).toBe("aaaaaa06");
    expect(again.list.dark).toBe("aaaaaa04");
    expect(again.dropped.map((it) => it.id)).toEqual(["aaaaaa03"]);
    expect(again.list.items.map((it) => it.id)).toContain("aaaaaa04");
  });

  it("added with no picture in use, a picture for dark is simply the picture in use", () => {
    const added = withAdded(NOTHING_KEPT, item("aaaaaa01", 1), "dark");
    expect(added.list).toEqual({ current: "aaaaaa01", items: [item("aaaaaa01", 1)] });
  });

  it("is read from a disk by the rules: one of the records, beside a picture in use, or none", () => {
    const items = [item("aaaaaa01", 2), item("aaaaaa02", 1)];
    expect(readKept({ current: "aaaaaa01", items, dark: "aaaaaa02" }).dark).toBe("aaaaaa02");
    expect(readKept({ current: "aaaaaa01", items, dark: "zzzzzz99" }).dark).toBeUndefined();
    expect(readKept({ current: "aaaaaa01", items, dark: 7 }).dark).toBeUndefined();
    expect(readKept({ current: null, items, dark: "aaaaaa02" }).dark).toBeUndefined();
    // a list from before there was one reads as it did
    expect(readKept({ current: "aaaaaa01", items })).toEqual({ current: "aaaaaa01", items });
  });

  it("the keeper keeps it across launches, through an edit, and lets it go with its picture", () => {
    const s = shelf();
    const first = new Keeper(s.it, seal(1));
    const day = first.add(record(), { original: JPEG(1) }, 1_000);
    const night = first.add(record("night"), { original: JPEG(3) }, 2_000, "dark");
    if (day === null || night === null) throw new Error("not kept");
    expect(first.list.current).toBe(day.id);
    expect(first.list.dark).toBe(night.id);
    // an edit of either leaves the pair as it is
    const { id: _id, at: _at, soft: _soft, ...change } = day;
    expect(first.update(day.id, { ...change, grain: 0.05 })).not.toBeNull();
    expect(first.list.dark).toBe(night.id);
    const second = new Keeper(s.it, seal(1));
    expect(second.list.current).toBe(day.id);
    expect(second.list.dark).toBe(night.id);
    expect(second.shown(night.id)).toEqual(JPEG(3));
    // one that is not kept is refused; none is taken
    expect(second.setDark("zzzzzz99")).toBe(false);
    expect(second.list.dark).toBe(night.id);
    second.remove(night.id);
    expect(second.list.dark).toBeUndefined();
    expect(second.list.current).toBe(day.id);
    expect(second.setDark(null)).toBe(true);
    // with no picture in use there is none for dark
    second.remove(day.id);
    const other = second.add(record(), { original: JPEG(5) }, 3_000);
    second.choose(null);
    expect(other && second.setDark(other.id)).toBe(false);
  });
});

describe("a kept background changed in the editor", () => {
  it("its record changes and its files stay, where only its veil, tint or grain changed", () => {
    const s = shelf();
    const keeper = new Keeper(s.it, seal(7));
    const kept = keeper.add(record(), { original: JPEG(1), shown: JPEG(40) }, 1_000);
    if (kept === null) throw new Error("not kept");
    const { id: _id, at: _at, soft: _soft, ...was } = kept;
    const after = keeper.update(kept.id, { ...was, dark: { ...was.dark, dim: MAX_DIM }, tint: { color: "#3366CC", strength: 0.2 }, grain: 0.05 });
    expect(after?.dark.dim).toBe(MAX_DIM);
    expect(after?.at).toBe(1_000);
    expect(after?.rev).toBeUndefined();
    expect([...s.held.keys()].sort()).toEqual(["list", `${kept.id}.original`, `${kept.id}.shown`].sort());
    // and the next launch reads it back
    const again = new Keeper(s.it, seal(7));
    expect(again.list.items[0]?.tint).toEqual({ color: "#3366CC", strength: 0.2 });
    expect(again.shown(kept.id)).toEqual(JPEG(40));
  });

  it("a copy made again is a file of a new name: the list names it, and the one before is gone", () => {
    const s = shelf();
    const keeper = new Keeper(s.it, seal(7));
    const kept = keeper.add(record(), { original: JPEG(1), shown: JPEG(40) }, 1_000);
    if (kept === null) throw new Error("not kept");
    const { id: _id, at: _at, soft: _soft, ...was } = kept;
    const after = keeper.update(kept.id, was, JPEG(90));
    expect(after?.rev).toBe(1);
    expect(after?.soft).toBe(true);
    expect([...s.held.keys()].sort()).toEqual(["list", `${kept.id}.original`, `${kept.id}.shown1`].sort());
    expect(keeper.shown(kept.id)).toEqual(JPEG(90));
    // the copy before does not open as the new one: each is sealed for its own name
    const again = new Keeper(s.it, seal(7));
    expect(again.shown(kept.id)).toEqual(JPEG(90));
    // made again, twice more: one shown copy at a time
    const twice = keeper.update(kept.id, was, JPEG(120));
    expect(twice?.rev).toBe(2);
    expect([...s.held.keys()].sort()).toEqual(["list", `${kept.id}.original`, `${kept.id}.shown2`].sort());
    // shown as it was kept from now on: no shown copy at all
    const plain = keeper.update(kept.id, was, null);
    expect(plain?.soft).toBe(false);
    expect([...s.held.keys()].sort()).toEqual(["list", `${kept.id}.original`].sort());
    expect(keeper.shown(kept.id)).toEqual(JPEG(1));
    // and forgetting it leaves nothing
    keeper.remove(kept.id);
    expect([...s.held.keys()]).toEqual(["list"]);
  });

  it("a change that cannot be written changes nothing: the list and the copy it names are as they were", () => {
    const s = shelf();
    const keeper = new Keeper(s.it, seal(7));
    const kept = keeper.add(record(), { original: JPEG(1), shown: JPEG(40) }, 1_000);
    if (kept === null) throw new Error("not kept");
    const { id: _id, at: _at, soft: _soft, ...was } = kept;
    s.fill(true);
    expect(keeper.update(kept.id, { ...was, grain: 0.1 }, JPEG(90))).toBeNull();
    expect(keeper.update(kept.id, { ...was, grain: 0.1 })).toBeNull();
    s.fill(false);
    expect(keeper.list.items[0]?.grain).toBeUndefined();
    expect(keeper.shown(kept.id)).toEqual(JPEG(40));
    expect([...s.held.keys()].sort()).toEqual(["list", `${kept.id}.original`, `${kept.id}.shown`].sort());
    expect(keeper.update("nosuchid", was)).toBeNull();
  });

  it("a copy left by a change that was cut short is swept at the next launch", () => {
    const s = shelf();
    const keeper = new Keeper(s.it, seal(7));
    const kept = keeper.add(record(), { original: JPEG(1), shown: JPEG(40) }, 1_000);
    if (kept === null) throw new Error("not kept");
    // the new copy was written and the device stopped before the list was
    s.held.set(`${kept.id}.shown1`, new Uint8Array([1, 2, 3]));
    const again = new Keeper(s.it, seal(7));
    expect([...s.held.keys()].sort()).toEqual(["list", `${kept.id}.original`, `${kept.id}.shown`].sort());
    expect(again.shown(kept.id)).toEqual(JPEG(40));
  });
});

describe("a kept list as it comes back from a disk", () => {
  const good = (id: string, at = 1): Kept => ({ ...record(), id, at, soft: true });

  it("reads back what the app wrote", () => {
    const list = { current: "aaaaaa01", items: [good("aaaaaa01", 2), good("aaaaaa02", 1)] };
    expect(readKept(JSON.parse(JSON.stringify(list)))).toEqual(list);
  });

  it("is never trusted: what is not a record is dropped, and a number outside the rules is brought back inside them", () => {
    const tampered = {
      current: "aaaaaa01",
      items: [
        { ...good("aaaaaa01"), dark: { look: "dark", dim: -3, blur: 9 }, light: { look: "light", dim: LIGHT_CAP + 0.2, blur: 0 }, focal: { x: 7, y: -1 } },
        { ...good("aaaaaa02"), dark: { look: "dark", dim: 5, blur: Number.NaN } },
        { ...good("../../etc") },
        { ...good("aaaaaa03"), surround: "https://example.com/x.png" },
        { ...good("aaaaaa04"), ground: "red" },
        { ...good("aaaaaa05"), colors: { dark: { top: "#000000", middle: "url(x)", bottom: "#000000" } } },
        { ...good("aaaaaa01") },
        "not a record",
        null,
      ],
    };
    const list = readKept(JSON.parse(JSON.stringify(tampered)));
    expect(list.items.map((it) => it.id)).toEqual(["aaaaaa01"]);
    const [it] = list.items;
    // a veil under the floor the picture was planned to is brought up to it (with no floors kept, to nothing under none: 0)
    const floor = good("aaaaaa01").floor;
    expect(floor?.dark).toBeGreaterThan(0);
    expect(it?.dark).toEqual({ look: "dark", dim: floor?.dark, blur: MOST_BLUR });
    const { floor: _floor, ...bare } = good("aaaaaa01");
    expect(readKept({ current: null, items: [{ ...bare, dark: { look: "dark", dim: -3, blur: 0 } }] }).items[0]?.dark.dim).toBe(0);
    // a light look past the limit is no light look, and its colours are the dark look's
    expect(it?.light).toBeNull();
    expect(it?.colors.light).toEqual(it?.colors.dark);
    expect(it?.focal).toEqual({ x: 1, y: 0 });
    expect(readKept({ current: "aaaaaa09", items: [good("aaaaaa01")] }).current).toBeNull();
    expect(readKept({ items: Array.from({ length: 9 }, (_, n) => good(`aaaaaa0${n}`)) }).items).toHaveLength(MOST_KEPT);
    for (const raw of [null, 3, "x", [], { items: "no" }]) expect(readKept(raw)).toEqual(NOTHING_KEPT);
    expect(readKept({ current: null, items: [{ ...good("aaaaaa01"), dark: { look: "dark", dim: 2, blur: 0 } }] }).items[0]?.dark.dim).toBe(MAX_DIM);
  });

  it("the stand-in for a picture is colours and numbers only, read by the same rules", () => {
    const hint = hintOf(good("aaaaaa01"));
    expect(Object.keys(hint).sort()).toEqual(["colors", "dark", "ground", "height", "light", "width"]);
    expect(readHint(JSON.parse(JSON.stringify(hint)))).toEqual(hint);
    expect(readHint({ ...hint, ground: "javascript:1" })).toBeNull();
    expect(readHint({ ...hint, width: 0 })).toBeNull();
    expect(readHint(undefined)).toBeNull();
  });

  it("the list's own steps", () => {
    const four = { current: "aaaaaa04", items: [good("aaaaaa04"), good("aaaaaa03"), good("aaaaaa02"), good("aaaaaa01")] };
    const { list, dropped } = withAdded(four, good("aaaaaa05"));
    expect(list.items.map((it) => it.id)).toEqual(["aaaaaa05", "aaaaaa04", "aaaaaa03", "aaaaaa02"]);
    expect(dropped.map((it) => it.id)).toEqual(["aaaaaa01"]);
    expect(withCurrent(four, "aaaaaa02").items.map((it) => it.id)).toEqual(["aaaaaa02", "aaaaaa04", "aaaaaa03", "aaaaaa01"]);
    expect(withCurrent(four, "nosuchone")).toBe(four);
    expect(withRemoved(four, "aaaaaa04")).toEqual({ current: null, items: four.items.slice(1) });
    expect(withRemoved(four, "aaaaaa01").current).toBe("aaaaaa04");
  });
});

describe("bytes as base64", () => {
  it("is the same text as the plain encoder's, at every length around a block's edge", () => {
    for (const length of [0, 1, 2, 3, 4, 5, 3 * 4096 - 1, 3 * 4096, 3 * 4096 + 1, 3 * 4096 + 2, 40_000]) {
      const bytes = new Uint8Array(length);
      for (let i = 0; i < length; i++) bytes[i] = (i * 131 + 7) % 256;
      // without the engine's own encoder, so the fallback is what is tested
      Object.defineProperty(bytes, "toBase64", { value: undefined });
      expect(base64Of(bytes), `length ${length}`).toBe(base64(bytes));
    }
  });

  it("tells a PNG from a JPEG by how it begins", () => {
    expect(pictureType(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 13, 10]))).toBe("image/png");
    expect(pictureType(JPEG(1))).toBe("image/jpeg");
  });
});
