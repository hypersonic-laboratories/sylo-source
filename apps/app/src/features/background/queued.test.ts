// A browser task that only waits in line for a browser reads as waiting on every surface, never as needing the person: the same test (core/browser/tasks.ts
// `waitingForBrowser`) reads its detail, its row, the count in the header and the Watch pane, and a task that really asks keeps "Needs you".
import type { Run } from "@sylo/protocol/client/session";
import { describe, expect, test } from "vitest";

import { thisScreen } from "../../core/browser/screen";
import { waitingForBrowser } from "../../core/browser/tasks";
import { stateWords } from "../things/derive";
import { liveThings } from "../things/live-model";
import { EMPTY_BOOK, type RunBook, seen, type WrittenBy } from "../things/runs";
import { taskSections } from "../things/tasks";
import { waitsForBrowser } from "./browser-preview";
import { buttonLabel } from "./button-label";
import { countWords, helpersFor, tally } from "./model";
import { pillWords, statusWords, taskIn, tasksIn } from "./task";

const AT = 1_760_000_000_000;
const ONLINE = { isOpen: true, isSynced: true };
const QUEUE = "Waiting for the browser";
const run = (runId: string, more: Partial<Run> = {}): Run => ({
  runId,
  title: `Title of ${runId}`,
  state: "running",
  startedAt: AT - 60_000,
  kind: "browser",
  ...more,
});
const queued = (runId: string, more: Partial<Run> = {}) => run(runId, { state: "waiting", label: QUEUE, ...more });
const book = (runs: Run[]): RunBook => seen(EMPTY_BOOK, runs, ONLINE, AT);
const NONE: WrittenBy = new Map();
const CHATS = new Map<string, string>();
const wrote = (runId: string): WrittenBy => new Map([[runId, [{ id: "m1", at: AT, text: "Do you want the window seat?" }]]]);

/** The runs a person has to answer, one of each kind: each keeps "Needs you" on every surface. */
const ASKING: readonly (readonly [string, Run])[] = [
  ["a question", run("q", { state: "waiting", question: "Which dinner, the Thai or the Greek?" })],
  ["a hand-over", run("h", { state: "waiting", handover: true, label: "Asked you to take control on example.com" })],
  ["a sign-in", run("s", { state: "waiting", label: "Waiting for you to sign in to example.com" })],
  ["an approval", run("p", { state: "waiting", label: "Waiting for your approval" })],
  ["the person's own hold", run("c", { state: "waiting", control: "person", label: "You're in control" })],
];

describe("a task that waits in line for a browser", () => {
  const b = book([queued("w")]);

  test("its step for the wait is going, not done, while it waits, and done once it has the browser", () => {
    const wait = { stepId: "m1", state: "done" as const, label: QUEUE, at: AT - 60_000 };
    const waiting = taskIn(book([queued("w", { steps: [wait] })]), NONE, "w", CHATS);
    expect(waiting?.steps.map((step) => [step.label, step.state])).toEqual([[QUEUE, "running"]]);
    const has = taskIn(book([run("w", { steps: [wait] })]), NONE, "w", CHATS);
    expect(has?.steps.map((step) => [step.label, step.state])).toEqual([[QUEUE, "done"]]);
  });

  test("its detail says it waits, in no words that ask the person for anything", () => {
    const t = taskIn(b, NONE, "w", CHATS);
    expect(t?.status).toBe("queued");
    expect(t?.now).toBe("Waiting for the browser");
    expect(pillWords("queued")).toBe("Waiting");
    expect(statusWords("queued")).toBe("Waiting");
  });

  test("what it last wrote is not a question it asks", () => {
    expect(taskIn(b, wrote("w"), "w", CHATS)?.question).toBeUndefined();
  });

  test("its row says it waits: no chip, no bar, under way as far as the list goes", () => {
    const [row] = liveThings(b, CHATS, "Sylo");
    expect(row).toMatchObject({ state: "on", queued: true, line: QUEUE });
    expect(row?.hand).toBeUndefined();
    expect(stateWords(row as never, AT)).toBe("Waiting");
  });

  test("the count in the header does not include it among the tasks that need the person", () => {
    const helpers = helpersFor(b, NONE, null);
    expect(helpers.working.map((h) => h.state)).toEqual(["working"]);
    expect(tally(helpers).asking).toBe(0);
    expect(countWords(tally(helpers))).toBe("1 background task running");
    expect(buttonLabel(tally(helpers))).not.toMatch(/need/);
  });

  test("two of them, and one that really asks: only the one that asks is counted", () => {
    const mixed = book([queued("w1"), queued("w2"), run("q", { state: "waiting", question: "Which day?" })]);
    expect(tally(helpersFor(mixed, NONE, null))).toMatchObject({ working: 3, asking: 1 });
    // it keeps its place among the running tasks, so the one that asks leads and the two in line do not move above or below those that run
    expect(tasksIn(mixed, NONE, CHATS, null).running.map((t) => [t.id, t.status])).toEqual([
      ["q", "needs"],
      ["w1", "queued"],
      ["w2", "queued"],
    ]);
  });

  test("the Watch pane reads the same test, so a tile and its pane never disagree", () => {
    expect(waitingForBrowser(queued("w"))).toBe(true);
    const t = taskIn(b, NONE, "w", CHATS);
    expect(t === undefined ? false : waitsForBrowser(t, false)).toBe(true);
  });

  test("the Tasks tab's Now keeps it in the order the tasks started, so no row jumps over another as its state changes", () => {
    const line = book([
      run("r1", { startedAt: AT - 5000 }),
      queued("w1", { startedAt: AT - 4000 }),
      queued("w2", { startedAt: AT - 3000 }),
      run("r2", { startedAt: AT - 2000 }),
    ]);
    const now = taskSections(liveThings(line, CHATS, "Sylo")).find((section) => section.id === "progress");
    expect(now?.things.map((t) => t.id)).toEqual(["r1", "w1", "w2", "r2"]);
  });

  test("it does not move in the list when it gets its browser", () => {
    const line = book([run("r1"), queued("w"), run("r2")]);
    const order = (bk: RunBook) => liveThings(bk, CHATS, "Sylo").map((r) => r.id);
    const before = order(line);
    const started = seen(line, [run("r1"), run("w", { site: "example.com" }), run("r2")], ONLINE, AT + 1000);
    expect(order(started)).toEqual(before);
  });
});

