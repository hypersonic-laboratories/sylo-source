import type { IdeaWire } from "@sylo/protocol/client/ideas";
import type { IdeasView } from "@sylo/protocol/client/ideas-held";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { closeCache, openCache, readCached, WRITE_AFTER_MS, writeCached } from "../../core/cache/cache";
import type { CacheSealer, CacheShelf } from "../../core/cache/sealed-cache";
import { dropKept, forgetKeptIdeas, IDEAS_SLOT, isIdeasSlot, KEEP_IDEAS, noteIdeas, standIn, useKeptIdeas } from "./cached";
import { forgetLocalIdeas } from "./live-store";

vi.mock("react-native-mmkv", () => ({ createMMKV: () => ({}) }));

function shelf(): CacheShelf {
  const entries = new Map<string, Uint8Array | string>();
  return {
    getBytes: (key) => {
      const value = entries.get(key);
      return value instanceof Uint8Array ? value : undefined;
    },
    setBytes: (key, value) => void entries.set(key, value),
    getText: (key) => {
      const value = entries.get(key);
      return typeof value === "string" ? value : undefined;
    },
    setText: (key, value) => void entries.set(key, value),
    remove: (key) => void entries.delete(key),
    clear: () => entries.clear(),
  };
}
const sealer: CacheSealer = { owner: "me", seal: (_slot, plain) => plain, open: (_slot, envelope) => envelope };

const NOW = 1_800_000_000_000;
const ULID = (n: number) => `01HZZZZZZZZZZZZZZZZZZZ${String(n).padStart(4, "0")}`;
const idea = (n: number, over: Partial<IdeaWire> = {}): IdeaWire => ({
  id: ULID(n),
  section: "time",
  icon: "newspaper",
  title: `I can draft reply ${n}`,
  body: "His follow-up is still unanswered.",
  why: "I picked this because you wrote that he is waiting.",
  does: [{ name: "A draft reply", line: "Short, in your voice." }],
  basis: [{ kind: "note", line: "From Mepedia: he is waiting" }],
  createdAt: NOW - 1000,
  expiresAt: NOW + 86_400_000,
  ...over,
});
const view = (status: IdeasView["status"], ideas: IdeaWire[] = [], over: Partial<IdeasView> = {}): IdeasView => ({
  status,
  ideas,
  generating: false,
  nextAt: undefined,
  readAt: undefined,
  ops: new Set(),
  ...over,
});

let disk: CacheShelf;
const settleWrites = () => vi.advanceTimersByTime(WRITE_AFTER_MS + 1);

/** The app starts over: nothing in memory, the device's cache still holds what it held. */
function relaunch(): void {
  closeCache({ wipe: false });
  forgetKeptIdeas();
  openCache(sealer, disk);
}

beforeEach(() => {
  vi.useFakeTimers();
  disk = shelf();
  forgetKeptIdeas();
  openCache(sealer, disk);
});
afterEach(() => {
  closeCache({ wipe: false });
  closeCache({ wipe: true });
  forgetKeptIdeas();
  vi.useRealTimers();
});

