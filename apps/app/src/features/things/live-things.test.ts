// The Tasks list's rows from the run book (./live-model.ts): one per task, never one per helper.
import type { Run } from "@sylo/protocol/client/session";
import { describe, expect, test } from "vitest";

import { thisScreen } from "../../core/browser/screen";
import { chatOf, heldLine, liveThings } from "./live-model";
import { EMPTY_BOOK, restored, seen } from "./runs";

const AT = 1_760_000_000_000;
const ONLINE = { isOpen: true, isSynced: true };
const run = (runId: string, more: Partial<Run> = {}): Run => ({ runId, title: `Title of ${runId}`, state: "running", startedAt: AT - 60_000, ...more });

describe("the Tasks list from the runs", () => {
  test("every running task from every chat is a row, with the chat it belongs to", () => {
    const book = seen(EMPTY_BOOK, [run("a"), run("b", { thread: "side-1" })], ONLINE, AT);
    const rows = liveThings(book, new Map([["side-1", "Gift for Mom"]]), "Sylo");
    expect(rows.map((r) => [r.id, r.state, r.chat?.name])).toEqual([
      ["a", "on", chatOf(null, new Map()).name],
      ["b", "on", "Gift for Mom"],
    ]);
  });

  test("a held browser task's row words the holder the run names: another screen's is 'Held on another screen', this screen's keeps the held line", () => {
    const held = (heldBy?: string) =>
      seen(EMPTY_BOOK, [run("h", { kind: "browser", state: "waiting", control: "person", ...(heldBy === undefined ? {} : { heldBy }) })], ONLINE, AT);
    expect(liveThings(held("BBBBBBBBBBBBBBBBBBBBBB"), new Map(), "Sylo")[0]?.line).toBe("Held on another screen");
    expect(liveThings(held(thisScreen()), new Map(), "Sylo")[0]?.line).toBe(heldLine());
    expect(liveThings(held(), new Map(), "Sylo")[0]?.line).toBe(heldLine());
  });

  test("a helper is inside its task, not a row of its own, going or ended", () => {
    const going = seen(EMPTY_BOOK, [run("t"), run("h", { parent: "t" })], ONLINE, AT);
    expect(liveThings(going, new Map(), "Sylo").map((r) => r.id)).toEqual(["t"]);
    const ended = seen(going, [run("t")], ONLINE, AT + 1000);
    expect(liveThings(ended, new Map(), "Sylo").map((r) => r.id)).toEqual(["t"]);
  });

  test("a task in line for a place among the tasks that go at once is under way and waiting, never one that needs the person", () => {
    const book = seen(EMPTY_BOOK, [run("r", { state: "waiting", label: "Waiting for other tasks" })], ONLINE, AT);
    const [row] = liveThings(book, new Map(), "Sylo");
    expect(row?.state).toBe("on");
    expect(row?.queued).toBe(true);
    expect(row?.line).toBe("Waiting for other tasks");
    expect(row?.asks).toBeUndefined();
    expect(row?.hand).toBeUndefined();
  });

  test("a task that waits on you is a row too, and says so", () => {
    const book = seen(EMPTY_BOOK, [run("w", { state: "waiting" })], ONLINE, AT);
    expect(liveThings(book, new Map(), "Sylo")[0].state).toBe("needs");
  });

  test("a task read back after a restart says what its record kept: what it found, or what it told the person when it did not finish", () => {
    const past = (runId: string, outcome: "done" | "failed", summary?: string) => ({
      runId,
      title: `Title of ${runId}`,
      startedAt: AT - 60_000,
      outcome,
      endedAt: AT,
      kind: "browser" as const,
      ...(summary === undefined ? {} : { summary }),
    });
    const book = restored(EMPTY_BOOK, [
      past("failed", "failed", 'Sorry, I got stuck on "Title of failed" and had to stop.'),
      past("done", "done", "Lake and Ocean I didn't get."),
      past("bare", "failed"),
    ]);
    const rows = new Map(liveThings(book, new Map(), "Sylo").map((r) => [r.id, r.line]));
    expect(rows.get("failed")).toBe('Sorry, I got stuck on "Title of failed" and had to stop.');
    expect(rows.get("done")).toBe("Lake and Ocean I didn't get.");
    expect(rows.get("bare")).toBeUndefined();
  });

  test("the chat's own words win over the record's line while the chat holds them", () => {
    const book = restored(EMPTY_BOOK, [{ runId: "a", title: "A", startedAt: AT - 60_000, outcome: "failed", endedAt: AT, summary: "From the record." }]);
    const written = new Map([["a", [{ id: "m1", at: AT, text: "Sorry, from the chat." }]]]);
    expect(liveThings(book, new Map(), "Sylo", written)[0].line).toBe("Sorry, from the chat.");
  });
});
