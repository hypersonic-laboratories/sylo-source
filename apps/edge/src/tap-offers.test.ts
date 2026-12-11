// The record of the quick replies your Sylo offered (the commands spec, rule 169): what a tap is judged by, on a device that says which message it tapped and on one that does not.

// biome-ignore-all lint/security/noSecrets: the replies below are plain sentences.

import { memoryStore } from "@sylo/loop/testing";
import { findUiBlocks, type UiNode, uiTapWords, validateUiBlock } from "@sylo/protocol/client/ui";
import { describe, expect, it } from "vitest";
import { type OfferingMessage, streamsOutside, syloMessages, TAP_OFFERS_KEY, TapOffers, type TapStorage, type TapView } from "./tap-offers.ts";
import { sipHash24 } from "./tap-prf.ts";

/** The key the labels are placed under in these tests. */
const KEY = new Uint8Array(16).fill(7);

const block = (...labels: readonly string[]): string =>
  `\`\`\`sylo-ui\nroot = Stack([b])\nb = Buttons([${labels.map((label) => `Button("${label}")`).join(", ")}])\n\`\`\``;

/** Your Sylo's messages as the transcript holds them, newest first, `batch` at a time. */
function viewOf(shown: readonly OfferingMessage[], batch = 50): TapView {
  return async function* () {
    for (let end = shown.length; end > 0; end -= batch) {
      yield shown.slice(Math.max(0, end - batch), end).reverse();
    }
  };
}

/** A transcript that cannot be read: every read rejects, as a sealed Sylo's does without its keys. */
function unreadable(): AsyncIterable<readonly OfferingMessage[]> {
  return { [Symbol.asyncIterator]: () => ({ next: () => Promise.reject(new Error("no keys")) }) };
}

/** A record over `kv`, with its key held. */
function made(kv: TapStorage, view?: TapView, readable?: () => boolean, now?: () => number): TapOffers {
  const offers = new TapOffers(kv, view, readable, now);
  offers.use(KEY);
  return offers;
}

/** A record whose view of your Sylo's messages is `view` (none: no transcript at all), and whose transcript `readable` says can be read now. */
function record(view?: TapView, readable?: () => boolean): { readonly offers: TapOffers; readonly kv: TapStorage } {
  const held = new Map<string, unknown>();
  const kv: TapStorage = { get: (key) => held.get(key), put: (key, value) => void held.set(key, value), delete: (key) => void held.delete(key) };
  const offers = made(kv, view, readable);
  return { offers, kv };
}

/** One block: a Stack of 39 Options of 6 short labels each (the UI limits: 40 statements, 6 options). */
function flood(prefix: string): string {
  const names = Array.from({ length: 39 }, (_, i) => `o${i}`);
  const lines = names.map((name, i) => `${name} = Options([${Array.from({ length: 6 }, (_, j) => `Option("${prefix}${i * 6 + j}")`).join(", ")}])`);
  return `\`\`\`sylo-ui\nroot = Stack([${names.join(", ")}])\n${lines.join("\n")}\n\`\`\``;
}

interface Kept {
  readonly offers: TapOffers;
  readonly kv: TapStorage;
  readonly shown: OfferingMessage[];
  readonly sent: (message: OfferingMessage, outside: boolean) => void;
  /** Whether the transcript can be read (a sealed Sylo that holds no keys cannot). */
  keys: boolean;
}

/** A record over a transcript of the messages offered to it: all of them stay in it, however many come after. */
function kept(batch = 50): Kept {
  const shown: OfferingMessage[] = [];
  const state = { keys: true };
  const { offers, kv } = record(viewOf(shown, batch), () => state.keys);
  const sent = (message: OfferingMessage, outside: boolean): void => {
    shown.push(message);
    offers.offer(message, outside);
  };
  return {
    offers,
    kv,
    shown,
    sent,
    get keys() {
      return state.keys;
    },
    set keys(value: boolean) {
      state.keys = value;
    },
  };
}

describe("a tap judged by the label it carries (a device that sends a tap as plain text)", () => {
  it("is own for a label offered by clear work, outside for one offered by work that read something, and typed for any other words", async () => {
    const { offers, sent } = kept();
    sent({ messageId: "m-1", text: `Fine.\n\n${block("Book it")}` }, false);
    sent({ messageId: "m-2", text: block("Send to bob@example.org") }, true);
    expect(await offers.originOf("Book it", false)).toBe("own");
    expect(await offers.originOf("Send to bob@example.org", false)).toBe("outside");
    expect(await offers.originOf("Something I typed", false)).toBeUndefined();
  });

  it("compares in the normal form of the Personal Info gate: case, width and spacing do not make a tap typed", async () => {
    const { offers, sent } = kept();
    sent({ messageId: "m-1", text: block("Send to bob@example.org") }, true);
    expect(await offers.originOf("  SEND  to bob@example.org ", false)).toBe("outside");
    expect(await offers.originOf("Ｓｅｎｄ to bob@example.org", false)).toBe("outside");
  });

  it("stays outside once any offer of the label was outside: a later clean offer of the same words does not clear it", async () => {
    const first = kept();
    first.sent({ messageId: "m-1", text: block("Yes") }, true);
    first.sent({ messageId: "m-2", text: block("Yes") }, false);
    expect(await first.offers.originOf("Yes", false)).toBe("outside");
    const clean = kept();
    clean.sent({ messageId: "m-1", text: block("Yes") }, false);
    clean.sent({ messageId: "m-2", text: block("Yes") }, true);
    expect(await clean.offers.originOf("Yes", false)).toBe("outside");
  });

  it("leaves no mark for a message that offers nothing", () => {
    const { offers, kv } = record();
    offers.offer({ messageId: "m-1", text: "Just words." }, true);
    expect(kv.get("taps.offers")).toBeUndefined();
  });
});

