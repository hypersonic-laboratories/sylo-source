// A Vault request that ends after the turn that asked had gone on without it (the commands spec, rule 31): the person fills a card on their phone for
// longer than a turn waits, and how it ended comes back to the conversation as an event, as a command on their Mac does. The real `sylo vault`
// command line, a device that answers when the test says so, and a clock the test moves.
import { syloCommandLine } from "@sylo/cli/catalog";
import type { SyloContext } from "@sylo/cli/context";
import { ManualsRead } from "@sylo/cli/run";
import { fakeContext } from "@sylo/cli/testing";
import type { VaultAsk } from "@sylo/protocol/client/vault-requests";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { lateText } from "./late-results.ts";
import { InFlightCommands, type LateCommand, MAC_CALL_HOLD_MS, STILL_RUNNING_TEXT, stillRunningText, syloAgentTool } from "./sylo-tool.ts";

const LINE = syloCommandLine({ testActions: false, hands: false });
const NOW = Date.UTC(2026, 9, 29, 12, 0, 0);
const DETAILS = 'sylo vault card-add --name "Work Visa"';

interface Rig {
  readonly asks: VaultAsk[];
  /** The person's device answers the request asked at this index. */
  readonly answer: (at: number, end: "done" | "declined") => void;
  readonly late: LateCommand[];
  readonly read: (() => void)[];
  readonly run: (command: string) => Promise<{ readonly text: string; readonly error: string | undefined }>;
}

function rig(options: { readonly withLate?: boolean; readonly stillRunning?: string } = {}): Rig {
  const asks: VaultAsk[] = [];
  const settle: ((end: "done" | "declined") => void)[] = [];
  const ctx: SyloContext = {
    ...fakeContext({ now: NOW }).ctx,
    vault: {
      ask: (ask) =>
        new Promise((resolve) => {
          asks.push(ask);
          settle.push(resolve);
        }),
    },
  };
  const late: LateCommand[] = [];
  const read: (() => void)[] = [];
  const tool = syloAgentTool({ commandLine: LINE, ctx }, new ManualsRead(), {
    hold: {
      holdMs: 30_000,
      steerAfterMs: 2_000,
      macHoldMs: MAC_CALL_HOLD_MS,
      inflight: new InFlightCommands(),
      steered: () => () => undefined,
      ...(options.stillRunning === undefined ? {} : { stillRunning: options.stillRunning }),
      ...(options.withLate === false
        ? {}
        : {
            late: (each, done) => {
              late.push(each);
              read.push(done);
            },
          }),
    },
  });
  let ids = 0;
  const run = async (command: string): Promise<{ readonly text: string; readonly error: string | undefined }> => {
    const result = await tool.execute(`call-${++ids}`, { command }, new AbortController().signal);
    const text = result.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n");
    const details = result.details as { readonly error?: string } | undefined;
    return { text, error: details?.error };
  };
  return { asks, answer: (at, end) => settle[at]?.(end), late, read, run };
}

async function settled(): Promise<void> {
  for (let round = 0; round < 40; round++) {
    await Promise.resolve();
  }
}

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("a Vault request the turn went on without", () => {
  it("is held 30 seconds like any command, not 3 like one on the Mac", async () => {
    const vault = rig();
    let answered: { readonly text: string; readonly error: string | undefined } | undefined;
    void vault.run(DETAILS).then((each) => {
      answered = each;
    });
    await vi.advanceTimersByTimeAsync(MAC_CALL_HOLD_MS + 500);
    expect(answered).toBeUndefined();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(answered?.error).toBe("still_running");
    expect(answered?.text).toBe(STILL_RUNNING_TEXT);
  });

  it("answers in a mode's own words where its hold gives them", async () => {
    const own = stillRunningText("Answer them, then go on with the job.");
    const vault = rig({ stillRunning: own });
    const first = vault.run(DETAILS);
    await vi.advanceTimersByTimeAsync(30_001);
    expect(await first).toEqual({ text: own, error: "still_running" });
    expect(own).toContain("hint: Answer them, then go on with the job.");
  });

  it("tells the conversation how it ended, in the words the command prints, on the device", async () => {
    const vault = rig();
    const first = vault.run(DETAILS);
    await vi.advanceTimersByTimeAsync(30_001);
    expect((await first).error).toBe("still_running");
    expect(vault.late).toEqual([]);
    vault.answer(0, "done");
    await settled();
    expect(vault.late).toHaveLength(1);
    const [end] = vault.late;
    expect(end?.command).toBe(DETAILS);
    expect(end?.ok).toBe(true);
    expect(end?.on).toBe("device");
    expect(end?.text).toContain("The person saved the card on their device.");
    expect(end ? lateText(end) : "").toContain("was still running on their device when you last answered");
    expect(end ? lateText(end) : "").not.toContain("Mac");
  });

  it("tells a request the person did not finish as an error, and asks no second time while it is untold", async () => {
    const vault = rig();
    const first = vault.run(DETAILS);
    await vi.advanceTimersByTimeAsync(30_001);
    await first;
    vault.answer(0, "declined");
    await settled();
    expect(vault.late).toHaveLength(1);
    expect(vault.late[0]?.ok).toBe(false);
    // The result is not read yet: the same request is not made again.
    const again = await vault.run(DETAILS);
    expect(again.error).toBe("still_running");
    expect(again.text).toContain("NOT made again");
    expect(vault.asks).toHaveLength(1);
    // Once the conversation has read it, the same request may be made.
    vault.read[0]?.();
    const third = vault.run(DETAILS);
    await settled();
    expect(vault.asks).toHaveLength(2);
    vault.answer(1, "done");
    expect((await third).error).toBeUndefined();
  });

  it("is not told where nothing hears of it, as a task's run", async () => {
    const vault = rig({ withLate: false });
    const first = vault.run(DETAILS);
    await vi.advanceTimersByTimeAsync(30_001);
    await first;
    vault.answer(0, "done");
    await settled();
    expect(vault.late).toEqual([]);
  });
});
