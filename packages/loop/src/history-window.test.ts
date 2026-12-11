// The history window's start moves in blocks: the newest 40 messages (60,000 characters at most, a long one read as its start and its end) are always in view, as they always were, and
// the window reaches back to where their block starts, so the history a turn reads begins with the same messages as the turn before's and the
// model's cached prefix reaches through it. It reads at most a block and 12,000 characters more than the newest alone.

import { PROGRESS_ID_PREFIX } from "@sylo/protocol/client/frames";
import { expect, test } from "vitest";
import { Turns } from "./chats.ts";
import { cutLong, DEFAULT_HISTORY, type HistoryLimits, inView, LONG_MESSAGE_CHARS, leftOutLine, NEWEST_WHOLE, TASK_HISTORY } from "./history.ts";
import { recordedWords } from "./person-record.ts";
import type { Committed, CommittedRecord } from "./store.ts";
import { memoryStore, scriptedModel, textOf } from "./testing.ts";
import type { TurnsHost } from "./turns.ts";

/** The words a message holds on the record, none for no message. */
const wordsOf = (message: Committed | undefined): string => (message === undefined ? "" : recordedWords(message));

const NEWEST: HistoryLimits = { messages: DEFAULT_HISTORY.messages, chars: DEFAULT_HISTORY.chars, wholeMost: DEFAULT_HISTORY.wholeMost, wholeAll: true };
/** The main chat's window as a task would have it: the same size, but the older long messages cut. */
const CUTTING: HistoryLimits = {
  messages: DEFAULT_HISTORY.messages,
  chars: DEFAULT_HISTORY.chars,
  wholeMost: DEFAULT_HISTORY.wholeMost,
  step: DEFAULT_HISTORY.step,
};
const { every, extraChars } = DEFAULT_HISTORY.step;

/** A conversation of `count` messages, the person's and your Sylo's in turn, the `n`th `length(n)` characters long. */
function conversation(count: number, length: (n: number) => number = () => 120): Committed[] {
  return Array.from({ length: count }, (_, at): CommittedRecord => {
    const seq = at + 1;
    const text = `${seq} `.padEnd(length(seq), "x");
    return seq % 2 === 1 ? { from: "person", text, clientMessageId: `c${seq}`, seq, at: seq } : { from: "sylo", text, messageId: `m${seq}`, seq, at: seq };
  });
}

function chars(messages: readonly Committed[]): number {
  return messages.reduce((sum, message) => sum + recordedWords(message).length, 0);
}

const LENGTHS: readonly ((n: number) => number)[] = [
  () => 120,
  (n) => 300 + ((n * 53) % 900),
  (n) => 600 + ((n * 131) % 2400),
  (n) => (n % 7 === 0 ? 9_000 : 200),
];

test("never reads fewer messages or characters than the newest within the limits, and always ends with them", () => {
  for (const length of LENGTHS) {
    for (let count = 1; count <= 160; count += 1) {
      const messages = conversation(count, length);
      const newest = inView(messages, NEWEST);
      const view = inView(messages);
      expect(view.slice(view.length - newest.length)).toEqual(newest);
      expect(chars(view)).toBeGreaterThanOrEqual(chars(newest));
      expect(view.length).toBeGreaterThanOrEqual(Math.min(count, newest.length));
    }
  }
});

test("reads at most a block and 12,000 characters more than the newest", () => {
  for (const length of LENGTHS) {
    for (let count = 1; count <= 160; count += 1) {
      const messages = conversation(count, length);
      const newest = inView(messages, NEWEST);
      const view = inView(messages);
      expect(view.length - newest.length).toBeLessThanOrEqual(every - 1);
      expect(chars(view) - chars(newest)).toBeLessThanOrEqual(extraChars);
      expect(chars(view)).toBeLessThanOrEqual(DEFAULT_HISTORY.chars + extraChars);
    }
  }
});

