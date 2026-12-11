// What a background helper is doing, end to end in workerd (client protocol 1.48, rules 633 to 636): a helper that runs a command, asks the
// person a question and finishes tells a connection of minor 48 each command as a step with its kind, its question, and a one-line summary of what
// it found; a connection of minor 47 hears the same run without any of those members; a device that connects while it waits gets the question
// from the sync; and the ended helper's detail carries its summary, its chat and the steps it kept.

import { env } from "cloudflare:workers";
import type { StreamFn } from "@sylo/loop/agent-run";
import { readingModel, type ScriptedModel, scriptedModel, splitModel, textOf } from "@sylo/loop/testing";
import { RUN_HELPERS_MINOR, RUN_STEERS_MINOR, type ServerFrame } from "@sylo/protocol/client/frames";
import { describe, expect, it, vi } from "vitest";
import { holds } from "./test-absent.ts";
import { connect, type Device } from "./test-device.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined }));
vi.mock("./turn-host.ts", () => ({ turnModel: () => model.streamFn, labelModel: () => undefined }));

void env;

const WAIT_MS = 20_000;
const TEST_MS = 60_000;

async function open(userId: string, minor: number): Promise<{ readonly device: Device; readonly sync: ServerFrame[] }> {
  const device = await connect(userId);
  return { device, sync: await device.open(0, minor) };
}

const runFrames = (frames: readonly ServerFrame[]): ServerFrame[] => frames.filter((frame) => frame.type.startsWith("run_") && frame.type !== "run_detail");
const heard = (device: Device): ServerFrame[] => runFrames(device.arrivals.map(({ frame }) => frame));
const helperOf = (device: Device): string => device.arrivals.flatMap(({ frame }) => (frame.type === "run_start" ? [frame.runId] : [])).at(0) ?? "";

/**
 * The conversation: it starts the helper, and when the person answers the helper's question it is the conversation's own turn that passes the answer on
 * (a typed answer goes to a turn, which decides where it goes; only a tap on the question goes straight to the helper).
 */
function conversationFor(answers: readonly string[], device: () => Device): ScriptedModel {
  const talking: ScriptedModel = readingModel(() => {
    const messages = talking.calls.at(-1)?.messages ?? [];
    const last = messages.at(-1);
    if (last?.role === "toolResult") {
      return { text: [messages.filter((message) => message.role === "toolResult").length > 1 ? "Passed it on." : "On it."] };
    }
    const said = textOf(last);
    const answer = answers.find((each) => said.includes(each));
    return answer === undefined
      ? { commands: ['sylo task start --title "Booking a seat" --brief "A seat on the 14th"'] }
      : { commands: [`sylo task steer --id ${helperOf(device())} --text ${JSON.stringify(answer)}`] };
  });
  return talking;
}

