// A block whose references expand far past what it is written in (one Table listed again and again, its cells one long string), in workerd on
// a dev user's own Durable Object: whatever the block expands to, the message commits within what a frame carries, the live fan-out and the
// replay reach connections of every minor, and a message that cannot be encoded leaves the rest of a sync whole.
import type { StreamFn } from "@sylo/loop/agent-run";
import { scriptedModel } from "@sylo/loop/testing";
import { MAX_TEXT, type MessageFrame, type ServerFrame, UI_BLOCKS_MINOR } from "@sylo/protocol/client/frames";
import { describe, expect, it, vi } from "vitest";
import { ArtifactDesk } from "./artifacts.ts";
import { SERVER_MINOR } from "./sylo.ts";
import { connect, type Device } from "./test-device.ts";
import { UNSHOWN_MESSAGE } from "./ui-text.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined }));
vi.mock("./turn-host.ts", () => ({ turnModel: () => model.streamFn, labelModel: () => undefined }));

const WAIT_MS = 20_000;
const TEST_MS = 40_000;
const MINORS = [0, UI_BLOCKS_MINOR - 1, UI_BLOCKS_MINOR, SERVER_MINOR];

/** A block of `refs` references to one Table of 12 rows of six cells, every cell a reference to one string of 200 code points. */
function blowUp(refs: number): string {
  const row = `[${Array(6).fill("c").join(", ")}]`;
  return [
    "```sylo-ui",
    `root = Stack([${Array(refs).fill("t").join(", ")}])`,
    `t = Table([${Array(13).fill(row).join(", ")}])`,
    `c = "${"x".repeat(200)}"`,
    "```",
  ].join("\n");
}

type SyloMessage = Extract<MessageFrame, { from: "sylo" }>;
const messagesOf = (frames: readonly ServerFrame[]): MessageFrame[] => frames.flatMap((frame) => (frame.type === "message" ? [frame] : []));
const repliesOf = (frames: readonly ServerFrame[]): SyloMessage[] => messagesOf(frames).flatMap((frame) => (frame.from === "sylo" ? [frame] : []));
const framesOf = (device: Device): ServerFrame[] => device.arrivals.map(({ frame }) => frame);

describe("a block that expands far past its source", () => {
  it.each([2, 39, 80])("commits within a frame and reaches every minor, live and in the replay (%i references)", { timeout: TEST_MS }, async (refs) => {
    const name = `ui-blowup-${refs}`;
    const author = await connect(name);
    await author.open(0, SERVER_MINOR);
    // Connected before the reply, so the live fan-out reaches each minor too.
    const live = await Promise.all(
      MINORS.map(async (minor) => {
        const device = await connect(name);
        await device.open(0, minor);
        return device;
      }),
    );
    model.streamFn = scriptedModel([{ text: [`Compare these:\n\n${blowUp(refs)}`] }]).streamFn;
    author.send({ type: "send", clientMessageId: "one", text: "Compare them" });
    const arrived = (frame: ServerFrame): boolean => frame.type === "message" && frame.from === "sylo";
    for (const device of [author, ...live]) {
      await device.until(arrived, WAIT_MS);
      // The reply is one message, its words and its block together.
      expect(repliesOf(framesOf(device)).map((reply) => reply.text.length <= MAX_TEXT)).toEqual([true]);
    }
    // The turn ended whole: it wasn't lost to the fan-out.
    expect(framesOf(author).some((frame) => frame.type === "message" && frame.from === "sylo" && frame.text.startsWith("Compare these:"))).toBe(true);

    // A connection opening afterwards is replayed the same messages, and opens: its sync ends with the frames after them.
    for (const minor of MINORS) {
      const device = await connect(name);
      const sync = await device.open(0, minor);
      expect(messagesOf(sync).map((message) => message.from)).toEqual(["person", "sylo"]);
      expect(messagesOf(sync).every((message) => message.text.length <= MAX_TEXT)).toBe(true);
      expect(sync.some((frame) => frame.type === "presence")).toBe(true);
      device.send({ type: "ping" });
      await device.until((frame) => frame.type === "pong", WAIT_MS);
    }
  });
});

describe("a message committed before the loop kept its blocks within a frame", () => {
  // The stored replay is handed back with a message of 600,000 code points and one the codec refuses for another reason, as a transcript
  // that holds them would give it.
  const huge: ServerFrame = { type: "message", seq: 90, at: 1, from: "sylo", text: "y".repeat(600_000), messageId: "huge" };
  const refused: ServerFrame = { type: "message", seq: 91, at: 1, from: "sylo", text: "", messageId: "refused" };
  const after: ServerFrame = { type: "message", seq: 92, at: 1, from: "sylo", text: "Still here", messageId: "after" };

  it.each(MINORS)("is cut or shown as a line saying so in the sync of minor %i, and the sync still opens", { timeout: TEST_MS }, async (minor) => {
    const real = ArtifactDesk.prototype.hydrate;
    const hydrate = vi.spyOn(ArtifactDesk.prototype, "hydrate").mockImplementation(async function (this: ArtifactDesk, ...args: Parameters<typeof real>) {
      return [...(await real.apply(this, args)), huge, refused, after];
    });
    try {
      const device = await connect(`ui-blowup-stored-${minor}`);
      const sync = await device.open(0, minor);
      const replies = repliesOf(sync);
      // The one the codec refuses stands as a line saying so, in its place, and the rest of the sync is whole.
      expect(replies.map((reply) => reply.messageId)).toEqual(["huge", "refused", "after"]);
      const [cut, stood, kept] = replies;
      expect(stood).toMatchObject({ seq: 91, text: UNSHOWN_MESSAGE });
      expect(cut?.text.length).toBe(MAX_TEXT);
      expect(cut?.text.endsWith("…")).toBe(true);
      expect(kept?.text).toBe("Still here");
      expect(sync.some((frame) => frame.type === "presence")).toBe(true);
      // The connection is open: it answers a message of its own.
      device.send({ type: "ping" });
      await device.until((frame) => frame.type === "pong", WAIT_MS);
    } finally {
      hydrate.mockRestore();
    }
  });
});