test("starts just after a multiple of the block, halving the block past the extra it may read, and with no room, at the newest", () => {
  const short = inView(conversation(100));
  expect(short.at(0)?.seq).toBe(Math.floor((100 - 40) / every) * every + 1);
  // 1,100 characters each: the 12 messages back to where the newest 40's block starts would take 13,200 more, so the window starts where a
  // block of 8 does.
  const halved = inView(conversation(100, () => 1_100));
  expect(halved.at(0)?.seq).toBe(57);
  expect(chars(halved) - 44_000).toBeLessThanOrEqual(extraChars);
  // Messages of 5,000 characters: the newest four are read whole (20,000), the rest as their start and their end, each in under 1,500, so the budget
  // holds as many of the older ones as 1,500 goes into what is left.
  const long = conversation(100, () => 5_000);
  const view = inView(long, CUTTING);
  const held = NEWEST_WHOLE + Math.floor((DEFAULT_HISTORY.chars - NEWEST_WHOLE * 5_000) / LONG_MESSAGE_CHARS);
  expect(view.length).toBeGreaterThanOrEqual(held);
  expect(view.slice(-held).map((message) => message.seq)).toEqual(long.slice(-held).map((message) => message.seq));
  expect(Math.max(...view.slice(0, -NEWEST_WHOLE).map((message) => recordedWords(message).length))).toBeLessThanOrEqual(LONG_MESSAGE_CHARS);
  expect(recordedWords(view.at(-NEWEST_WHOLE - 1))).toContain("characters from the middle of this message are left out");
});

test("the main chat's turns read every message of their window whole, as before any message was cut; only a window that cuts (a task's) cuts the older long ones", () => {
  const draft = `Dear Ana, ${"first paragraph. ".repeat(75)}MIDDLE PARAGRAPH: change me. ${"third paragraph. ".repeat(75)}Best, J`;
  const older = "o".repeat(3_000);
  const messages: CommittedRecord[] = [
    { from: "sylo", text: draft, messageId: "m1", seq: 1, at: 1 },
    { from: "person", text: older, clientMessageId: "c2", seq: 2, at: 2 },
    { from: "sylo", text: "ok", messageId: "m3", seq: 3, at: 3 },
    { from: "person", text: "and?", clientMessageId: "c4", seq: 4, at: 4 },
    { from: "sylo", text: "sure", messageId: "m5", seq: 5, at: 5 },
    { from: "person", text: "send the draft", clientMessageId: "c6", seq: 6, at: 6 },
  ];
  expect(inView(messages).map((message) => recordedWords(message))).toEqual(messages.map((message) => recordedWords(message)));
  expect(recordedWords(inView(messages, TASK_HISTORY).at(0))).toBe(cutLong(draft));
  expect(inView(conversation(100, () => 5_000)).every((message) => recordedWords(message).length === 5_000)).toBe(true);
});

test("the newest four messages are never cut, your Sylo's last reply among them, and only the older long ones are", () => {
  // The draft the next message is about: 2,559 characters, the middle paragraph in the middle.
  const draft = `Dear Ana, ${"first paragraph. ".repeat(75)}MIDDLE PARAGRAPH: change me. ${"third paragraph. ".repeat(75)}Best, J`;
  expect(draft.length).toBeGreaterThan(2_500);
  const older = "o".repeat(3_000);
  const messages: CommittedRecord[] = [
    { from: "person", text: older, clientMessageId: "c1", seq: 1, at: 1 },
    { from: "sylo", text: older, messageId: "m2", seq: 2, at: 2 },
    { from: "person", text: "draft the email to Ana", clientMessageId: "c3", seq: 3, at: 3 },
    { from: "sylo", text: draft, messageId: "m4", seq: 4, at: 4 },
  ];
  expect(inView(messages).map((message) => recordedWords(message))).toEqual(messages.map((message) => recordedWords(message)));
  // With a fifth message the first of them is cut, the newest four stay whole.
  const more: CommittedRecord[] = [...messages, { from: "person", text: "change the second paragraph", clientMessageId: "c5", seq: 5, at: 5 }];
  const view = inView(more, CUTTING);
  expect(view.map((message) => recordedWords(message).length > LONG_MESSAGE_CHARS)).toEqual([false, true, false, true, false]);
  expect(recordedWords(view.at(-2))).toBe(draft);
  expect(recordedWords(view[1])).toBe(recordedWords(messages[1]));
  expect(recordedWords(view[0])).toBe(cutLong(older));
});

test("a newest message over half the window is cut like the others and never empties the window", () => {
  const huge = (seq: number): CommittedRecord => ({ from: "person", text: `HEAD ${"h".repeat(33_000)} TAIL`, clientMessageId: `c${seq}`, seq, at: seq });
  const before = conversation(3, () => 200);
  for (const [limits, size] of [
    [TASK_HISTORY, 33_000],
    [DEFAULT_HISTORY, 50_000],
  ] as const) {
    const ask = { ...huge(4), text: `HEAD ${"h".repeat(size)} TAIL` };
    const view = inView([...before, ask], limits);
    expect(view.map((message) => message.seq)).toEqual([1, 2, 3, 4]);
    const read = wordsOf(view.at(-1));
    expect(read.startsWith("HEAD ")).toBe(true);
    expect(read.endsWith(" TAIL")).toBe(true);
    expect(read.length).toBeLessThan(LONG_MESSAGE_CHARS);
  }
  // Up to half the window it is read whole, as one of the newest four.
  const half = { ...huge(4), text: "w".repeat(TASK_HISTORY.chars / 2) };
  expect(recordedWords(inView([...before, half], TASK_HISTORY).at(-1))).toBe(half.text);
});

