// UI blocks for connections that can't draw them (client protocol, rule 275), in workerd on a dev user's own Durable Object: a connection of
// minor 21 and one of 22 on the same reply, live, in the replay and in the delta a sync holds for a block still being written; and the
// pure reading of what an older connection is sent of a message as it streams.
// biome-ignore-all lint/security/noSecrets: blocks written out, which only look random.
import type { StreamFn } from "@sylo/loop/agent-run";
import { scriptedModel } from "@sylo/loop/testing";
import { CAPS_MINOR, type Cap, type Speech } from "@sylo/protocol/client/caps";
import {
  CONNECT_ANY_MINOR,
  type DeltaFrame,
  FARES_MINOR,
  MAX_TEXT,
  type MessageFrame,
  ONBOARDING_MINOR,
  QUOTE_MINOR,
  type ServerFrame,
  UI_BLOCKS_MINOR,
} from "@sylo/protocol/client/frames";
import { readsEveryBlock, UI_BLOCK_CAPS, uiComponents, uiTextFor } from "@sylo/protocol/client/ui";
import { describe, expect, it, vi } from "vitest";
import { SERVER_MINOR } from "./sylo.ts";
import { connect, type Device } from "./test-device.ts";
import { PAST_HOLD } from "./test-replied.ts";
import { UiStreams, UNSHOWN_MESSAGE, uiDeltaText, uiFrameFor, uiShownSoFar, uiSyncFor, unshownFor } from "./ui-text.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined }));
/** How many times a message's text was read for blocks, by the whole of it. */
const reads = vi.hoisted(() => ({ count: 0 }));
vi.mock("@sylo/protocol/client/ui", async (importOriginal) => {
  const real = await importOriginal<typeof import("@sylo/protocol/client/ui")>();
  return {
    ...real,
    findUiBlocks: (...args: Parameters<typeof real.findUiBlocks>) => {
      reads.count += 1;
      return real.findUiBlocks(...args);
    },
  };
});
// Your Sylo's turns call a scripted model instead of the network.
vi.mock("./turn-host.ts", () => ({ turnModel: () => model.streamFn, labelModel: () => undefined }));

const WAIT_MS = 20_000;
const TEST_MS = 40_000;
const OLDER = UI_BLOCKS_MINOR - 1;
/** A connection of `minor` that speaks every capability a block component needs, as a current app does. */
const sp = (minor: number): Speech => ({ minor, caps: new Set<string>(UI_BLOCK_CAPS) });

const BLOCK = [
  "```sylo-ui",
  "root = Stack([t, b])",
  't = Table([["", "Ryanair", "easyJet"], ["Departs", "06:40", "09:15"], ["Price", "£48", "£61"]])',
  'b = Buttons([Button("Hold easyJet"), Button("Other days")])',
  "```",
].join("\n");
const PLAIN = "Ryanair · easyJet\nDeparts: 06:40 · 09:15\nPrice: £48 · £61\n\nYou can say: Hold easyJet, Other days";

/** The reply of a turn that writes words and then a block: one message. */
const WRITTEN = `Two flights:\n\n${BLOCK}`;
/** What a connection of 21 is sent of it. */
const WORDS = `Two flights:\n\n${PLAIN}`;

/** `text` in pieces of `size` code units, as a model streams it. */
const pieces = (text: string, size: number): string[] => text.match(new RegExp(`[\\s\\S]{1,${size}}`, "g")) ?? [];

/** What a connection of `minor` is sent of a message streamed in `parts`: the deltas' texts, one by one. */
function streamed(parts: readonly string[], minor: number | Speech): string[] {
  const sent: string[] = [];
  let before = "";
  for (const part of parts) {
    const after = before + part;
    const text = uiDeltaText(before, after, typeof minor === "number" ? sp(minor) : minor);
    if (text !== undefined) {
      sent.push(text);
    }
    before = after;
  }
  return sent;
}

