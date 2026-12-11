// The operator's move of the seed's own pages to the names as tokens, against a store that only counts: its guard (the tokens on, `dry` counts and
// writes nothing and is counted once per store, `apply` once per store, nothing without a name or a key), what it asks of the store, and what reaches the log.
import { describe, expect, it } from "vitest";
import { NameTokens, type NameTokensHost, nameTokensOn } from "./name-tokens.ts";
import type { SeededTemplate } from "./sealed-store.ts";

const SEEDED: SeededTemplate[] = [
  { id: "page-you", version: 3, template: "{user} is here." },
  { id: "page-sylo", version: 2, template: "{sylo} is {user}'s." },
];

function setup(options: { names?: { person?: string; sylo?: string }; ready?: boolean; seeded?: SeededTemplate[] } = {}) {
  const asked: { apply: boolean; wanted: readonly SeededTemplate[] }[] = [];
  const kv = new Map<string, unknown>();
  const logs: [string, Record<string, unknown>][] = [];
  const failures: unknown[] = [];
  let marker = "store-1";
  const store: NameTokensHost["store"] = {
    tokenisePages: (apply, wanted) => {
      asked.push({ apply, wanted });
      return wanted.length;
    },
  };
  const desk = new NameTokens({
    store,
    seeded: async () => options.seeded ?? SEEDED,
    names: () => options.names ?? { person: "Jack", sylo: "Max" },
    kept: { get: (key) => kv.get(key), put: (key, value) => void kv.set(key, value) },
    marker: () => marker,
    serialize: (task) => task(),
    ready: () => options.ready ?? true,
    log: (event, fields) => void logs.push([event, fields ?? {}]),
    failed: (error) => void failures.push(error),
  });
  const remark = (next: string) => {
    marker = next;
  };
  return { desk, asked, kv, logs, failures, remark };
}

describe("the writing of tokens is behind its own flag", () => {
  it("is off unless the operator says `on`", () => {
    expect(nameTokensOn({})).toBe(false);
    expect(nameTokensOn({ NAME_TOKENS: "" })).toBe(false);
    expect(nameTokensOn({ NAME_TOKENS: "off" })).toBe(false);
    expect(nameTokensOn({ NAME_TOKENS: "ON" })).toBe(false);
    expect(nameTokensOn({ NAME_TOKENS: "on" })).toBe(true);
  });
});

describe("the move of the seed's pages to tokens", () => {
  it("asks the store about the seed's pages alone, and counts under `dry` without writing, once for a store and not at every wake", async () => {
    const run = setup();
    await run.desk.wake("dry", true);
    await run.desk.wake("dry", true);
    await run.desk.wake("dry", true);
    expect(run.asked).toEqual([{ apply: false, wanted: SEEDED }]);
    expect(run.logs).toEqual([["names.tokenise", { dry: 1, pages: 2, seen: 2 }]]);
    // kept beside the apply marker, so a restart of the object does not count again either
    expect([...run.kv.entries()]).toEqual([["names.dried", "store-1"]]);
    const again = new NameTokens({
      store: { tokenisePages: () => 0 },
      seeded: async () => SEEDED,
      names: () => ({ person: "Jack" }),
      kept: { get: (key) => run.kv.get(key), put: () => {} },
      marker: () => "store-1",
      serialize: (task) => task(),
      ready: () => true,
      log: () => {
        throw new Error("counted again");
      },
      failed: () => {},
    });
    await again.wake("dry", true);
    // a store read back under another marker is counted again, and `apply` after a count still moves it
    run.remark("store-2");
    await run.desk.wake("dry", true);
    await run.desk.wake("apply", true);
    expect(run.asked.map((each) => each.apply)).toEqual([false, false, true]);
    expect(Object.fromEntries(run.kv)).toEqual({ "names.dried": "store-2", "names.tokenised": "store-2" });
  });

  it("moves under `apply` in one step, marks the store done, and leaves a store that is done alone", async () => {
    const run = setup();
    await run.desk.wake("apply", true);
    expect(run.asked).toEqual([{ apply: true, wanted: SEEDED }]);
    expect(run.kv.get("names.tokenised")).toBe("store-1");
    await run.desk.wake("apply", true);
    expect(run.asked).toHaveLength(1);
    run.remark("store-2");
    await run.desk.wake("apply", true);
    expect(run.asked).toHaveLength(2);
  });

  it("does nothing when it is off, when the tokens are off, when keys are not held, or while neither name is known, and marks nothing then", async () => {
    for (const mode of [undefined, "", "yes", "APPLY"]) {
      const run = setup();
      await run.desk.wake(mode, true);
      expect(run.asked).toEqual([]);
    }
    // the operator's flag for writing tokens is off: not even a count
    const off = setup();
    await off.desk.wake("apply", false);
    await off.desk.wake("dry", false);
    expect(off.asked).toEqual([]);
    expect(off.kv.size).toBe(0);
    const locked = setup({ ready: false });
    await locked.desk.wake("apply", true);
    expect(locked.asked).toEqual([]);
    const unnamed = setup({ names: { person: " " } });
    await unnamed.desk.wake("apply", true);
    expect(unnamed.asked).toEqual([]);
    expect(unnamed.kv.size).toBe(0);
    expect(unnamed.logs).toEqual([["names.tokenise", { skipped: 1 }]]);
  });

  it("logs counts alone: never a name, an id or a word", async () => {
    const run = setup();
    await run.desk.wake("apply", true);
    expect(JSON.stringify(run.logs)).not.toMatch(/Jack|Max|store-1|page-you|\{user\}/);
  });
});