describe("the ideas kept for the next launch", () => {
  it("are put back before anything live, and stand in for a list not held yet", () => {
    noteIdeas(view("ready", [idea(1), idea(2)]), NOW);
    settleWrites();
    relaunch();
    const kept = useKeptIdeas.getState().kept;
    expect(kept?.ideas.map((each) => each.id)).toEqual([ULID(1), ULID(2)]);
    // the tab has no list yet (not asked for, or on its way): it draws the kept one as a current list
    for (const held of [undefined, view("idle"), view("loading")]) {
      const shown = standIn(held, kept ?? null, NOW);
      expect(shown?.status).toBe("ready");
      expect(shown?.ideas.map((each) => each.id)).toEqual([ULID(1), ULID(2)]);
    }
    // the connection down: it says so, with the kept ideas under it and when they were told
    const down = standIn(view("offline"), kept ?? null, NOW);
    expect(down?.status).toBe("offline");
    expect(down?.ideas).toHaveLength(2);
    expect(down?.readAt).toBe(NOW);
  });

  it("are not put back when your Sylo told a list first, and never replace one", () => {
    noteIdeas(view("ready", [idea(1)]), NOW);
    settleWrites();
    closeCache({ wipe: false });
    forgetKeptIdeas();
    noteIdeas(view("ready", [idea(9)]), NOW + 5);
    openCache(sealer, disk);
    expect(useKeptIdeas.getState().kept?.ideas.map((each) => each.id)).toEqual([ULID(9)]);
    // a list held always wins over the kept one: with ideas, current, or a Sylo with none to give
    const kept = useKeptIdeas.getState().kept;
    expect(standIn(view("ready", []), kept, NOW)?.ideas).toEqual([]);
    expect(standIn(view("unavailable"), kept, NOW)?.ideas).toEqual([]);
    const held = view("loading", [idea(3)]);
    expect(standIn(held, kept, NOW)).toBe(held);
  });

  it("drops a value of a bad shape and keeps nothing of it", () => {
    const good = { v: 1, savedAt: NOW, ideas: [idea(1)] };
    expect(isIdeasSlot(good)).toBe(true);
    expect(isIdeasSlot({ ...good, v: 2 })).toBe(false);
    expect(isIdeasSlot({ ...good, savedAt: "now" })).toBe(false);
    expect(isIdeasSlot({ ...good, ideas: [{ id: "x" }] })).toBe(false);
    expect(isIdeasSlot({ ...good, ideas: Array.from({ length: KEEP_IDEAS + 1 }, (_, i) => idea(i + 1)) })).toBe(false);
    expect(writeCached(IDEAS_SLOT, { ...good, ideas: [{ id: "x" }] })).toBe(true);
    relaunch();
    expect(useKeptIdeas.getState().kept).toBeNull();
    expect(readCached(IDEAS_SLOT, isIdeasSlot)).toBeUndefined();
  });

  it("never write an unready list over a kept one, and a current empty list clears it", () => {
    noteIdeas(view("ready", [idea(1)]), NOW);
    settleWrites();
    const kept = useKeptIdeas.getState().kept;
    for (const status of ["idle", "loading", "offline", "busy", "locked", "unavailable"] as const) noteIdeas(view(status), NOW + 1);
    settleWrites();
    expect(useKeptIdeas.getState().kept).toBe(kept);
    relaunch();
    expect(useKeptIdeas.getState().kept?.ideas).toHaveLength(1);
    // the person took up or turned down all of them, and your Sylo said so
    noteIdeas(view("ready", []), NOW + 2);
    settleWrites();
    relaunch();
    expect(useKeptIdeas.getState().kept?.ideas).toEqual([]);
    expect(standIn(undefined, useKeptIdeas.getState().kept, NOW)).toBeUndefined();
  });

  it("do not write the same list twice, and leave out an idea past its time", () => {
    noteIdeas(view("ready", [idea(1), idea(2, { expiresAt: NOW + 10 })]), NOW);
    const kept = useKeptIdeas.getState().kept;
    noteIdeas(view("ready", [idea(1), idea(2, { expiresAt: NOW + 10 })]), NOW + 50);
    expect(useKeptIdeas.getState().kept).toBe(kept);
    expect(standIn(undefined, kept, NOW + 11)?.ideas.map((each) => each.id)).toEqual([ULID(1)]);
    expect(standIn(undefined, { ...kept!, ideas: [idea(2, { expiresAt: NOW + 10 })] }, NOW + 11)).toBeUndefined();
  });

  it("let go of an idea turned down at once, and it is still gone after a relaunch", () => {
    noteIdeas(view("ready", [idea(1), idea(2), idea(3)]), NOW);
    dropKept(ULID(2));
    expect(standIn(undefined, useKeptIdeas.getState().kept, NOW)?.ideas.map((each) => each.id)).toEqual([ULID(1), ULID(3)]);
    settleWrites();
    relaunch();
    expect(useKeptIdeas.getState().kept?.ideas.map((each) => each.id)).toEqual([ULID(1), ULID(3)]);
    // an idea the list never held, and a list never kept, change nothing
    dropKept(ULID(9));
    forgetKeptIdeas();
    dropKept(ULID(1));
    expect(useKeptIdeas.getState().kept).toBeNull();
  });

  it("go from memory with the session", () => {
    noteIdeas(view("ready", [idea(1)]), NOW);
    forgetLocalIdeas();
    expect(useKeptIdeas.getState().kept).toBeNull();
    expect(standIn(undefined, useKeptIdeas.getState().kept, NOW)).toBeUndefined();
  });
});