describe("what an older connection is sent of a message as it streams", () => {
  const messages = [
    BLOCK,
    `Two flights:\n${BLOCK}`,
    `Two flights:\n\n\n${BLOCK}\n\nWant me to hold it?`,
    `${BLOCK}\nThen:\n${BLOCK}`,
    "Run this:\n```bash\nls\n```\nand `this` too",
    'Here:\n````sylo-ui\nroot = Stack([c])\nc = Checklist("Packing", ["Passport", "Charger"])\n````',
    "No block at all, only words\nover two lines",
  ];

  it("adds up, piece by piece and however it's cut, to the message's plain text, and never shows a fence of a block", () => {
    for (const written of messages) {
      // A last line waits for its line break, so words after the last block let all of it show.
      const message = `${written}\nThat's all.`;
      const plain = uiTextFor(message, sp(OLDER));
      for (const size of [1, 2, 3, 7, 13, message.length]) {
        const sent = streamed(pieces(message, size), OLDER);
        expect(sent.join(""), `${size}: ${message}`).toBe(plain);
        let shown = "";
        for (const text of sent) {
          shown += text;
          expect(shown, message).not.toContain("sylo-ui");
          expect(shown.startsWith(plain.slice(0, shown.length)), message).toBe(true);
        }
      }
    }
  });

  it("is sent the deltas as they are from minor 22", () => {
    for (const message of messages) {
      const parts = pieces(message, 5);
      expect(streamed(parts, UI_BLOCKS_MINOR)).toEqual(parts);
    }
  });

  it("holds a block back until it closes, and a last line that may open one until its line ends", () => {
    expect(uiShownSoFar("Two flights:\n```sylo-ui\nroot = Stack([t])", sp(OLDER))).toBe("Two flights:");
    expect(uiShownSoFar("Two flights:\n``", sp(OLDER))).toBe("Two flights:");
    expect(uiShownSoFar("Two flights:\n  `", sp(OLDER))).toBe("Two flights:");
    // a block written between tags: the opening tag and the open block are held back like a fence, and a closed one is its plain text
    expect(uiShownSoFar("Two flights:\n<sylo ui sh", sp(OLDER))).toBe("Two flights:");
    expect(uiShownSoFar("Two flights:\n<sylo ui show>\n", sp(OLDER))).toBe("Two flights:");
    expect(uiShownSoFar("Two flights:\n<sylo ui show>\nroot = St", sp(OLDER))).toBe("Two flights:");
    expect(uiShownSoFar('Two flights:\n<sylo ui show>\nroot = Stack([c])\nc = Checklist("To do", ["a"', sp(OLDER))).toBe("Two flights:");
    expect(uiShownSoFar('Two flights:\n<sylo ui show>\nroot = Stack([c])\nc = Checklist("To do", ["a"])\n</sylo>\n', sp(OLDER))).not.toContain("<sylo");
    expect(uiShownSoFar("Two flights:\n`code` here", sp(OLDER))).toBe("Two flights:");
    expect(uiShownSoFar("Two flights:\n`code` here\n", sp(OLDER))).toBe("Two flights:\n`code` here");
    // a closing fence that ends the text so far waits too: until its line ends, or the committed message brings the block's plain text
    expect(uiShownSoFar(`Two flights:\n${BLOCK}`, sp(OLDER))).toBe("Two flights:");
    expect(uiShownSoFar(`Two flights:\n${BLOCK}\n`, sp(OLDER))).toBe(`Two flights:\n\n${PLAIN}`);
    expect(uiDeltaText("Two flights:", "Two flights:\n```sylo-", sp(OLDER))).toBeUndefined();
  });

  it("writes your Sylo's messages for the minor, and leaves the person's and every other frame alone", () => {
    const reply: MessageFrame = { type: "message", seq: 4, at: 1, from: "sylo", text: `Two flights:\n\n${BLOCK}`, messageId: "m1" };
    expect(uiFrameFor(reply, sp(OLDER))).toEqual({ ...reply, text: `Two flights:\n\n${PLAIN}` });
    expect(uiFrameFor(reply, sp(UI_BLOCKS_MINOR))).toBe(reply);
    const said: MessageFrame = { type: "message", seq: 5, at: 1, from: "person", text: BLOCK, clientMessageId: "c1" };
    expect(uiFrameFor(said, sp(OLDER))).toBe(said);
    const words: MessageFrame = { ...reply, text: "Just words." };
    expect(uiFrameFor(words, sp(OLDER))).toBe(words);
  });

  it("writes a sync for the minor: its replay as plain text, and the delta of a block still open left out", () => {
    const reply: ServerFrame = { type: "message", seq: 4, at: 1, from: "sylo", text: BLOCK, messageId: "m1" };
    const unfinished: ServerFrame = { type: "delta", messageId: "m2", text: "```sylo-ui\nroot = Stack([t])" };
    const begun: ServerFrame = { type: "delta", messageId: "m2", text: "Two flights:\n```sylo-ui\nroot = Stack([t])" };
    const presence: ServerFrame = { type: "presence", state: "thinking" } as ServerFrame;
    expect(uiSyncFor([reply, presence, unfinished], sp(OLDER))).toEqual([{ ...reply, text: PLAIN }, presence]);
    expect(uiSyncFor([begun], sp(OLDER))).toEqual([{ ...begun, text: "Two flights:" }]);
    expect(uiSyncFor([reply, presence, unfinished], sp(UI_BLOCKS_MINOR))).toEqual([reply, presence, unfinished]);
  });

  it("cuts a message past what a frame carries, at every minor, and says so; a block read as plain text is shown within it", () => {
    const long: MessageFrame = { type: "message", seq: 4, at: 1, from: "sylo", text: `${"y".repeat(MAX_TEXT)}😀 and more`, messageId: "m1" };
    const heard = vi.fn();
    for (const minor of [0, OLDER, UI_BLOCKS_MINOR, ONBOARDING_MINOR, SERVER_MINOR]) {
      const cut = uiFrameFor(long, sp(minor), heard);
      expect(cut.type === "message" ? cut.text : "").toBe(`${"y".repeat(MAX_TEXT - 1)}…`);
      expect(uiSyncFor([long], sp(minor), heard)).toEqual([cut]);
    }
    expect(heard).toHaveBeenCalledTimes(10);
    const exact: MessageFrame = { ...long, text: "z".repeat(MAX_TEXT) };
    expect(uiFrameFor(exact, sp(OLDER), heard)).toBe(exact);
    expect(heard).toHaveBeenCalledTimes(10);
    // never half of a pair of code units
    const pair: MessageFrame = { ...long, text: `${"y".repeat(MAX_TEXT - 2)}😀😀` };
    expect((uiFrameFor(pair, sp(SERVER_MINOR)) as MessageFrame).text.isWellFormed()).toBe(true);
    // a block whose plain text runs past a frame is shown to a connection that reads it as plain text cut to the room, and the committed message replaces it
    const big = `\`\`\`sylo-ui\nroot = Stack([i])\ni = Checklist("t", [${Array(25)
      .fill(`"${"w".repeat(200)}"`)
      .join(", ")}])\n\`\`\`\n`;
    expect(uiDeltaText("", big, sp(OLDER))).toBeDefined();
    const flood = `\`\`\`sylo-ui\nroot = Stack([${Array(600).fill("i").join(", ")}])\ni = Import()\n\`\`\`\n`;
    expect((uiDeltaText("", flood, sp(OLDER)) ?? "").length).toBeLessThanOrEqual(MAX_TEXT);
    expect(uiDeltaText("", flood, sp(OLDER))).toBeDefined();
    expect(uiDeltaText("", flood, sp(UI_BLOCKS_MINOR))).toBe(flood);
  });

  it("cuts at the frame's edge to exactly what it carries, and never halves a pair of code units", () => {
    const at = (text: string): MessageFrame => ({ type: "message", seq: 4, at: 1, from: "sylo", text, messageId: "m1" });
    const textOf = (frame: ServerFrame): string => (frame.type === "message" ? frame.text : "");
    const heard = vi.fn();
    for (const minor of [0, OLDER, SERVER_MINOR]) {
      // At the limit it is the frame itself, and one past it is cut to the limit with its last unit the mark.
      const exact = at("y".repeat(MAX_TEXT));
      expect(uiFrameFor(exact, sp(minor), heard)).toBe(exact);
      expect(heard).not.toHaveBeenCalled();
      const past = textOf(uiFrameFor(at("y".repeat(MAX_TEXT + 1)), sp(minor), heard));
      expect(past).toHaveLength(MAX_TEXT);
      expect(past).toBe(`${"y".repeat(MAX_TEXT - 1)}…`);
      heard.mockClear();
      // A pair that starts at the last unit but one is left out whole, and the text is one short of the limit.
      const pair = textOf(uiFrameFor(at(`${"y".repeat(MAX_TEXT - 2)}😀😀`), sp(minor)));
      expect(pair).toBe(`${"y".repeat(MAX_TEXT - 2)}…`);
      expect(pair).toHaveLength(MAX_TEXT - 1);
      // One that ends at the last unit but one is kept, and the mark is the last unit.
      const fits = textOf(uiFrameFor(at(`${"y".repeat(MAX_TEXT - 3)}😀😀`), sp(minor)));
      expect(fits).toBe(`${"y".repeat(MAX_TEXT - 3)}😀…`);
      expect(fits).toHaveLength(MAX_TEXT);
      expect(fits.isWellFormed()).toBe(true);
    }
    // A frame of another type is the frame itself, whatever its text.
    const delta: DeltaFrame = { type: "delta", messageId: "m1", text: "y".repeat(MAX_TEXT + 5) };
    expect(uiFrameFor(delta, sp(SERVER_MINOR), heard)).toBe(delta);
    expect(heard).not.toHaveBeenCalled();
  });

  it("sends an older connection no more of a streamed message once it is past what a frame carries, and the whole up to it", () => {
    const words = (units: number): string => "w".repeat(units);
    expect(uiDeltaText(words(15_000), words(MAX_TEXT), sp(OLDER))).toBe(words(MAX_TEXT - 15_000));
    expect(uiDeltaText(words(15_000), words(MAX_TEXT + 1), sp(OLDER))).toBeUndefined();
    expect(uiDeltaText(words(MAX_TEXT), words(MAX_TEXT + 500), sp(OLDER))).toBeUndefined();
    // A connection that reads blocks is sent the growth as it is.
    expect(uiDeltaText(words(15_000), words(MAX_TEXT + 1), sp(UI_BLOCKS_MINOR))).toBe(words(MAX_TEXT + 1 - 15_000));
  });

  it("stands a line in a message of Sylo's place where the codec refuses it, with none of its words, and for no other frame, the person's own included", () => {
    const sylo: MessageFrame = { type: "message", seq: 9, at: 5, from: "sylo", text: "secret words", messageId: "m9", thread: "t1", runId: "r1", turn: "turn" };
    const person: MessageFrame = { type: "message", seq: 10, at: 6, from: "person", text: "mine", clientMessageId: "c1", thread: "t1" };
    expect(unshownFor(sylo)).toEqual({ type: "message", seq: 9, at: 5, from: "sylo", text: UNSHOWN_MESSAGE, messageId: "m9", thread: "t1", runId: "r1" });
    expect(unshownFor(person)).toBeUndefined();
    expect(unshownFor({ type: "delta", messageId: "m9", text: "x" })).toBeUndefined();
    expect(JSON.stringify(unshownFor(sylo))).not.toContain("secret");
    // Plain words, in the voice of the product: no dash, and never the names the product doesn't call itself.
    expect(UNSHOWN_MESSAGE).not.toMatch(/[—–]|agent|assistant|bot/i);
  });

  it("holds its newest component's minor to the catalogue's, and to the newest argument a component takes", () => {
    expect(Math.max(...uiComponents.map((entry) => entry.minor))).toBe(QUOTE_MINOR);
    expect(CONNECT_ANY_MINOR).toBeGreaterThan(QUOTE_MINOR);
  });

  it("writes a card that connects an app other than email as a line of words for a connection before 1.191, and the email card from 1.24", () => {
    const card = '```sylo-ui\nroot = Stack([c])\nc = Connect("google-calendar")\n```';
    const reply: MessageFrame = { type: "message", seq: 7, at: 1, from: "sylo", text: `Calendar isn't connected.\n\n${card}`, messageId: "m5" };
    const older = uiFrameFor(reply, sp(CONNECT_ANY_MINOR - 1));
    expect(older.type === "message" ? older.text : "").toBe("Calendar isn't connected.\n\nConnect Google Calendar in Settings → Connectors.");
    expect(uiFrameFor(reply, sp(CONNECT_ANY_MINOR))).toBe(reply);
    const email: MessageFrame = { ...reply, text: card.replace("google-calendar", "email") };
    expect(uiFrameFor(email, sp(QUOTE_MINOR))).toBe(email);
  });

  it("writes a block of fares as its plain text for a connection before 1.109, and as written from it", () => {
    const fares =
      '```sylo-ui\nroot = Stack([f])\nf = Fares([Fare("JetBlue", "SFO", "JFK", "12:30pm", "9:06pm", "5h 36m", "Nonstop", "$313", "Bag extra", "Kayak")])\n```';
    const reply: MessageFrame = { type: "message", seq: 5, at: 1, from: "sylo", text: `I'd take the JetBlue.\n\n${fares}`, messageId: "m3" };
    const older = uiFrameFor(reply, sp(FARES_MINOR - 1));
    expect(older.type === "message" ? older.text : "").toBe(
      "I'd take the JetBlue.\n\n• JetBlue: SFO 12:30pm → JFK 9:06pm, 5h 36m, Nonstop, $313 (Bag extra, Kayak)",
    );
    expect(uiFrameFor(reply, sp(FARES_MINOR))).toBe(reply);
  });

  it("writes a quote as its plain text for a connection before 1.137, one message with its fields first, and as written from it", () => {
    const quote =
      '```sylo-ui\nroot = Stack([q])\nq = Quote("email", "Hi Ana,\\n\\nLunch at 1?\\n\\nThanks,\\nJack", [["To", "Ana Diaz"], ["Subject", "Friday"]])\n```';
    const reply: MessageFrame = { type: "message", seq: 6, at: 1, from: "sylo", text: `Here it is:\n\n${quote}`, messageId: "m4" };
    const older = uiFrameFor(reply, sp(QUOTE_MINOR - 1));
    expect(older.type === "message" ? older.text : "").toBe("Here it is:\n\nTo: Ana Diaz\nSubject: Friday\n\nHi Ana,\n\nLunch at 1?\n\nThanks,\nJack");
    expect(uiFrameFor(reply, sp(QUOTE_MINOR))).toBe(reply);
  });

  it("writes a block of a component newer than the connection as its plain text, from minor 22 up to the newest, and only that block", () => {
    const card = '```sylo-ui\nroot = Stack([c])\nc = Connect("email")\n```';
    const reply: MessageFrame = { type: "message", seq: 4, at: 1, from: "sylo", text: `First, your email.\n\n${card}`, messageId: "m1" };
    const plain = { ...reply, text: "First, your email.\n\nConnect your email in Settings → Connectors." };
    expect(uiFrameFor(reply, sp(ONBOARDING_MINOR - 1))).toEqual(plain);
    expect(uiFrameFor(reply, sp(UI_BLOCKS_MINOR))).toEqual(plain);
    expect(uiFrameFor(reply, sp(ONBOARDING_MINOR))).toBe(reply);
    expect(uiFrameFor(reply, sp(FARES_MINOR))).toBe(reply);
    // A block of the components every connection of 22 knows is written as committed, and so is a delta, which the committed message corrects.
    const old: MessageFrame = { ...reply, text: BLOCK };
    expect(uiFrameFor(old, sp(ONBOARDING_MINOR - 1))).toBe(old);
    const delta: ServerFrame = { type: "delta", messageId: "m2", text: "```sylo-ui\nroot = Stack([c])" };
    expect(uiSyncFor([reply, delta], sp(ONBOARDING_MINOR - 1))).toEqual([plain, delta]);
    expect(uiSyncFor([reply, delta], sp(ONBOARDING_MINOR))).toEqual([reply, delta]);
    expect(uiSyncFor([reply, delta], sp(FARES_MINOR))).toEqual([reply, delta]);
  });

  it("follows each message being streamed as its frames fan out, and forgets one once it's committed", () => {
    const streams = new UiStreams();
    const parts = pieces(`Two flights:\n${BLOCK}\nThat's all.`, 6);
    const older: string[] = [];
    const newer: string[] = [];
    for (const part of parts) {
      const read = streams.fanOut({ type: "delta", messageId: "m1", text: part });
      // another message streamed at the same time keeps its own text
      streams.fanOut({ type: "delta", messageId: "m9", text: "x" });
      const old = read(sp(OLDER)) as DeltaFrame | undefined;
      // a second connection of the same minor is sent the same delta, not the growth after it
      expect(read(sp(OLDER))).toEqual(old);
      if (old !== undefined) {
        older.push(old.text);
      }
      newer.push((read(sp(UI_BLOCKS_MINOR)) as DeltaFrame).text);
    }
    expect(older.join("")).toBe(`Two flights:\n\n${PLAIN}\n\nThat's all.`);
    expect(newer).toEqual(parts);
    const committed: ServerFrame = { type: "message", seq: 2, at: 1, from: "sylo", text: `Two flights:\n${BLOCK}`, messageId: "m1" };
    expect(streams.fanOut(committed)(sp(OLDER))).toEqual({ ...committed, text: `Two flights:\n\n${PLAIN}` });
    // a message of the same id streamed again starts from nothing
    expect((streams.fanOut({ type: "delta", messageId: "m1", text: "Hi" })(sp(OLDER)) as DeltaFrame).text).toBe("Hi");
  });
});

