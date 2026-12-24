// The parts of the bench's dev routes that need no object (`dev-bench.ts`): what the clock route reads, the shift it makes, and the ring of what memory
// returned, which keeps note ids alone, and the record of which page each browser look pictured, which keeps salted hashes alone.
import { describe, expect, it } from "vitest";
import {
  clockOffsetMs,
  LOOK_PAGES_KEY,
  LOOK_PAGES_MAX,
  LookPages,
  pageAt,
  RECALL_RING_KEY,
  RECALL_RING_TURNS,
  RecallRing,
  readClockAsk,
  readLooksAsk,
} from "./dev-bench.ts";

describe("the dev clock", () => {
  it("reads a day or null alone", () => {
    expect(readClockAsk('{"day":"2023-05-20"}')).toEqual({ day: "2023-05-20" });
    expect(readClockAsk('{"day":null}')).toEqual({ day: null });
    for (const body of ["", "{}", '{"day":"2023-5-20"}', '{"day":"2023-02-30"}', '{"day":20230520}', '{"day":"2023-05-20","at":1}']) {
      expect(readClockAsk(body), body).toBe("malformed");
    }
  });

  // Breaks if the shift moves the time of day, or is not whole days from the real day to the one asked.
  it("shifts the real time by whole days, so today is the day asked and the hour stays", () => {
    const real = Date.UTC(2026, 10, 29, 15, 42, 7);
    const shifted = real + clockOffsetMs("2023-05-20", real);
    expect(new Date(shifted).toISOString()).toBe("2023-05-20T15:42:07.000Z");
    expect(clockOffsetMs("2026-11-29", real)).toBe(0);
  });

  // Breaks if the shift counts whole UTC days: the prompt's day is the person's local one, so west of UTC in the evening, and east of it just past
  // midnight, a UTC day would make today a day before or after the one asked.
  it("makes today the day asked in the account's own zone, west of UTC in the evening and east of it just past midnight", () => {
    // 20:30 on 29 November in New York is 01:30 on the 30th in UTC.
    const evening = Date.UTC(2026, 10, 30, 1, 30);
    expect(new Date(evening + clockOffsetMs("2023-05-30", evening, "America/New_York")).toISOString()).toBe("2023-05-31T01:30:00.000Z");
    // 00:20 on 30 November in Tokyo is 15:20 on the 29th in UTC.
    const midnight = Date.UTC(2026, 10, 29, 15, 20);
    expect(new Date(midnight + clockOffsetMs("2023-05-30", midnight, "Asia/Tokyo")).toISOString()).toBe("2023-05-29T15:20:00.000Z");
    // A spring-forward day (New York, 12 March 2023) has no whole-day shift at 23:30 standard time, the evening's last hour: it lands a day late, the 13th.
    const late = Date.UTC(2026, 10, 30, 4, 30);
    expect(new Date(late + clockOffsetMs("2023-03-12", late, "America/New_York")).toISOString()).toBe("2023-03-13T04:30:00.000Z");
    // No zone is UTC's.
    expect(new Date(evening + clockOffsetMs("2023-05-30", evening, undefined)).toISOString()).toBe("2023-05-30T01:30:00.000Z");
  });
});

describe("what memory returned", () => {
  // Breaks if the ring keeps anything but numbers, keeps more than its turns, or loses a turn's own order.
  it("keeps the last turns' note ids alone, in their order, the oldest going first", () => {
    const ring = new RecallRing();
    ring.recalled("t-1", [7, 3], 1000);
    ring.searched("t-1", [3, 9]);
    ring.searched("t-1", [11]);
    ring.ended("t-1");
    expect(ring.turns()).toEqual([{ at: new Date(1000).toISOString(), recalled: [7, 3], searched: [3, 9, 11] }]);
    for (let turn = 2; turn <= RECALL_RING_TURNS + 5; turn += 1) {
      ring.recalled(`t-${turn}`, [turn], turn * 1000);
      ring.ended(`t-${turn}`);
    }
    expect(ring.turns()).toHaveLength(RECALL_RING_TURNS);
    expect(ring.turns()[0]?.recalled).toEqual([6]);
    // A turn that recalled nothing and searched nothing is a turn all the same.
    ring.searched("t-quiet", []);
    ring.ended("t-quiet");
    expect(ring.turns().at(-1)).toMatchObject({ recalled: [], searched: [] });
  });

  // Breaks if a Sylo that slept (an idle one does after some seconds) loses what its earlier turns returned: a question asked of it is then no record.
  it("starts from the turns its Sylo kept, and takes what is not theirs as none", () => {
    const kept = new Map<string, unknown>();
    const keep = { get: (key: string): unknown => kept.get(key), put: (key: string, value: unknown): void => void kept.set(key, structuredClone(value)) };
    const before = new RecallRing(keep);
    before.recalled("t-1", [7, 3], 1000);
    before.ended("t-1");
    const after = new RecallRing(keep);
    expect(after.turns()).toEqual([{ at: new Date(1000).toISOString(), recalled: [7, 3], searched: [] }]);
    after.searched("t-2", [5], 2000);
    after.ended("t-2");
    expect(new RecallRing(keep).turns().map((turn) => [turn.recalled, turn.searched])).toEqual([
      [[7, 3], []],
      [[], [5]],
    ]);
    // A turn still going is not kept: it never ended.
    after.recalled("t-3", [1]);
    expect(new RecallRing(keep).turns()).toHaveLength(2);
    for (const bad of ["no", [{ at: "x", recalled: ["words"], searched: [] }], [{ at: 5 }], [null]]) {
      kept.clear();
      kept.set(RECALL_RING_KEY, bad);
      expect(new RecallRing(keep).turns(), JSON.stringify(bad)).toEqual([]);
    }
  });
});