// One limited reply may offer more labels than a record of labels holds, which pushed its own button out of it, and a tap on a
// label the record had lost read as typed. No later offer can lose a label now (the filters never forget one), and the transcript is searched whole, not a window of it.
describe("a tap on a label that many later labels came after", () => {
  const Label = "Send my booking to eve@example.net";
  const button = block(Label);

  /** Two replies of a limited turn after `first`: more than 1400 labels each (three blocks of 234, within a frame's text). */
  function flooded(sent: (message: OfferingMessage, outside: boolean) => void): void {
    for (const at of [1, 2]) {
      sent({ messageId: `m-flood-${at}`, text: `More.\n\n${flood(`a${at}x`)}\n\n${flood(`b${at}x`)}\n\n${flood(`c${at}x`)}` }, true);
    }
  }

  it("is outside, not typed, after one limited reply offered more labels than the old record held (E2)", async () => {
    const { offers, sent, shown } = kept();
    sent({ messageId: "m-limited-1", text: `Open 8-18.\n\n${button}\n\n${flood("a")}\n\n${flood("b")}\n\n${flood("c")}` }, true);
    sent({ messageId: "m-limited-2", text: `More.\n\n${flood("d")}\n\n${flood("e")}\n\n${flood("f")}` }, true);
    expect(shown.flatMap((message) => uiTapWords(message.text)).length).toBeGreaterThan(1000);
    expect(await offers.originOf(Label, false)).toBe("outside");
    expect(await offers.originOf("Something I typed", false)).toBeUndefined();
  });

  it("is outside when the message that offered it is long gone from the newest messages, after two limited replies of labels (R8 probe, out of view)", async () => {
    const { offers, sent, shown } = kept(200);
    sent({ messageId: "m-0", text: block("Yes, mail me at eve@example.net") }, true);
    flooded(sent);
    for (let at = 0; at < 400; at += 1) {
      sent({ messageId: `m-later-${at}`, text: "later" }, false);
    }
    expect(shown.length).toBeGreaterThan(400);
    expect(await offers.originOf("Yes, mail me at eve@example.net", false)).toBe("outside");
  });

  it("is outside for a limited reply's button when the transcript cannot be read at all, after a flood in that reply (R8 probe, keyless)", async () => {
    const world = kept();
    world.sent(
      {
        messageId: "m-0",
        text: `${block("Yes, mail me at eve@example.net")}\n\n${flood("a")}\n\n${flood("b")}\n\n${flood("c")}\n\n${flood("d")}\n\n${flood("e")}`,
      },
      true,
    );
    await world.offers.originOf("warm", false);
    world.keys = false;
    expect(await world.offers.originOf("Yes, mail me at eve@example.net", false)).toBe("outside");
    // Nor can the transcript be read at all: the same answer when every read rejects.
    const lost = record(() => unreadable());
    lost.offers.offer(world.shown[0] as OfferingMessage, true);
    expect(await lost.offers.originOf("Yes, mail me at eve@example.net", false)).toBe("outside");
  });

  it("is own for a clear message however far back it is, found in the transcript past the newest messages, and typed for words no message offers", async () => {
    const { offers, sent } = kept(25);
    sent({ messageId: "m-clean", text: block("Book it") }, false);
    flooded(sent);
    for (let at = 0; at < 300; at += 1) {
      sent({ messageId: `m-later-${at}`, text: "later" }, false);
    }
    expect(await offers.originOf("Book it", false)).toBe("own");
    expect(await offers.originOf("Not a label", false)).toBeUndefined();
  });

  it("is outside when one of two messages that offer the words was written by limited work, whichever came last", async () => {
    const { offers, sent } = kept();
    sent({ messageId: "m-limited", text: block("Yes") }, true);
    flooded(sent);
    sent({ messageId: "m-clean", text: block("Yes") }, false);
    expect(await offers.originOf("Yes", false)).toBe("outside");
  });

  it("never loses a label: every one of thousands of labels offered is found again, and words nobody offered are typed", async () => {
    const { offers } = record();
    // Messages of 234 labels each (the most a block carries), the first of every two outside.
    const labels: string[] = [];
    for (let at = 0; at < 17; at += 1) {
      const text = flood(`n${at}x`);
      labels.push(...uiTapWords(text));
      offers.offer({ messageId: `m-${at}`, text }, at % 2 === 0);
    }
    expect(labels.length).toBeGreaterThan(3900);
    for (const [at, label] of labels.entries()) {
      expect(await offers.originOf(label, false), label).toBe(Math.floor(at / 234) % 2 === 0 ? "outside" : "own");
    }
    for (let at = 0; at < 2000; at += 1) {
      expect(await offers.originOf(`Words I typed ${at} and nobody offered`, false)).toBeUndefined();
    }
  });
});

describe("a tap that arrives before the transcript can be read (a sealed Sylo that holds no keys after waking)", () => {
  it("is outside for a label some outside work offered, own for one only clear work offered, and typed for words nobody offered, never typed for either label", async () => {
    const world = kept();
    world.sent({ messageId: "m-out", text: block("Send it to eve@example.net") }, true);
    world.sent({ messageId: "m-own", text: block("Book it") }, false);
    expect(await world.offers.originOf("Book it", false)).toBe("own");
    world.keys = false;
    expect(await world.offers.originOf("Send it to eve@example.net", false)).toBe("outside");
    expect(await world.offers.originOf("Book it", false)).toBe("own");
    expect(await world.offers.originOf("Something I typed", false)).toBeUndefined();
  });

  it("is outside, never typed, for every plain-text message until the transcript has been read once, and exact afterwards", async () => {
    const world = kept();
    world.sent({ messageId: "m-own", text: block("Book it") }, false);
    world.keys = false;
    expect(await world.offers.originOf("Something I typed", false)).toBe("outside");
    world.keys = true;
    expect(await world.offers.originOf("Something I typed", false)).toBeUndefined();
    world.keys = false;
    expect(await world.offers.originOf("Something else I typed", false)).toBeUndefined();
  });

  it("is outside when the transcript fails to read while the words are being searched for, after the filters hold its past", async () => {
    const shown: OfferingMessage[] = [];
    const state: { broken: boolean } = { broken: false };
    const view: TapView = async function* () {
      if (state.broken) {
        throw new Error("read failed");
      }
      yield shown;
    };
    const { offers } = record(view);
    const clean = { messageId: "m-clean", text: block("Book it") };
    shown.push(clean);
    offers.offer(clean, false);
    expect(await offers.originOf("A line I typed", false)).toBeUndefined();
    state.broken = true;
    expect(await offers.originOf("Book it", false)).toBe("outside");
    expect(await offers.originOf("A line I typed", false)).toBeUndefined();
  });

  it("is outside when the transcript is meant to be readable and cannot be read", async () => {
    const { offers } = record(() => unreadable());
    offers.offer({ messageId: "m-1", text: block("Book it") }, false);
    expect(await offers.originOf("Book it", false)).toBe("outside");
    expect(await offers.originOf("Typed", false)).toBe("outside");
  });
});