describe("a message streamed through UiStreams to a connection of 21", () => {
  const texts = [
    "Just words\nover a few\n\n\nlines, with the breaks coming in all sorts of places.\n\n",
    `Words first.\n\n${BLOCK}\n\nAnd words after, \`inline\` too.\n`,
    `\n\nA start with breaks\n${BLOCK}`,
    "a < b and c > d\nmore words\n\nthen done",
  ];

  it("is sent what uiDeltaText says it is, at every size of delta, to one connection or two", () => {
    for (const text of texts) {
      for (const size of [1, 2, 3, 5, 8, 40, text.length]) {
        const parts = pieces(text, size);
        const streams = new UiStreams();
        let before = "";
        parts.forEach((part, index) => {
          const read = streams.fanOut({ type: "delta", messageId: "m1", text: part });
          const expected = uiDeltaText(before, before + part, sp(OLDER));
          for (const connection of [1, 2]) {
            const frame = read(sp(OLDER)) as DeltaFrame | undefined;
            expect(frame?.text, `${JSON.stringify(text)} in ${size}s, delta ${index}, connection ${connection}`).toBe(expected);
          }
          expect((read(sp(UI_BLOCKS_MINOR)) as DeltaFrame | undefined)?.text).toBe(part === "" ? undefined : part);
          before += part;
        });
      }
    }
  });
});

