import { describe, expect, it } from "vitest";
import { levelOnText, RefusedLevels, type RefusedWhere } from "./refused.ts";

const on =
  (...levels: string[]) =>
  (level: string) =>
    levels.includes(level);

const MAIN: RefusedWhere = { thread: undefined };
const DAY_MS = 24 * 60 * 60_000;

/** A clock the test moves. */
function clock(start = 5): { readonly now: () => number; set: (at: number) => void } {
  let at = start;
  return {
    now: () => at,
    set: (next) => {
      at = next;
    },
  };
}

describe("what a command refused a level comes back to", () => {
  it("tells each chat whose work was refused once the level is on for the app, and nothing for another app or level", async () => {
    const refused = new RefusedLevels(() => 5);
    refused.refused(["gmail", "outlook"], "act", "mail", MAIN);
    refused.refused(["gmail"], "draft", "mail", { thread: "side-1" });
    refused.refused(["slack"], "act", "app", MAIN);
    expect(refused.allowed("notion", "Notion", on("act"))).toBe(false);
    expect(refused.allowed("gmail", "Gmail", on("read"))).toBe(false);
    expect(await refused.outcomes.pending()).toEqual([]);
    expect(refused.allowed("gmail", "Gmail", on("read", "draft", "act"))).toBe(true);
    const text = levelOnText("Gmail", [{ namespace: "mail", at: 5 }], 5);
    expect(await refused.outcomes.pending()).toEqual([
      { id: 1, text, at: 5 },
      { id: 2, text, at: 5, thread: "side-1" },
    ]);
    // the refusal named Outlook too: told once, it is not told again when Outlook's level comes on
    expect(refused.allowed("outlook", "Outlook", on("act"))).toBe(false);
  });

  it("is told once: a turn taking the outcome ends it", async () => {
    const refused = new RefusedLevels(() => 5);
    refused.refused(["gmail"], "act", "mail", MAIN);
    refused.refused(["gmail"], "act", "calendar", MAIN);
    refused.allowed("gmail", "Gmail", on("act"));
    const [told, ...more] = await refused.outcomes.pending();
    expect(more).toEqual([]);
    expect(told?.text).toBe(
      levelOnText(
        "Gmail",
        [
          { namespace: "mail", at: 5 },
          { namespace: "calendar", at: 5 },
        ],
        5,
      ),
    );
    await refused.outcomes.consume([told?.id ?? 0]);
    expect(await refused.outcomes.pending()).toEqual([]);
    expect(refused.allowed("gmail", "Gmail", on("act"))).toBe(false);
  });

  it("tells nothing of work that went through the app at that level since", async () => {
    const refused = new RefusedLevels(() => 5);
    refused.refused(["gmail"], "act", "mail", MAIN);
    refused.served("gmail", "draft");
    refused.served("gmail", "act");
    expect(refused.allowed("gmail", "Gmail", on("act"))).toBe(false);
  });

  it("says how long ago each command was refused, the latest refusal counting, and turns nothing away for its age", async () => {
    const time = clock(0);
    const refused = new RefusedLevels(time.now);
    refused.refused(["gmail"], "act", "mail", MAIN);
    time.set(DAY_MS);
    refused.refused(["gmail"], "act", "calendar", MAIN);
    time.set(3 * DAY_MS + 2 * 60 * 60_000);
    expect(refused.allowed("gmail", "Gmail", on("act"))).toBe(true);
    const [told] = await refused.outcomes.pending();
    expect(told?.text).toContain("sylo mail (refused 3 days ago), sylo calendar (refused 2 days ago)");
    // the same ask refused again is as old as its latest refusal
    refused.refused(["gmail"], "act", "mail", MAIN);
    time.set(3 * DAY_MS + 3 * 60 * 60_000);
    refused.refused(["gmail"], "act", "mail", MAIN);
    time.set(3 * DAY_MS + 4 * 60 * 60_000 + 30_000);
    refused.allowed("gmail", "Gmail", on("act"));
    expect((await refused.outcomes.pending()).at(-1)?.text).toContain("sylo mail (refused 1 hour ago)");
  });

  it("leaves a task that still runs to run its command again, and tells the chat of one that has ended", async () => {
    const refused = new RefusedLevels(() => 5);
    let running = true;
    const live = { id: "run-1", running: () => running };
    refused.refused(["gmail"], "act", "mail", { thread: "side-1", task: live });
    refused.refused(["gmail"], "act", "mail", { thread: undefined, task: { id: "run-2", running: () => false } });
    expect(refused.allowed("gmail", "Gmail", on("act"))).toBe(true);
    // only the ended task's chat is told
    expect((await refused.outcomes.pending()).map((each) => each.thread)).toEqual([undefined]);
    // the running task's command goes through: nothing is left to tell of it once it ends
    refused.served("gmail", "act");
    running = false;
    expect(refused.allowed("gmail", "Gmail", on("act"))).toBe(false);
    expect(await refused.outcomes.pending()).toHaveLength(1);
  });

  it("tells nothing of a running task's refusal when the level comes on", async () => {
    const refused = new RefusedLevels(() => 5);
    refused.refused(["gmail"], "act", "mail", { thread: undefined, task: { id: "run-1", running: () => true } });
    expect(refused.allowed("gmail", "Gmail", on("act"))).toBe(false);
    expect(await refused.outcomes.pending()).toEqual([]);
  });

  describe("a task that ends", () => {
    const names = (app: string) => (app === "gmail" ? "Gmail" : "Outlook");
    const gmailOn =
      (...levels: string[]) =>
      (app: string, level: string) =>
        app === "gmail" && levels.includes(level);

    it("tells its chat once of a refusal whose level was turned on while it ran and that it did not run again", async () => {
      const refused = new RefusedLevels(() => 5);
      let running = true;
      refused.refused(["outlook", "gmail"], "act", "mail", { thread: "side-1", task: { id: "run-1", running: () => running } });
      expect(refused.allowed("gmail", "Gmail", on("act"))).toBe(false);
      running = false;
      expect(refused.taskEnded("run-1", gmailOn("act"), names)).toBe(true);
      expect(await refused.outcomes.pending()).toEqual([{ id: 1, text: levelOnText("Gmail", [{ namespace: "mail", at: 5 }], 5), at: 5, thread: "side-1" }]);
      // told once, by either way
      expect(refused.taskEnded("run-1", gmailOn("act"), names)).toBe(false);
      expect(refused.allowed("gmail", "Gmail", on("act"))).toBe(false);
      expect(await refused.outcomes.pending()).toHaveLength(1);
    });

    it("tells nothing of a task the person stopped, now or once the level comes on", async () => {
      const refused = new RefusedLevels(() => 5);
      refused.refused(["gmail"], "act", "mail", { thread: undefined, task: { id: "run-1", running: () => false } });
      refused.refused(["gmail"], "act", "calendar", { thread: undefined, task: { id: "run-2", running: () => false } });
      refused.taskStopped("run-1");
      expect(refused.taskEnded("run-1", gmailOn("act"), names)).toBe(false);
      expect(refused.allowed("gmail", "Gmail", on("act"))).toBe(true);
      expect((await refused.outcomes.pending()).map((each) => each.text)).toEqual([levelOnText("Gmail", [{ namespace: "calendar", at: 5 }], 5)]);
    });

    it("tells nothing of a refusal its command, run again, went through", async () => {
      const refused = new RefusedLevels(() => 5);
      refused.refused(["gmail"], "act", "mail", { thread: undefined, task: { id: "run-1", running: () => true } });
      refused.allowed("gmail", "Gmail", on("act"));
      refused.served("gmail", "act");
      expect(refused.taskEnded("run-1", gmailOn("act"), names)).toBe(false);
      expect(await refused.outcomes.pending()).toEqual([]);
    });

    it("keeps a refusal whose level is still off until a change turns it on, and leaves other work's refusals alone", async () => {
      const refused = new RefusedLevels(() => 5);
      const ended = { id: "run-1", running: () => false };
      refused.refused(["gmail"], "act", "mail", { thread: undefined, task: ended });
      refused.refused(["gmail"], "act", "calendar", { thread: "side-2", task: { id: "run-2", running: () => true } });
      refused.refused(["gmail"], "act", "app", MAIN);
      expect(refused.taskEnded("run-1", gmailOn("draft"), names)).toBe(false);
      expect(refused.taskEnded("run-1", () => false, names)).toBe(false);
      expect(await refused.outcomes.pending()).toEqual([]);
      expect(refused.allowed("gmail", "Gmail", on("act"))).toBe(true);
      // the ended task's chat and the turn's are told; the task that runs still is its own
      expect((await refused.outcomes.pending()).map((each) => each.text)).toEqual([
        levelOnText(
          "Gmail",
          [
            { namespace: "mail", at: 5 },
            { namespace: "app", at: 5 },
          ],
          5,
        ),
      ]);
      expect(refused.taskEnded("run-2", gmailOn("act"), names)).toBe(true);
      expect((await refused.outcomes.pending()).map((each) => each.thread)).toEqual([undefined, "side-2"]);
    });
  });

  it("words the outcome without the words the copy lint refuses", () => {
    const text = levelOnText("Gmail", [{ namespace: "mail", at: 0 }], 30_000);
    expect(text).toContain("sylo mail (refused just now)");
    expect(text).not.toMatch(/\b(agent|assistant|bot)\b/iu);
    expect(text).not.toContain("—");
  });
});
