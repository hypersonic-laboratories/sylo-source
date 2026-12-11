// The browser tasks a device keeps for their cards: the sites a task reached, each hand-over and what came of it, the person holding its
// browser, and how it ended, which outlives the run in the chat; any other run is none of its business.

import type { Run } from "@sylo/protocol/client/session";
import { describe, expect, it } from "vitest";
import {
  BrowserTasks,
  handsBack,
  isBrowserWait,
  MAX_LABELS,
  MISS_GRACE_MS,
  recordsHandBack,
  taskEnded,
  taskThread,
  waitingForBrowser,
  waitingForRoom,
  waitsOnPerson,
  waitsOnVault,
} from "./tasks.ts";

const AT = Date.UTC(2026, 9, 17, 12, 0, 0);
const run = (change: Partial<Run> = {}): Run => ({ runId: "run-1", title: "Filling the cart", state: "running", startedAt: AT, kind: "browser", ...change });

function setup() {
  let now = AT;
  const tasks = new BrowserTasks(() => now);
  let told = 0;
  tasks.subscribe(() => {
    told += 1;
  });
  return {
    tasks,
    told: () => told,
    tick: (ms: number) => {
      now += ms;
    },
  };
}

describe("a task that waits for a browser (it has none to take)", () => {
  const waiting = (change: Partial<Run> = {}) => run({ state: "waiting", label: "Waiting for the browser", ...change });
  const taskOf = (change: Partial<Run> = {}) => {
    const t = setup();
    t.tasks.seen([waiting(change)]);
    return t.tasks.get("run-1");
  };

  it("is one whose updates say it waits for the browser, and no longer once they say anything else", () => {
    const t = setup();
    t.tasks.seen([waiting()]);
    expect(waitingForBrowser(t.tasks.get("run-1"))).toBe(true);
    t.tasks.heard({ kind: "run_update", run: run({ state: "running" }) });
    expect(waitingForBrowser(t.tasks.get("run-1"))).toBe(false);
  });

  // The edge says why a task waits (packages/loop `#waitingForBrowserLabel`, I1): the wait with its reason is still the wait for the browser.
  it("is one whose update says why it waits, too", () => {
    const t = setup();
    t.tasks.seen([waiting({ label: "Waiting for the browser: 2 tasks are waiting on you" })]);
    expect(waitingForBrowser(t.tasks.get("run-1"))).toBe(true);
    expect(isBrowserWait("Waiting for the browser: a task is waiting on you")).toBe(true);
    expect(isBrowserWait("Waiting for the browser to finish loading the cart page")).toBe(false);
  });

  it("is not a task the person holds, one that waits on their hand or on a question, one that ended, or one this device never heard of", () => {
    expect(waitingForBrowser(taskOf({ control: "person", label: "You're in control" }))).toBe(false);
    expect(waitingForBrowser(taskOf({ control: "person" }))).toBe(false);
    expect(waitingForBrowser(taskOf({ handover: true, label: "Asked you to take control on example.com" }))).toBe(false);
    expect(waitingForBrowser(taskOf({ open: true }))).toBe(false);
    expect(waitingForBrowser(taskOf({ label: "Waiting on your Mac" }))).toBe(false);
    expect(waitingForBrowser(taskOf({ state: "running" }))).toBe(false);
    expect(waitingForBrowser(undefined)).toBe(false);
    const t = setup();
    t.tasks.seen([waiting()]);
    t.tasks.heard({ kind: "run_end", run: waiting(), outcome: "stopped", at: AT + 1 });
    expect(waitingForBrowser(t.tasks.get("run-1"))).toBe(false);
  });
});

describe("a task that waits for the person, with its browser, is not one that waits for a browser", () => {
  // a plain question to the person (a run that waits with no label), or any other words than the queue's, or a payment or approval card
  const asking = (change: Partial<Run> = {}) => run({ state: "waiting", ...change });
  const taskOf = (change: Partial<Run>) => {
    const t = setup();
    t.tasks.seen([asking(change)]);
    return t.tasks.get("run-1");
  };

  it("has its browser to take over: a question with no label, other words, a payment or an approval", () => {
    expect(waitingForBrowser(taskOf({}))).toBe(false);
    expect(waitingForBrowser(taskOf({ label: "Asked you a question" }))).toBe(false);
    expect(waitingForBrowser(taskOf({ label: "Waiting for your approval" }))).toBe(false);
    expect(waitingForBrowser(taskOf({ label: "Waiting for your payment" }))).toBe(false);
    // while the same words as the queue's still are
    expect(waitingForBrowser(taskOf({ label: " waiting for the browser " }))).toBe(true);
  });

  it("is a task that asks after it had waited for a browser no more", () => {
    const t = setup();
    t.tasks.seen([asking({ label: "Waiting for the browser" })]);
    expect(waitingForBrowser(t.tasks.get("run-1"))).toBe(true);
    t.tasks.heard({ kind: "run_update", run: asking() });
    expect(waitingForBrowser(t.tasks.get("run-1"))).toBe(false);
  });
});

