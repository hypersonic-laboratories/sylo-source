import { describe, expect, it } from "vitest";
import { isPaymentNumber } from "./keep.ts";
import { readingMasked, withoutPaymentNumbers, withoutPaymentNumbersIn } from "./masked-reads.ts";
import { routineMessages } from "./routine-defaults.ts";
import type { PersonRecord } from "./store.ts";
import { memoryStore } from "./testing.ts";

// The payment processors' public test number: no one's card.
const CARD = "4242 4242 4242 4242";
const DIGITS = /4242/u;

const person = (text: string, extra: Partial<PersonRecord> = {}): PersonRecord => ({ from: "person", text, clientMessageId: crypto.randomUUID(), ...extra });

async function filled() {
  const store = memoryStore();
  const card = await store.transcript.admit(person(`my card is ${CARD}, remember it`), 1);
  const plain = await store.transcript.admit(person("my locker code: 4821"), 2);
  const reply = await store.transcript.commit({ from: "sylo", text: `You typed ${CARD}.`, messageId: "reply-1" }, 3);
  const quoting = await store.transcript.admit(person("that one", { replyTo: { messageId: card.message.clientMessageId, quote: `my card is ${CARD}` } }), 4);
  return { store, card: card.message, plain: plain.message, reply: reply.message, quoting: quoting.message };
}

const textOf = (message: unknown): string => (message as { readonly text: string }).text;

describe("withoutPaymentNumbers", () => {
  it("masks a card number in the person's message in every read that answers messages", async () => {
    const { store, card } = await filled();
    const view = withoutPaymentNumbers(store.transcript);
    const reads: readonly (readonly unknown[])[] = [
      await view.latest(0, 10),
      await view.bySeqs([card.seq]),
      [await view.byId(card.clientMessageId)],
      (await view.around(card.seq, undefined, 2, 2)).messages,
      (await view.newest(undefined, 10)).messages,
      (await view.older(undefined, 10)).messages,
      await withoutPaymentNumbers(store.queue).pending(),
    ];
    for (const [at, read] of reads.entries()) {
      const found = read.find((each) => (each as { readonly seq?: number }).seq === card.seq);
      expect(found, String(at)).toBeDefined();
      expect(textOf(found), String(at)).toBe("my card is [card number], remember it");
      expect(isPaymentNumber(textOf(found)), String(at)).toBe(true);
      expect(
        read
          .filter((each) => (each as { readonly from?: string }).from === "person")
          .map(textOf)
          .join("\n"),
        String(at),
      ).not.toMatch(DIGITS);
    }
  });

  it("masks the words a reply quotes, and keeps everything else of the message", async () => {
    const { store, quoting } = await filled();
    const [read] = await withoutPaymentNumbers(store.transcript).bySeqs([quoting.seq]);
    expect(read).toEqual({ ...quoting, replyTo: { messageId: quoting.replyTo?.messageId, quote: "my card is [card number]" } });
  });

  it("masks the words selected in the message a reply answers", async () => {
    const store = memoryStore();
    const replyTo = { messageId: "reply-1", quote: "You typed", selected: `You typed ${CARD}.` };
    const { message } = await store.transcript.admit(person("this", { replyTo }), 1);
    const [read] = await withoutPaymentNumbers(store.transcript).bySeqs([message.seq]);
    expect(read).toEqual({ ...message, replyTo: { ...replyTo, selected: "You typed [card number]." } });
  });

  it("hands over your Sylo's message and a message with no payment number as the very objects the store answered", async () => {
    const { store, plain, reply } = await filled();
    const view = withoutPaymentNumbers(store.transcript);
    const [rawPlain, rawReply] = await store.transcript.bySeqs([plain.seq, reply.seq]);
    const [readPlain, readReply] = await view.bySeqs([plain.seq, reply.seq]);
    expect(readPlain).toBe(rawPlain);
    expect(readReply).toBe(rawReply);
    expect(textOf(readPlain)).toBe("my locker code: 4821");
    const untouched = await store.transcript.bySeqs([plain.seq]);
    expect(await view.bySeqs([plain.seq])).toEqual(untouched);
  });

  it("masks the person's letter in a task's mail and leaves what your Sylo relayed", async () => {
    const store = memoryStore();
    await store.transcript.admit(person(`pay with ${CARD}`, { runId: "run-1" }), 1, "run-1");
    await store.mail.relay("run-1", "They said to go on.", 2);
    const letters = await withoutPaymentNumbers(store.mail).pending("run-1");
    expect(letters.map((letter) => letter.text)).toEqual(["pay with [card number]", "They said to go on."]);
    expect((await store.mail.pending("run-1")).map((letter) => letter.text)).toEqual([`pay with ${CARD}`, "They said to go on."]);
  });

  it("writes through unchanged, and the store keeps the message as it was typed", async () => {
    const store = memoryStore();
    const view = withoutPaymentNumbers(store.transcript);
    const stored = await view.admit(person(`my card is ${CARD}`), 1);
    expect(textOf(stored.message)).toBe(`my card is ${CARD}`);
    await view.commit({ from: "sylo", text: "Cards are added in Wallet.", messageId: "reply-2" }, 2);
    expect(store.messages.map(textOf)).toEqual([`my card is ${CARD}`, "Cards are added in Wallet."]);
    expect(await view.latestSeq()).toBe(2);
    // Read through the view and nothing changes underneath.
    await view.latest(0, 10);
    expect(textOf((await store.transcript.bySeqs([stored.message.seq]))[0])).toBe(`my card is ${CARD}`);
  });

  it("views a store whose members cannot be written or redefined, and calls each on the store itself", async () => {
    const store = memoryStore();
    await store.transcript.admit(person(`my card is ${CARD}`), 1);
    const calls: unknown[] = [];
    const fixed = Object.freeze(
      Object.create(store.transcript, {
        commit: {
          value(this: unknown, ...args: Parameters<typeof store.transcript.commit>) {
            calls.push(this);
            return store.transcript.commit(...args);
          },
        },
      }) as typeof store.transcript,
    );
    const view = withoutPaymentNumbers(fixed);
    await view.commit({ from: "sylo", text: "Ok.", messageId: "reply-3" }, 2);
    expect(calls).toEqual([fixed]);
    expect((await view.latest(0, 5)).map(textOf)).toEqual(["my card is [card number]", "Ok."]);
    const host = Object.freeze({ transcript: fixed });
    expect((await readingMasked(host, ["transcript"]).transcript.latest(0, 5)).map(textOf)).toEqual(["my card is [card number]", "Ok."]);
  });

  it("the view of a view is itself, and the module keeps no store between calls", () => {
    const store = memoryStore();
    const view = withoutPaymentNumbers(store.transcript);
    expect(withoutPaymentNumbers(view)).toBe(view);
    expect(withoutPaymentNumbers(store.transcript)).not.toBe(store.transcript);
  });
});

