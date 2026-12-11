// A Vault hand-over that is quiet (features/chat/cards/browser/vault-step.ts) is no wait on the person for the
// run book's screens either: the Tasks button's "?" dot and "A background task needs you" read `waitsOnPerson`, which asks the same predicate.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setQuietWait, waitsOnPerson } from "../../core/browser/tasks";
import { bindVaultSource, quietWaitText } from "../chat/cards/browser/vault-step";
import type { GoingRun, RunBook } from "../things/runs";
import { countWords, helpersFor, tally } from "./model";
import { taskIn } from "./task";

const AT = Date.UTC(2026, 10, 6, 12, 0, 0);
const paying = new Set<string>();

const task = {
  runId: "run-1",
  hostId: "host-1",
  asks: [{ id: "handover-run-1-1", since: AT, site: "etsy.com", vault: true as const }],
};
const run: GoingRun = {
  runId: "run-1",
  title: "Signing in to etsy.com",
  startedAt: AT,
  beats: [],
  thread: null,
  state: "waiting",
  handover: true,
  kind: "browser",
  stop: { kind: "none" },
};
const book: RunBook = { going: [run], ended: [] };

beforeEach(() => {
  paying.clear();
  vi.useFakeTimers();
  bindVaultSource({
    companion: () => true,
    payWaiting: (r) => paying.has(r),
    onChange: () => () => {},
  });
  setQuietWait((runId) => (runId === "run-1" ? quietWaitText(task, { own: true, label: "Bison" }) : undefined));
});
afterEach(() => {
  setQuietWait(undefined);
  bindVaultSource(undefined);
  vi.useRealTimers();
});

describe("the Tasks button and its sheet during a quiet Vault step", () => {
  it("reads no wait on the person: no ? dot, no 'needs you'", () => {
    expect(waitsOnPerson(run)).toBe(false);
    const t = tally(helpersFor(book, new Map(), null));
    expect(t.asking).toBe(0);
    expect(countWords(t)).toBe("1 background task running");
  });

  it("reads no wait on the person however long it lasts: nothing asks, and the edge ends the step", () => {
    expect(tally(helpersFor(book, new Map(), null)).asking).toBe(0);
    expect(waitsOnPerson(run)).toBe(false);
    expect(tally(helpersFor(book, new Map(), null)).asking).toBe(0);
  });

  it("reads the wait for a run with a payment waiting on the phone", () => {
    paying.add("run-1");
    expect(tally(helpersFor(book, new Map(), null)).asking).toBe(1);
  });

  it("says in the task's own sheet that it is signing in, not that it needs you", () => {
    const quiet = taskIn(book, new Map(), "run-1", new Map());
    expect(quiet?.status).toBe("running");
    expect(quiet?.now).toBe("Signing in with your saved login on Bison");
  });
});