describe("the browser tasks a device keeps", () => {
  it("keeps the host a run names, until a later update names none", () => {
    const t = setup();
    t.tasks.seen([run({ hostId: "chrome-1" })]);
    expect(t.tasks.get("run-1")?.hostId).toBe("chrome-1");
    t.tasks.heard({ kind: "run_update", run: run({ hostId: "chrome-1", label: "On example.com" }) });
    expect(t.tasks.get("run-1")?.hostId).toBe("chrome-1");
    t.tasks.heard({ kind: "run_update", run: run({ label: "On example.com" }) });
    expect(t.tasks.get("run-1")?.hostId).toBeUndefined();
  });

  it("keeps browser tasks alone, with each site they reach in order", () => {
    const t = setup();
    t.tasks.seen([run({ runId: "run-0", kind: "task" }), run()]);
    expect(t.tasks.tasks.map((each) => each.runId)).toEqual(["run-1"]);
    t.tick(1000);
    t.tasks.heard({ kind: "run_update", run: run({ label: "On example.com", site: "example.com" }) });
    t.tick(1000);
    t.tasks.heard({ kind: "run_update", run: run({ label: "On shop.example.com", site: "shop.example.com" }) });
    t.tasks.heard({ kind: "run_update", run: run({ label: "Opening a new tab" }) });
    t.tasks.heard({ kind: "run_update", run: run({ label: "On shop.example.com", site: "shop.example.com" }) });
    const task = t.tasks.get("run-1");
    expect(task?.visits).toEqual([
      { site: "example.com", at: AT + 1000 },
      { site: "shop.example.com", at: AT + 2000 },
    ]);
    expect(task?.site).toBe("shop.example.com");
  });

  it("keeps each distinct label the run says, in order, once while it holds", () => {
    const t = setup();
    t.tasks.seen([run()]);
    expect(t.tasks.get("run-1")?.labels).toEqual([]);
    t.tick(1000);
    t.tasks.heard({ kind: "run_update", run: run({ label: "On example.com" }) });
    t.tick(1000);
    t.tasks.heard({ kind: "run_update", run: run({ label: "On example.com", progress: 10 }) });
    const told = t.told();
    t.tasks.heard({ kind: "run_update", run: run({ label: "On example.com" }) });
    expect(t.told()).toBe(told);
    t.tick(1000);
    t.tasks.heard({ kind: "run_update", run: run({ label: "  Tap Reserve to confirm 7:00 PM " }) });
    t.tick(1000);
    t.tasks.heard({ kind: "run_update", run: run() });
    t.tick(1000);
    t.tasks.heard({ kind: "run_update", run: run({ label: "On example.com" }) });
    expect(t.tasks.get("run-1")?.labels).toEqual([
      { label: "On example.com", at: AT + 1000 },
      { label: "Tap Reserve to confirm 7:00 PM", at: AT + 3000 },
      { label: "On example.com", at: AT + 5000 },
    ]);
  });

  it("keeps the newest labels only, so a long task cannot grow without end", () => {
    const t = setup();
    t.tasks.seen([run()]);
    for (let i = 0; i < MAX_LABELS + 25; i += 1) {
      t.tick(10);
      t.tasks.heard({ kind: "run_update", run: run({ label: `Step ${i}` }) });
    }
    const labels = t.tasks.get("run-1")?.labels ?? [];
    expect(labels).toHaveLength(MAX_LABELS);
    expect(labels.at(0)?.label).toBe("Step 25");
    expect(labels.at(-1)?.label).toBe(`Step ${MAX_LABELS + 24}`);
  });

  it("opens an ask on a hand-over, which the person taking the browser answers done, and holds when they took it", () => {
    const t = setup();
    t.tasks.seen([run({ site: "example.com" })]);
    t.tick(1000);
    t.tasks.heard({ kind: "run_update", run: run({ state: "waiting", handover: true, site: "example.com" }) });
    expect(t.tasks.get("run-1")?.asks).toEqual([{ id: "handover-run-1-1", since: AT + 1000, site: "example.com" }]);
    t.tick(1000);
    t.tasks.heard({ kind: "run_update", run: run({ state: "waiting", control: "person", site: "example.com" }) });
    expect(t.tasks.get("run-1")).toMatchObject({
      asks: [{ id: "handover-run-1-1", answer: { outcome: "done", at: AT + 2000 } }],
      control: { since: AT + 2000 },
    });
    t.tick(1000);
    t.tasks.handedBack("run-1", "All yours");
    t.tasks.heard({ kind: "run_update", run: run({ site: "example.com" }) });
    expect(t.tasks.get("run-1")).toMatchObject({ handedBack: { at: AT + 3000, note: "All yours" } });
    expect(t.tasks.get("run-1")?.control).toBeUndefined();
  });

  it("keeps at most one withdrawn ask: a task held and let go again and again leaves one quiet line, never a stack", () => {
    const t = setup();
    t.tasks.seen([run({ site: "github.com" })]);
    const hold = () => {
      t.tick(1000);
      t.tasks.heard({ kind: "run_update", run: run({ state: "waiting", handover: true, site: "github.com" }) });
    };
    const letGo = () => {
      t.tick(1000);
      t.tasks.heard({ kind: "run_update", run: run({ site: "github.com" }) });
    };
    const asks = () => t.tasks.get("run-1")?.asks.map((ask) => [ask.id, ask.answer?.outcome]);
    hold();
    expect(asks()).toEqual([["handover-run-1-1", undefined]]);
    letGo();
    expect(asks()).toEqual([["handover-run-1-1", "done"]]);
    // the next ask opens: the withdrawn one is dropped, and the new one never takes a number that stood before
    hold();
    expect(asks()).toEqual([["handover-run-1-2", undefined]]);
    letGo();
    hold();
    expect(asks()).toEqual([["handover-run-1-3", undefined]]);
    letGo();
    expect(asks()).toEqual([["handover-run-1-3", "done"]]);
    // the open one is never dropped while the run waits on it
    hold();
    t.tasks.heard({ kind: "run_update", run: run({ state: "waiting", handover: true, site: "github.com", label: "still here" }) });
    expect(asks()).toEqual([["handover-run-1-4", undefined]]);
  });

  it("keeps the receipts of asks that were answered: turned down, and taken over then handed back", () => {
    const t = setup();
    t.tasks.seen([run({ site: "example.com" })]);
    t.tasks.heard({ kind: "run_update", run: run({ state: "waiting", handover: true }) });
    t.tasks.declined("run-1", "handover-run-1-1");
    t.tasks.heard({ kind: "run_update", run: run({}) });
    t.tick(1000);
    // a withdrawn ask, then one the person took over and handed back, then a new one
    t.tasks.heard({ kind: "run_update", run: run({ state: "waiting", handover: true }) });
    t.tick(1000);
    t.tasks.heard({ kind: "run_update", run: run({ state: "waiting", control: "person" }) });
    t.tick(1000);
    t.tasks.handedBack("run-1", undefined);
    t.tasks.heard({ kind: "run_update", run: run({}) });
    t.tick(1000);
    t.tasks.heard({ kind: "run_update", run: run({ state: "waiting", handover: true }) });
    expect(t.tasks.get("run-1")?.asks.map((ask) => [ask.id, ask.answer?.outcome])).toEqual([
      ["handover-run-1-1", "declined"],
      ["handover-run-1-2", "done"],
      ["handover-run-1-3", undefined],
    ]);
  });

  it("marks a hand-over that waits on a request only a full device's Vault answers, as it comes and as it goes (rule 915)", () => {
    const t = setup();
    t.tasks.seen([run({ site: "example.com" })]);
    t.tasks.heard({ kind: "run_update", run: run({ state: "waiting", handover: true, site: "example.com" }) });
    expect(waitsOnVault(t.tasks.get("run-1"))).toBe(false);
    // the request opens while the hand-over stays: the same ask, now one the Vault answers
    t.tasks.heard({ kind: "run_update", run: run({ state: "waiting", handover: true, vault: true, site: "example.com" }) });
    expect(t.tasks.get("run-1")?.asks).toEqual([{ id: "handover-run-1-1", since: AT, site: "example.com", vault: true }]);
    expect(waitsOnVault(t.tasks.get("run-1"))).toBe(true);
    // the request ends, the hand-over stays
    t.tasks.heard({ kind: "run_update", run: run({ state: "waiting", handover: true, site: "example.com" }) });
    expect(waitsOnVault(t.tasks.get("run-1"))).toBe(false);
    // a hand-over that comes with it, answered by the person's taking the browser: no longer waiting on it
    t.tasks.heard({ kind: "run_update", run: run({ state: "waiting", handover: true, vault: true, site: "example.com" }) });
    t.tasks.heard({ kind: "run_update", run: run({ state: "waiting", control: "person", site: "example.com" }) });
    expect(waitsOnVault(t.tasks.get("run-1"))).toBe(false);
    expect(waitsOnVault(undefined)).toBe(false);
  });

  it("answers an ask declined when the person says not now, and never asks again while the task is being stopped", () => {
    const t = setup();
    t.tasks.heard({ kind: "run_start", run: run() });
    t.tasks.heard({ kind: "run_update", run: run({ state: "waiting", handover: true }) });
    t.tasks.declined("run-1", "handover-run-1-1");
    // the task's updates before its stop lands still carry the hand-over it asked for: that is the one turned down, never a new card
    t.tasks.heard({ kind: "run_update", run: run({ state: "waiting", handover: true, label: "still waiting" }) });
    expect(t.tasks.get("run-1")?.asks.map((ask) => [ask.id, ask.answer?.outcome])).toEqual([["handover-run-1-1", "declined"]]);
    t.tasks.heard({ kind: "run_end", run: run(), outcome: "stopped", at: AT + 5000 });
    expect(t.tasks.get("run-1")?.asks.map((ask) => [ask.id, ask.answer?.outcome])).toEqual([["handover-run-1-1", "declined"]]);
  });

  it("keeps a Not now as a fact about the wait: no card comes back for it, however long the stop takes and whatever the connection did", () => {
    const t = setup();
    t.tasks.heard({ kind: "run_start", run: run() });
    t.tasks.heard({ kind: "run_update", run: run({ state: "waiting", handover: true }) });
    t.tasks.declined("run-1", "handover-run-1-1");
    // an offline moment and a sync later, a minute on: the run still reports the hand-over it waits on, and it is the one turned down
    t.tick(60_000);
    t.tasks.seen([run({ state: "waiting", handover: true })], true);
    t.tasks.heard({ kind: "run_update", run: run({ state: "waiting", handover: true }) });
    expect(t.tasks.get("run-1")?.asks.map((ask) => [ask.id, ask.answer?.outcome])).toEqual([["handover-run-1-1", "declined"]]);
  });

  it("ends the standing Not now when the task goes on or ends: a hand-over after that is a new ask", () => {
    const t = setup();
    t.tasks.heard({ kind: "run_start", run: run() });
    t.tasks.heard({ kind: "run_update", run: run({ state: "waiting", handover: true }) });
    t.tasks.declined("run-1", "handover-run-1-1");
    // the task went on (the stop was not what it did): its next wait is its own
    t.tasks.heard({ kind: "run_update", run: run() });
    t.tasks.heard({ kind: "run_update", run: run({ state: "waiting", handover: true }) });
    expect(t.tasks.get("run-1")?.asks.map((ask) => [ask.id, ask.answer?.outcome])).toEqual([
      ["handover-run-1-1", "declined"],
      ["handover-run-1-2", undefined],
    ]);
  });

  it("ends a hand-over by a stop while it waits, or while the person still holds the browser, but not one handed back before it", () => {
    const waiting = setup();
    waiting.tasks.heard({ kind: "run_update", run: run({ state: "waiting", handover: true, site: "example.com" }) });
    waiting.tasks.heard({ kind: "run_end", run: run(), outcome: "stopped", at: AT + 5000 });
    expect(waiting.tasks.get("run-1")?.asks.map((ask) => ask.answer)).toEqual([{ outcome: "stopped", at: AT + 5000 }]);

    const held = setup();
    held.tasks.heard({ kind: "run_update", run: run({ state: "waiting", handover: true, site: "example.com" }) });
    held.tick(1000);
    held.tasks.heard({ kind: "run_update", run: run({ state: "waiting", control: "person", site: "example.com" }) });
    // A stop while the person holds the browser sends only the run's end.
    held.tasks.heard({ kind: "run_end", run: run(), outcome: "stopped", at: AT + 5000 });
    expect(held.tasks.get("run-1")).toMatchObject({ asks: [{ answer: { outcome: "stopped", at: AT + 5000 } }], ended: { outcome: "stopped" } });
    expect(held.tasks.get("run-1")?.control).toBeUndefined();

    const back = setup();
    back.tasks.heard({ kind: "run_update", run: run({ state: "waiting", handover: true }) });
    back.tick(1000);
    back.tasks.heard({ kind: "run_update", run: run({ state: "waiting", control: "person" }) });
    back.tick(1000);
    back.tasks.heard({ kind: "run_update", run: run() });
    back.tasks.heard({ kind: "run_end", run: run(), outcome: "stopped", at: AT + 5000 });
    expect(back.tasks.get("run-1")?.asks.map((ask) => ask.answer)).toEqual([{ outcome: "done", at: AT + 1000 }]);

    const done = setup();
    done.tasks.heard({ kind: "run_update", run: run({ state: "waiting", handover: true }) });
    done.tasks.heard({ kind: "run_update", run: run({ state: "waiting", control: "person" }) });
    done.tasks.heard({ kind: "run_end", run: run(), outcome: "done", at: AT + 5000 });
    expect(done.tasks.get("run-1")?.asks.map((ask) => ask.answer?.outcome)).toEqual(["done"]);
  });

  it("keeps a browser opened for the person as open while its updates say so, its asks marked so, and why it ended", () => {
    const t = setup();
    t.tasks.heard({ kind: "run_start", run: run({ title: "Your browser" }) });
    t.tasks.heard({ kind: "run_update", run: run({ title: "Your browser", open: true }) });
    expect(t.tasks.get("run-1")?.open).toBe(true);
    t.tasks.heard({ kind: "run_update", run: run({ title: "Your browser", state: "waiting", handover: true, site: "example.com", open: true }) });
    expect(t.tasks.get("run-1")?.asks).toEqual([{ id: "handover-run-1-1", since: AT, site: "example.com", open: true }]);
    // "Not now" closes it with a stop: words would be its note.
    t.tasks.declined("run-1", "handover-run-1-1");
    t.tasks.heard({ kind: "run_end", run: run(), outcome: "done", at: AT + 600_000, reason: "unused" });
    expect(t.tasks.get("run-1")).toMatchObject({ open: true, ended: { outcome: "done", at: AT + 600_000, reason: "unused" } });

    // One that closes with its ask still open closes the ask with it.
    const unused = setup();
    unused.tasks.heard({ kind: "run_update", run: run({ state: "waiting", handover: true, site: "example.com", open: true }) });
    unused.tasks.heard({ kind: "run_end", run: run(), outcome: "done", at: AT + 600_000, reason: "unused" });
    expect(unused.tasks.get("run-1")?.asks.map((ask) => ask.answer)).toEqual([{ outcome: "closed", at: AT + 600_000 }]);
  });

  it("drops open once a note makes the opened browser a task of its own", () => {
    const t = setup();
    t.tasks.heard({ kind: "run_start", run: run() });
    t.tasks.heard({ kind: "run_update", run: run({ state: "waiting", site: "example.com", open: true }) });
    t.tasks.heard({ kind: "run_update", run: run({ label: "On example.com", site: "example.com" }) });
    expect(t.tasks.get("run-1")?.open).toBeUndefined();
  });

  it("keeps a task after its run ends, with how and when, and tells listeners only of what changed", () => {
    const t = setup();
    t.tasks.heard({ kind: "run_start", run: run() });
    const before = t.told();
    t.tasks.heard({ kind: "run_update", run: run() });
    expect(t.told()).toBe(before);
    t.tasks.heard({ kind: "run_end", run: run(), outcome: "stopped", at: AT + 5000 });
    expect(t.tasks.get("run-1")?.ended).toEqual({ outcome: "stopped", at: AT + 5000 });
    t.tasks.heard({ kind: "run_end", run: run(), outcome: "done", at: AT + 6000 });
    expect(t.tasks.get("run-1")?.ended?.outcome).toBe("stopped");
    t.tasks.forget();
    expect(t.tasks.tasks).toEqual([]);
  });

  it("reads a run the session lists again as going on, not as the end this device heard of it", () => {
    const t = setup();
    t.tasks.heard({ kind: "run_start", run: run() });
    t.tasks.heard({ kind: "run_end", run: run(), outcome: "done", at: AT + 5000 });
    expect(t.tasks.get("run-1")?.ended).toEqual({ outcome: "done", at: AT + 5000 });
    // the person asks for more in the same browser: the same errand is listed again, running
    t.tick(10_000);
    t.tasks.heard({ kind: "run_update", run: run({ label: "On example.com", site: "example.com" }) });
    expect(t.tasks.get("run-1")).toMatchObject({ state: "running", site: "example.com" });
    expect(t.tasks.get("run-1")?.ended).toBeUndefined();
    // and a device that was away comes back to it going: the sync lists it, so it is not ended either
    t.tasks.heard({ kind: "run_end", run: run(), outcome: "done", at: AT + 20_000 });
    expect(t.tasks.get("run-1")?.ended?.at).toBe(AT + 20_000);
    t.tasks.seen([run({ state: "waiting" })]);
    expect(t.tasks.get("run-1")).toMatchObject({ state: "waiting" });
    expect(t.tasks.get("run-1")?.ended).toBeUndefined();
  });
});

