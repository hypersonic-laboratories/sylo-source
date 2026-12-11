// `--cancel-routine`: what a run's approver signed is cancelled when the run ends, by any way it ends, and nothing is cancelled without the flag.
import { EventEmitter } from "node:events";
import { describe, expect, it } from "vitest";
import type { Approver, RoutineCancelled } from "./approver.ts";
import { cancelSigned, stopOnSignal, thenCancel } from "./cancel-routine.ts";
import { parseChatArgs } from "./options.ts";

function fakeApprover(answers: readonly RoutineCancelled[]) {
  const asked: string[] = [];
  const approver = {
    cancelSigned: async (edge: string) => {
      asked.push(edge);
      return answers;
    },
  } as unknown as Approver;
  return { approver, asked };
}

const run = (approver: Approver | undefined, said: string[] = []) => ({
  approver,
  edge: "https://edge.example.com",
  say: (lines: readonly string[]) => said.push(...lines),
});

describe("cancelling the routines a run signed", () => {
  it("cancels at the edge when the run ends normally, and says it", async () => {
    const { approver, asked } = fakeApprover([{ routine: "r1", recorded: true }]);
    const said: string[] = [];
    expect(await thenCancel(run(approver, said), async () => 0, 1)).toBe(0);
    expect(asked).toEqual(["https://edge.example.com"]);
    expect(said).toEqual(["· cancelled routine r1"]);
  });

  it("keeps the run's own failing code, and cancels", async () => {
    const { approver, asked } = fakeApprover([{ routine: "r1", recorded: true }]);
    expect(await thenCancel(run(approver), async () => 3, 1)).toBe(3);
    expect(asked).toHaveLength(1);
  });

  it("cancels when the run throws, and lets the error through", async () => {
    const { approver, asked } = fakeApprover([{ routine: "r1", recorded: true }]);
    await expect(
      thenCancel(
        run(approver),
        async () => {
          throw new Error("no connection");
        },
        1,
      ),
    ).rejects.toThrow("no connection");
    expect(asked).toHaveLength(1);
  });

  it("fails the run, naming the routine, when a cancel was not recorded", async () => {
    const { approver } = fakeApprover([{ routine: "r1", recorded: false, detail: "edge not reached" }]);
    const said: string[] = [];
    expect(await cancelSigned(run(approver, said))).toBe(false);
    expect(said).toEqual(["! routine r1 was not cancelled (edge not reached)"]);
    expect(await thenCancel(run(approver), async () => 0, 1)).toBe(1);
  });

  it("has nothing to cancel without a device, and a run that signed nothing says nothing", async () => {
    const said: string[] = [];
    expect(await cancelSigned(run(undefined, said))).toBe(true);
    expect(await cancelSigned(run(fakeApprover([]).approver, said))).toBe(true);
    expect(said).toEqual([]);
  });

  it("ends the run on Ctrl-C or SIGTERM, and stops listening when the run is over", () => {
    const signals = new EventEmitter();
    let stops = 0;
    const unwatch = stopOnSignal(() => stops++, signals);
    signals.emit("SIGTERM");
    expect(stops).toBe(1);
    signals.emit("SIGINT");
    expect(stops).toBe(2);
    unwatch();
    expect(signals.listenerCount("SIGINT") + signals.listenerCount("SIGTERM")).toBe(0);
  });
});

describe("the --cancel-routine option", () => {
  const mode = (...args: string[]) => {
    const command = parseChatArgs(args, {});
    return command.kind === "chat" ? command.options.mode : undefined;
  };

  it("is on only when given with --sign-routine", () => {
    expect(mode("--sign-routine")).toMatchObject({ kind: "sign-routine", shouldCancel: false });
    expect(mode("--sign-routine", "--cancel-routine", "--card", "card-1")).toMatchObject({ kind: "sign-routine", cardId: "card-1", shouldCancel: true });
  });

  it("goes nowhere else", () => {
    for (const other of [["--approve"], ["--send", "hi"], ["--replay"], ["--echo-host"], []]) {
      expect(() => parseChatArgs([...other, "--cancel-routine"], {})).toThrow("--cancel-routine goes with --sign-routine");
    }
  });
});
