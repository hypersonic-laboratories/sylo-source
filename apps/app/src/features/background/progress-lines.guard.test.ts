// A task's progress line ("Title, so far: opened 8 pages on github.com, 23 steps in all.", one every ~20 s while it works, written by the loop with a `progress-`
// id) is the status the chat shows in place; the task's own detail already shows what it did as step rows. So however many the task wrote, its detail holds no
// bubble for any of them, they are not "updates it posted", and the last is never taken for what the task closed with. Red if `writtenBy` counts them again.
import type { Run } from "@sylo/protocol/client/session";
import { describe, expect, test } from "vitest";

import type { ThreadItem } from "../../core/chat/thread";
import { syloKey } from "../../core/chat/thread";
import { activityOf } from "../things/live-model";
import { EMPTY_BOOK, heard, type RunBook, seen, writtenBy } from "../things/runs";
import { taskIn } from "./task";
import { threadOf } from "./thread";

const AT = 1_760_000_000_000;
const ONLINE = { isOpen: true, isSynced: true };
const run = (more: Partial<Run> = {}): Run => ({
  runId: "r1",
  title: "Invite someone to the org",
  state: "running",
  startedAt: AT - 600_000,
  kind: "browser",
  ...more,
});
const book = (r: Run): RunBook => seen(EMPTY_BOOK, [r], ONLINE, AT);

const said = (messageId: string, text: string, at: number): ThreadItem =>
  ({ kind: "sylo", key: syloKey(messageId), at, runId: "r1", isStreaming: false, text }) as unknown as ThreadItem;
/** `groups` progress lines, each with new counts, twenty seconds apart (what the writer does for a task whose steps come in groups). */
const progress = (groups: number): ThreadItem[] =>
  Array.from({ length: groups }, (_, i) =>
    said(`progress-${i}`, `Invite someone to the org, so far: opened ${8 + i} pages on github.com, ${23 + 3 * i} steps in all.`, AT - 500_000 + i * 20_000),
  );

describe("a task's progress lines are not messages of its detail", () => {
  test("N progress lines make no written message, and the detail thread holds no bubble for them", () => {
    for (const n of [1, 6, 30]) {
      const written = writtenBy(progress(n));
      expect(written.get("r1") ?? []).toEqual([]);
      const task = taskIn(book(run()), written, "r1", new Map());
      expect(task?.wrote).toEqual([]);
      expect(threadOf(task!).filter((entry) => entry.kind === "said")).toEqual([]);
      expect(activityOf(book(run()).going[0]!, written.get("r1") ?? [], "Sylo").steps.filter((step) => step.label.includes("posted an update"))).toEqual([]);
    }
  });

  test("a real message among them is the only one written, and a done task is not closed by the last progress line", () => {
    const real = said("m-1", "The invitation is sent.", AT - 100_000);
    const items = [...progress(5), real, ...progress(2)];
    expect(
      writtenBy(items)
        .get("r1")
        ?.map((w) => w.text),
    ).toEqual(["The invitation is sent."]);
    const noReply = taskIn(
      heard(EMPTY_BOOK, { kind: "run_end", run: run(), outcome: "done", at: AT, summary: undefined }, AT),
      writtenBy(progress(5)),
      "r1",
      new Map(),
    );
    expect(noReply?.result ?? "").not.toContain("so far");
  });
});