describe("a task that waits on the person", () => {
  const taskOf = (change: Partial<Run>) => {
    const t = setup();
    t.tasks.seen([run({ state: "waiting", ...change })]);
    return t.tasks.get("run-1");
  };

  it("is one in its wait: a hand-over, or a question, and the person's hold of a browser", () => {
    expect(waitsOnPerson(taskOf({ handover: true }))).toBe(true);
    expect(waitsOnPerson(taskOf({}))).toBe(true);
    expect(waitsOnPerson(taskOf({ control: "person" }))).toBe(true);
    expect(waitsOnPerson(taskOf({ open: true, control: "person" }))).toBe(true);
  });

  it("is not one at work, one in line for a browser, an offer of a browser opened for them, one that ended, or one this device never heard of", () => {
    expect(waitsOnPerson(taskOf({ state: "running" }))).toBe(false);
    expect(waitsOnPerson(taskOf({ label: "Waiting for the browser" }))).toBe(false);
    expect(waitsOnPerson(taskOf({ open: true, handover: true }))).toBe(false);
    expect(waitsOnPerson(undefined)).toBe(false);
    const ended = setup();
    ended.tasks.seen([run({ state: "waiting", handover: true })]);
    ended.tasks.heard({ kind: "run_end", run: run(), outcome: "done", at: AT + 1000 });
    expect(waitsOnPerson(ended.tasks.get("run-1"))).toBe(false);
  });

  it("closes the hand-over it still asked when it ends, whatever the task was", () => {
    for (const outcome of ["done", "failed"] as const) {
      const t = setup();
      t.tasks.seen([run({ state: "waiting", handover: true, site: "example.com" })]);
      t.tasks.heard({ kind: "run_end", run: run(), outcome, at: AT + 5000 });
      expect(t.tasks.get("run-1")?.asks.map((ask) => ask.answer)).toEqual([{ outcome: "closed", at: AT + 5000 }]);
    }
    const gone = setup();
    gone.tasks.seen([run({ state: "waiting", handover: true })]);
    gone.tasks.gone("run-1");
    expect(gone.tasks.get("run-1")?.asks.map((ask) => ask.answer?.outcome)).toEqual(["closed"]);
  });
});

