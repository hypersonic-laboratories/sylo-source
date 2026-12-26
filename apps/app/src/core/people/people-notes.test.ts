// What this device keeps of an account's contacts goes with the account (./people-notes.ts), though the store can't list its names: every kind of note,
// after a stop at any step of writing or deleting them, and nothing of another account's. The source is held to the kinds listed.
import { encodeBase64url } from "@sylo/protocol/base64url";
import { describe, expect, test } from "vitest";
import { filePathOf } from "../../../test-support/file-path.ts";
import type { DeviceStore } from "../platform/device-store.ts";
import { contactNotes, takeContactCard } from "./contact-talk.ts";
import { forgetChatNotes, forgetPeopleNotes, NOTE_KINDS } from "./people-notes.ts";
import { notePin, pinnedLines } from "./pin-history.ts";
import type { PinChecked, PinsDevice } from "./pin-keeper.ts";
import { noteCard } from "./talk-owed.ts";

const account = (byte: number): Uint8Array => new Uint8Array(32).fill(byte);
const [ME, OTHER, BEN, CARLA] = [account(1), account(2), account(3), account(4)];
const b64 = encodeBase64url;

/** A store whose names a test can see, which ends the app at its `last` write or delete, with that one done or not. */
function lived(last = Number.POSITIVE_INFINITY, isDone = false): DeviceStore & { readonly kept: Map<string, string>; steps: number } {
  const kept = new Map<string, string>();
  const step = (effect: () => void): void => {
    store.steps += 1;
    if (store.steps < last || (store.steps === last && isDone)) {
      effect();
    }
    if (store.steps >= last) {
      throw new Error("this run of the app ended here");
    }
  };
  const store = {
    kept,
    steps: 0,
    get: async (key: string) => kept.get(key),
    set: async (key: string, value: string) => step(() => void kept.set(key, value)),
    delete: async (key: string) => step(() => void kept.delete(key)),
  };
  return store;
}

/** The same names in a store with no stop. */
function reopened(before: { readonly kept: Map<string, string> }): ReturnType<typeof lived> {
  const store = lived();
  for (const [key, value] of before.kept) {
    store.kept.set(key, value);
  }
  return store;
}

const pinOf = (contact: Uint8Array): Extract<PinChecked, { ok: true }> => ({
  ok: true,
  contact,
  first: Uint8Array.of(7),
  n: 0,
  line: Uint8Array.of(7),
  epoch: 1,
  rotations: 0,
  identity: account(9),
});

/** A device of `me` whose checks pass: what the notes are made of is checked by the real core in ./contact-talk.test.ts. */
function deviceOf(me: Uint8Array, contact: Uint8Array): PinsDevice {
  return {
    account: () => me,
    checkContactPin: () => pinOf(contact),
    checkTalkCard: () => ({ ok: true, rotations: 0, n: 1 }),
  } as unknown as PinsDevice;
}

/** Notes everything there is to note of two contacts and of the account's own cards and links. */
async function noteAll(store: DeviceStore, me: Uint8Array): Promise<void> {
  const pin = (contact: Uint8Array): Promise<void> => notePin(store, b64(me), b64(contact), { first: Uint8Array.of(7), n: 0, line: Uint8Array.of(7) });
  const card = (contact: Uint8Array): Promise<unknown> => {
    const served = { line: [Uint8Array.of(7)], talk: Uint8Array.of(8) };
    return takeContactCard(store, deviceOf(me, contact), { contact: b64(contact), link: "invite", pin: Uint8Array.of(6), served });
  };
  // whichever of the two comes first puts the contact in the list
  await pin(BEN);
  await card(BEN);
  await card(CARLA);
  await pin(CARLA);
  await noteCard(store, b64(me), { rotations: 0, n: 1 });
  for (const kind of NOTE_KINDS.account) {
    if (kind !== "talk-owed" && kind !== "noted") {
      await store.set(`sylo.people.${kind}.${b64(me)}`, "[]");
    }
  }
}

const namesOf = (store: { readonly kept: Map<string, string> }, me: Uint8Array): string[] =>
  [...store.kept.keys()].filter((key) => key.includes(`.${b64(me)}`));

