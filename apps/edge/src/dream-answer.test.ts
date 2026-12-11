// The person's answer to a card of the nightly tidy over the wire, in workerd (client protocol, rules 1019 to 1021): a device of minor 204 is answered with what
// became of the card, one below it does not know the frame, a companion is refused, and a desk that throws answers `gone`.
import { DREAM_MINOR, type DreamAnswerResultFrame, type ServerFrame } from "@sylo/protocol/client/frames";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DreamingDesk } from "./dreaming-desk.ts";
import { SERVER_MINOR } from "./sylo.ts";
import { connect, type Device } from "./test-device.ts";

afterEach(() => {
  vi.restoreAllMocks();
});

function resultOf(frames: readonly ServerFrame[], opId: string): DreamAnswerResultFrame {
  const found = frames.find((frame) => frame.type === "dream_answer_result" && frame.opId === opId);
  if (found?.type !== "dream_answer_result") {
    throw new Error(`no answer to ${opId} among ${frames.map((frame) => frame.type).join(", ")}`);
  }
  return found;
}

async function opened(name: string, minor = DREAM_MINOR): Promise<Device> {
  const device = await connect(name);
  await device.open(0, minor);
  return device;
}

describe("the answer to a card of the nightly tidy", () => {
  it("is a minor the edge speaks", () => {
    expect(SERVER_MINOR).toBeGreaterThanOrEqual(DREAM_MINOR);
    expect(DREAM_MINOR).toBe(204);
  });

  it("keeps and drops through the desk and answers what became of the card", async () => {
    const answer = vi.spyOn(DreamingDesk.prototype, "answer");
    const device = await opened("dream-answer");
    answer.mockResolvedValueOnce("kept");
    device.send({ type: "dream_answer", opId: "op-1", proposal: "p1a2b3c4d", keep: true });
    expect(resultOf(await device.drain(), "op-1")).toEqual({ type: "dream_answer_result", opId: "op-1", outcome: "kept" });
    answer.mockResolvedValueOnce("dropped");
    device.send({ type: "dream_answer", opId: "op-2", proposal: "p1a2b3c4d", keep: false });
    expect(resultOf(await device.drain(), "op-2")).toMatchObject({ outcome: "dropped" });
    expect(answer.mock.calls).toEqual([
      ["p1a2b3c4d", true],
      ["p1a2b3c4d", false],
    ]);
    device.close();
  });

  it("answers gone when the desk throws", async () => {
    vi.spyOn(DreamingDesk.prototype, "answer").mockRejectedValueOnce(new Error("boom"));
    const device = await opened("dream-throws");
    device.send({ type: "dream_answer", opId: "op-1", proposal: "p1a2b3c4d", keep: true });
    expect(resultOf(await device.drain(), "op-1")).toMatchObject({ outcome: "gone" });
    device.close();
  });

  it("is unknown to a connection of the minor just below", async () => {
    const answer = vi.spyOn(DreamingDesk.prototype, "answer");
    const device = await opened("dream-old", DREAM_MINOR - 1);
    device.send({ type: "dream_answer", opId: "op-1", proposal: "p1a2b3c4d", keep: true });
    const frames = await device.drain();
    expect(frames.some((frame) => frame.type === "dream_answer_result")).toBe(false);
    expect(frames.find((frame) => frame.type === "error")).toMatchObject({ code: "unknown_frame" });
    expect(answer).not.toHaveBeenCalled();
    device.close();
  });
});