describe("whether handing back from this device gives anything back", () => {
  const watching = { holdsControl: false, wantsControl: false };
  const driving = { holdsControl: true, wantsControl: true };

  // The full view closing while another device drives must not hand back from here: the person's hold keeps the `since` it began with when
  // it moves between their devices, so a hand-back recorded now would read as this hold's, and a later Hand back from here would do nothing.
  it("is never while another of the person's devices drives, so a later hold taken here still hands back", () => {
    const t = setup();
    t.tasks.seen([run({ state: "waiting", control: "person" })]);
    t.tick(1000);
    expect(handsBack(t.tasks.get("run-1"), watching)).toBe(false);
    // this device takes the browser over from the other: the person still holds it, from the same `since`
    t.tick(1000);
    t.tasks.heard({ kind: "run_update", run: run({ state: "waiting", control: "person" }) });
    expect(handsBack(t.tasks.get("run-1"), driving)).toBe(true);
    t.tasks.handedBack("run-1", undefined);
    // once a hold: the view's close and its unmount both ask, and the second gives nothing, its view no longer holding or wanting the browser
    expect(handsBack(t.tasks.get("run-1"), watching)).toBe(false);
  });

  // viewer-diag-3 N4: no timestamp of the task's record decides it. The record's `handedBack` can be newer than the hold's `since` while the view wants the browser
  // again (the take went out before the edge's update came), and a press that sends nothing leaves the queued take to be granted later.
  it("is whenever this view holds or wants the browser, even when the record says it was handed back since the hold began", () => {
    const t = setup();
    t.tasks.seen([run({ state: "waiting", control: "person" })]);
    t.tick(1000);
    t.tasks.handedBack("run-1", undefined);
    expect(handsBack(t.tasks.get("run-1"), { holdsControl: false, wantsControl: true })).toBe(true);
    expect(handsBack(t.tasks.get("run-1"), { holdsControl: true, wantsControl: true })).toBe(true);
  });

  it("is while this device's view holds the browser or asked for it, and never when no one holds it", () => {
    const t = setup();
    t.tasks.seen([run({ state: "waiting", control: "person" })]);
    expect(handsBack(t.tasks.get("run-1"), { holdsControl: false, wantsControl: true })).toBe(true);
    expect(handsBack(t.tasks.get("run-1"), { holdsControl: true, wantsControl: false })).toBe(true);
    // a view that holds the browser hands it back even when the task's record has no hold (its update is the edge's to send); a view that holds nothing never does
    t.tasks.heard({ kind: "run_update", run: run() });
    expect(handsBack(t.tasks.get("run-1"), driving)).toBe(true);
    expect(handsBack(t.tasks.get("run-1"), watching)).toBe(false);
    expect(handsBack(undefined, watching)).toBe(false);
  });

  // after the app restarted the person still holds the browser, as your Sylo says, and no view of theirs has taken it: Hand back is theirs to press
  it("is when the person pressed Hand back on a hold this view never took, once", () => {
    const t = setup();
    t.tasks.seen([run({ state: "waiting", control: "person" })]);
    expect(handsBack(t.tasks.get("run-1"), watching)).toBe(false);
    expect(handsBack(t.tasks.get("run-1"), watching, true)).toBe(true);
    t.tasks.handedBack("run-1", undefined);
    expect(handsBack(t.tasks.get("run-1"), watching, true)).toBe(false);
    // and never for a task nobody holds
    t.tasks.heard({ kind: "run_update", run: run() });
    expect(handsBack(t.tasks.get("run-1"), watching, true)).toBe(false);
  });

  // a press on a hold this view never took is your Sylo's to accept (it refuses one while another device drives): nothing is written here before it does
  it("writes the hand-back itself only for a hold this view took or asked for, and never before your Sylo accepts a press on one it did not", () => {
    expect(recordsHandBack({ holdsControl: true, wantsControl: true })).toBe(true);
    expect(recordsHandBack({ holdsControl: false, wantsControl: true })).toBe(true);
    expect(recordsHandBack(watching)).toBe(false);
    const t = setup();
    t.tasks.seen([run({ state: "waiting", control: "person" })]);
    // the press went out and was ignored: the task is still held, with no step saying otherwise, and the press may come again
    expect(t.tasks.get("run-1")?.handedBack).toBeUndefined();
    expect(handsBack(t.tasks.get("run-1"), watching, true)).toBe(true);
  });
});

