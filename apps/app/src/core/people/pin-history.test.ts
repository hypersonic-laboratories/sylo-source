// The note of where a contact's pins stood (./pin-history.ts), with places and statements that stand in: what is kept as a line goes on, starts over
// and comes back, which statements lead to a place, and what a store that refuses costs. With the real core's pins: ./contact-talk.test.ts.
import { encodeBase64url } from "@sylo/protocol/base64url";
import { describe, expect, test } from "vitest";
import { type DeviceStore, memoryStore } from "../platform/device-store.ts";
import { notePin, type PinPlace, pinnedLines } from "./pin-history.ts";

const ME = encodeBase64url(new Uint8Array(32).fill(1));
const CONTACT = encodeBase64url(new Uint8Array(32).fill(2));
const id = (line: number, n: number): Uint8Array => Uint8Array.of(line, n);
const place = (line: number, n: number): PinPlace => ({ first: id(line, 0), n, line: id(line, n) });
/** A line as served: statement `n` stands in as `(line, 100 + n)`. */
const served = (line: number, length: number): Uint8Array[] => Array.from({ length }, (_, n) => Uint8Array.of(line, 100 + n));
const known = async (store: DeviceStore) =>
  (await pinnedLines(store, ME, CONTACT)).map((each) => [each.id[0], each.statement?.n, each.line?.map((one) => one[1])]);

describe("the lines a pin stood on", () => {
  test("statements walked are added up while they lead on from the ones before", async () => {
    const store = memoryStore();
    await notePin(store, ME, CONTACT, place(1, 1));
    expect(await known(store)).toEqual([[1, 1, undefined]]);
    await notePin(store, ME, CONTACT, place(1, 3), { from: 1, line: served(1, 5) });
    expect(await known(store)).toEqual([[1, 3, [102, 103]]]);
    await notePin(store, ME, CONTACT, place(1, 4), { from: 3, line: served(1, 5) });
    expect(await known(store)).toEqual([[1, 4, [102, 103, 104]]]);
    // a walk that began before the place noted gives some of them twice
    await notePin(store, ME, CONTACT, place(1, 5), { from: 2, line: served(1, 6) });
    expect(await known(store)).toEqual([[1, 5, [102, 103, 104, 105]]]);
  });

  test("keeps the count of lock-outs a pin states, takes it for a note from before it was kept, and drops it where a place it isn't given for", async () => {
    const store = memoryStore();
    const counts = async () => (await pinnedLines(store, ME, CONTACT)).map((each) => [each.statement?.n, each.rotations]);
    // a note an earlier build wrote, with no count
    await notePin(store, ME, CONTACT, place(1, 2));
    expect(await counts()).toEqual([[2, undefined]]);
    // the next pass over the same pin, from a pin that states it
    await notePin(store, ME, CONTACT, { ...place(1, 2), rotations: 1 });
    expect(await counts()).toEqual([[2, 1]]);
    // the same pin with no count given leaves it, and the next one with none given drops it, since it was the place before's
    await notePin(store, ME, CONTACT, place(1, 2));
    expect(await counts()).toEqual([[2, 1]]);
    await notePin(store, ME, CONTACT, place(1, 3));
    expect(await counts()).toEqual([[3, undefined]]);
    await notePin(store, ME, CONTACT, { ...place(1, 4), rotations: 2 });
    expect(await counts()).toEqual([[4, 2]]);
  });

  test("a pin another device moved has no statements here, and the ones before it no longer lead to it", async () => {
    const store = memoryStore();
    await notePin(store, ME, CONTACT, place(1, 2), { from: 0, line: served(1, 3) });
    await notePin(store, ME, CONTACT, place(1, 4));
    expect(await known(store)).toEqual([[1, 4, undefined]]);
    await notePin(store, ME, CONTACT, place(1, 6), { from: 5, line: served(1, 7) });
    // the walk began past the place noted: only what leads to the new one is kept
    expect(await known(store)).toEqual([[1, 6, [106]]]);
  });

  test("a line started over goes last, and the one before keeps the place it stood at", async () => {
    const store = memoryStore();
    await notePin(store, ME, CONTACT, place(1, 2), { from: 0, line: served(1, 3) });
    await notePin(store, ME, CONTACT, place(2, 0));
    expect(await known(store)).toEqual([
      [1, 2, [101, 102]],
      [2, 0, undefined],
    ]);
    // the person's record names the line of today, whatever came between
    await notePin(store, ME, CONTACT, place(1, 1));
    expect((await known(store)).map(([line, n]) => [line, n])).toEqual([
      [2, 0],
      [1, 2],
    ]);
  });

  test("two notes at once lose neither", async () => {
    const store = memoryStore();
    await Promise.all([notePin(store, ME, CONTACT, place(1, 2)), notePin(store, ME, CONTACT, place(2, 1))]);
    expect(await known(store)).toHaveLength(2);
  });

  test("a store that won't take the statements keeps the places", async () => {
    const store = memoryStore();
    const small: DeviceStore = {
      ...store,
      get: (key) => store.get(key),
      set: (key, text) => (text.length > 120 ? Promise.reject(new Error("full")) : store.set(key, text)),
    };
    await notePin(small, ME, CONTACT, place(1, 30), { from: 0, line: served(1, 31) });
    expect(await known(store)).toEqual([[1, 30, undefined]]);
  });

  test("a store that can't be read is written nothing over", async () => {
    const store = memoryStore();
    await notePin(store, ME, CONTACT, place(1, 2));
    const locked: DeviceStore = { ...store, get: () => Promise.reject(new Error("locked")), set: (key, text) => store.set(key, text) };
    await expect(notePin(locked, ME, CONTACT, place(2, 0))).rejects.toThrow("locked");
    expect(await known(store)).toEqual([[1, 2, undefined]]);
  });
});
