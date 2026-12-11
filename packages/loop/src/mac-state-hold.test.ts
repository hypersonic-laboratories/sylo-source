// How long a turn holds lab's `sylo mac` (the capability `mac-state`, the commands spec, rule 258): a command that looks after it acts, waits for an element or runs a
// `do` is held for its own bounded run, not the 3 s any other `sylo mac` command gets, and is told as still going on their Mac only past that run. While a `do` the
// turn went on without still runs, no other `sylo mac` command starts. The real command lines and tool, a Mac that answers when the test's clock says.
import { syloCommandLine } from "@sylo/cli/catalog";
import type { Hands, HostAnswer, HostCall } from "@sylo/cli/context";
import { ManualsRead } from "@sylo/cli/run";
import { fakeContext } from "@sylo/cli/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { InFlightCommands, MAC_CALL_HOLD_MS, MAC_DO_RUNNING_TEXT, STILL_LOOKING_TEXT, syloAgentTool } from "./sylo-tool.ts";

const NOW = Date.UTC(2026, 10, 25, 12, 0, 0);
const LAB = syloCommandLine({ testActions: false, hands: true, caps: new Set(["mac-state"]) });
const PLAIN = syloCommandLine({ testActions: false, hands: true });
const WINDOW = 'Window: 800 x 600 points\ne1 button "New"';

/** A Mac that answers each action after `actMs` and each look after `lookMs` (one listing nothing for a look with `find`), and records what it was sent. */
function mac(actMs: number, lookMs = 200): Hands & { readonly calls: HostCall[] } {
  const calls: HostCall[] = [];
  const after = (ms: number, answer: HostAnswer): Promise<HostAnswer> => new Promise((resolve) => setTimeout(() => resolve(answer), ms));
  return {
    calls,
    macs: async () => [{ name: "Mac", state: "ready", since: NOW, ops: [], chosen: false }],
    use: async () => ({ name: "Mac", state: "ready", since: NOW, ops: [], chosen: true }),
    waitForMac: async () => "online",
    call: (request) => {
      calls.push(request);
      if (request.op === "look" && request.args.find !== undefined) {
        return after(lookMs, { outcome: "done", text: "Window: 800 x 600 points\nNothing in the window holds that text." });
      }
      return request.op === "look"
        ? after(lookMs, { outcome: "done", text: WINDOW })
        : after(actMs, { outcome: "done", text: "Clicked e1 in Notes. Look again to see what changed.", grant: "policy" });
    },
  };
}

function tool(line: typeof LAB, hands: Hands, inflight = new InFlightCommands()) {
  const ctx = { ...fakeContext({ now: NOW, hands }).ctx, outsideRead: () => undefined };
  // A manual read, as a run that already read it: the call is the action itself.
  const manuals = new ManualsRead();
  for (const action of ["click", "do", "look"]) {
    manuals.add("mac", action);
  }
  const agent = syloAgentTool({ commandLine: line, ctx }, manuals, {
    hold: { holdMs: 10_000, steerAfterMs: 2_000, macHoldMs: MAC_CALL_HOLD_MS, inflight, steered: () => () => undefined, late: () => undefined },
  });
  let ids = 0;
  return async (command: string): Promise<{ readonly text: string; readonly error: string | undefined }> => {
    const result = await agent.execute(`call-${++ids}`, { command }, new AbortController().signal);
    const text = result.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n");
    return { text, error: (result.details as { readonly error?: string } | undefined)?.error };
  };
}