describe("a long afternoon of tasks", () => {
  it("keeps the sites and the steps of every task of two dozen, the oldest as much as the newest", () => {
    const t = setup();
    for (let index = 0; index < 25; index += 1) {
      const id = `run-${index}`;
      t.tasks.heard({ kind: "run_start", run: run({ runId: id, title: `Task ${index}` }) });
      t.tick(1000);
      t.tasks.heard({ kind: "run_update", run: run({ runId: id, label: "On news.example.com", site: "news.example.com" }) });
      t.tasks.heard({ kind: "run_end", run: run({ runId: id }), outcome: "done", at: AT + 5000 });
      t.tick(1000);
    }
    expect(t.tasks.tasks).toHaveLength(25);
    expect(t.tasks.get("run-0")?.visits.map((visit) => visit.site)).toEqual(["news.example.com"]);
    expect(t.tasks.get("run-24")?.visits.map((visit) => visit.site)).toEqual(["news.example.com"]);
  });
});

describe("a task the chat no longer lists", () => {
  it("has ended once the list is your Sylo's, though no end was heard of it, so nothing says it still waits or can be stopped", () => {
    const t = setup();
    t.tasks.seen([run({ state: "waiting", handover: true })], true);
    expect(t.tasks.get("run-1")?.ended).toBeUndefined();
    t.tick(5_000);
    t.tasks.seen([], true);
    t.tasks.seen([], true, 1);
    const task = t.tasks.get("run-1");
    expect(task?.ended).toEqual({ outcome: "done", at: AT + 5_000 });
    expect(waitingForBrowser(task)).toBe(false);
  });

  it("is left alone while the list is not yet your Sylo's (a connection still syncing, or a sealed Sylo without keys)", () => {
    const t = setup();
    t.tasks.seen([run()], true);
    t.tasks.seen([], false);
    expect(t.tasks.get("run-1")?.ended).toBeUndefined();
  });

  it("is left alone when the chat let go of it past the most it follows: it may still be going", () => {
    const t = setup();
    t.tasks.seen([run()], true);
    t.tasks.heard({ kind: "run_dropped", run: run() });
    t.tasks.seen([], true);
    expect(t.tasks.get("run-1")?.ended).toBeUndefined();
  });

  it("reads as going again when the list holds it once more", () => {
    const t = setup();
    t.tasks.seen([run()], true);
    t.tasks.seen([], true);
    t.tasks.seen([], true, 1);
    expect(t.tasks.get("run-1")?.ended).toBeDefined();
    t.tasks.seen([run()], true);
    expect(t.tasks.get("run-1")?.ended).toBeUndefined();
  });

  it("keeps the end it was told, with how it ended", () => {
    const t = setup();
    t.tasks.seen([run()], true);
    t.tasks.heard({ kind: "run_end", run: run(), outcome: "failed", at: AT + 1_000 });
    t.tick(9_000);
    t.tasks.seen([], true);
    expect(t.tasks.get("run-1")?.ended).toEqual({ outcome: "failed", at: AT + 1_000 });
  });
});