describe("the notes of an account's contacts", () => {
  test("all go with the account, and another account's stay", async () => {
    const store = lived();
    await noteAll(store, ME);
    await noteAll(store, OTHER);
    const theirs = namesOf(store, OTHER);
    expect(theirs).toHaveLength(NOTE_KINDS.account.length + 2 * NOTE_KINDS.contact.length);
    await forgetPeopleNotes(store, b64(ME));
    expect([...store.kept.keys()]).toEqual(theirs);
  });

  test("a stop at any step of the deleting leaves what the next one finishes", async () => {
    const whole = lived();
    await noteAll(whole, ME);
    const noted = whole.steps;
    await forgetPeopleNotes(whole, b64(ME));
    for (const isDone of [false, true]) {
      for (let last = noted + 1; last <= whole.steps; last += 1) {
        const stopped = lived(last, isDone);
        await noteAll(stopped, ME);
        await expect(forgetPeopleNotes(stopped, b64(ME))).rejects.toThrow("ended here");
        const again = reopened(stopped);
        await forgetPeopleNotes(again, b64(ME));
        expect([...again.kept.keys()], `step ${last}`).toEqual([]);
      }
    }
  });

  test("a stop at any step of the noting leaves no note the deleting doesn't find", async () => {
    const whole = lived();
    await noteAll(whole, ME);
    for (const isDone of [false, true]) {
      for (let last = 1; last <= whole.steps; last += 1) {
        const stopped = lived(last, isDone);
        await expect(noteAll(stopped, ME)).rejects.toThrow("ended here");
        const again = reopened(stopped);
        await forgetPeopleNotes(again, b64(ME));
        expect([...again.kept.keys()], `step ${last}`).toEqual([]);
      }
    }
  });

  test("a contact noted by two at once is listed with the other", async () => {
    const store = lived();
    const place = { first: Uint8Array.of(7), n: 0, line: Uint8Array.of(7) };
    await Promise.all([BEN, CARLA].map((contact) => notePin(store, b64(ME), b64(contact), place)));
    await forgetChatNotes(store, b64(ME));
    expect([...store.kept.keys()]).toEqual([]);
  });

  test("a device that leaves the account notes its pins afresh once it joins again in the same run", async () => {
    const store = lived();
    const notes = contactNotes(store);
    const pinned = (): Promise<void> => notes.pinned(deviceOf(ME, BEN), b64(BEN), pinOf(BEN));
    await pinned();
    await notes.left(b64(ME));
    expect([...store.kept.keys()]).toEqual([]);
    await pinned();
    expect(await pinnedLines(store, b64(ME), b64(BEN))).toHaveLength(1);
  });
});

describe("the source", () => {
  // the app's sources are checked without Node's types: its built-ins are taken as the tests of this folder take them
  const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
  const { readdirSync, readFileSync } = node.getBuiltinModule("node:fs") as {
    readdirSync(path: string, options: { recursive: true; encoding: "utf8" }): string[];
    readFileSync(path: string, encoding: "utf8"): string;
  };
  const Core = filePathOf(new URL("../", import.meta.url));

  test("names no other kind of note under `sylo.people.`: a new one is added to the list, and so deleted with the account", () => {
    const found = { account: new Set<string>(), contact: new Set<string>() };
    for (const name of readdirSync(Core, { recursive: true, encoding: "utf8" })) {
      if (!/\.tsx?$/.test(name) || /(\.test\.tsx?|(^|[\\/])test-[^\\/]*)$/.test(name)) {
        continue;
      }
      const text = readFileSync(`${Core.replace(/[\\/]$/, "")}/${name}`, "utf8");
      for (const [, kind = "", rest = ""] of text.matchAll(/`sylo\.people\.([a-z-]+)\.\$\{(?:[^{}`]|\{[^{}]*\})*\}([^`]*)`/g)) {
        found[rest === "" ? "account" : "contact"].add(kind);
      }
      // and none is written another way, but the links this phone joined, one note for the whole phone that holds each account's apart
      expect(text.replace('"sylo.people.joining"', "").match(/["']sylo\.people\./g), name).toBeNull();
    }
    // the furthest pins keep their own list of contacts, and they and the joined links go by their own `forget` when the account does
    // (core/device/this-device.ts, `eraseAccount`)
    found.contact.delete("furthest");
    expect([...found.account].sort()).toEqual([...NOTE_KINDS.account].sort());
    expect([...found.contact].sort()).toEqual([...NOTE_KINDS.contact].sort());
  });
});
