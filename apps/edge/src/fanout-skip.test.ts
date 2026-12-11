// The fan-out skip (encodeOrSkip): a message the codec refuses at fan-out goes as a line saying it couldn't be shown, with none of its words;
// the turn goes on and the next message reaches every device. (The expectation names the line.)
import type { StreamFn } from "@sylo/loop/agent-run";
import { scriptedModel } from "@sylo/loop/testing";
import { MAX_TEXT, type ServerFrame } from "@sylo/protocol/client/frames";
import { describe, expect, it, vi } from "vitest";
import { SERVER_MINOR } from "./sylo.ts";
import { connect } from "./test-device.ts";
import { UNSHOWN_MESSAGE } from "./ui-text.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined }));
vi.mock("./turn-host.ts", () => ({ turnModel: () => model.streamFn, labelModel: () => undefined }));
vi.mock("@sylo/protocol/client/codec", async (original) => {
  const real = await original<typeof import("@sylo/protocol/client/codec")>();
  return {
    ...real,
    encodeServerFrame: (frame: ServerFrame, minor?: number) => {
      if (frame.type === "message" && frame.from === "sylo" && frame.text.includes("POISON")) {
        throw new real.FrameError("invalid_frame");
      }
      return real.encodeServerFrame(frame, minor as number);
    },
  };
});

describe("fan-out skip", () => {
  it("shows a refused message as a line saying so and still delivers the turn's next message", { timeout: 40_000 }, async () => {
    const author = await connect("fanout-skip");
    await author.open(0, SERVER_MINOR);
    const other = await connect("fanout-skip");
    await other.open(0, SERVER_MINOR);
    model.streamFn = scriptedModel([{ text: [`POISON here ${"x".repeat(MAX_TEXT - "POISON here ".length)} After it`] }]).streamFn;
    author.send({ type: "send", clientMessageId: "one", text: "go" });
    for (const device of [author, other]) {
      await device.until((frame) => frame.type === "message" && frame.from === "sylo" && frame.text === "After it", 20_000);
      const texts = device.arrivals.map(({ frame }) => frame).flatMap((frame) => (frame.type === "message" && frame.from === "sylo" ? [frame.text] : []));
      expect(texts).toEqual([UNSHOWN_MESSAGE, "After it"]);
    }
  });
});