// Guard for "Needs you: Take control on <site>" outliving a run that ended. The cause was the server's lost `run_end`; the device closes a hand-over from
// either terminal signal it can get: the end, or a sync that no longer lists the run. It does not fail on reverting the server's end ordering.
describe("a hand-over's need closes when the run ends, by its end or by a sync that no longer lists it", () => {
  const handover = () => run({ state: "waiting", handover: true, site: "replit.com" });

  it("stands while the run is listed as waiting on the hand-over", () => {
    const t = setup();
    t.tasks.seen([handover()], true);
    expect(waitsOnPerson(t.tasks.get("run-1"))).toBe(true);
  });

  it("closes on the run's end, stopped or not", () => {
    const t = setup();
    t.tasks.seen([handover()], true);
    t.tasks.heard({ kind: "run_end", run: handover(), outcome: "stopped", at: AT + 1 });
    expect(waitsOnPerson(t.tasks.get("run-1"))).toBe(false);
  });

  it("closes on a sync of the person's own Sylo that no longer lists it, though no end was heard", () => {
    const t = setup();
    t.tasks.seen([handover()], true);
    t.tasks.seen([], true);
    t.tasks.seen([], true, 1);
    expect(waitsOnPerson(t.tasks.get("run-1"))).toBe(false);
    expect(t.tasks.get("run-1")?.ended).toMatchObject({ outcome: "done" });
  });
});