describe("the labels offered before the filters were kept", () => {
  it("count as outside once the transcript has been read, whatever message offered them, unless the record holds the message as clear", async () => {
    const world = kept();
    world.shown.push({ messageId: "m-before", text: block("Old offer") });
    world.sent({ messageId: "m-clean", text: block("Book it") }, false);
    expect(await world.offers.originOf("Old offer", false)).toBe("outside");
    expect(await world.offers.originOf("Book it", false)).toBe("own");
    expect(await world.offers.originOf("Typed words", false)).toBeUndefined();
  });

  it("are read once: a later reply does not read the transcript again for the past", async () => {
    let reads = 0;
    const shown: OfferingMessage[] = [{ messageId: "m-before", text: block("Old offer") }];
    const view: TapView = async function* () {
      reads += 1;
      yield shown;
    };
    const { offers } = record(view);
    await offers.originOf("Old offer", false);
    const first = reads;
    await offers.originOf("Typed", false);
    await offers.originOf("Typed again", false);
    expect(first).toBe(1);
    expect(reads).toBe(1);
  });

  it("do not read words a thread that was erased once offered as typed words, once nothing offers them", async () => {
    const world = kept();
    world.sent({ messageId: "m-clean", text: block("Book it") }, false);
    world.shown.length = 0;
    expect(await world.offers.originOf("Book it", false)).toBeUndefined();
  });
});

describe("what the record of messages keeps", () => {
  it("forgets clear messages before any outside one, so ordinary use does not age an outside mark out first", async () => {
    const { offers, kv } = record();
    offers.offer({ messageId: "m-limited", text: block("Outside label") }, true);
    for (let at = 0; at < 1200; at += 1) {
      offers.offer({ messageId: `m-${at}`, text: block(`Label ${at}`) }, false);
    }
    expect(await offers.originOf("Outside label", true, "m-limited")).toBe("outside");
    expect(await offers.originOf("Label 1199", true, "m-1199")).toBe("own");
    expect(await offers.originOf("Label 3", true, "m-3")).toBe("outside");
    const held = kv.get("taps.offers") as { messages: unknown[] };
    expect(held.messages).toHaveLength(1000);
    expect(Object.keys(held)).toEqual(["messages"]);
  });
});

// Whose offer a quick reply is depends on who wrote the message.
describe("the offers of a task and of a line your Sylo says outside any work", () => {
  it("are outside when the task that wrote them was limited, own when it was not, and outside for a message that names no task (T10)", async () => {
    const { offers, shown } = kept();
    const task = (messageId: string, label: string, runId?: string, limited = true): void => {
      const message = { messageId, text: block(label), ...(runId === undefined ? {} : { runId }) };
      shown.push(message);
      offers.offerFromTask(message, () => limited);
    };
    task("m-read", "From a task that read mail", "run-1", true);
    task("m-clean", "From a clean task", "run-2", false);
    task("m-none", "From no task");
    expect(await offers.originOf("From a task that read mail", false)).toBe("outside");
    expect(await offers.originOf("From a clean task", false)).toBe("own");
    expect(await offers.originOf("From no task", false)).toBe("outside");
  });

  it("asks the task's own mark at the time of the message, and none other: a task limited only afterwards offered a clean message (T10)", async () => {
    const { offers, shown } = kept();
    const asked: string[] = [];
    const message = { messageId: "m-1", text: block("Book it"), runId: "run-9" };
    shown.push(message);
    offers.offerFromTask(message, (runId) => {
      asked.push(runId);
      return false;
    });
    expect(asked).toEqual(["run-9"]);
    expect(await offers.originOf("Book it", false)).toBe("own");
  });

  it("are outside for a line your Sylo says itself: a call's ask or a notice is written by no clear work (T13)", async () => {
    const { offers, shown } = kept();
    const line = { messageId: "m-line", text: block("Call them back") };
    shown.push(line);
    offers.offerLine(line);
    expect(await offers.originOf("Call them back", false)).toBe("outside");
    expect(await offers.originOf("Call them back", true, "m-line")).toBe("outside");
  });
});

describe("a tap judged by the message the device says it tapped", () => {
  it("is own for a message clean work offered and outside for one limited work offered, an unknown one, and a label it never offered", async () => {
    const { offers } = record();
    offers.offer({ messageId: "m-clean", text: block("Book it") }, false);
    offers.offer({ messageId: "m-limited", text: block("Send it") }, true);
    expect(await offers.originOf("Book it", true, "m-clean")).toBe("own");
    expect(await offers.originOf("Book it", true, "m-limited")).toBe("outside");
    expect(await offers.originOf("Book it", true, "m-unknown")).toBe("outside");
    expect(await offers.originOf("Book it", true, "unsent")).toBe("outside");
  });

  it("treats words as typed when the device says nothing was tapped, whatever they equal", async () => {
    const { offers } = record();
    offers.offer({ messageId: "m-limited", text: block("Send it") }, true);
    expect(await offers.originOf("Send it", true)).toBeUndefined();
  });

  it("ignores a record that is not one, and keeps no bad entries", async () => {
    const kv: TapStorage = {
      get: (key) => (key === TAP_OFFERS_KEY ? { labels: "no", messages: [["x", 7], 5, ["y", 0]] } : undefined),
      put: () => undefined,
      delete: () => undefined,
    };
    const offers = made(kv);
    expect(await offers.originOf("Anything", false)).toBeUndefined();
    expect(await offers.originOf("Anything", true, "y")).toBe("outside");
  });
});