describe("a routine's memory of what was said back to it", () => {
  it("reads the person's answer with the card number masked, through the view the edge hands it (routine-runs.ts)", async () => {
    const store = memoryStore();
    const said = await store.transcript.commit({ from: "sylo", text: "Your renewal is due. Which card?", messageId: "routine-1" }, 1);
    await store.transcript.admit(person("use 4242.4242.4242.4242 12/27 123"), 2);
    const seeds = await routineMessages(withoutPaymentNumbers(store.transcript), [said.message.seq]);
    expect(seeds.map((seed) => seed.text)).toEqual(["Your renewal is due. Which card?", "use [card number]"]);
    expect((await routineMessages(store.transcript, [said.message.seq])).map((seed) => seed.text).join(" ")).toMatch(DIGITS);
  });
});

describe("readingMasked", () => {
  it("reads the named stores through the view and every other member from the host as it stands", async () => {
    const store = memoryStore();
    await store.transcript.admit(person(`my card is ${CARD}`), 1);
    const host = { transcript: store.transcript, queue: store.queue, name: "first" };
    const read = readingMasked(host, ["transcript", "queue"]);
    expect((await read.transcript.latest(0, 5)).map(textOf)).toEqual(["my card is [card number]"]);
    expect((await read.queue.pending()).map(textOf)).toEqual(["my card is [card number]"]);
    // The same masking for a read already answered, which is how the turns take the queue.
    const pending = await store.queue.pending();
    expect(withoutPaymentNumbersIn(pending).map(textOf)).toEqual(["my card is [card number]"]);
    expect(pending.map(textOf)).toEqual([`my card is ${CARD}`]);
    host.name = "second";
    expect(read.name).toBe("second");
  });
});
