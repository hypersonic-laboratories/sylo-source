import { personNameId } from "@sylo/loop/account-ids";
import type { Detail } from "@sylo/protocol/client/details";
import { describe, expect, it } from "vitest";
import { SIGNED_IN_RUNS_KEY, type SignedInHost, SignedInRuns, WORDED_RUNS_KEY } from "./signed-in-runs.ts";

const detail = (type: Detail["type"], value: string, extra: Partial<Detail> = {}): Detail =>
  ({ id: `d-${type}${value.length}aaaa`.slice(0, 12), type, value, at: 1, ...extra }) as Detail;

function rig(details: readonly Detail[] | undefined, mailboxes: readonly string[] = [], extra: Partial<SignedInHost> = {}) {
  const kv = new Map<string, unknown>();
  const make = () =>
    new SignedInRuns({
      kv: { get: (key) => kv.get(key), put: (key, value) => void kv.set(key, value) },
      details: () => details,
      mailboxes: () => mailboxes,
      ...extra,
    });
  return { kv, make };
}

describe("the tasks that opened a sign-in request", () => {
  const book = [
    detail("email", "ana.lima@example.com"),
    detail("phone", "+1 415 555 0100"),
    detail("name", "Ana Lima"),
    detail("address", "1 Main Street, Springfield"),
    detail("birthday", "1990-01-01"),
    detail("name", "Maya Lima", { for: "p-aaaaaaaaaa" }),
  ];

  it("gives nothing (undefined) to a task that opened no request, and its own emails, numbers and names, with the mailboxes, to one that did", () => {
    const { make } = rig(book, ["ana.work@example.org"]);
    const runs = make();
    expect(runs.ids("run-1")).toBeUndefined();
    runs.opened("run-1");
    expect(runs.ids("run-1")).toEqual(["ana.lima@example.com", "+1 415 555 0100", "Ana Lima", "ana.work@example.org"]);
    expect(runs.ids("run-2")).toBeUndefined();
  });

  it("gives an empty list, not undefined, while the details cannot be read (the run still opened a sign-in), and keeps the mark across a restart, the newest few only", () => {
    const { kv, make } = rig(undefined);
    const first = make();
    first.opened("run-1");
    expect(first.ids("run-1")).toEqual([]);
    expect(make().has("run-1")).toBe(true);
    for (let each = 2; each <= 50; each += 1) {
      first.opened(`run-${each}`);
    }
    expect((kv.get(SIGNED_IN_RUNS_KEY) as string[]).length).toBe(40);
    expect(make().has("run-1")).toBe(false);
    expect(make().has("run-50")).toBe(true);
    // a kept value that is no list of ids is read as none
    kv.set(SIGNED_IN_RUNS_KEY, "garbage");
    expect(make().has("run-50")).toBe(false);
  });
});

// RESULT-9, "Account named": the first name the person gave their Sylo is no Personal Info detail, so the ids never held it; and a task that signed in with the Chrome's
// own session opened no request, so it was never marked.
describe("the name the person gave their Sylo is one of the ids", () => {
  it("adds the person's name, never Sylo's own, to a marked task's ids even when Personal Info keeps no name", () => {
    const { make } = rig([detail("email", "ana.lima@example.com")], [], { personName: () => "Ana" });
    const runs = make();
    runs.opened("run-1");
    expect(runs.ids("run-1")).toEqual(["ana.lima@example.com", personNameId("Ana")]);
  });

  it("never reads a Personal Info value or a mailbox that begins with the mark of that name as the name", () => {
    const { make } = rig([detail("name", "\uE003Will Smith")], ["\uE003mark@example.com"], { personName: () => "Will" });
    const runs = make();
    runs.opened("run-1");
    expect(runs.ids("run-1")).toEqual(["Will Smith", personNameId("Will"), "mark@example.com"]);
  });

  it("keeps none when they gave none, or a blank", () => {
    for (const personName of [undefined, "", "  "]) {
      const { make } = rig([], [], { personName: () => personName });
      const runs = make();
      runs.opened("run-1");
      expect(runs.ids("run-1")).toEqual([]);
    }
  });
});

describe("a task the person's words ask to sign in is marked by them, where the mode says so", () => {
  const asks = ["Signing in to Replit", "Sign in to Replit in my Chrome using my saved login, then sign out."];

  it("marks it from its first word (and keeps the mark across a restart), with the name, without any request opened", () => {
    const { kv, make } = rig([], [], { personName: () => "Ana", byWords: () => true });
    const runs = make();
    expect(runs.ids("run-1", asks)).toEqual([personNameId("Ana")]);
    // kept in a list of its own, and read after a restart with no words at all
    expect(kv.get(WORDED_RUNS_KEY)).toEqual(["run-1"]);
    expect(kv.get(SIGNED_IN_RUNS_KEY)).toBeUndefined();
    expect(make().ids("run-1")).toEqual([personNameId("Ana")]);
  });

  it("keeps the mark of a run that opened a sign-in request however many runs the words marked after it", () => {
    const { kv, make } = rig([], [], { personName: () => "Ana", byWords: () => true });
    const runs = make();
    runs.opened("real");
    for (let each = 0; each < 100; each++) {
      runs.ids(`worded-${each}`, asks);
    }
    expect(runs.has("real")).toBe(true);
    expect(make().ids("real")).toEqual([personNameId("Ana")]);
    expect(kv.get(SIGNED_IN_RUNS_KEY)).toEqual(["real"]);
    expect((kv.get(WORDED_RUNS_KEY) as string[]).length).toBeLessThanOrEqual(40);
    expect((kv.get(WORDED_RUNS_KEY) as string[]).at(-1)).toBe("worded-99");
  });

  it("marks no task whose words do not ask to sign in, and none in the default mode, which marks a task once a request opened", () => {
    const lab = rig([], [], { personName: () => "Ana", byWords: () => true }).make();
    expect(lab.ids("run-1", ["Reading Replit", "Open replit.com and tell me what the front page says."])).toBeUndefined();
    expect(lab.ids("run-1")).toBeUndefined();
    expect(lab.has("run-1")).toBe(false);
    for (const byWords of [undefined, () => false]) {
      const { kv, make } = rig([], [], { personName: () => "Ana", ...(byWords === undefined ? {} : { byWords }) });
      const runs = make();
      expect(runs.ids("run-1", asks)).toBeUndefined();
      expect(runs.has("run-1")).toBe(false);
      expect(kv.get(SIGNED_IN_RUNS_KEY)).toBeUndefined();
      expect(kv.get(WORDED_RUNS_KEY)).toBeUndefined();
    }
  });
});
