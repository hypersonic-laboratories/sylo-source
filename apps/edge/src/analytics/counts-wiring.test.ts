// The counts as your Sylo's object makes them on the real path: a message each way, the model work it booked, and the end of a connection reach the dataset's
// writer as events of the closed set and nothing else.

import type { StreamFn } from "@sylo/loop/agent-run";
import { scriptedModel } from "@sylo/loop/testing";
import { describe, expect, it, vi } from "vitest";
import type { SpendGuard } from "../model/spend.ts";
import { connect } from "../test-device.ts";
import type { CountPoint } from "./events.ts";

const seen = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined, points: [] as unknown[], throwing: false }));
vi.mock("./counts.ts", async () => {
  const { encode } = await vi.importActual<typeof import("./events.ts")>("./events.ts");
  return {
    countsInto: () => ({
      record: (event: never, context: never) => {
        // A count that throws anywhere on its way (a storage error, a write the dataset refused), which the counted work must never feel.
        if (seen.throwing) {
          throw new Error("counts down");
        }
        seen.points.push(encode(event, context));
      },
    }),
  };
});
vi.mock("../turn-host.ts", () => ({
  turnModel: (_env: unknown, _log: unknown, _purpose: unknown, guard: SpendGuard | undefined) => {
    const inner = seen.streamFn;
    return inner === undefined
      ? undefined
      : (...args: Parameters<StreamFn>) => {
          guard?.record(0.0123, 1);
          return inner(...args);
        };
  },
  labelModel: () => undefined,
  toolModel: () => undefined,
}));

const names = () => (seen.points as (CountPoint | undefined)[]).map((point) => `${point?.indexes[0]}:${point?.blobs[2]}`);

describe("the counts on the real path", () => {
  it("counts a message each way, the chat spend and the end of a session, in words of the closed set", async () => {
    seen.streamFn = scriptedModel([{ text: ["One."] }]).streamFn;
    const device = await connect("counts-wiring");
    await device.open(0);
    device.send({ type: "send", clientMessageId: "one", text: "Hello, my card is 4242" });
    await vi.waitFor(() => expect(names()).toEqual(expect.arrayContaining(["message_sent:person", "message_sent:sylo", "spend_booked:chat"])), {
      timeout: 5000,
    });
    device.close();
    await vi.waitFor(() => expect(names().some((name) => name.startsWith("session_ended:"))).toBe(true), { timeout: 5000 });
    // Whatever was said or booked, nothing but the fixed columns reached the writer.
    const written = JSON.stringify(seen.points);
    expect(written).not.toContain("Hello");
    expect(written).not.toContain("4242");
    expect(written).not.toContain("counts-wiring");
  });

  // Breaks if a finished turn writes no `turn_ended`, a command no `command_ended`, a failed command loses its code, or an uncatalogued name is kept.
  it("writes one turn_ended for a finished turn and one command_ended per command, with buckets and codes and nothing that names the account", async () => {
    seen.points.length = 0;
    seen.streamFn = scriptedModel([
      { commands: ["sylo time now"] },
      { commands: ["sylo zzz frob --text mysecretword"] },
      { commands: ["sylo note frob"] },
      { text: ["Done."] },
    ]).streamFn;
    const device = await connect("counts-turn-wiring");
    await device.open(0);
    device.send({ type: "send", clientMessageId: "two", text: "What time is it? My code is 9911" });
    const of = (name: string) => (seen.points as (CountPoint | undefined)[]).filter((point) => point?.indexes[0] === name).map((point) => point?.blobs ?? []);
    await vi.waitFor(() => expect(of("turn_ended")).toHaveLength(1), { timeout: 5000 });
    // plan, client, then the command's catalogue name, how it ended, its code (none when it ran) and its duration's bucket.
    const commands = of("command_ended").map((blobs) => blobs.slice(2, 5));
    expect(commands).toEqual([
      ["time now", "ran", "none"],
      ["other", "refused", "unknown_namespace"],
      ["note", "refused", "unknown_action"],
    ]);
    // outcome, stop, (model), steps, commands that ran, commands that failed: four model calls, one command ran, two refused.
    const [turn] = of("turn_ended");
    expect([turn?.[2], turn?.[3], turn?.[5], turn?.[6], turn?.[7]]).toEqual(["done", "stop", "4-7", "1", "2-3"]);
    const written = JSON.stringify(seen.points);
    for (const leaked of ["What time", "9911", "mysecretword", "zzz", "frob", "counts-turn-wiring"]) {
      expect(written).not.toContain(leaked);
    }
    device.close();
  });

  // Breaks if a throw while counting skips what runs after it: the command's own bookkeeping (where the Mac program's mark is set) and the turn's cleanup,
  // so the turn's end would log no command and the chat would not take its next message.
  it("goes on when counting throws: the command is booked, the turn ends and the next one runs, and the failure is logged without words", async () => {
    seen.points.length = 0;
    seen.throwing = true;
    const logged: Record<string, unknown>[] = [];
    const spy = vi.spyOn(console, "log").mockImplementation((line: unknown) => {
      if (typeof line === "string" && line.startsWith("{")) {
        logged.push(JSON.parse(line) as Record<string, unknown>);
      }
    });
    try {
      seen.streamFn = scriptedModel([{ commands: ["sylo time now"] }, { text: ["First answer."] }, { text: ["Second answer."] }]).streamFn;
      const device = await connect("counts-throwing");
      await device.open(0);
      device.send({ type: "send", clientMessageId: "first", text: "One thing please" });
      await vi.waitFor(() => expect(logged.find((line) => line.event === "turn.end")?.commands_ran).toBe(1), { timeout: 5000 });
      device.send({ type: "send", clientMessageId: "second", text: "Another thing please" });
      await device.until((frame) => frame.type === "message" && frame.from === "sylo" && JSON.stringify(frame).includes("Second answer."), 5000);
      const failed = logged.filter((line) => line.event === "counts.failed");
      expect(failed.length).toBeGreaterThan(0);
      expect(JSON.stringify(failed)).not.toMatch(/counts down|thing please|counts-throwing/);
      device.close();
    } finally {
      seen.throwing = false;
      spy.mockRestore();
    }
  });
});