describe("the screen that holds a task", () => {
  const Me = "AAAAAAAAAAAAAAAAAAAAAA";
  const Other = "BBBBBBBBBBBBBBBBBBBBBB";
  const held = (change: Partial<Run> = {}) => run({ state: "waiting", control: "person", ...change });

  it("is kept with the hold, as the run named it", () => {
    const t = setup();
    t.tasks.seen([held({ heldBy: Other })]);
    expect(t.tasks.get("run-1")?.control).toMatchObject({ by: Other });
  });

  it("is absent for a hold that names none, and the task is still held", () => {
    const t = setup();
    t.tasks.seen([held()]);
    expect(t.tasks.get("run-1")?.control).toEqual({ since: AT });
  });

  it("moves with the hold and keeps when it began; the same update twice changes nothing", () => {
    const t = setup();
    t.tasks.seen([held({ heldBy: Me })]);
    const first = t.tasks.get("run-1")?.control;
    t.tick(5_000);
    t.tasks.heard({ kind: "run_update", run: held({ heldBy: Me }) });
    expect(t.tasks.get("run-1")?.control).toBe(first);
    t.tasks.heard({ kind: "run_update", run: held({ heldBy: Other }) });
    expect(t.tasks.get("run-1")?.control).toEqual({ since: AT, by: Other });
  });

  it("goes with the hold", () => {
    const t = setup();
    t.tasks.seen([held({ heldBy: Me })]);
    t.tasks.heard({ kind: "run_update", run: run({ state: "running" }) });
    expect(t.tasks.get("run-1")?.control).toBeUndefined();
  });
});