describe("a task that really asks keeps Needs you", () => {
  for (const [what, r] of ASKING) {
    test(`${what}: its detail, its row and the count say the person is needed`, () => {
      const b = book([r]);
      expect(waitingForBrowser(r)).toBe(false);
      expect(taskIn(b, NONE, r.runId, CHATS)?.status).toBe("needs");
      const [row] = liveThings(b, CHATS, "Sylo");
      expect(row?.state).toBe("needs");
      expect(row?.queued).toBeUndefined();
      expect(tally(helpersFor(b, NONE, null)).asking).toBe(1);
    });
  }

  test("a browser opened for the person asks nothing of them, whether it waits in line or not: its detail, its row and the count all say it is theirs", () => {
    for (const r of [run("o", { state: "waiting", open: true, handover: true, label: "Opened your browser on example.com" }), queued("o", { open: true })]) {
      const b = book([r]);
      expect(waitingForBrowser(r)).toBe(false);
      expect(taskIn(b, NONE, "o", CHATS)).toMatchObject({ status: "running", now: "Your browser is open", hand: true });
      expect(taskIn(b, NONE, "o", CHATS)?.question).toBeUndefined();
      const [row] = liveThings(b, CHATS, "Sylo");
      expect(row?.state).toBe("on");
      expect(tally(helpersFor(b, NONE, null))).toMatchObject({ working: 1, asking: 0 });
    }
  });

  test("a browser opened for the person that they then hold is theirs to hand back, and still counts", () => {
    const held = book([run("o", { state: "waiting", open: true, control: "person", label: "You're in control" })]);
    expect(taskIn(held, NONE, "o", CHATS)?.status).toBe("needs");
  });

  test("a task waiting in line that the person then holds is theirs", () => {
    const held = book([run("c", { state: "waiting", label: QUEUE, control: "person" })]);
    expect(taskIn(held, NONE, "c", CHATS)?.status).toBe("needs");
  });
});

describe("a task the person holds", () => {
  const held = book([run("c", { state: "waiting", control: "person", label: "You're in control" })]);

  test("its row, its detail and its pane say they have control, in the same words", () => {
    const t = taskIn(held, NONE, "c", CHATS);
    expect(t).toMatchObject({ held: true, now: "You have control" });
    const [row] = liveThings(held, CHATS, "Sylo");
    expect(row).toMatchObject({ line: "You have control", state: "needs", hand: true });
    expect(stateWords(row as never, AT)).toBe("Needs you");
  });

  test("a hold the run says another screen has reads 'Held on another screen' in the row and the detail, with nothing seen by this device", () => {
    const other = book([run("c", { state: "waiting", control: "person", heldBy: "BBBBBBBBBBBBBBBBBBBBBB", label: "You're in control" })]);
    expect(taskIn(other, NONE, "c", CHATS)).toMatchObject({ held: true, now: "Held on another screen" });
    const [row] = liveThings(other, CHATS, "Sylo");
    expect(row).toMatchObject({ line: "Held on another screen", state: "needs", hand: true });
  });

  test("a hold the run says this screen has keeps 'You have control'", () => {
    const mine = book([run("c", { state: "waiting", control: "person", heldBy: thisScreen(), label: "You're in control" })]);
    expect(taskIn(mine, NONE, "c", CHATS)).toMatchObject({ now: "You have control" });
    expect(liveThings(mine, CHATS, "Sylo")[0]).toMatchObject({ line: "You have control" });
  });

  test("it is held no more once your Sylo says it is not", () => {
    const back = seen(held, [run("c")], ONLINE, AT + 1000);
    expect(taskIn(back, NONE, "c", CHATS)?.held).toBeUndefined();
  });
});