describe("a long reply streamed to a connection of 21", () => {
  it("is never read over again for each delta where it holds no fence: a delta costs what it adds, not the length of the message", () => {
    const line = "The fares are listed one after another, a line each, as the person asked.\n";
    const streams = new UiStreams();
    const parts = pieces(line.repeat(200), 3);
    reads.count = 0;
    let sent = "";
    for (const part of parts) {
      sent += (streams.fanOut({ type: "delta", messageId: "m1", text: part })(sp(OLDER)) as DeltaFrame | undefined)?.text ?? "";
    }
    expect(sent).toBe(line.repeat(200).trimEnd());
    expect(reads.count).toBe(0);
    // and a message with a fence in it is read, so the count above says something
    for (const part of pieces(`\`\`\`text\n${line}\`\`\`\n`, 3)) {
      streams.fanOut({ type: "delta", messageId: "m2", text: part })(sp(OLDER));
    }
    expect(reads.count).toBeGreaterThan(0);
  });
});

const isReply = (text: string) => (frame: ServerFrame) => frame.type === "message" && frame.from === "sylo" && frame.text === text;
const framesOf = (device: Device): ServerFrame[] => device.arrivals.map(({ frame }) => frame);
const repliesOf = (frames: readonly ServerFrame[]): Extract<MessageFrame, { from: "sylo" }>[] =>
  frames.flatMap((frame) => (frame.type === "message" && frame.from === "sylo" ? [frame] : []));