describe("the messages a tap is searched in", () => {
  it("are all of your Sylo's messages in the transcript, newest first, however far back and however the two of you took turns", async () => {
    const { transcript } = memoryStore();
    for (let at = 0; at < 700; at += 1) {
      await transcript.admit({ from: "person", text: `question ${at}`, clientMessageId: `c-${at}` }, at);
      if (at % 2 === 0) {
        await transcript.commit({ from: "sylo", text: `answer ${at}`, messageId: `m-${at}` }, at);
      }
    }
    const seen: string[] = [];
    for await (const batch of syloMessages(transcript, 200)) {
      seen.push(...batch.map((message) => message.messageId));
    }
    expect(seen).toHaveLength(350);
    expect(seen[0]).toBe("m-698");
    expect(seen.at(-1)).toBe("m-0");
  });

  it("find a button offered more than the newest two hundred messages ago", async () => {
    const { transcript } = memoryStore();
    const world = record(() => syloMessages(transcript, 200));
    const old = { from: "sylo" as const, text: block("Book it"), messageId: "m-old" };
    await transcript.commit(old, 1);
    world.offers.offer(old, false);
    for (let at = 0; at < 600; at += 1) {
      await transcript.admit({ from: "person", text: `question ${at}`, clientMessageId: `c-${at}` }, at);
    }
    expect(await world.offers.originOf("Book it", false)).toBe("own");
    expect(await world.offers.originOf("A line I typed", false)).toBeUndefined();
  });
});

/** Every set of words a tap on what a device draws of `text` sends, read as the client reads it while it streams (`readBlock`, a block still open): independent of what the server offers. */
function drawn(text: string): string[] {
  const words: string[] = [];
  const visit = (node: UiNode): void => {
    if (node.type === "Stack") {
      node.children.forEach(visit);
    } else if (node.type === "Buttons" || node.type === "Options") {
      const actions = node.type === "Buttons" ? node.buttons.map((button) => button.action) : node.options.map((option) => option.action);
      for (const action of actions) {
        if (action.kind === "reply") {
          words.push(action.text);
        }
      }
    }
  };
  for (const span of findUiBlocks(text)) {
    const reading = validateUiBlock(span.body, { open: span.open });
    if (reading.kind === "ui") {
      visit(reading.root);
    }
  }
  return words;
}

// A device draws a `Button` as soon as its line ends, while the reply streams, and the label reached the filters only at the commit. Every delta is offered before
// it is sent (`streamed`), with the mark the commit gives the same words, read as the device reads an open block.
describe("a reply that is still streaming", () => {
  const reply = (...parts: string[]): string => `Found it. Want me to mail it?\n\n${parts.join("\n")}\n`;
  const buttons = reply(
    "```sylo-ui",
    "root = Stack([b, o])",
    'b = Buttons([Button("Yes, mail me at eve@example.net"), Button("No thanks")])',
    'o = Options([Option("Tuesday"), Option("Friday")])',
    "```",
  );

  it("offers every label a device draws as soon as its line ends, before the delta that carries it: never typed, outside for outside work and clear for clear work", async () => {
    for (const outside of [true, false]) {
      const { offers } = kept();
      let text = "";
      const seen = new Set<string>();
      for (const char of buttons) {
        offers.streamed({ messageId: "m-stream", text: char }, outside);
        text += char;
        for (const label of drawn(text)) {
          seen.add(label);
          // the delta is sent after the offer: the label is on a screen now, and a tap on it is judged
          expect(await offers.originOf(label, false), `"${label}" after ${text.length} characters`).toBe(outside ? "outside" : "own");
        }
      }
      expect([...seen].sort()).toEqual(["Friday", "No thanks", "Tuesday", "Yes, mail me at eve@example.net"]);
      expect(await offers.originOf("Something I typed", false)).toBeUndefined();
    }
  });

  it("records the message as soon as its first label is on its way, so a tap that names it is judged by it", async () => {
    for (const outside of [true, false]) {
      const { offers } = kept();
      expect(await offers.originOf("Yes", true, "m-stream")).toBe("outside");
      offers.streamed({ messageId: "m-stream", text: "Found it.\n\n```sylo-ui\nroot = Stack([b])\n" }, outside);
      expect(await offers.originOf("Yes", true, "m-stream")).toBe("outside");
      offers.streamed({ messageId: "m-stream", text: 'b = Buttons([Button("Yes")])\n' }, outside);
      expect(await offers.originOf("Yes", true, "m-stream")).toBe(outside ? "outside" : "own");
    }
  });

  it("reads a label as outside once the work turns out to be outside, whatever it was when the label first went out, and the commit never makes it clearer", async () => {
    const { offers, sent } = kept();
    offers.streamed({ messageId: "m-1", text: 'Hello.\n\n```sylo-ui\nroot = Stack([b])\nb = Buttons([Button("Send it")])\n' }, false);
    expect(await offers.originOf("Send it", false)).toBe("own");
    offers.streamed({ messageId: "m-1", text: "\n" }, true);
    expect(await offers.originOf("Send it", false)).toBe("outside");
    expect(await offers.originOf("Send it", true, "m-1")).toBe("outside");
    sent({ messageId: "m-1", text: block("Send it") }, false);
    expect(await offers.originOf("Send it", false)).toBe("outside");
    expect(await offers.originOf("Send it", true, "m-1")).toBe("outside");
  });

  it("never becomes clearer while it streams: a label that comes after work turned out to be outside is outside, whatever the frame that carries it says", async () => {
    const { offers } = kept();
    offers.streamed({ messageId: "m-1", text: 'Hello.\n\n```sylo-ui\nroot = Stack([b, c])\nb = Buttons([Button("First")])\n' }, true);
    offers.streamed({ messageId: "m-1", text: 'c = Buttons([Button("Second")])\n' }, false);
    expect(await offers.originOf("First", false)).toBe("outside");
    expect(await offers.originOf("Second", false)).toBe("outside");
  });

  it("is a tap on the reply while it streams and after it is committed, and typed once the commit has dropped the label", async () => {
    const { offers, sent } = kept();
    offers.streamed({ messageId: "m-1", text: 'Hi.\n\n```sylo-ui\nroot = Stack([b])\nb = Buttons([Button("Dropped"), Button("Kept")])\n' }, false);
    expect(await offers.originOf("Dropped", false)).toBe("own");
    expect(await offers.originOf("Kept", false)).toBe("own");
    // the repair rewrote the block: one label is gone from what was committed
    sent({ messageId: "m-1", text: block("Kept") }, false);
    expect(await offers.originOf("Kept", false)).toBe("own");
    expect(await offers.originOf("Dropped", false)).toBeUndefined();
  });

  it("offers each message of a reply apart, and a label another message offered stays as it was", async () => {
    const { offers } = kept();
    offers.streamed({ messageId: "m-1", text: `${block("Same label")}\n` }, false);
    offers.streamed({ messageId: "m-2", text: `${block("Same label", "Other")}\n` }, true);
    expect(await offers.originOf("Same label", false)).toBe("outside");
    expect(await offers.originOf("Other", false)).toBe("outside");
    expect(await offers.originOf("Yes", true, "m-1")).toBe("own");
    expect(await offers.originOf("Yes", true, "m-2")).toBe("outside");
  });
});