test("the main chat reads its newest messages whole up to the whole window, as it did, and cuts only past it", () => {
  const before = conversation(3, () => 200);
  for (const [size, cut] of [
    [30_000, false],
    [DEFAULT_HISTORY.chars - 5, false],
    [DEFAULT_HISTORY.chars + 1, true],
  ] as const) {
    const draft: CommittedRecord = { from: "sylo", text: `HEAD ${"h".repeat(size - 10)} TAIL`, messageId: "m4", seq: 4, at: 4 };
    const read = wordsOf(inView([...before, draft]).at(-1));
    expect(read === draft.text).toBe(!cut);
    expect(read.length < LONG_MESSAGE_CHARS).toBe(cut);
  }
  // A task's window keeps half: its newest messages over 16,000 are cut unless they are the ask itself (below).
  const ask: CommittedRecord = { from: "person", text: "q".repeat(TASK_HISTORY.chars / 2 + 1), clientMessageId: "c4", seq: 4, at: 4 };
  expect(wordsOf(inView([...before, ask], TASK_HISTORY).at(-1)).length).toBeLessThan(LONG_MESSAGE_CHARS);
});

test("a task's own ask is read whole however long, and the rest of its window gives way to it", () => {
  const older = conversation(6, () => 4_000);
  const ask = (size: number, seq: number): CommittedRecord => ({
    from: "person",
    text: `ASK ${"a".repeat(size)} END`,
    clientMessageId: `c${seq}`,
    seq,
    at: seq,
  });
  // Over half the window: the others are trimmed to what is left of the 32,000.
  const long = ask(20_000, 7);
  const view = inView([...older, long], TASK_HISTORY, 7);
  expect(wordsOf(view.at(-1))).toBe(recordedWords(long));
  expect(view.reduce((sum, message) => sum + recordedWords(message).length, 0)).toBeLessThanOrEqual(TASK_HISTORY.chars);
  expect(view.length).toBeGreaterThan(1);
  expect(view.length).toBeLessThan(7);
  // Over the whole window: the ask alone, then whatever came after it.
  const huge = ask(40_000, 7);
  const after: CommittedRecord = { from: "sylo", text: "On it.", messageId: "m8", seq: 8, at: 8 };
  expect(inView([...older, huge], TASK_HISTORY, 7)).toEqual([huge]);
  expect(inView([...older, huge, after], TASK_HISTORY, 7)).toEqual([huge, after]);
  // Without the pin it is cut, as any other message over half the window.
  expect(wordsOf(inView([...older, long], TASK_HISTORY).at(-1)).length).toBeLessThan(LONG_MESSAGE_CHARS);
  // A pin that is not in the window changes nothing.
  expect(inView([...older, long], TASK_HISTORY, 99)).toEqual(inView([...older, long], TASK_HISTORY));
});