const deltasFor = (frames: readonly ServerFrame[], messageId: string | undefined): string[] =>
  frames.flatMap((frame) => (frame.type === "delta" && frame.messageId === messageId ? [frame.text] : []));

async function open(name: string, minor: number, afterSeq = 0, caps?: readonly string[]): Promise<{ readonly device: Device; readonly sync: ServerFrame[] }> {
  const device = await connect(name);
  return { device, sync: await device.open(afterSeq, minor, undefined, caps) };
}

/** A current app: the newest minor, saying it draws a map. Its blocks stream as written. */
const current = (name: string, afterSeq = 0) => open(name, CAPS_MINOR, afterSeq, [...UI_BLOCK_CAPS, "delta_replace"]);

describe("a reply with a UI block, to connections of 21 and 22", () => {
  it("reaches 22 as written and 21 as plain text, live, deltas and message alike", { timeout: TEST_MS }, async () => {
    const { device: newer } = await current("ui-text-live");
    const { device: older } = await open("ui-text-live", OLDER);
    model.streamFn = scriptedModel([{ text: pieces(WRITTEN, 6) }]).streamFn;
    newer.send({ type: "send", clientMessageId: "one", text: "Compare the two flights" });
    await newer.until(isReply(WRITTEN), WAIT_MS);
    await older.until(isReply(WORDS), WAIT_MS);
    const seen = repliesOf(framesOf(newer));
    const read = repliesOf(framesOf(older));
    expect(seen.map((reply) => reply.text)).toEqual([WRITTEN]);
    expect(read.map((reply) => reply.text)).toEqual([WORDS]);
    // only the text differs: the same messages, seqs and turn
    expect(read.map(({ text: _, ...rest }) => rest)).toEqual(seen.map(({ text: _, ...rest }) => rest));
    expect(
      deltasFor(framesOf(newer), seen[0]?.messageId).join(""),
      `${framesOf(newer)
        .map((frame) => frame.type)
        .join()} ${JSON.stringify(seen[0])}`.slice(0, 450),
    ).toBe(WRITTEN);
    // the block ends the message with its closing fence, so 21 is sent none of the block before the message brings its plain text whole
    const olderDeltas = deltasFor(framesOf(older), seen[0]?.messageId);
    expect(WORDS.startsWith(olderDeltas.join(""))).toBe(true);
    expect(olderDeltas.some((text) => text.includes("`") || text.includes("root ="))).toBe(false);
  });

  it("reaches 21 with the words after a block, in the same message as the block and the words before it", { timeout: TEST_MS }, async () => {
    const written = `${WRITTEN}\n\nWant me to hold it?`;
    const words = `${WORDS}\n\nWant me to hold it?`;
    const { device: newer } = await current("ui-text-after");
    const { device: older } = await open("ui-text-after", OLDER);
    model.streamFn = scriptedModel([{ text: pieces(written, 6) }]).streamFn;
    newer.send({ type: "send", clientMessageId: "one", text: "Compare the two flights" });
    await newer.until(isReply(written), WAIT_MS);
    await older.until(isReply(words), WAIT_MS);
    const seen = repliesOf(framesOf(newer));
    expect(seen.map((reply) => reply.text)).toEqual([written]);
    expect(repliesOf(framesOf(older)).map((reply) => reply.text)).toEqual([words]);
    // 21 is sent the words before the block, then the block's plain text and the words after it, each only once and none of the block's source
    const olderDeltas = deltasFor(framesOf(older), seen[0]?.messageId);
    expect(words.startsWith(olderDeltas.join(""))).toBe(true);
    expect(olderDeltas.some((text) => text.includes("`") || text.includes("root ="))).toBe(false);
  });

  it("reaches 21 with a second block in the reply as a message of its own, as plain text", { timeout: TEST_MS }, async () => {
    const second = ["```sylo-ui", "root = Stack([b])", 'b = Buttons([Button("Hold it")])', "```"].join("\n");
    const written = `${WRITTEN}\n\nOr this:\n\n${second}\n\nWant me to hold it?`;
    const { device: newer } = await open("ui-text-second", UI_BLOCKS_MINOR);
    const { device: older } = await open("ui-text-second", OLDER);
    model.streamFn = scriptedModel([{ text: pieces(written, 6) }]).streamFn;
    newer.send({ type: "send", clientMessageId: "one", text: "Compare the two flights" });
    await newer.until(isReply(`${second}\n\nWant me to hold it?`), WAIT_MS);
    await older.until(isReply("You can say: Hold it\n\nWant me to hold it?"), WAIT_MS);
    expect(repliesOf(framesOf(newer)).map((reply) => reply.text)).toEqual([`${WRITTEN}\n\nOr this:`, `${second}\n\nWant me to hold it?`]);
    expect(repliesOf(framesOf(older)).map((reply) => reply.text)).toEqual([`${WORDS}\n\nOr this:`, "You can say: Hold it\n\nWant me to hold it?"]);
  });

  it("is replayed to 22 as written and to 21 as plain text", { timeout: TEST_MS }, async () => {
    const { device } = await open("ui-text-replay", UI_BLOCKS_MINOR);
    model.streamFn = scriptedModel([{ text: [WRITTEN] }]).streamFn;
    device.send({ type: "send", clientMessageId: "one", text: "Compare the two flights" });
    await device.until(isReply(WRITTEN), WAIT_MS);
    const newer = await open("ui-text-replay", UI_BLOCKS_MINOR);
    const older = await open("ui-text-replay", OLDER);
    expect(repliesOf(newer.sync).map((reply) => reply.text)).toEqual([WRITTEN]);
    expect(repliesOf(older.sync).map((reply) => reply.text)).toEqual([WORDS]);
  });

  it("holds a block still being written out of 21's sync, and sends it as plain text once it's committed", { timeout: TEST_MS }, async () => {
    const holding = Promise.withResolvers<void>();
    const lines = [`${PAST_HOLD.trimEnd()}\n\n\`\`\`sylo-ui\n`, "root = Stack([c])\n", 'c = Checklist("Packing", ["Passport", "Charger"])\n'];
    model.streamFn = scriptedModel([{ text: lines, hold: holding.promise }]).streamFn;
    const { device } = await current("ui-text-streaming");
    device.send({ type: "send", clientMessageId: "one", text: "What do I pack?" });
    const written = lines.join("").trimEnd();
    await vi.waitFor(
      () =>
        expect(
          framesOf(device)
            .filter((frame) => frame.type === "delta")
            .map((frame) => (frame as DeltaFrame).text)
            .join(""),
        ).toBe(written),
      {
        timeout: WAIT_MS,
      },
    );
    const newer = await current("ui-text-streaming");
    const older = await open("ui-text-streaming", OLDER);
    expect(newer.sync.at(-1)).toMatchObject({ type: "delta", text: written });
    // (the words before the block are a delta; the block still being written is not)
    expect(older.sync.some((frame) => frame.type === "delta" && frame.text.includes("```"))).toBe(false);
    holding.resolve();
    // the loop closes the block the model left open, and 21 reads it as its plain text
    await newer.device.until(isReply(`${written}\n\`\`\``), WAIT_MS);
    await older.device.until(isReply(`${PAST_HOLD.trimEnd()}\n\nPacking\n☐ Passport\n☐ Charger`), WAIT_MS);
    expect(framesOf(older.device).some((frame) => frame.type === "delta" && frame.text.includes("```"))).toBe(false);
  });
});