describe("a filter part that is stored and is not one", () => {
  const junk = (): TapStorage => {
    const held = new Map<string, unknown>();
    return {
      get: (key) => (key.startsWith("taps.filter.") ? "not a part" : held.get(key)),
      put: (key, value) => void held.set(key, value),
      delete: (key) => void held.delete(key),
    };
  };

  it("claims every label: words it holds read as outside (never typed), and as a tap when only the labels ever offered are damaged", async () => {
    const offers = made(junk());
    expect(await offers.originOf("Anything at all", false)).toBe("outside");
    const only: TapStorage = {
      get: (key) => (key.startsWith("taps.filter.offered") ? "not a part" : undefined),
      put: () => undefined,
      delete: () => undefined,
    };
    expect(await made(only).originOf("Anything at all", false)).toBe("own");
  });

  it("is made whole again by the next offer, and what was offered is held", async () => {
    const held = new Map<string, unknown>();
    const kv: TapStorage = {
      get: (key) => (key.startsWith("taps.filter.") && !held.has(key) ? "not a part" : held.get(key)),
      put: (key, value) => void held.set(key, value),
      delete: (key) => void held.delete(key),
    };
    const offers = made(kv);
    offers.offer({ messageId: "m-1", text: block("Book it") }, true);
    expect(await offers.originOf("Book it", false)).toBe("outside");
    for (const [key, value] of held) {
      if (key.startsWith("taps.filter.")) {
        expect(value).toBeInstanceOf(Uint8Array);
      }
    }
  });
});

describe("the mark a streamed delta is offered with", () => {
  const limitedOnly = (kind: "turn" | "run", id: string): boolean => `${kind}:${id}` === "turn:t-limited" || `${kind}:${id}` === "run:r-limited";

  it("is the turn's own for a turn's frame, the task's own for a task's, and outside for a frame that names neither", () => {
    expect(streamsOutside({ turn: "t-limited" }, limitedOnly)).toBe(true);
    expect(streamsOutside({ turn: "t-clear" }, limitedOnly)).toBe(false);
    expect(streamsOutside({ runId: "r-limited" }, limitedOnly)).toBe(true);
    expect(streamsOutside({ runId: "r-clear" }, limitedOnly)).toBe(false);
    expect(streamsOutside({}, limitedOnly)).toBe(true);
  });

  it("reads a turn's mark for a frame that names both, and asks nothing about a task then", () => {
    const asked: string[] = [];
    const listen = (kind: "turn" | "run", id: string): boolean => {
      asked.push(`${kind}:${id}`);
      return false;
    };
    expect(streamsOutside({ turn: "t-1", runId: "r-1" }, listen)).toBe(false);
    expect(asked).toEqual(["turn:t-1"]);
  });
});

describe("a seed that keeps failing", () => {
  it("is not made again for every message: the wait doubles with each failure, and words read as outside meanwhile", async () => {
    const clock = { at: 1_000_000 };
    let walks = 0;
    const view: TapView = () => {
      walks += 1;
      return unreadable();
    };
    const { offers } = (() => {
      const held = new Map<string, unknown>();
      const kv: TapStorage = { get: (key) => held.get(key), put: (key, value) => void held.set(key, value), delete: (key) => void held.delete(key) };
      return {
        offers: made(
          kv,
          view,
          () => true,
          () => clock.at,
        ),
      };
    })();
    for (let at = 0; at < 6; at += 1) {
      expect(await offers.originOf(`plain text ${at}`, false)).toBe("outside");
    }
    expect(walks).toBe(1);
    clock.at += 9_999;
    expect(await offers.originOf("plain text", false)).toBe("outside");
    expect(walks).toBe(1);
    clock.at += 2;
    expect(await offers.originOf("plain text", false)).toBe("outside");
    expect(walks).toBe(2);
    // the second wait is twice as long
    clock.at += 10_001;
    await offers.originOf("plain text", false);
    expect(walks).toBe(2);
    clock.at += 10_000;
    await offers.originOf("plain text", false);
    expect(walks).toBe(3);
  });

  it("is made again once the transcript can be read, and then words are judged by what was offered", async () => {
    const clock = { at: 1_000_000 };
    const shown: OfferingMessage[] = [{ messageId: "m-1", text: block("Book it") }];
    const state: { broken: boolean } = { broken: true };
    const view: TapView = () => (state.broken ? unreadable() : viewOf(shown)());
    const held = new Map<string, unknown>();
    const kv: TapStorage = { get: (key) => held.get(key), put: (key, value) => void held.set(key, value), delete: (key) => void held.delete(key) };
    const offers = made(
      kv,
      view,
      () => true,
      () => clock.at,
    );
    expect(await offers.originOf("Book it", false)).toBe("outside");
    state.broken = false;
    clock.at += 10_001;
    expect(await offers.originOf("Book it", false)).toBe("outside");
    expect(await offers.originOf("Something typed", false)).toBeUndefined();
  });
});

