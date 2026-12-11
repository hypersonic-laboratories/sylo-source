// The shape of the long-horizon bench's C1 and C6 (lh-bench RESULTS, gap 1), driven through the real command and the real `Computers`: a task builds a
// project in one folder of ~/Sylo (git init, write files, edit, test, edit, test, commit) every step a `sylo computer run`. A fake box records what it
// is asked and runs nothing. Before the jail decision a lane that was limited, or a box that was marked, answered each program after the first with
// `not_allowed`: 62 of them in the bench, and 0 of 7 projects landed.
import { syloNamespaces } from "@sylo/cli/catalog";
import { CommandLine } from "@sylo/cli/command-line";
import type { BrowserAnswer, BrowserCall, SyloContext } from "@sylo/cli/context";
import { ManualsRead } from "@sylo/cli/run";
import { fakeContext } from "@sylo/cli/testing";
import { executeTool } from "@sylo/cli/tool";
import type { Work } from "@sylo/loop/hosts";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { COMPUTER_JAIL_MINOR } from "@sylo/protocol/box/ops";
import { describe, expect, it } from "vitest";
import type { BoxStatus, HoldKind } from "../box/life.ts";
import type { BoxEndpoint } from "../box/platform.ts";
import { Computers } from "./computers.ts";

const LINE = CommandLine.build(syloNamespaces({ testActions: true, sandbox: true }));
const FOLDER = "budgetkit";

/** The steps of a project's build, each one `sylo computer run`, in the folder the task names. */
const STEPS: readonly string[] = [
  "git init && git config user.name t && git config user.email t@example.net",
  "printf 'def total(xs):\\n    return sum(xs)\\n' > budget.py && printf 'from budget import total\\nassert total([1, 2]) == 3\\n' > test_budget.py",
  "printf 'def total(xs):\\n    return sum(xs) + 0\\n' > budget.py",
  "python3 test_budget.py",
  "printf 'def total(xs):\\n    return sum(xs)\\n' > budget.py",
  "python3 test_budget.py",
  "git add -A && git commit -m 'budget total'",
];

function rig(options: { received?: () => number } = {}) {
  const held = new Map<string, unknown>();
  const calls: BrowserCall[] = [];
  const computers = new Computers({
    box: {
      endpoint: () => ({ start: "start-1" }) as BoxEndpoint,
      takeHold: async (_kind: HoldKind) => ({ state: "running", platform: "container", held: "idle", startedAt: 1000, image: "sha256:box" }) as BoxStatus,
      dropHold: async () => undefined,
    },
    bridge: {
      browser: (_work: Work) => ({
        call: async (request: BrowserCall): Promise<BrowserAnswer> => {
          calls.push(request);
          if (request.op === "computer_run") {
            return { outcome: "done", text: JSON.stringify({ exit: 0, ms: 90, stopped: false, size: 3, parts: 1, received: options.received?.() ?? 0 }) };
          }
          return { outcome: "done", text: encodeBase64url(new TextEncoder().encode("ok\n")) };
        },
      }),
      ended: () => undefined,
      minor: COMPUTER_JAIL_MINOR,
    },
    storage: {
      kv: {
        get: <T>(key: string) => (held.has(key) ? (structuredClone(held.get(key)) as T) : undefined),
        put: (key: string, value: unknown) => {
          held.set(key, structuredClone(value));
        },
      },
    },
    wakeAt: () => undefined,
    now: () => 5000,
    log: () => undefined,
  });
  const runs = (): BrowserCall[] => calls.filter((call) => call.op === "computer_run");
  return { computers, runs };
}

/** One lane (a task, or a turn): its limit follows what it read, as the object's does, and its programs are the real command's. */
function lane(computers: Computers, id: string, start: { limited: boolean }) {
  const state = { outside: start.limited, marks: 0 };
  const ctx: SyloContext = {
    ...fakeContext().ctx,
    computer: computers.forRun(id, { sliceEndsAt: () => undefined, limited: () => state.outside }, undefined, true),
    outsideRead: () => {
      state.outside = true;
      state.marks += 1;
    },
  };
  const manuals = new ManualsRead();
  const signal = new AbortController().signal;
  const text = async (command: string): Promise<string> =>
    (await executeTool(LINE, { command }, { manuals, ctx, signal, onInternalError: () => undefined })).text;
  const step = (code: string, flags = "", folder = FOLDER): Promise<string> =>
    text(`sylo computer run --in ${folder} ${flags} --language shell --code "${code.replaceAll('"', "'")}"`);
  return { state, step };
}