/** Runs `command` and moves the clock `ms`, then says what it answered by then. */
async function within(run: ReturnType<typeof tool>, command: string, ms: number) {
  let answered: { readonly text: string; readonly error: string | undefined } | undefined;
  void run(command).then((each) => {
    answered = each;
  });
  await vi.advanceTimersByTimeAsync(ms);
  return answered;
}

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("the hold of lab's sylo mac", () => {
  it("holds an action and the looks after it past 3 s, and answers with the window", async () => {
    // The click takes 2.5 s and each look 1 s: about 5.2 s in all, inside the click's own 6.5 s.
    const answered = await within(tool(LAB, mac(2500, 1000)), "sylo mac click --app Notes --ref e1", 6000);
    expect(answered?.error).toBeUndefined();
    expect(answered?.text).toContain('The window of "Notes" as read once after it');
    expect(LAB.holdOf("sylo mac click --app Notes --ref e1")).toBe(6500);
  });

  it("lets the default mode's click go at 3 s, as it always did", async () => {
    const answered = await within(tool(PLAIN, mac(4000)), "sylo mac click --app Notes --ref e1", 3000);
    expect(answered?.error).toBe("still_running");
    expect(PLAIN.holdOf("sylo mac click --app Notes --ref e1")).toBeUndefined();
  });

  it("tells a command that outlasts its own run as still going on their Mac", async () => {
    const run = tool(LAB, mac(20_000));
    expect(await within(run, "sylo mac click --app Notes --ref e1", 6499)).toBeUndefined();
    const answered = await within(run, "sylo mac click --app Notes --ref e2", 6500);
    expect(answered?.error).toBe("still_running");
    expect(answered?.text).toContain("may be waiting for them there");
  });

  it("bounds a wait by its seconds and a do by its steps", () => {
    expect(LAB.holdOf('sylo mac look --app Mail --wait-for "Sent"')).toBe(7000);
    expect(LAB.holdOf('sylo mac look --app Mail --wait-for "Sent" --seconds 30')).toBe(32_000);
    expect(LAB.holdOf("sylo mac look --app Mail")).toBe(3000);
    expect(LAB.holdOf(`sylo mac do --app Notes --steps '[{"verb":"key","text":"cmd+n"},{"verb":"wait","text":"2"},{"verb":"type","text":"x"}]'`)).toBe(
      3000 + 2000 + 3000 + 3500,
    );
  });
});

describe("a sylo mac do the turn went on without", () => {
  it("keeps every other sylo mac command from starting until it ends", async () => {
    const hands = mac(20_000);
    const inflight = new InFlightCommands();
    const run = tool(LAB, hands, inflight);
    const released = await within(run, `sylo mac do --app Notes --steps '[{"verb":"key","text":"cmd+n"},{"verb":"type","text":"x"}]'`, 10_000);
    expect(released?.error).toBe("still_running");
    expect(inflight.macDoRunning()).toBe(true);
    const sent = hands.calls.length;
    const refused = await within(run, "sylo mac look --app Notes", 100);
    expect(refused?.text).toBe(MAC_DO_RUNNING_TEXT);
    expect(hands.calls).toHaveLength(sent);
  });
});

describe("the turn's own ceiling", () => {
  it("lets a wait longer than the turn's 10 s go at 10 s, told as still at work in the window, not as waiting for the person", async () => {
    const run = tool(LAB, mac(100));
    expect(await within(run, 'sylo mac look --app Mail --wait-for "Sent" --seconds 30', 9999)).toBeUndefined();
    const answered = await within(run, 'sylo mac look --app Mail --wait-for "Sent" --seconds 30', 10_000);
    expect(answered?.error).toBe("still_running");
    expect(answered?.text).toBe(STILL_LOOKING_TEXT);
    expect(answered?.text).toContain("still working in their Mac's window");
  });
});

describe("one do at a time in one reply", () => {
  it("does not run a sylo mac command asked beside a do that was let go of while the command waited its turn", async () => {
    const hands = mac(20_000);
    const run = tool(LAB, hands);
    let beside: { readonly text: string; readonly error: string | undefined } | undefined;
    void run(`sylo mac do --app Notes --steps '[{"verb":"key","text":"cmd+n"},{"verb":"type","text":"x"}]'`);
    void run("sylo mac click --app Notes --ref e1").then((each) => {
      beside = each;
    });
    await vi.advanceTimersByTimeAsync(12_000);
    // The click waited its turn past its own hold and was let go of too; once its turn came, the do still ran, so it never reached the Mac.
    expect(beside?.error).toBe("still_running");
    expect(hands.calls.map((call) => call.op)).toEqual(["key"]);
  });
});