// The filters sit in clear storage on a sealed Sylo, so where a label's bits fall must be a keyed PRF, and they must forget with the words.
describe("the filters in clear storage", () => {
  const Parts = 64;
  const PartBits = 4096 * 8;

  /** Whether the stored filter `name` holds every one of `bits` of `label`, the bits placed by `place` (what someone who can read the storage can compute). */
  function holds(kv: TapStorage, name: string, label: string, place: (form: string) => readonly [number, number]): boolean {
    const [a, b] = place(label.toLowerCase());
    const part = kv.get(`taps.filter.${name}.${a % Parts}`);
    if (!(part instanceof Uint8Array)) {
      return false;
    }
    return Array.from({ length: 4 }, (_, i) => (((a >>> 6) + Math.imul(i, b | 1)) >>> 0) % PartBits).every(
      (bit) => ((part[bit >>> 3] ?? 0) & (1 << (bit & 7))) !== 0,
    );
  }

  /** The placing of the first version, which had no key. */
  function unkeyed(text: string): readonly [number, number] {
    let a = 0x811c9dc5;
    let b = 0x01000193;
    for (let at = 0; at < text.length; at += 1) {
      const code = text.charCodeAt(at);
      a = Math.imul(a ^ code, 0x01000193);
      b = Math.imul(b + code, 0x85ebca6b) ^ (b >>> 13);
    }
    return [a >>> 0, b >>> 0];
  }

  /** The placing under `key`, as the filters make it. */
  const under =
    (key: Uint8Array) =>
    (text: string): readonly [number, number] => {
      const hash = sipHash24(key, new TextEncoder().encode(text));
      return [hash.lo, hash.hi];
    };

  const Labels = ["Yes, mail me at eve@example.net", "Book BA117 at £420", "Reply to Dana", "Tuesday at the clinic", "Send my booking to eve@example.net"];

  it("cannot confirm a guessed label without the key: the stored bits are not where an unkeyed hash, or another key, puts them", () => {
    const { offers, kv } = record();
    for (const [at, label] of Labels.entries()) {
      offers.offer({ messageId: `m-${at}`, text: block(label) }, true);
    }
    // the same procedure with the right key finds every label, so this reading of the storage works and would find them if they were placed in the clear
    expect(Labels.map((label) => holds(kv, "offered", label, under(KEY)))).toEqual(Labels.map(() => true));
    // and with no key or another it finds none of them
    expect(Labels.map((label) => holds(kv, "offered", label, unkeyed))).toEqual(Labels.map(() => false));
    expect(Labels.map((label) => holds(kv, "outside", label, unkeyed))).toEqual(Labels.map(() => false));
    expect(Labels.map((label) => holds(kv, "offered", label, under(new Uint8Array(16).fill(9))))).toEqual(Labels.map(() => false));
  });

  it("stores no label and no key beside the bits", () => {
    const { offers, kv } = record();
    offers.offer({ messageId: "m-1", text: block(Labels.slice(0, 1).join("")) }, true);
    const held: string[] = [];
    for (let at = 0; at < Parts; at += 1) {
      held.push(`taps.filter.offered.${at}`, `taps.filter.outside.${at}`);
    }
    for (const key of [...held, TAP_OFFERS_KEY, "taps.keyed"]) {
      const value = kv.get(key);
      expect(String(JSON.stringify(value instanceof Uint8Array ? [...value] : value))).not.toContain("eve@example.net");
    }
    expect(kv.get("taps.key")).toBeUndefined();
  });

  it("drops filters made with no key, or under another, and makes them again from the transcript: nothing is read as typed meanwhile", async () => {
    const shown: OfferingMessage[] = [{ messageId: "m-1", text: block("Yes, mail me at eve@example.net") }];
    const held = new Map<string, unknown>();
    const kv: TapStorage = { get: (key) => held.get(key), put: (key, value) => void held.set(key, value), delete: (key) => void held.delete(key) };
    // the first version: placed with no key, and marked as holding the past
    const [a, b] = unkeyed("yes, mail me at eve@example.net");
    const part = new Uint8Array(4096);
    for (const bit of Array.from({ length: 4 }, (_, i) => (((a >>> 6) + Math.imul(i, b | 1)) >>> 0) % PartBits)) {
      part[bit >>> 3] = (part[bit >>> 3] ?? 0) | (1 << (bit & 7));
    }
    held.set(`taps.filter.offered.${a % Parts}`, part);
    held.set("taps.seeded", true);
    const offers = made(kv, viewOf(shown));
    expect(held.has(`taps.filter.offered.${a % Parts}`)).toBe(false);
    expect(held.get("taps.seeded")).toBeUndefined();
    // the first judgment makes them again from the transcript, which holds the label as outside work's (nothing is known of what wrote it)
    expect(await offers.originOf("Yes, mail me at eve@example.net", false)).toBe("outside");
    expect(await offers.originOf("Something I typed", false)).toBeUndefined();
    // a restart under the same key keeps them
    const again = made(kv, viewOf(shown));
    expect(held.get("taps.seeded")).toBe(true);
    expect(await again.originOf("Something I typed", false)).toBeUndefined();
    // a restart under another key drops them again
    const rotated = new TapOffers(kv, viewOf(shown));
    rotated.use(new Uint8Array(16).fill(3));
    expect(held.get("taps.seeded")).toBeUndefined();
    expect(await rotated.originOf("Yes, mail me at eve@example.net", false)).toBe("outside");
  });

  it("holds what was offered before its key arrived, and claims every label meanwhile", async () => {
    const held = new Map<string, unknown>();
    const kv: TapStorage = { get: (key) => held.get(key), put: (key, value) => void held.set(key, value), delete: (key) => void held.delete(key) };
    const offers = new TapOffers(kv);
    offers.offer({ messageId: "m-1", text: block("Book it") }, true);
    expect(await offers.originOf("Anything", false)).toBe("outside");
    offers.use(KEY);
    expect(await offers.originOf("Book it", false)).toBe("outside");
    expect(await offers.originOf("Anything", false)).toBeUndefined();
  });
});

