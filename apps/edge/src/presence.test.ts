import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { type Activity, IDLE_ACTIVITY, jobLabel, PublishedPresence, presenceOf } from "./presence.ts";
import { syloStub } from "./sylo.ts";

const making = { kind: "making", waiting: false, label: "Drafting the letter" } as const;
const working = { kind: "working", waiting: false, label: "Checking flights" } as const;
const waiting = { kind: "working", waiting: true, label: "Needs your pick" } as const;

describe("presence", () => {
  it("is the first state of the table that holds", () => {
    const cases: [Activity, ReturnType<typeof presenceOf>][] = [
      [IDLE_ACTIVITY, { state: "idle" }],
      [{ runs: [], sealed: true }, { state: "sleeping" }],
      [
        { runs: [working], sealed: true },
        { state: "working", label: "Checking flights" },
      ],
      [
        { runs: [working, making], sealed: false },
        { state: "making", label: "Drafting the letter" },
      ],
      [{ turn: {}, runs: [working, making], sealed: false }, { state: "thinking" }],
      [
        { turn: { label: "Reading your note" }, runs: [], sealed: false },
        { state: "thinking", label: "Reading your note" },
      ],
      [{ turn: {}, runs: [making, waiting], sealed: true }, { state: "thinking" }],
      [
        { runs: [making, waiting], sealed: true },
        { state: "needs-you", label: "Needs your pick" },
      ],
      [{ runs: [{ kind: "making", waiting: true }], sealed: false }, { state: "needs-you" }],
    ];
    for (const [activity, expected] of cases) {
      expect(presenceOf(activity)).toEqual(expected);
    }
  });

  it("is working on a command no turn waits on, below anything that waits on the person or a run, and idle again when it ends", () => {
    const job = { label: "Running code on your computer" };
    const cases: [Activity, ReturnType<typeof presenceOf>][] = [
      [
        { runs: [], jobs: [job], sealed: false },
        { state: "working", label: "Running code on your computer" },
      ],
      [{ runs: [], jobs: [{}], sealed: false }, { state: "working" }],
      [{ turn: {}, runs: [], jobs: [job], sealed: false }, { state: "thinking" }],
      [
        { runs: [waiting], jobs: [job], sealed: false },
        { state: "needs-you", label: "Needs your pick" },
      ],
      [{ runs: [], jobs: [job], approvals: 1, sealed: false }, { state: "needs-you" }],
      [
        { runs: [making], jobs: [job], sealed: false },
        { state: "making", label: "Drafting the letter" },
      ],
      [
        { runs: [working], jobs: [job], sealed: false },
        { state: "working", label: "Checking flights" },
      ],
      [{ runs: [], jobs: [], sealed: false }, { state: "idle" }],
    ];
    for (const [activity, expected] of cases) {
      expect(presenceOf(activity)).toEqual(expected);
    }
  });

  it("names a command in the person's words from its namespace and action alone, within the frame's limit", () => {
    expect(jobLabel({ namespace: "computer", action: "run" })).toBe("Running code on your computer");
    expect(jobLabel({ namespace: "web", action: "search" })).toBe("Searching the web");
    expect(jobLabel({ namespace: "mac", action: "notes-add" })).toBe("Working on your Mac");
    expect(jobLabel({ namespace: "note", action: "list" })).toBeUndefined();
    for (const namespace of ["computer", "web", "mac", "browser", "app", "mail", "calendar", "remote", "image", "video"]) {
      const label = jobLabel({ namespace, action: "run" }) ?? "";
      expect(label.length).toBeLessThanOrEqual(80);
      expect(label).not.toMatch(/agent|assistant|bot|\u2014/iu);
    }
  });

  it("reports a change of state or label, keeps since while the state holds, and keeps state and since in storage", async () => {
    await runInDurableObject(syloStub(env, "yuki"), (_instance, state) => {
      const published = new PublishedPresence(state.storage.kv);
      expect(published.settle({ state: "idle" }, 1000)).toEqual({ frame: { type: "presence", state: "idle", since: 1000 }, changed: true });
      expect(published.settle({ state: "idle" }, 2000)).toEqual({ frame: { type: "presence", state: "idle", since: 1000 }, changed: false });
      expect(published.settle({ state: "working", label: "Checking flights" }, 3000)).toEqual({
        frame: { type: "presence", state: "working", since: 3000, label: "Checking flights" },
        changed: true,
      });
      expect(published.settle({ state: "working", label: "Comparing prices" }, 4000)).toEqual({
        frame: { type: "presence", state: "working", since: 3000, label: "Comparing prices" },
        changed: true,
      });
      expect(state.storage.kv.get("presence")).toEqual({ state: "working", since: 3000 });
      const restarted = new PublishedPresence(state.storage.kv);
      expect(restarted.settle({ state: "working" }, 5000)).toEqual({ frame: { type: "presence", state: "working", since: 3000 }, changed: false });
    });
  });
});