describe("a task that waits for a place among the tasks that go at once", () => {
  const waiting = (change: Partial<Run> = {}) => run({ state: "waiting", label: "Waiting for other tasks", ...change });
  const taskOf = (change: Partial<Run> = {}) => {
    const t = setup();
    t.tasks.seen([waiting(change)]);
    return t.tasks.get("run-1");
  };

  it("is in line, not a wait on the person, and no longer once its updates say anything else", () => {
    expect(waitingForRoom(taskOf())).toBe(true);
    expect(waitsOnPerson(taskOf())).toBe(false);
    expect(waitingForBrowser(taskOf())).toBe(false);
    expect(waitingForRoom(taskOf({ state: "running" }))).toBe(false);
    expect(waitingForRoom(taskOf({ label: "Waiting for other tasks to finish a page" }))).toBe(false);
    expect(waitsOnPerson(taskOf({ label: "Waiting for other tasks to finish a page" }))).toBe(true);
    expect(waitingForRoom(taskOf({ control: "person" }))).toBe(false);
    expect(waitingForRoom(undefined)).toBe(false);
  });
});

describe("a task's chat and end, from the run book", () => {
  const going = (thread: string | null) => ({ going: [{ runId: "run-1", thread }], ended: [] });
  const ended = (thread: string | null) => ({ going: [], ended: [{ runId: "run-1", thread }] });

  it("is placed by the run book when the task names no chat, and the book wins when they disagree", () => {
    expect(taskThread({ runId: "run-1" }, going("s1"))).toBe("s1");
    expect(taskThread({ runId: "run-1", thread: "s2" }, going("s1"))).toBe("s1");
    expect(taskThread({ runId: "run-1", thread: "s2" }, undefined)).toBe("s2");
    expect(taskThread({ runId: "run-1" }, ended(null))).toBeNull();
  });

  it("never ends while the book lists the run as going, whatever the task itself holds", () => {
    const t = setup();
    t.tasks.seen([run()], true);
    t.tasks.seen([], true);
    t.tasks.seen([], true, 1);
    const task = t.tasks.get("run-1");
    expect(task?.ended).toBeDefined();
    expect(taskEnded(task, going(null))).toBe(false);
    expect(taskEnded(task, undefined)).toBe(true);
    expect(taskEnded({ runId: "run-1" }, ended(null))).toBe(true);
    expect(taskEnded({ runId: "run-1" }, { going: [], ended: [] })).toBe(false);
  });

  it("does not end on a view turned down as not found while the book lists the run as going", () => {
    const t = setup();
    t.tasks.listedBy((runId) => runId === "run-1");
    t.tasks.seen([run()], true);
    t.tasks.gone("run-1");
    expect(t.tasks.get("run-1")?.ended).toBeUndefined();
    t.tasks.listedBy(() => false);
    t.tasks.gone("run-1");
    expect(t.tasks.get("run-1")?.ended).toBeDefined();
  });
});

describe("a running task one synced list leaves out", () => {
  const held = () => run({ state: "waiting", handover: true, control: "person" });

  it("is only marked: it keeps its hold and its open ask, and ends when a later sync still leaves it out", () => {
    const t = setup();
    t.tasks.seen([held()], true, 1);
    t.tasks.seen([], true, 1);
    expect(t.tasks.get("run-1")?.ended).toBeUndefined();
    expect(t.tasks.get("run-1")?.control).toBeDefined();
    expect(t.tasks.get("run-1")?.asks.at(-1)?.answer).toBeUndefined();
    // the same sync's later lists change nothing
    t.tasks.seen([], true, 1);
    expect(t.tasks.get("run-1")?.ended).toBeUndefined();
    t.tasks.seen([], true, 2);
    expect(t.tasks.get("run-1")?.ended).toMatchObject({ outcome: "done" });
    expect(t.tasks.get("run-1")?.control).toBeUndefined();
  });

  it("ends after the grace with nothing heard, and any frame naming it clears the mark", () => {
    const t = setup();
    t.tasks.seen([run()], true, 1);
    t.tasks.seen([], true, 1);
    t.tasks.seen([run()], true, 1);
    t.tasks.seen([], true, 2);
    expect(t.tasks.get("run-1")?.ended).toBeUndefined();
    t.tick(MISS_GRACE_MS);
    t.tasks.seen([], true, 2);
    expect(t.tasks.get("run-1")?.ended).toMatchObject({ outcome: "done" });
  });

  it("is not ended for taskEnded while only marked, and a heard end is immediate", () => {
    const t = setup();
    t.tasks.seen([run()], true, 1);
    t.tasks.seen([], true, 1);
    expect(taskEnded(t.tasks.get("run-1"), { going: [{ runId: "run-1", thread: null }], ended: [] })).toBe(false);
    t.tasks.heard({ kind: "run_end", run: run(), outcome: "done", at: AT } as never);
    expect(t.tasks.get("run-1")?.ended).toBeDefined();
  });
});