describe("a reply taken back through UiStreams (capability delta_replace)", () => {
  const frame = (text: string, replace?: true): ServerFrame =>
    ({ type: "delta", messageId: "m1", text, ...(replace === undefined ? {} : { replace }) }) as ServerFrame;

  it("sends an empty replace as it is, which no append is, and forgets what the message had built", () => {
    const streams = new UiStreams();
    expect(streams.fanOut(frame("Done, I booked it"))(sp(UI_BLOCKS_MINOR))).toEqual(frame("Done, I booked it"));
    const taken = frame("", true);
    expect(streams.fanOut(taken)(sp(CAPS_MINOR))).toEqual(taken);
    // the words that follow start the message again: a delta reads the text before it as none
    expect(streams.fanOut(frame("Not yet"))(sp(UI_BLOCKS_MINOR))).toEqual(frame("Not yet"));
    expect(streams.fanOut(frame(" done"))(sp(UI_BLOCKS_MINOR))).toEqual(frame(" done"));
  });
});

describe("a connection that did not say ui_map (rule 275)", () => {
  const MapBlock = [
    "```sylo-ui",
    "root = Stack([m])",
    'm = Map([Spot("Waystone", "1609 Powell St, San Francisco", "Live jazz"), Spot("Bar Agricole", "355 11th St, San Francisco")], "Wine bars", Anchor("Chez Brando", "775 Filbert St, San Francisco"))',
    "```",
  ].join("\n");
  const MapPlain = [
    "Wine bars",
    "Near Chez Brando, 775 Filbert St, San Francisco",
    "A. Waystone, 1609 Powell St, San Francisco · Live jazz",
    "B. Bar Agricole, 355 11th St, San Francisco",
  ].join("\n");
  const bare = (minor: number): Speech => ({ minor, caps: new Set() });
  const message = (text: string, id = "m1"): MessageFrame => ({ type: "message", seq: 3, at: 1, text, from: "sylo", messageId: id });

  it("is sent the plain text in the message, in the sync and in the deltas, at the newest minor", () => {
    const reply = message(`Two bars:\n\n${MapBlock}`);
    const lowered = { ...reply, text: `Two bars:\n\n${MapPlain}` };
    expect(uiFrameFor(reply, bare(CAPS_MINOR))).toEqual(lowered);
    expect(uiFrameFor(reply, sp(CAPS_MINOR))).toBe(reply);
    expect(uiSyncFor([reply], bare(CAPS_MINOR))).toEqual([lowered]);
    expect(uiSyncFor([reply], sp(CAPS_MINOR))).toEqual([reply]);
    // a sync replays the delta of a message still being written as what can be shown of it: the open block is held back
    const begun: DeltaFrame = { type: "delta", messageId: "m2", text: `Two bars:\n\n${MapBlock.split("\n").slice(0, 3).join("\n")}` };
    expect(uiSyncFor([begun], bare(CAPS_MINOR))).toEqual([{ ...begun, text: "Two bars:" }]);
    expect(uiSyncFor([begun], sp(CAPS_MINOR))).toEqual([begun]);
    const sent = streamed(pieces(`Two bars:\n\n${MapBlock}\n`, 7), bare(CAPS_MINOR));
    // the closing fence is whole once its line ends
    expect(sent.join("")).toBe(`Two bars:\n\n${MapPlain}`);
    expect(sent.join("")).not.toContain("sylo-ui");
    expect(sent.join("")).not.toContain("Map(");
  });

  it("is sent every other block as written, streamed as it was, and held back only while a block is open", () => {
    const table = `Words\n\n${BLOCK}`;
    const sent = streamed(pieces(`${table}\n`, 5), bare(CAPS_MINOR));
    expect(sent.join("")).toBe(table);
    const fanned = new UiStreams();
    const read = fanned.fanOut({ type: "delta", messageId: "m1", text: "Words\n\n```sylo-ui\nroot = Stack([m])\nm = Map([" });
    expect(read(bare(CAPS_MINOR))).toEqual({ type: "delta", messageId: "m1", text: "Words" });
    expect((read(sp(CAPS_MINOR)) as DeltaFrame).text).toContain("Map([");
  });

  it("is sent a committed message the same way by the stream's fan-out", () => {
    const fanned = new UiStreams();
    const committed = message(`Two bars:\n\n${MapBlock}`);
    expect(fanned.fanOut(committed)(bare(CAPS_MINOR))).toEqual({ ...committed, text: `Two bars:\n\n${MapPlain}` });
    expect(fanned.fanOut(committed)(sp(CAPS_MINOR))).toBe(committed);
  });
});

