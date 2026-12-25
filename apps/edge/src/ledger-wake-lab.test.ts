// Holds that wake the chat, in the per-person object in lab mode, in workerd (client protocol, rules 1033 and 1034; commands spec, rule 232): a hold set with
// `--in` starts a turn in its chat when its time comes, though the object was restarted in between, and that turn is sent the earlier messages and the board as
// it stands then; a hold set `--after` a task starts one when that task ends well and not before. The model is scripted; the clock moves with `vi.setSystemTime`.
import { env, runInDurableObject } from "cloudflare:test";
import type { StreamFn } from "@sylo/loop/agent-run";
import { readingModel, type ScriptedModel, scriptedModel, splitModel } from "@sylo/loop/testing";
import { PROTOCOL_MINOR } from "@sylo/protocol/client/frames";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Sylo } from "./sylo.ts";
import { connect, type Device } from "./test-device.ts";
import { restart } from "./test-package.ts";
import { isReply, replied } from "./test-replied.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined }));
vi.mock("./turn-host.ts", () => ({ turnModel: () => model.streamFn, labelModel: () => undefined }));
const MIN = 60_000;
const modes = { ...env, SYLO: (env as unknown as { SYLO_MODES: typeof env.SYLO }).SYLO_MODES };
const stubOf = (name: string): DurableObjectStub<Sylo> => modes.SYLO.get(modes.SYLO.idFromName(name));

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  model.streamFn = undefined;
});

async function opened(name: string): Promise<Device> {
  const device = await connect(name, modes);
  await device.open(0, PROTOCOL_MINOR);
  return device;
}

/** Everything a model call was sent, as text. */
const sentOf = (scripted: ScriptedModel, call: number): string => JSON.stringify(scripted.calls[call]?.wire ?? []);

/** The alarm, run now: the hold's step, then the drive that finds what fell due and starts its turn. */
function ring(name: string): Promise<void> {
  return runInDurableObject(stubOf(name), async (instance) => {
    await instance.alarm();
  });
}

