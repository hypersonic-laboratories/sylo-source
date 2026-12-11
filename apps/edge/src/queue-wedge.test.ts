// The frames' queue and the runs' own lock, end to end in workerd: a task asking the person something takes the runs' lock and writes its
// question through the queue, while a frame in the queue (a deleted message) waits for that lock. The runs never wait for the queue while they
// hold their lock, so both end at once, with the queue's hold limit set far past the test: neither waits for the queue to let a frame go.
import type { SyloContext } from "@sylo/cli/context";
import type { StreamFn } from "@sylo/loop/agent-run";
import { Runs } from "@sylo/loop/runs";
import { readingModel, scriptedModel, splitModel } from "@sylo/loop/testing";
import { type ClientFrame, RUN_STEERS_MINOR } from "@sylo/protocol/client/frames";
import { afterEach, describe, expect, it, vi } from "vitest";
import { connect } from "./test-device.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined }));
vi.mock("./turn-host.ts", () => ({ turnModel: () => model.streamFn, labelModel: () => undefined }));
vi.mock("./object-limits.ts", async (importOriginal) => ({ ...(await importOriginal<typeof import("./object-limits.ts")>()), QUEUE_HOLD_MS: 600_000 }));

const WAIT_MS = 20_000;

/** The frames that take the runs' lock from inside the queue, as forgetting the steps that copied the words they remove. */
const FRAMES = [
  { name: "a deleted message", frame: (seq: number): ClientFrame => ({ type: "delete_message", seq }), ended: "message_deleted" },
  { name: "an erased thread", frame: (): ClientFrame => ({ type: "erase_thread", thread: "side-1" }), ended: "thread_erased" },
] as const;

afterEach(() => {
  vi.restoreAllMocks();
});

describe.each(FRAMES)("$name waiting for the runs' lock while the lock's holder writes through the frames' queue", ({ name, frame: removing, ended }) => {
  it("ends both at once, with no hold limit to let either go", { timeout: 45_000 }, async () => {
    const asking = Promise.withResolvers<void>();
    const conversation = readingModel((_results, call) =>
      call === 1 ? { commands: ['sylo task start --title "Booking a seat" --brief "A seat on the 14th"'] } : { text: ["On it."] },
    );
    const task = scriptedModel([{ commands: ['sylo task ask --question "Window or aisle?"'], hold: asking.promise }, { text: ["Booked."] }]);
    model.streamFn = splitModel(conversation, task);
    const device = await connect(`queue wedge, ${name}`);
    await device.open(0, RUN_STEERS_MINOR);
    device.send({ type: "send", clientMessageId: "ask", text: "Book me a seat" });
    const ack = (await device.until((frame) => frame.type === "ack" && frame.clientMessageId === "ask", WAIT_MS)).frame;
    await device.until((frame) => frame.type === "message" && frame.from === "sylo" && frame.runId === undefined, WAIT_MS);
    await device.until((frame) => frame.type === "run_start", WAIT_MS);

    // The frame holds the queue just before it asks for the runs' lock, until the task has taken that lock to ask its question.
    const lockTaken = Promise.withResolvers<void>();
    const real = Runs.prototype.forgetSteers;
    const forget = vi.spyOn(Runs.prototype, "forgetSteers").mockImplementation(async function (this: Runs<SyloContext>, ...args: Parameters<typeof real>) {
      await lockTaken.promise;
      return real.apply(this, args);
    });
    device.send(removing(ack.type === "ack" ? ack.seq : -1));
    await vi.waitFor(() => expect(forget).toHaveBeenCalled(), { timeout: WAIT_MS });

    // The task asks: it shows the question under the runs' lock, and queues its write behind the frame with the lock let go.
    asking.resolve();
    await device.until((frame) => frame.type === "delta" && frame.runId !== undefined && frame.text.includes("Window or aisle?"), 5000);
    const started = Date.now();
    lockTaken.resolve();

    // The frame takes the lock and ends, and the question is written after it.
    await device.until((frame) => frame.type === ended, WAIT_MS);
    await device.until((frame) => frame.type === "run_update" && frame.state === "waiting" && frame.question === "Window or aisle?", WAIT_MS);
    expect(Date.now() - started).toBeLessThan(3000);
  });
});