describe("which page each browser look pictured", () => {
  const SignIn = "https://shop.example.com/account/sign-in";
  const kept = () => {
    const held = new Map<string, unknown>();
    return { held, get: (key: string) => held.get(key), put: (key: string, value: unknown) => void held.set(key, value) };
  };

  it("reads a list of addresses alone", () => {
    expect(readLooksAsk('{"pages":[]}')).toEqual({ pages: [] });
    expect(readLooksAsk(JSON.stringify({ pages: [SignIn] }))).toEqual({ pages: [SignIn] });
    for (const body of ["", "null", "[]", "{}", '{"pages":"x"}', '{"pages":["no address"]}', '{"pages":[1]}', '{"pages":[],"salt":"x"}']) {
      expect(readLooksAsk(body), body).toBe("malformed");
    }
  });

  // Breaks if a look's page can't be matched with the page a task names, or the query, the fragment or a trailing slash makes it another page.
  it("matches the page the bench named, by origin and path alone", async () => {
    const looks = new LookPages(kept());
    const [named] = await looks.begin([SignIn]);
    expect(named).toMatch(/^[0-9a-f]{16}$/u);
    await looks.pictured(`${SignIn}/?next=%2Forders#top`, `${SignIn}?next=%2Fcart`, 1000);
    await looks.pictured("https://shop.example.com/account", "https://shop.example.com/account", 2000);
    await looks.pictured("https://other.example.com/account/sign-in", "https://other.example.com/account/sign-in", 3000);
    const seen = looks.seen()?.looks ?? [];
    expect(seen.map((look) => look.at)).toEqual([1000, 2000, 3000].map((at) => new Date(at).toISOString()));
    expect(seen.map((look) => look.page === named)).toEqual([true, false, false]);
    expect(looks.seen()?.truncated).toBe(false);
  });

  // Breaks if the hash can be made again from the address alone, or two runs' hashes compare: a short path is guessed back by hashing the likely ones.
  it("salts each run's hashes with a value no answer gives out, and keeps no address", async () => {
    const store = kept();
    const looks = new LookPages(store);
    const [first] = await looks.begin([SignIn]);
    const plain = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(SignIn));
    expect(first).not.toBe(Array.from(new Uint8Array(plain).slice(0, 8), (byte) => byte.toString(16).padStart(2, "0")).join(""));
    await looks.pictured(`${SignIn}?email=ana%40example.com`, SignIn);
    const salt = (store.held.get(LOOK_PAGES_KEY) as { readonly salt: string }).salt;
    expect(salt).toMatch(/^[0-9a-f]{64}$/u);
    expect(JSON.stringify(looks.seen())).not.toContain(salt);
    expect(JSON.stringify([...store.held.values()])).not.toMatch(/example|sign-in|email/u);
    const [second] = await looks.begin([SignIn]);
    expect(second).not.toBe(first);
    expect(looks.seen()).toEqual({ looks: [], truncated: false });
  });

  it("says a page isn't known where it moved around the look, has no address, or the box hid or cut a part of it", async () => {
    const looks = new LookPages(kept());
    await looks.begin([]);
    await looks.pictured(SignIn, "https://shop.example.com/account");
    await looks.pictured(undefined, SignIn);
    await looks.pictured(SignIn, undefined);
    await looks.pictured("https://shop.example.com/r/[secret]/pay", "https://shop.example.com/r/[secret]/pay");
    await looks.pictured("https://shop.example.com/long…", "https://shop.example.com/long…");
    expect(looks.seen()?.looks.map((look) => look.page)).toEqual([null, null, null, null, null]);
    // A part hidden in the query says nothing of the path.
    expect(pageAt("https://shop.example.com/pay?code=[code]")).toBe("https://shop.example.com/pay");
  });

  // Breaks if an account no run is on has its looks noted, or a kept value that isn't the record's is read as one.
  it("keeps nothing until the bench asks", async () => {
    const store = kept();
    const looks = new LookPages(store);
    expect(looks.recording).toBe(false);
    await looks.pictured(SignIn, SignIn);
    expect([store.held.size, looks.seen()]).toEqual([0, undefined]);
    store.put(LOOK_PAGES_KEY, { salt: 7, looks: "none" });
    expect([looks.recording, looks.seen()]).toEqual([false, undefined]);
    await looks.begin([]);
    expect(looks.recording).toBe(true);
    // Another object on the same storage, as after a sleep, goes on with the record.
    await new LookPages(store).pictured(SignIn, SignIn);
    expect(looks.seen()?.looks).toHaveLength(1);
  });

  it("keeps the first looks up to its bound, and says there were more", async () => {
    const looks = new LookPages(kept());
    await looks.begin([]);
    for (let look = 0; look <= LOOK_PAGES_MAX; look += 1) {
      await looks.pictured(undefined, undefined, look);
    }
    expect(looks.seen()?.looks).toHaveLength(LOOK_PAGES_MAX);
    expect(looks.seen()?.looks[0]?.at).toBe(new Date(0).toISOString());
    expect(looks.seen()?.truncated).toBe(true);
  });
});