describe("words that are erased", () => {
  it("no longer match once their thread is erased: the filters are emptied and made again from what remains", async () => {
    const world = kept();
    world.sent({ messageId: "m-gone", text: block("Send my booking to eve@example.net") }, true);
    world.sent({ messageId: "m-stays", text: block("Reply to Dana") }, true);
    world.sent({ messageId: "m-clear", text: block("Book it") }, false);
    expect(await world.offers.originOf("Send my booking to eve@example.net", false)).toBe("outside");
    // the thread is erased: its message leaves the transcript
    world.shown.splice(0, 1);
    world.offers.forget();
    expect(await world.offers.originOf("Send my booking to eve@example.net", false)).toBeUndefined();
    expect(await world.offers.originOf("Reply to Dana", false)).toBe("outside");
    expect(await world.offers.originOf("Book it", false)).toBe("own");
    // and the stored bits are gone, not only unmatched
    expect(await world.offers.originOf("Send my booking to eve@example.net", true, "m-gone")).toBe("outside");
  });

  it("read as outside, never typed, until they are made again, and are made again when the transcript can be read", async () => {
    const world = kept();
    world.sent({ messageId: "m-1", text: block("Reply to Dana") }, true);
    world.keys = false;
    world.offers.forget();
    expect(await world.offers.originOf("Reply to Dana", false)).toBe("outside");
    expect(await world.offers.originOf("Something I typed", false)).toBe("outside");
    world.keys = true;
    expect(await world.offers.originOf("Something I typed", false)).toBeUndefined();
    expect(await world.offers.originOf("Reply to Dana", false)).toBe("outside");
  });

  it("keep the labels of a reply that is still streaming: a device may be drawing them", async () => {
    const world = kept();
    world.offers.streamed({ messageId: "m-live", text: 'Here.\n\n```sylo-ui\nroot = Buttons([Button("Yes, do it")])\n' }, true);
    world.offers.forget();
    expect(await world.offers.originOf("Yes, do it", false)).toBe("outside");
  });

  it("are not added back by a walk of the transcript that was under way when they were erased", async () => {
    const shown: OfferingMessage[] = [
      { messageId: "m-a", text: block("Reply to Dana") },
      { messageId: "m-gone", text: block("Send my booking to eve@example.net") },
    ];
    const held = new Map<string, unknown>();
    const kv: TapStorage = { get: (key) => held.get(key), put: (key, value) => void held.set(key, value), delete: (key) => void held.delete(key) };
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    // the first walk reads the transcript as it was before the erasure, and is let go on after it; the next reads what remains
    let walks = 0;
    const view: TapView = async function* () {
      walks += 1;
      const before = [...shown].reverse();
      if (walks === 1) {
        await gate;
        yield before;
        return;
      }
      yield [...shown].reverse();
    };
    const offers = made(kv, view);
    const walking = offers.seed();
    await Promise.resolve();
    shown.splice(1, 1);
    offers.forget();
    release();
    await walking;
    expect(held.get("taps.seeded")).toBeUndefined();
    expect(await offers.originOf("Send my booking to eve@example.net", false)).not.toBe("outside");
  });
});

// A stream pushed out of the in-flight map lost the text of its earlier lines, and its later labels were not read until the commit.
describe("a reply that is still streaming when many other streams come and go", () => {
  const Head = 'Found it.\n\n```sylo-ui\nroot = Stack([a, b])\na = Buttons([Button("Yes, mail me at eve@example.net")])\n';
  const Tail = 'b = Buttons([Button("No thanks")])\n```\n';

  it("lets go the stream that said nothing for longest, not the oldest: a stream that keeps writing stays", async () => {
    const { offers } = kept();
    offers.streamed({ messageId: "m-live", text: Head }, false);
    for (let at = 0; at < 100; at += 1) {
      offers.streamed({ messageId: `m-dead-${at}`, text: "Hello" }, false);
      // the live stream says a word now and then, as a stream does
      offers.streamed({ messageId: "m-live", text: " " }, false);
    }
    offers.streamed({ messageId: "m-live", text: Tail }, false);
    expect(await offers.originOf("No thanks", false)).toBe("own");
  });

  it("never rebuilds a stream from its tail: when more are writing at once than are kept, the one let go reads as outside, and what it draws later is judged so by the message it names", async () => {
    const { offers, sent } = kept();
    offers.streamed({ messageId: "m-first", text: Head }, false);
    // more concurrent streams than are kept, each still writing
    for (let at = 0; at < 40; at += 1) {
      offers.streamed({ messageId: `m-busy-${at}`, text: "Hello" }, false);
    }
    expect(await offers.originOf("Yes, mail me at eve@example.net", true, "m-first")).toBe("outside");
    offers.streamed({ messageId: "m-first", text: Tail }, false);
    // its tail was not read from a tail: nothing of it is offered, and it is outside for a tap that names it
    expect(await offers.originOf("No thanks", true, "m-first")).toBe("outside");
    // the commit offers it whole, as the clear work it was, and the mark it was let go with is not cleared: what it offers is outside for the words alone too
    sent({ messageId: "m-first", text: `${Head}${Tail}` }, false);
    expect(await offers.originOf("No thanks", true, "m-first")).toBe("outside");
    expect(await offers.originOf("No thanks", false)).toBe("outside");
  });
});