describe("a hold that wakes the chat", () => {
  it("starts a turn at its time, after a restart, with the earlier messages and the board as it stands then", { timeout: 90_000 }, async () => {
    const name = "wake-time";
    const device = await opened(name);
    const scripted = scriptedModel([
      {
        commands: [
          "sylo ledger ask --say 'where the release table stands'",
          "sylo ledger hold --until 'two minutes pass' --then 'tell them where the release table stands' --in 2m",
        ],
      },
      { text: ["Set."] },
      // The woken turn: the board is as of then, it does the hold and closes it.
      { commands: ["sylo ledger close --id a1 --status dropped", "sylo ledger close --id h1"] },
      { text: ["Release table: it is done."] },
    ]);
    model.streamFn = scripted.streamFn;
    device.send({ type: "send", clientMessageId: "m-1", text: "In 2 minutes tell me where the release table stands" });
    await replied(device, "Set.");
    expect(sentOf(scripted, 1)).toContain("wakes for it");
    // Not before its time: the alarm finds nothing due and starts no turn.
    await ring(name);
    expect(scripted.calls.length).toBe(2);
    // The object restarts (a deploy): the hold is in its sealed storage and the alarm it set is kept.
    await restart(stubOf(name), { keepAlarm: true });
    const next = await opened(name);
    vi.setSystemTime(Date.now() + 2 * MIN + 5000);
    await ring(name);
    await replied(next, "Release table: it is done.");
    const woken = sentOf(scripted, 2);
    expect(woken).toContain("Hold h1 is due now");
    expect(woken).toContain("tell them where the release table stands");
    // The earlier message is in the turn's window, and the board is the one of the moment (the ask is still open there).
    expect(woken).toContain("In 2 minutes tell me where the release table stands");
    expect(woken).toContain("sylo ledger close --id h1");
    // Told once: no second turn starts for it.
    await ring(name);
    expect(scripted.calls.length).toBe(4);
  });

  // Breaks if a hold whose turn failed is taken again at once: with the model away or the day's limit reached that is a turn, and a notice, without end.
  it.for([
    { name: "wake-fails", late: 5000, said: "Hold h1 is due now" },
    { name: "wake-fails-late", late: 3 * 24 * 60 * MIN, said: "Hold h1 was missed" },
  ])("waits, when the model fails its turn, for a message of theirs that is answered ($said)", { timeout: 60_000 }, async ({ name, late, said }) => {
    const device = await opened(name);
    const line: { state: "up" | "away" } = { state: "up" };
    const scripted = readingModel((_results, call) => {
      if (line.state === "away") {
        return { fail: true, problem: "down" };
      }
      return call === 1
        ? { commands: ["sylo ledger hold --until 'two minutes pass' --then 'say where the table stands' --in 2m"] }
        : { text: [`Reply ${call}.`] };
    });
    model.streamFn = scripted.streamFn;
    device.send({ type: "send", clientMessageId: "m-1", text: "In 2 minutes say where the table stands" });
    await replied(device, "Reply 2.");
    line.state = "away";
    vi.setSystemTime(Date.now() + 2 * MIN + late);
    await ring(name);
    await vi.waitFor(() => expect(scripted.calls.length).toBeGreaterThan(2), { timeout: 10_000 });
    const failed = scripted.calls.length;
    expect(sentOf(scripted, 2)).toContain(said);
    for (let again = 0; again < 5; again += 1) {
      await ring(name);
    }
    expect(scripted.calls.length).toBe(failed);
    // The model is back: their message is answered, and then the hold, once.
    line.state = "up";
    device.send({ type: "send", clientMessageId: "m-2", text: "Hi" });
    // The clock is ahead of the alarms' own, so each is rung here.
    await device.until((frame) => frame.type === "ack" && frame.clientMessageId === "m-2");
    vi.setSystemTime(Date.now() + 5000);
    await ring(name);
    await replied(device, `Reply ${failed + 1}.`);
    await ring(name);
    await replied(device, `Reply ${failed + 2}.`);
    expect(sentOf(scripted, failed + 1)).toContain(said);
    await ring(name);
    expect(scripted.calls.length).toBe(failed + 2);
  });

  it("starts a turn when the task it waits for ends well, and not before", { timeout: 90_000 }, async () => {
    const name = "wake-task";
    const device = await opened(name);
    const taskHeld = Promise.withResolvers<void>();
    const conversation = readingModel((results, call) => {
      const started = results.find((each) => /\b[0-9a-f]{8}\b/u.test(each) && /start/iu.test(each));
      const id = started?.match(/\b([0-9a-f]{8})\b/u)?.[1];
      switch (call) {
        case 1:
          return {
            commands: [
              "sylo ledger ask --say 'tell me where the table stands once the report is done'",
              "sylo task start --title 'Report' --brief 'Write the report.'",
            ],
          };
        case 2:
          return { commands: [`sylo ledger hold --until 'the report is done' --then 'tell them where the table stands' --after ${id ?? "missing"}`] };
        case 3:
          return { text: ["Set."] };
        case 4:
          return { commands: ["sylo ledger close --id h1"] };
        default:
          return { text: ["The table is done."] };
      }
    });
    const task = scriptedModel([{ text: ["Report written."], hold: taskHeld.promise }]);
    model.streamFn = splitModel(conversation, task);
    device.send({ type: "send", clientMessageId: "m-1", text: "Once the report is done tell me where the table stands" });
    // The turn ends while the task is still held, but its run does not: the reply is waited for, not the idle.
    await device.until(isReply("Set."), 20_000);
    const held = conversation.calls.length;
    // The task is still going: the alarm finds nothing due, and no turn starts for the hold.
    await ring(name);
    expect(conversation.calls.length).toBe(held);
    expect(conversation.calls.map((_each, call) => sentOf(conversation, call)).join("")).not.toContain("Hold h1 is due now");
    taskHeld.resolve();
    // The task ends well: the hold falls due and the alarm that follows starts a turn in the chat that reads it, with the task named.
    await vi.waitFor(
      async () => {
        await ring(name);
        expect(conversation.calls.map((_each, call) => sentOf(conversation, call)).join("")).toContain("Hold h1 is due now");
      },
      { timeout: 30_000 },
    );
    const woken = conversation.calls.map((_each, call) => sentOf(conversation, call)).join("");
    expect(woken).toMatch(/Hold h1 is due now \(its task [0-9a-f]{8} finished\)/u);
    expect(woken).toContain("tell them where the table stands");
  });
});