describe("a Brief block beside a Map block (capabilities ui_brief and ui_map)", () => {
  const brief = '```sylo-ui\nroot = Stack([c1])\nc1 = Brief("month", "2026-11-14", "Oakland", null, ["rain", "Wetter than usual"], [])\n```';
  const map =
    '```sylo-ui\nroot = Stack([m])\nm = Map([Spot("Waystone", "1609 Powell St, San Francisco"), Spot("Bar Agricole", "355 11th St, San Francisco")], "Wine bars")\n```';
  const frame: MessageFrame = { type: "message", seq: 3, at: 1, from: "sylo", text: `Your month.\n${brief}\n\nAnd wine.\n${map}`, messageId: "b1" };
  const speaking = (...caps: Cap[]): Speech => ({ minor: CAPS_MINOR, caps: new Set(caps) });
  const read = (speech: Speech): string => (uiFrameFor(frame, speech) as MessageFrame).text;

  it("sends each block as written to a connection that speaks its capability, and the other as plain text", () => {
    expect(uiFrameFor(frame, speaking("ui_brief", "ui_map"))).toBe(frame);

    const briefOnly = read(speaking("ui_brief"));
    expect(briefOnly).toContain("Brief(");
    expect(briefOnly).not.toContain("Map(");
    expect(briefOnly).toContain("Waystone, 1609 Powell St, San Francisco");

    const mapOnly = read(speaking("ui_map"));
    expect(mapOnly).toContain("Map(");
    expect(mapOnly).not.toContain("Brief(");
    expect(mapOnly).toContain("November 2026 in Oakland");

    const neither = read(speaking());
    expect(neither).not.toContain("sylo-ui");
    expect(neither).toContain("November 2026 in Oakland");
    expect(neither).toContain("Waystone, 1609 Powell St, San Francisco");
  });

  it("is read as written only by a connection that speaks every block capability", () => {
    expect(readsEveryBlock(speaking("ui_map"))).toBe(false);
    expect(readsEveryBlock(speaking("ui_brief"))).toBe(false);
    expect(readsEveryBlock(speaking(...UI_BLOCK_CAPS))).toBe(true);
    expect(UI_BLOCK_CAPS).toEqual(expect.arrayContaining(["ui_brief", "ui_map", "ui_heads_up"]));
  });

  it("gives a connection below the block minor no block, whatever its caps say", () => {
    expect(uiTextFor(brief, { minor: UI_BLOCKS_MINOR - 1, caps: new Set<Cap>(["ui_brief", "ui_map"]) })).not.toContain("sylo-ui");
  });
});

describe("a HeadsUp block (capability ui_heads_up)", () => {
  const card =
    '```sylo-ui\nroot = Stack([c1])\nc1 = HeadsUp([["waiting", "Maya needs a yes for Saturday", null, "email", "by 6:00 PM", ["Draft a reply to Maya", "Draft a reply to Maya"], ["Not now", "Not now: Maya needs a yes for Saturday"]]])\n```';
  const frame: MessageFrame = { type: "message", seq: 3, at: 1, from: "sylo", text: card, messageId: "h1" };
  const speaking = (...caps: Cap[]): Speech => ({ minor: CAPS_MINOR, caps: new Set(caps) });

  it("is sent as written to a connection that speaks it, and as one plain line a thing to the rest", () => {
    expect(uiFrameFor(frame, speaking("ui_heads_up"))).toBe(frame);
    const plain = (uiFrameFor(frame, speaking()) as MessageFrame).text;
    expect(plain).not.toContain("sylo-ui");
    expect(plain).toContain("Maya needs a yes for Saturday");
  });
});
