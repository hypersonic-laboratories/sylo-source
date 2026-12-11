// Words in doubt (client protocol, capability `remote_send_once`): how the thread keeps them, how the chat's row says it, and what a restart does to them.
import { describe, expect, it } from "vitest";

import type { UserItem } from "@/features/chat/store";

import { createStamps, itemsOf } from "./items";
import { foldLines, type Sent } from "./model";
import { TO } from "./row-fixtures";
import { afterRestart, isKeptWords, type LegacySent } from "./words";

const sent = (over: Partial<Sent>): Sent => ({ id: "a", text: "go", after: 0, to: TO, state: { kind: "delivered" }, ...over });

describe("words in doubt, from the thread to the chat's row", () => {
  it("carries the doubt to the row: a check on its way is sending with the computer named, a row for the person to look at is not sent with the look, plain not sent has none", () => {
    const rows = foldLines([], {
      harness: "claude",
      working: false,
      sent: [
        sent({ id: "a", state: { kind: "unknown", key: "k", at: 1 } }),
        sent({ id: "b", state: { kind: "checking", key: "k", at: 1 } }),
        sent({ id: "c", state: { kind: "manual", key: "k" } }),
        sent({ id: "d", state: { kind: "not_sent" } }),
        sent({ id: "e", state: { kind: "sending", key: "k", at: 1 } }),
      ],
    });
    const items = itemsOf(rows, { state: "waiting", stamps: createStamps(() => 1_000, 0, 5), tools: true, host: "Studio" }).filter(
      (i): i is UserItem => i.kind === "user",
    );
    expect(items.map((i) => [i.delivery, i.doubt])).toEqual([
      // counted from the send's own time, so the wait for Not sent survives a reload
      ["sending", { how: "checking", host: "Studio", since: 1 }],
      ["sending", { how: "checking", host: "Studio", since: 1 }],
      ["not_sent", { how: "manual", host: "Studio" }],
      ["not_sent", undefined],
      ["sending", undefined],
    ]);
  });
});

describe("words kept across a restart", () => {
  const legacy = (over: Partial<LegacySent>): LegacySent => ({ id: "a", text: "go", after: 0, delivery: "failed", ...over });

  it("keeps the key of words the app was closed on and puts them in doubt, to be checked and never sent as new", () => {
    const [closedOn, done, delivered] = afterRestart(
      [sent({ id: "a", state: { kind: "sending", key: "k", at: 5 } }), sent({ id: "b", state: { kind: "not_sent" } }), sent({ id: "c" })],
      "h1",
      "r1",
      10,
    );
    expect(closedOn?.state).toEqual({ kind: "unknown", key: "k", at: 5 });
    expect(done?.state).toEqual({ kind: "not_sent" });
    expect(delivered?.state).toEqual({ kind: "delivered" });
  });

  it("moves a row an earlier version kept to a state, failing closed: only words known to be in doubt are checked, a plain failed row is the person's to look at", () => {
    const [closedOn, asked, plain, done] = afterRestart(
      [
        legacy({ id: "a", delivery: "sending", tried: { key: "k", at: 5 } }),
        legacy({ id: "b", delivery: "failed", tried: { key: "k2", at: 6 }, unconfirmed: true }),
        legacy({ id: "c" }),
        legacy({ id: "d", delivery: "sent" }),
      ],
      "h1",
      "r1",
      10,
    );
    expect(closedOn).toMatchObject({ state: { kind: "unknown", key: "k", at: 5 }, to: { host: "h1", run: "r1" } });
    expect(asked?.state).toEqual({ kind: "unknown", key: "k2", at: 6 });
    expect(plain?.state).toMatchObject({ kind: "manual", key: "c" });
    expect(done?.state).toEqual({ kind: "delivered" });
  });

  it("puts words in doubt for longer than the computer keeps their key in the person's hands", () => {
    const old = 10 + 24 * 60 * 60_000;
    const [row] = afterRestart([sent({ state: { kind: "unknown", key: "k", at: 10 } })], "h1", "r1", old);
    expect(row?.state).toEqual({ kind: "manual", key: "k" });
  });

  it("holds the state through the cache, and drops a state of an unknown kind", () => {
    const run = (row: Record<string, unknown>) => ({
      v: 1,
      runs: { a: { host: "h", at: 1, sent: [{ id: "a", text: "go", after: 0, to: { host: "h" }, ...row }], markers: [] } },
    });
    expect(isKeptWords(run({ state: { kind: "unknown", key: "k", at: 1 } }))).toBe(true);
    expect(isKeptWords(run({ state: { kind: "manual", key: "k" } }))).toBe(true);
    expect(isKeptWords(run({ state: { kind: "maybe" } }))).toBe(false);
    expect(isKeptWords(run({ state: { kind: "unknown", key: 1, at: 1 } }))).toBe(false);
    // the version before kept `delivery`, and is still read
    expect(isKeptWords(run({ delivery: "failed", unconfirmed: true, tried: { key: "k", at: 1 } }))).toBe(true);
    expect(isKeptWords(run({ delivery: "failed", unconfirmed: "maybe" }))).toBe(false);
  });
});