test("a long message is read as its start and its end with the line between; a short one is read whole", () => {
  const text = `START ${"a".repeat(5_000)} END`;
  const cut = cutLong(text);
  expect(cut.startsWith("START ")).toBe(true);
  expect(cut.endsWith(" END")).toBe(true);
  const left = Number(cut.replace(/^[\s\S]*\[\.\.\. (\d+) characters from the middle[\s\S]*$/u, "$1"));
  expect(left).toBeGreaterThan(3_000);
  // What is kept, the line and its two line breaks come to the whole message: nothing but the middle is gone.
  expect(cut.length - leftOutLine(left).length - 2 + left).toBe(text.length);
  expect(cut.length).toBeLessThan(LONG_MESSAGE_CHARS);
  expect(cutLong("x".repeat(LONG_MESSAGE_CHARS))).toBe("x".repeat(LONG_MESSAGE_CHARS));
  // Never between the two halves of an emoji.
  const emoji = `${"a".repeat(899)}😀${"b".repeat(5_000)}😀${"c".repeat(399)}`;
  expect(cutLong(emoji)).not.toMatch(/[\uD800-\uDBFF]\n|\n[\uDC00-\uDFFF]/u);
});

test("a turn's history starts with the same messages as the turn before's, but where it moves on by a block", async () => {
  const store = memoryStore();
  const turnsCount = 40;
  const model = scriptedModel(
    Array.from({ length: turnsCount }, (_, n) => ({ text: [`Reply ${n}`] })),
    { text: ["Done."] },
  );
  let now = 0;
  let ids = 0;
  const host: TurnsHost<unknown> = {
    transcript: store.transcript,
    queue: store.queue,
    checkpoints: store.checkpoints,
    model: () => model.streamFn,
    tool: () => undefined,
    send: () => {},
    serialize: (task) => task(),
    turning: () => {},
    now: () => now,
    newId: () => `m${++ids}`,
    driveAt: () => {},
    routeAt: () => {},
  };
  for (let n = 1; n <= 60; n++) {
    if (n % 2 === 1) {
      const admitted = await store.transcript.admit({ from: "person", text: `Earlier ${n}`, clientMessageId: `fill-${n}` }, now);
      await store.queue.consume([admitted.message.seq]);
    } else {
      await store.transcript.commit({ from: "sylo", text: `Earlier ${n}`, messageId: `fill-${n}` }, now);
    }
  }
  const turns = new Turns(host);
  for (let n = 0; n < turnsCount; n++) {
    const stored = await store.transcript.admit({ from: "person", text: `Message ${n}`, clientMessageId: `c${n}` }, now);
    turns.admit(stored.message);
    now += 60_000;
    await turns.drive({ endsAt: Number.MAX_SAFE_INTEGER, retryCount: 0 });
  }
  expect(model.calls).toHaveLength(turnsCount);
  // What each call read after its prompt and before the message it answers: the history.
  const histories = model.calls.map((call) =>
    call.messages
      .filter((message) => message.role === "user" || message.role === "assistant")
      .slice(0, -1)
      .map(textOf),
  );
  let moves = 0;
  for (let n = 1; n < histories.length; n++) {
    const [before, after] = [histories[n - 1] ?? [], histories[n] ?? []];
    if (after[0] === before[0]) {
      expect(after.slice(0, before.length)).toEqual(before);
    } else {
      moves += 1;
    }
    expect(after.length).toBeGreaterThanOrEqual(DEFAULT_HISTORY.messages);
  }
  // Each turn adds two messages: the window moves on once every eight turns, where it used to move every turn.
  expect(moves).toBeLessThanOrEqual(Math.ceil((2 * turnsCount) / every));
  expect(moves).toBeGreaterThan(0);
});

test("a task's progress lines take no place of the window: with a line after each of the newest fifty messages, a turn still reads the newest forty of the chat's own", async () => {
  const store = memoryStore();
  const model = scriptedModel([{ text: ["Reply."] }]);
  let ids = 0;
  let now = 0;
  const host: TurnsHost<unknown> = {
    transcript: store.transcript,
    queue: store.queue,
    checkpoints: store.checkpoints,
    model: () => model.streamFn,
    tool: () => undefined,
    send: () => {},
    serialize: (task) => task(),
    turning: () => {},
    now: () => now,
    newId: () => `m${++ids}`,
    driveAt: () => {},
    routeAt: () => {},
  };
  const own: string[] = [];
  for (let n = 1; n <= 100; n++) {
    if (n % 2 === 1) {
      const admitted = await store.transcript.admit({ from: "person", text: `Earlier ${n}`, clientMessageId: `fill-${n}` }, 0);
      await store.queue.consume([admitted.message.seq]);
    } else {
      await store.transcript.commit({ from: "sylo", text: `Earlier ${n}`, messageId: `fill-${n}` }, 0);
    }
    own.push(`Earlier ${n}`);
    // a progress line after each message of the newest stretch (several tasks going at once)
    if (n > 50) {
      await store.transcript.commit({ from: "sylo", text: `So far ${n}`, messageId: `${PROGRESS_ID_PREFIX}${n}`, runId: "run-1" }, 0);
    }
  }
  const turns = new Turns(host);
  const stored = await store.transcript.admit({ from: "person", text: "Message now", clientMessageId: "now" }, 0);
  turns.admit(stored.message);
  now += 60_000;
  await turns.drive({ endsAt: Number.MAX_SAFE_INTEGER, retryCount: 0 });
  const read = (model.calls[0]?.messages ?? [])
    .filter((message) => message.role === "user" || message.role === "assistant")
    .slice(0, -1)
    .map(textOf);
  expect(read.some((text) => text.includes("So far"))).toBe(false);
  // the newest forty of the chat's own messages are all in view, as if the lines were not there
  const newest = own.slice(-DEFAULT_HISTORY.messages);
  for (const text of newest) {
    expect(read.some((each) => each.includes(text))).toBe(true);
  }
  expect(read.length).toBeGreaterThanOrEqual(DEFAULT_HISTORY.messages);
});