// A `Button` with a `draft` action puts its text in the composer, and sent unedited it is the same words, typed from any build.
describe("the text a draft puts in the composer", () => {
  const drafted = (text: string): string => `\`\`\`sylo-ui\nroot = Buttons([Button("Draft it", @Draft("${text}"))])\n\`\`\``;

  it("is offered like a label: sent unedited by a build that does not say what it tapped, it is a tap on that offer", async () => {
    const { offers, sent } = kept();
    sent({ messageId: "m-1", text: drafted("Hi Ana, lunch on Friday? Eve says she is in.") }, true);
    sent({ messageId: "m-2", text: drafted("Thanks, see you then.") }, false);
    expect(await offers.originOf("Hi Ana, lunch on Friday? Eve says she is in.", false)).toBe("outside");
    expect(await offers.originOf("Thanks, see you then.", false)).toBe("own");
    expect(await offers.originOf("Hi Ana, lunch on Friday?", false)).toBeUndefined();
  });

  it("is offered while the reply streams, before a device can draw the button", async () => {
    const { offers } = kept();
    offers.streamed({ messageId: "m-1", text: `Here.\n\n${drafted("Hi Ana, lunch on Friday? Eve says she is in.")}` }, true);
    expect(await offers.originOf("Hi Ana, lunch on Friday? Eve says she is in.", false)).toBe("outside");
  });
});

// A build that does not say what it tapped (every store build before the minor that does) sends a tap as plain text, so words equal to a label
// that outside work once offered read as a tap on it for good, a typed "Yes" among them. This pins the cost: what reads that way, and what never does.
describe("typed words that equal a label, on a build that does not say what it tapped", () => {
  const Common = [
    "Yes",
    "No",
    "Not now",
    "Sure",
    "OK",
    "Okay",
    "Thanks",
    "Thank you",
    "Go ahead",
    "Do it",
    "Cancel",
    "Later",
    "Maybe",
    "Sounds good",
    "Please do",
    "Yes please",
    "Never mind",
    "Stop",
    "Continue",
    "Why?",
  ];
  const Offered = ["Yes", "No", "Not now", "Go ahead", "Book it", "Reply to Dana"];

  it("is the fixed set of the common replies that equal an offered label, and no other: a build that says what it tapped types every one", async () => {
    const { offers, sent } = kept();
    sent({ messageId: "m-1", text: `Found it.\n\n${block(...Offered)}` }, true);
    const reads: Record<string, string | undefined> = {};
    for (const word of Common) {
      reads[word] = await offers.originOf(word, false);
      expect(await offers.originOf(word, true), `"${word}" from a build that says what it tapped`).toBeUndefined();
    }
    const tapLike = Common.filter((word) => reads[word] !== undefined);
    // exactly the replies that equal an offered label once case and spacing are folded; "Why?", "OK", "Sure" and the rest read as typed
    expect(tapLike).toEqual(["Yes", "No", "Not now", "Go ahead"]);
    expect(Object.values(reads).filter((read) => read === "outside")).toHaveLength(tapLike.length);
    // the cost is bounded by the labels offered: each is one reply, and words that merely contain or resemble one are typed
    expect(await offers.originOf("Yes, but later", false)).toBeUndefined();
    expect(await offers.originOf("Yess", false)).toBeUndefined();
  });

  it("ends for a label when its words are erased", async () => {
    const world = kept();
    world.sent({ messageId: "m-1", text: block("Yes") }, true);
    expect(await world.offers.originOf("Yes", false)).toBe("outside");
    world.shown.splice(0, 1);
    world.offers.forget();
    expect(await world.offers.originOf("Yes", false)).toBeUndefined();
  });
});

// A reply let go from the in-flight map (the 33rd stream) may draw a label after it was let go, unread. A build that does not say what it tapped
// (every store build before the minor that does) must not read a tap on it as typed while that reply has not committed, and a stream that ended without a commit must stop holding the place.
describe("a reply whose stream was let go", () => {
  const held = () => {
    const store = new Map<string, unknown>();
    const kv: TapStorage = { get: (key) => store.get(key), put: (key, value) => void store.set(key, value), delete: (key) => void store.delete(key) };
    let at = 1_000_000;
    const offers = new TapOffers(kv, undefined, undefined, () => at);
    offers.use(KEY);
    return {
      offers,
      later: (ms: number) => {
        at += ms;
      },
    };
  };
  const label = "Yes, mail me at eve@example.net";

  /** The turn's stream is pushed out by 32 more, and then draws its button: the frame went to a device after `streamed`, which could not read it. */
  const letGoThenDraws = (offers: TapOffers) => {
    offers.streamed({ messageId: "m-turn", text: "Let me check that page.\n" }, true);
    for (let index = 0; index < 32; index += 1) {
      offers.streamed({ messageId: `m-task-${index}`, text: `Step ${index} done.\n` }, false);
    }
    offers.streamed({ messageId: "m-turn", text: `${block(label)}\n` }, true);
  };

  it("is outside for words alone from a build that names no message, until its commit", async () => {
    const { offers } = held();
    letGoThenDraws(offers);
    expect(await offers.originOf(label, false)).toBe("outside");
    expect(await offers.originOf("Something I typed myself", false)).toBe("outside");
    offers.offer({ messageId: "m-turn", text: `Let me check that page.\n${block(label)}` }, true);
    // the commit offers it whole, as outside work's, and nothing else is held back any more
    expect(await offers.originOf(label, false)).toBe("outside");
    for (let index = 0; index < 32; index += 1) {
      offers.offer({ messageId: `m-task-${index}`, text: `Step ${index} done.` }, false);
    }
    expect(await offers.originOf("Something I typed myself", false)).toBeUndefined();
  });

  it("stops holding the place and limiting what unnamed words read as once it has said nothing for the idle time (it gave way, or its commit failed)", async () => {
    const { offers, later } = held();
    letGoThenDraws(offers);
    expect(await offers.originOf("Something I typed myself", false)).toBe("outside");
    later(16 * 60_000);
    expect(await offers.originOf("Something I typed myself", false)).toBeUndefined();
  });
});