describe("a helper in your Sylo", () => {
  it("tells its commands as steps, its question and what it found, to a connection of minor 48 and none of it to minor 47", { timeout: TEST_MS }, async () => {
    const conversation = conversationFor(["The aisle please"], () => device);
    const task = scriptedModel([
      { commands: ['sylo note add --text "Aisle seats suit them"'] },
      { commands: ['sylo task ask --question "Window or aisle?"'] },
      { text: ["Booked the aisle seat. It is 14C on the 07:10."] },
    ]);
    model.streamFn = splitModel(conversation, task);
    const userId = "helper wire whole";
    const { device } = await open(userId, RUN_STEERS_MINOR);
    const { device: older } = await open(userId, RUN_HELPERS_MINOR - 1);
    const { device: before } = await open(userId, RUN_STEERS_MINOR - 1);
    device.send({ type: "send", clientMessageId: crypto.randomUUID(), text: "Book me a seat" });
    await device
      .until((frame) => frame.type === "run_update" && frame.state === "waiting" && frame.question !== undefined, WAIT_MS)
      .catch((error: unknown) => {
        throw new Error(JSON.stringify(device.arrivals.map(({ frame }) => frame)).slice(0, 3000), { cause: error });
      });

    // The step the note made, with its kind; and the question, on the update that shows the helper waiting.
    const steps = heard(device).flatMap((frame) => (frame.type === "run_step" ? [[frame.state, frame.label, frame.kind]] : []));
    expect(steps).toEqual([
      ["running", "Noting that down", "memory"],
      ["done", "Noting that down", "memory"],
    ]);
    const waiting = heard(device).find((frame) => frame.type === "run_update" && frame.state === "waiting");
    expect(waiting).toMatchObject({ runId: expect.any(String), question: "Window or aisle?" });

    // A device that connects while it waits is told the question and the steps again, kinds included.
    const { sync } = await open(userId, RUN_HELPERS_MINOR);
    expect(runFrames(sync).filter((frame) => frame.type === "run_update")).toEqual([waiting]);
    expect(runFrames(sync).flatMap((frame) => (frame.type === "run_step" ? [frame.kind] : []))).toEqual(["memory"]);

    // Their answer sends it on; it ends with the first sentence of what it found.
    device.send({ type: "send", clientMessageId: crypto.randomUUID(), text: "The aisle please" });
    const end = (await device.until((frame) => frame.type === "run_end", WAIT_MS)).frame;
    expect(end).toMatchObject({ type: "run_end", outcome: "done", summary: "Booked the aisle seat." });
    await older.until((frame) => frame.type === "run_end", WAIT_MS);
    await before.until((frame) => frame.type === "run_end", WAIT_MS);
    // Its own reply tells them what it found, once (the commands spec, rule 82), and the test ends after it does.
    await device.until((frame) => frame.type === "message" && frame.text === "Booked the aisle seat. It is 14C on the 07:10.", WAIT_MS);
    // Its question is its own line, and what it found is its own reply.
    expect(device.arrivals.flatMap(({ frame }) => (frame.type === "message" && frame.runId !== undefined ? [frame.text] : []))).toEqual([
      "Window or aisle?",
      "Booked the aisle seat. It is 14C on the 07:10.",
    ]);

    // What the conversation passed on of their answer is a step of the helper's own, where they gave it (rule 790): a connection of minor 77 reads it as passed on to the helper, minor 76 as a plain step.
    expect(heard(device).flatMap((frame) => (frame.type === "run_step" && frame.kind === "told" ? [[frame.state, frame.label]] : []))).toEqual([
      ["done", "The aisle please"],
    ]);
    expect(heard(before).flatMap((frame) => (frame.type === "run_step" && frame.label === "The aisle please" ? [[frame.state, "kind" in frame]] : []))).toEqual(
      [["done", false]],
    );

    // The connection of minor 47 hears the same run, and none of the new members.
    const seen = heard(older);
    expect(seen.find((frame) => frame.type === "run_end")).not.toHaveProperty("summary");
    expect(seen.find((frame) => frame.type === "run_update" && frame.state === "waiting")).not.toHaveProperty("question");
    expect(seen.filter((frame) => frame.type === "run_step").every((frame) => !("kind" in frame))).toBe(true);
    expect(seen.filter((frame) => frame.type === "run_step")).not.toEqual([]);

    // The ended record gives the summary and the steps it kept, with their kinds.
    const runId = end.type === "run_end" ? end.runId : "";
    device.send({ type: "run_detail_get", opId: "detail-1", runId });
    const detail = (await device.until((frame) => frame.type === "run_detail" && frame.opId === "detail-1", WAIT_MS)).frame;
    expect(detail).toMatchObject({ type: "run_detail", runId, title: "Booking a seat", outcome: "done", summary: "Booked the aisle seat." });
    expect(detail.type === "run_detail" ? detail.steps.map((step) => [step.label, step.state, step.kind]) : []).toEqual([
      ["Noting that down", "done", "memory"],
      ["The aisle please", "done", "told"],
      // what the task wrote to your Sylo is a step of its record (client protocol, rule 849), a plain one to a connection below 256
      ["Booked the aisle seat. It is 14C on the 07:10.", "done", undefined],
    ]);
    before.send({ type: "run_detail_get", opId: "detail-2", runId });
    const plain = (await before.until((frame) => frame.type === "run_detail" && frame.opId === "detail-2", WAIT_MS)).frame;
    expect(plain.type === "run_detail" ? plain.steps.map((step) => [step.label, step.kind]) : []).toEqual([
      ["Noting that down", "memory"],
      ["The aisle please", undefined],
      ["Booked the aisle seat. It is 14C on the 07:10.", undefined],
    ]);
  });

  it("rewords the answer it kept as a step when the person deletes that message, in the helper going and in its ended detail", {
    timeout: TEST_MS,
  }, async () => {
    const conversation = conversationFor(["Aisle, card 4242", "No thanks"], () => device);
    const task = scriptedModel([
      { commands: ['sylo task ask --question "Window or aisle?"'] },
      { commands: ['sylo task ask --question "Anything else?"'] },
      { text: ["Booked the aisle seat."] },
    ]);
    model.streamFn = splitModel(conversation, task);
    const { device } = await open("helper wire forget", RUN_STEERS_MINOR);
    device.send({ type: "send", clientMessageId: crypto.randomUUID(), text: "Book me a seat" });
    await device.until((frame) => frame.type === "run_update" && frame.state === "waiting" && frame.question === "Window or aisle?", WAIT_MS);
    device.send({ type: "send", clientMessageId: "answer", text: "Aisle, card 4242" });
    const ack = (await device.until((frame) => frame.type === "ack" && frame.clientMessageId === "answer", WAIT_MS)).frame;
    await device.until((frame) => frame.type === "run_step" && frame.kind === "told" && frame.label === "Aisle, card 4242", WAIT_MS);
    await device.until((frame) => frame.type === "run_update" && frame.state === "waiting" && frame.question === "Anything else?", WAIT_MS);

    device.send({ type: "delete_message", seq: ack.type === "ack" ? ack.seq : -1 });
    const again = (await device.until((frame) => frame.type === "run_step" && frame.kind === "told" && frame.label === "Deleted message", WAIT_MS)).frame;
    const seen = device.arrivals.flatMap(({ frame }) => (frame.type === "run_step" && frame.kind === "told" ? [frame.stepId] : []));
    expect(new Set(seen).size).toBe(1);
    expect(again).not.toHaveProperty("seq");

    device.send({ type: "send", clientMessageId: "last", text: "No thanks" });
    const end = (await device.until((frame) => frame.type === "run_end", WAIT_MS)).frame;
    await device.until((frame) => frame.type === "message" && frame.text === "Booked the aisle seat.", WAIT_MS);
    device.send({ type: "run_detail_get", opId: "detail-forget", runId: end.type === "run_end" ? end.runId : "" });
    const detail = (await device.until((frame) => frame.type === "run_detail" && frame.opId === "detail-forget", WAIT_MS)).frame;
    const labels = detail.type === "run_detail" ? detail.steps.map((step) => step.label) : [];
    expect(labels).toContain("Deleted message");
    expect(labels).not.toContain("Aisle, card 4242");
    expect(holds(JSON.stringify(detail), "4242")).toBe(false);
  });
});