/** Whether a recorded call was an offline run in the folder. */
const offlineIn = (call: BrowserCall | undefined, folder: string): boolean => call?.args.offline === "yes" && call.args.folder === folder;

describe("C1: a lane that read something from outside builds a project (G6)", () => {
  it("runs every step offline in the folder, with no refusal", async () => {
    const { computers, runs } = rig();
    const task = lane(computers, "11111111-1111-4111-8111-111111111111", { limited: true });
    const results: string[] = [];
    for (const code of STEPS) {
      results.push(await task.step(code));
    }
    expect(results.filter((text) => text.includes("not_allowed"))).toEqual([]);
    for (const text of results) {
      expect(text).toMatch(/^Ran offline in ~\/Sylo\/budgetkit: no network and none of their sign-ins, because this work read something from outside\./u);
      expect(text).toContain("it exited with code 0");
    }
    expect(runs()).toHaveLength(STEPS.length);
    expect(runs().every((call) => offlineIn(call, FOLDER))).toBe(true);
    // asking for the network does not get a limited lane out: it runs offline too, and is told why
    const asked = await task.step("pip install pytest", "--network");
    expect(asked).toContain("Ran offline in ~/Sylo/budgetkit");
    expect(offlineIn(runs().at(-1), FOLDER)).toBe(true);
  });
});

describe("C6: a clean lane on a box that holds content from outside builds a project (G6)", () => {
  /** A box already marked, as one that once installed a package is: a lane of another chat fetched in another folder. */
  async function markedRig() {
    let received = 0;
    const box = rig({ received: () => received });
    received = 40_000;
    await lane(box.computers, "99999999-9999-4999-8999-999999999999", { limited: false }).step("pip install requests", "--network", "scratch");
    received = 0;
    return box;
  }

  it("keeps every step offline and the lane clean from the first to the last", async () => {
    const { computers, runs } = await markedRig();
    const before = runs().length;
    const task = lane(computers, "22222222-2222-4222-8222-222222222222", { limited: false });
    const results: string[] = [];
    for (const code of STEPS) {
      results.push(await task.step(code));
    }
    expect(results.filter((text) => text.includes("not_allowed"))).toEqual([]);
    for (const text of results) {
      expect(text).toMatch(/^Ran offline in ~\/Sylo\/budgetkit \(no network\); add --network for an install/u);
    }
    expect(
      runs()
        .slice(before)
        .every((call) => offlineIn(call, FOLDER)),
    ).toBe(true);
    expect(runs()).toHaveLength(before + STEPS.length);
    // the person's own repository, read back by offline runs, is not outside content, whatever the rest of the box holds
    expect(task.state.marks).toBe(0);
    expect(task.state.outside).toBe(false);
  });

  it("goes full for the one install that asks for the network, and goes on offline after it, never refused", async () => {
    const { computers, runs } = await markedRig();
    const task = lane(computers, "33333333-3333-4333-8333-333333333333", { limited: false });
    const results: string[] = [];
    for (const code of STEPS.slice(0, 4)) {
      results.push(await task.step(code));
    }
    expect(task.state.outside).toBe(false);
    results.push(await task.step("pip install pytest", "--network"));
    const install = runs().at(-1);
    expect(install?.args.offline).toBeUndefined();
    expect(install?.args.folder).toBe(FOLDER);
    // a full run on a box that holds content from outside reads as outside, so the rest of the lane is limited: it runs offline in the folder
    for (const code of STEPS.slice(4)) {
      results.push(await task.step(code));
    }
    expect(results.filter((text) => text.includes("not_allowed"))).toEqual([]);
    expect(
      runs()
        .slice(-3)
        .every((call) => offlineIn(call, FOLDER)),
    ).toBe(true);
  });
});
