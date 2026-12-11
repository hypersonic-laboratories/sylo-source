// A reply's map block (client protocol, rules 1098 to 1100): a coordinate a model wrote is never a pin, and lab's hook writes the pins in only after the words went out.
// biome-ignore-all lint/security/noSecrets: blocks written out, which only look random.
import type { DeltaFrame } from "@sylo/protocol/client/frames";
import { describe, expect, test } from "vitest";
import { committedText, ReplyWriter, type ReplyWriterOptions } from "./reply.ts";
import type { SyloMessage } from "./store.ts";

const WRITTEN = [
  "Two wine bars near you:",
  "",
  "```sylo-ui",
  "root = Stack([m])",
  'm = Map([Spot("Waystone", "1609 Powell St, San Francisco", null, null, null, null, null, null, null, [10, 20]), Spot("Bar Agricole", "355 11th St, San Francisco")], "Wine bars", Anchor("Chez Brando", "775 Filbert St, San Francisco", [11, 21]))',
  "```",
].join("\n");

function writerWith(options: ReplyWriterOptions): { writer: ReplyWriter; deltas: DeltaFrame[]; committed: SyloMessage[] } {
  const deltas: DeltaFrame[] = [];
  const committed: SyloMessage[] = [];
  let next = 0;
  const writer = new ReplyWriter(
    {
      send: (frame: DeltaFrame) => deltas.push(frame),
      commit: async (message: SyloMessage) => {
        committed.push(message);
      },
      newMessageId: () => `m${++next}`,
    },
    options,
  );
  return { writer, deltas, committed };
}

describe("a model's coordinates", () => {
  test("are dropped as a message is committed, in every mode, so a model's own numbers never become a pin", () => {
    const text = committedText(WRITTEN);
    expect(text).toContain("Waystone");
    expect(text).not.toContain("[10, 20]");
    expect(text).not.toContain("[11, 21]");
    expect(text).toContain("```sylo-ui");
    expect(committedText(text)).toBe(text);
  });

  test("do not survive the commit of a reply with no hook to place it, and the block is still there", async () => {
    const { writer, committed } = writerWith({});
    await writer.append(WRITTEN);
    await writer.end(WRITTEN, true);
    await writer.settled();
    expect(committed).toHaveLength(1);
    expect(committed[0]?.text).not.toContain("[10, 20]");
    expect(committed[0]?.text).toContain('Spot("Waystone"');
  });
});

describe("placing a map's pins (lab)", () => {
  test("the hook runs after the words streamed, on the committed text, and its text is what is stored", async () => {
    const seen: string[] = [];
    const { writer, deltas, committed } = writerWith({
      placeBlock: async (text) => {
        seen.push(text);
        return text.replace(
          '"Waystone", "1609 Powell St, San Francisco"',
          '"Waystone", "1609 Powell St, San Francisco", null, null, null, null, null, null, null, [37.8, -122.4]',
        );
      },
    });
    await writer.append(WRITTEN);
    await writer.end(WRITTEN, true);
    await writer.settled();
    // the streamed words are the model's, pins included (the device draws none while a reply streams); the committed text has only code's
    expect(deltas.map((delta) => delta.text).join("")).toContain("[10, 20]");
    expect(seen).toHaveLength(1);
    expect(seen[0]).not.toContain("[10, 20]");
    expect(committed[0]?.text).toContain("[37.8, -122.4]");
    expect(committed[0]?.text).not.toContain("[10, 20]");
  });

  test("a hook that fails stores the message without pins, and a message with no map is asked too: the hook decides what a turn's held search adds", async () => {
    let asked = 0;
    const { writer, committed } = writerWith({
      placeBlock: async () => {
        asked += 1;
        throw new Error("down");
      },
    });
    await writer.append(WRITTEN);
    await writer.end(WRITTEN, true);
    await writer.settled();
    expect(asked).toBe(1);
    expect(committed[0]?.text).toContain('Spot("Waystone"');
    const plain = writerWith({
      placeBlock: async () => {
        asked += 1;
        return "x";
      },
    });
    await plain.writer.append("Hello there");
    await plain.writer.end("Hello there", true);
    await plain.writer.settled();
    expect(asked).toBe(2);
    expect(plain.committed[0]?.text).toBe("x");
  });
});
