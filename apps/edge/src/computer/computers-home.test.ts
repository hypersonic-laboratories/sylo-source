// Your Sylo's computer over a home kept between starts (the commands spec, rules 123 and 126): a start's first call waits for the home to come
// back, under the box's hold, and says how it came back; a home no device opens fails the call before anything reaches the box.
import type { BrowserAnswer, BrowserCall } from "@sylo/cli/context";
import { ComputerRefused } from "@sylo/cli/context";
import type { Work } from "@sylo/loop/hosts";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { describe, expect, it } from "vitest";
import { HomeNotReady, type HomeReadiness, RESTORE_WAIT_MS } from "../box/home.ts";
import type { BoxStatus, HoldKind } from "../box/life.ts";
import { type ComputerHome, Computers } from "./computers.ts";

const RUN = "11111111-1111-4111-8111-111111111111";
const NOW = 5000;

function harness(boxHome: ComputerHome & { readonly events?: string[] }, startedAt: () => number = () => 1000) {
  const events = boxHome.events ?? [];
  const calls: string[] = [];
  const kept = new Map<string, unknown>();
  const computers = new Computers({
    box: {
      takeHold: async (kind: HoldKind) => {
        events.push(`take ${kind}`);
        return { state: "running", platform: "container", held: "idle", startedAt: startedAt(), image: "sha256:box" } satisfies BoxStatus;
      },
      dropHold: async (kind: HoldKind) => {
        events.push(`drop ${kind}`);
      },
      endpoint: () => undefined,
    },
    bridge: {
      browser: (_work: Work) => ({
        call: async (request: BrowserCall): Promise<BrowserAnswer> => {
          calls.push(request.op);
          events.push(request.op);
          return request.op === "computer_run"
            ? { outcome: "done", text: JSON.stringify({ exit: 0, ms: 10, stopped: false, size: 2, parts: 1 }) }
            : { outcome: "done", text: encodeBase64url(new TextEncoder().encode("ok")) };
        },
      }),
      ended: () => undefined,
    },
    storage: {
      kv: {
        get: <T>(key: string) => kept.get(key) as T | undefined,
        put: (key: string, value: unknown) => void kept.set(key, structuredClone(value)),
      },
    },
    home: boxHome,
    now: () => NOW,
    log: () => undefined,
  });
  return { computers, calls, events };
}

function home(ready: (deadline: number) => Promise<HomeReadiness>, tooLarge = false): ComputerHome & { events: string[]; deadlines: number[] } {
  const events: string[] = [];
  const deadlines: number[] = [];
  return {
    events,
    deadlines,
    ready: async (deadline) => {
      deadlines.push(deadline);
      events.push("ready");
      return ready(deadline);
    },
    touched: () => void events.push("touched"),
    tooLarge: () => tooLarge,
  };
}

const RUN_INPUT = { code: "print(1)", language: "python", seconds: 5 } as const;

describe("your Sylo's computer over a home kept between starts", () => {
  it("waits for the home under the box's hold before its first call, and says ~/Sylo came back when the box had restarted", async () => {
    let started = 1000;
    const kept = home(async () => "restored");
    const { computers, events } = harness(kept, () => started);
    expect(await computers.forRun(RUN, { sliceEndsAt: () => undefined }).run(RUN_INPUT)).not.toHaveProperty("restored");
    expect(events.slice(0, 4)).toEqual(["take computer", "touched", "ready", "computer_run"]);
    expect(kept.deadlines).toEqual([NOW + RESTORE_WAIT_MS]);
    started = 2000;
    expect(await computers.forRun(RUN, { sliceEndsAt: () => undefined }).run(RUN_INPUT)).toMatchObject({ fresh: true, restored: true });
  });

  it("keeps the fresh start's word where the home wasn't restored, and says a home over the cap", async () => {
    let started = 1000;
    const { computers } = harness(
      home(async () => "empty", true),
      () => started,
    );
    await computers.forRun(RUN, { sliceEndsAt: () => undefined }).run(RUN_INPUT);
    started = 2000;
    const ran = await computers.forRun(RUN, { sliceEndsAt: () => undefined }).run(RUN_INPUT);
    expect(ran).toMatchObject({ fresh: true, tooLarge: true });
    expect(ran).not.toHaveProperty("restored");
  });

  it("stops waiting for the restore well before the slice ends", async () => {
    const kept = home(async () => "restored");
    const { computers } = harness(kept);
    await computers.forRun(RUN, { sliceEndsAt: () => NOW + 120_000 }).run(RUN_INPUT);
    expect(kept.deadlines).toEqual([NOW + 30_000]);
  });

  it("fails the call in the home's words when no device opens it or it is still coming, with nothing sent to the box and the hold let go", async () => {
    for (const reason of ["sealed", "restoring"] as const) {
      const { computers, calls, events } = harness(
        home(async () => {
          throw new HomeNotReady(reason);
        }),
      );
      const refused = await computers
        .forRun(RUN, { sliceEndsAt: () => undefined })
        .run(RUN_INPUT)
        .then(
          () => undefined,
          (error: unknown) => error,
        );
      expect(refused).toBeInstanceOf(ComputerRefused);
      expect((refused as ComputerRefused).reason).toBe(reason);
      expect(calls).toEqual([]);
      expect(events.at(-1)).toBe("drop computer");
    }
  });
});
