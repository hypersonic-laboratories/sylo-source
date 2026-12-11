// Join on the designed look drives src/core's Recovery as src/core's entry screen does: the words as typed go to join(), src/core's lines
// for each problem; an account with no words is told so before anyone types; a device that can't join is told so; the words go on leaving.
import { describe, expect, it } from "vitest";

import type { JoinResult, Recovery, RecoveryStatus } from "../../../core/recovery/recovery";
import { entryHelp, JOIN_LINES, JoinFlow, joinLine } from "./flow";

function recovery(options: { status?: RecoveryStatus | "throws"; joins?: (JoinResult | "throws")[] } = {}) {
  const calls: string[] = [];
  const joins = [...(options.joins ?? [])];
  const r: Recovery = {
    status: async () => {
      calls.push("status");
      if (options.status === "throws") throw new Error("offline");
      return options.status ?? { kind: "made", at: 1 };
    },
    show: async () => {
      calls.push("show");
      return undefined;
    },
    join: async (text) => {
      calls.push(`join:${text}`);
      const next = joins.shift() ?? { ok: true };
      if (next === "throws") throw new Error("core");
      return next;
    },
  };
  return { r, calls };
}

describe("before the words", () => {
  it("asks for the words where the account has them, or where the backend couldn't say", async () => {
    for (const status of [{ kind: "made", at: 1 } as const, { kind: "unknown" } as const, "throws" as const]) {
      const { r, calls } = recovery({ status });
      const flow = new JoinFlow(() => r);
      expect(flow.view.phase).toBe("checking");
      await flow.start();
      expect(flow.view.phase).toBe("entry");
      expect(calls).toEqual(["status"]);
    }
  });

  it("says the account has no words yet before anyone types 24, and checks again on asking", async () => {
    let status: RecoveryStatus = { kind: "none" };
    const r: Recovery = { ...recovery().r, status: async () => status };
    const flow = new JoinFlow(() => r);
    await flow.start();
    expect(flow.view.phase).toBe("no-words");
    expect(await flow.join()).toBe(false);
    status = { kind: "made", at: 2 };
    await flow.start();
    expect(flow.view.phase).toBe("entry");
  });

  it("is busy while Check again reads the account, and a second press then reads nothing more", async () => {
    let answer: (status: RecoveryStatus) => void = () => {};
    let reads = 0;
    const r: Recovery = {
      ...recovery().r,
      status: () => {
        reads += 1;
        return reads === 1 ? Promise.resolve({ kind: "none" }) : new Promise((resolve) => (answer = resolve));
      },
    };
    const flow = new JoinFlow(() => r);
    await flow.start();
    expect(flow.view.phase).toBe("no-words");
    const checking = flow.recheck();
    expect(flow.view.busy).toBe(true);
    void flow.recheck();
    expect(reads).toBe(2);
    answer({ kind: "none" });
    await checking;
    expect(flow.view).toMatchObject({ phase: "no-words", busy: false });
  });

  it("says truly that this device can't join where there's no Recovery", async () => {
    const flow = new JoinFlow(() => undefined);
    await flow.start();
    expect(flow.view.phase).toBe("cannot");
    expect(await flow.join()).toBe(false);
  });
});

describe("the words", () => {
  it("go to join() exactly as typed, and the screen stays busy once joined, with the words gone from it", async () => {
    const { r, calls } = recovery();
    const flow = new JoinFlow(() => r);
    await flow.start();
    flow.type(" 1. Abandon, ability  able\n");
    expect(await flow.join()).toBe(true);
    expect(calls).toEqual(["status", "join: 1. Abandon, ability  able\n"]);
    expect(flow.view).toMatchObject({ busy: true, text: "", problem: null });
    // nothing more from here: the session moves the page on
    flow.type("more");
    expect(await flow.join()).toBe(false);
    expect(calls).toHaveLength(2);
  });

  it("says each problem in src/core's words, keeps the words to fix, and never names a word but the one typed wrong", async () => {
    const problems = [
      { kind: "count", count: 23 },
      { kind: "unknown", index: 7, word: "abandn" },
      { kind: "mismatch" },
      { kind: "network" },
      { kind: "refused" },
    ] as const;
    for (const problem of problems) {
      const { r } = recovery({ joins: [{ ok: false, problem }] });
      const flow = new JoinFlow(() => r);
      await flow.start();
      flow.type("abandon ability able about above absent");
      expect(await flow.join()).toBe(false);
      expect(flow.view).toMatchObject({ phase: "entry", busy: false, problem: joinLine(problem), text: "abandon ability able about above absent" });
      for (const word of ["ability", "able", "about", "above", "absent"]) expect(flow.view.problem).not.toContain(word);
      flow.type("abandon ability");
      expect(flow.view.problem).toBeNull();
    }
    expect(joinLine({ kind: "count", count: 1 })).toBe("You've entered 1 word. Your recovery words are 24.");
    expect(joinLine({ kind: "unknown", index: 7, word: "abandn" })).toContain("Word 7, “abandn”");
  });

  it("turns to the no-words sentence when joining finds the account has none", async () => {
    const { r } = recovery({ joins: [{ ok: false, problem: { kind: "no-words" } }] });
    const flow = new JoinFlow(() => r);
    await flow.start();
    flow.type("abandon");
    await flow.join();
    expect(flow.view).toMatchObject({ phase: "no-words", problem: JOIN_LINES.noWords });
  });

  it("counts a join that threw as went wrong, never as joined", async () => {
    const { r } = recovery({ joins: ["throws"] });
    const flow = new JoinFlow(() => r);
    await flow.start();
    flow.type("abandon");
    expect(await flow.join()).toBe(false);
    expect(flow.view.problem).toBe(joinLine({ kind: "refused" }));
  });

  it("joins once however often Continue is pressed", async () => {
    const { r, calls } = recovery();
    const flow = new JoinFlow(() => r);
    await flow.start();
    flow.type("abandon");
    await Promise.all([flow.join(), flow.join()]);
    expect(calls.filter((c) => c.startsWith("join"))).toHaveLength(1);
  });

  it("holds the words still while they're being joined with: what goes is what was typed when Continue was pressed", async () => {
    const { r } = recovery({ joins: [{ ok: false, problem: { kind: "mismatch" } }] });
    const flow = new JoinFlow(() => r);
    await flow.start();
    flow.type("abandon ability");
    const joining = flow.join();
    expect(flow.view.busy).toBe(true);
    flow.type("abandon ability able");
    flow.pick("about");
    expect(flow.view.text).toBe("abandon ability");
    await joining;
    expect(flow.view.text).toBe("abandon ability");
  });

  it("offers the words the one being typed may be, completes it on a pick, and counts them", () => {
    expect(entryHelp("abandon aban")).toEqual({ count: 2, offered: ["abandon"] });
    expect(entryHelp("abandon ab").offered).toEqual(["abandon", "ability", "able", "about"]);
    expect(entryHelp("abandon ").offered).toEqual([]);
    expect(entryHelp("abandon").offered).toEqual([]);
    const flow = new JoinFlow(() => recovery().r);
    flow.type("abandon abil");
    flow.pick("ability");
    expect(flow.view.text).toBe("abandon ability ");
  });

  it("go when the screen leaves", async () => {
    const { r } = recovery();
    const flow = new JoinFlow(() => r);
    await flow.start();
    flow.type("abandon ability");
    flow.leave();
    expect(flow.view.text).toBe("");
  });
});
