import { describe, expect, it } from "vitest";

import { forgetRowSizes, knownRowSize, noteRowSize, rowKey } from "@/features/chat/held-rows";
import type { AssistantItem, ChatItem, UserItem } from "@/features/chat/store";

import { COMPACTED, choiceRequests, createStamps, itemsOf, noteOf, receiptOf, unscopedId, workingId } from "./items";
import { foldLines, type Step, type ThreadRow } from "./model";
import { DELIVERED, TO } from "./row-fixtures";

const step = (id: string, status: Step["status"]): Step => ({ id, name: "Read", detail: "a.ts", status, result: "" });
const clock = () => {
  let t = 1_000;
  return { now: () => (t += 10) };
};
const stamps = (baseline = 0) => createStamps(clock().now, baseline, 5);
const turns = (rows: readonly ThreadRow[], state: Parameters<typeof itemsOf>[1]["state"] = "waiting", baseline = 0) =>
  itemsOf(rows, { state, stamps: stamps(baseline), tools: true });
const without = (rows: readonly ThreadRow[], state: Parameters<typeof itemsOf>[1]["state"] = "waiting") => itemsOf(rows, { state, stamps: stamps() });

describe("a session's rows as the chat's own items", () => {
  it("makes the person's words a user item and carries what a send is doing", () => {
    const [sent, sending, failed] = turns([
      { kind: "you", key: "0-a", text: "one", delivery: "sent" },
      { kind: "you", key: "1-a", text: "two", delivery: "sending" },
      { kind: "you", key: "2-a", text: "three", delivery: "failed" },
    ]) as UserItem[];
    expect(sent).toMatchObject({ kind: "user", text: "one" });
    expect(sent?.delivery).toBeUndefined();
    expect(sending?.delivery).toBe("sending");
    expect(failed?.delivery).toBe("not_sent");
  });

  it("counts a row on its way from its latest try, so a Retry of an old row is not already late", () => {
    const rows: ThreadRow[] = [
      { kind: "you", key: "0-a", text: "first try", delivery: "sending" },
      { kind: "you", key: "1-a", text: "retried", delivery: "sending", since: 9_000_000 },
    ];
    const [first, retried] = turns(rows) as UserItem[];
    // the first has no later try than the clock's own first sight of it; the retried one stands at its retry, however long ago the words were first sent
    expect(first?.at).toBeLessThan(2_000);
    expect(retried?.at).toBe(9_000_000);
  });

  it("puts the work and the words it ends in into one turn, and starts the next turn at the next work", () => {
    const items = turns([
      { kind: "steps", key: "0-s", steps: [step("a", "done")] },
      { kind: "says", key: "1-t", text: "Found it.", streaming: false },
      { kind: "steps", key: "2-s", steps: [step("b", "done")] },
      { kind: "says", key: "3-t", text: "Fixed.", streaming: false },
    ]) as AssistantItem[];
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({ text: "Found it.", phase: "done" });
    expect(items[0]?.steps.map((s) => s.id)).toEqual(["a"]);
    expect(items[1]?.steps.map((s) => s.id)).toEqual(["b"]);
  });

  it("is the conversation alone unless the tool calls are asked for: no ledger, the words as they are, and the dots through a tool", () => {
    const rows: ThreadRow[] = [
      { kind: "you", key: "0-a", text: "fix it", delivery: "sent" },
      { kind: "steps", key: "1-s", steps: [step("a", "done")] },
      { kind: "says", key: "2-t", text: "Found it.", streaming: false },
      { kind: "steps", key: "3-s", steps: [step("b", "running")] },
    ];
    const items = without(rows, "working") as AssistantItem[];
    expect(items.map((it) => it.kind)).toEqual(["user", "assistant", "assistant"]);
    expect(items[1]).toMatchObject({ text: "Found it.", steps: [] });
    // the second tool is no row, and the program is at work: the dots wait at the end
    expect(items[2]).toMatchObject({ phase: "waiting" });
    expect(items.flatMap((it) => (it.kind === "assistant" ? it.steps : []))).toEqual([]);
    // asked for, the same rows draw their ledger
    expect((turns(rows, "working") as AssistantItem[]).some((it) => it.kind === "assistant" && it.steps.length > 0)).toBe(true);
  });

  it("keeps a running step working, and a failed one failed", () => {
    const [turn] = turns([{ kind: "steps", key: "0-s", steps: [step("a", "running"), step("b", "failed")] }], "working") as AssistantItem[];
    expect(turn?.phase).toBe("working");
    expect(turn?.steps.map((s) => s.state)).toEqual(["running", "failed"]);
    expect(workingId([turn as AssistantItem])).toBe(turn?.id);
  });

  it("says how long a turn worked and stops one that was ended", () => {
    const worked = turns([
      { kind: "steps", key: "0-s", steps: [step("a", "done")] },
      { kind: "done", key: "1-d", ok: true, text: "Worked 14s" },
    ]) as AssistantItem[];
    expect(worked[0]).toMatchObject({ phase: "done", workedMs: 14_000 });
    const ended = turns([
      { kind: "steps", key: "0-s", steps: [step("a", "running")] },
      { kind: "note", key: "1-n", text: "You ended this turn.", tone: "plain", mark: "ended" },
    ]) as AssistantItem[];
    expect(ended[0]).toMatchObject({ phase: "stopped", moved: true });
    expect(noteOf(ended[1] as AssistantItem)).toEqual({ text: "You ended this turn.", tone: "plain" });
  });

  it("draws a quiet line for a note and a danger line for one that failed", () => {
    const items = turns([
      { kind: "note", key: "0-n", text: "Ended.", tone: "plain" },
      { kind: "note", key: "1-n", text: "Not sent.", tone: "danger" },
    ]);
    expect(items.map((it) => noteOf(it)?.tone)).toEqual(["plain", "danger"]);
  });

  it("shows the dots for a working session that has said nothing yet, and none for a quiet one", () => {
    const dots = turns([{ kind: "you", key: "0-a", text: "go", delivery: "sent" }], "working");
    expect(dots[dots.length - 1]).toMatchObject({ phase: "waiting" });
    expect(workingId(dots)).toBe("typing");
    const quiet = turns([{ kind: "you", key: "0-a", text: "go", delivery: "sent" }], "waiting");
    expect(quiet).toHaveLength(1);
  });

  it("closes an open turn when the session waits, and leaves it open while it works", () => {
    const rows: ThreadRow[] = [{ kind: "says", key: "0-t", text: "Writing", streaming: true }];
    expect((turns(rows, "working")[0] as AssistantItem).phase).toBe("writing");
    expect((turns(rows, "waiting")[0] as AssistantItem).phase).toBe("done");
  });

  it("asks the open question as the chat's choice cards, answered by option ids", () => {
    const requests = choiceRequests("q1", [
      {
        question: "Which?",
        multi: false,
        options: [
          { label: "A", description: "first" },
          { label: "B", description: "" },
        ],
      },
    ] as never);
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({ id: "q1-0", kind: "choice", question: "Which?" });
    const items = itemsOf([], { state: "asking", stamps: stamps(), question: { id: "q1", requests, answers: { "q1-0": ["1"] } } }) as AssistantItem[];
    const card = items[items.length - 1];
    expect(card?.id).toBe("ask:q1");
    expect(card?.requests?.[0]?.answer).toMatchObject({ outcome: "done", picked: ["1"] });
  });

  it("gives what a session already held when it was opened one old time, so history never arrives", () => {
    const s = createStamps(clock().now, 2, 5);
    expect(s.seen("0-a")).toBe(5);
    expect(s.seen("1-b")).toBe(5);
    expect(s.seen("2-c")).toBeGreaterThan(5);
    expect(s.seen("first")).toBe(5);
  });

  it("keeps one time for a row however often the thread is drawn", () => {
    const s = stamps();
    expect(s.seen("3-a")).toBe(s.seen("3-a"));
    const grown = s.grew("3-a", "ab");
    expect(s.grew("3-a", "ab")).toBe(grown);
    expect(s.grew("3-a", "abc")).toBeGreaterThan(grown);
  });
});

describe("the earlier conversation of a carried-on session", () => {
  it("is all history: it never plays an arrival", () => {
    const stamp = createStamps(clock().now, 0, 5);
    expect(stamp.seen("e0-0")).toBe(5);
    expect(stamp.seen("e7-0")).toBe(5);
    expect(stamp.seen("0-0")).toBeGreaterThan(5);
  });
});

describe("the word under a message of yours, as the chat's own receipts say it", () => {
  const you = (key: string, delivery: "sent" | "sending" | "failed" = "sent"): ThreadRow => ({ kind: "you", key, text: key, delivery });
  const says = (key: string): ThreadRow => ({ kind: "says", key, text: "Found it.", streaming: false });
  const finished = (key: string): ThreadRow => ({ kind: "done", key, ok: true, text: "Finished" });
  const userOf = (rows: readonly ThreadRow[], state: Parameters<typeof itemsOf>[1]["state"] = "waiting") =>
    without(rows, state).filter((it): it is UserItem => it.kind === "user");

  it("queued: words the computer has not taken carry no receipt, and the chat's foot says Sending or Waiting for connection", () => {
    const [sending] = userOf([you("0-a", "sending")]);
    expect(sending).toMatchObject({ delivery: "sending" });
    expect(sending?.receipt).toBeUndefined();
    const [failed] = userOf([you("0-a", "failed")]);
    expect(failed).toMatchObject({ delivery: "not_sent" });
    expect(failed?.receipt).toBeUndefined();
  });

  it("delivered: words the computer took into the session say Delivered until the program starts on them", () => {
    const [taken] = userOf([you("0-a")], "working");
    expect(taken?.receipt).toBe("delivered");
    expect(taken?.delivery).toBeUndefined();
  });

  it("a message its session's owner queued or holds says nothing under it, not Delivered, until the program's line stands", () => {
    const waiting = (owner: "queued" | "held"): ThreadRow => ({ kind: "you", key: "0-a", text: "0-a", delivery: "sent", owner });
    const [held] = userOf([waiting("held")], "working");
    expect(held?.receipt).toBeUndefined();
    const [queued] = userOf([waiting("queued")], "working");
    expect(queued?.receipt).toBeUndefined();
  });

  it("read: once a later line of the program's own stands (its tool, with the tool calls hidden), the word is Read", () => {
    const [read] = userOf([you("0-a"), { kind: "steps", key: "1-s", steps: [step("a", "running")] }], "working");
    expect(read?.receipt).toBe("read");
  });

  it("is said under the newest message only, and gone once the program has answered it, as in the main chat", () => {
    const answered = userOf([you("0-a"), says("1-t"), finished("2-d"), you("3-a"), says("4-t")]);
    expect(answered.map((it) => it.receipt)).toEqual([undefined, undefined]);
    const waiting = userOf([you("0-a"), says("1-t"), finished("2-d"), you("3-a")]);
    expect(waiting.map((it) => it.receipt)).toEqual([undefined, "delivered"]);
    const twice = userOf([you("0-a"), you("1-a")]);
    expect(twice.map((it) => it.receipt)).toEqual([undefined, "delivered"]);
  });

  it("sent into a turn already running: the rest of that turn is not the program reading these words, the next turn's first line is", () => {
    const tool = (key: string): ThreadRow => ({ kind: "steps", key, steps: [step("a", "running")] });
    const receipts = (rows: readonly ThreadRow[]) => userOf(rows, "working").map((it) => it.receipt);
    // the turn running when the words were sent goes on with its own tool: not the program reading them
    expect(receipts([you("0-a"), tool("1-s"), you("2-a"), tool("3-s")])).toEqual([undefined, "delivered"]);
    // the running turn ends, and the program starts on the queued words with the next line
    expect(receipts([you("0-a"), tool("1-s"), you("2-a"), tool("3-s"), finished("4-d")])).toEqual([undefined, "delivered"]);
    expect(receipts([you("0-a"), tool("1-s"), you("2-a"), tool("3-s"), finished("4-d"), tool("5-s")])).toEqual([undefined, "read"]);
    // sent while nothing ran: the first line after it is the program on these words
    expect(receipts([you("0-a"), tool("1-s"), finished("2-d"), you("3-a"), tool("4-s")])).toEqual([undefined, "read"]);
  });

  it("is the program's later lines that make a message read, never the lines that answered the one before it", () => {
    const [first, second] = userOf([you("0-a"), says("1-t"), finished("2-d"), you("3-a")]);
    expect(first?.receipt).toBeUndefined();
    expect(second?.receipt).toBe("delivered");
    expect(receiptOf("sent", false)).toEqual({ receipt: "delivered" });
    expect(receiptOf("sent", true)).toEqual({ receipt: "read" });
    expect(receiptOf("sending", true)).toBeUndefined();
  });
});

describe("the word under a message the session took into a turn", () => {
  const taken = (key: string): ThreadRow => ({ kind: "you", key, text: key, delivery: "sent", taken: true });
  const you = (key: string): ThreadRow => ({ kind: "you", key, text: key, delivery: "sent" });
  const tool = (key: string): ThreadRow => ({ kind: "steps", key, steps: [step("a", "running")] });
  const finished = (key: string): ThreadRow => ({ kind: "done", key, ok: true, text: "Finished" });
  const receipts = (rows: readonly ThreadRow[]) => without(rows, "working").flatMap((it) => (it.kind === "user" ? [it.receipt] : []));

  it("is Read as soon as its line stands, in a transcript that never has a finished line (a session of the person's own)", () => {
    expect(receipts([taken("0-0"), tool("1-0"), taken("2-0")])).toEqual([undefined, "read"]);
    expect(receipts([taken("0-0")])).toEqual(["read"]);
  });

  it("stays Delivered for a send that has no line yet, and keeps the tail rule for a run's rows", () => {
    expect(receipts([taken("0-0"), tool("1-0"), you("sent-a")])).toEqual([undefined, "delivered"]);
    expect(receipts([you("0-0"), tool("1-0"), you("sent-a"), tool("2-0")])).toEqual([undefined, "delivered"]);
    expect(receipts([you("0-0"), tool("1-0"), you("sent-a"), tool("2-0"), finished("3-0"), tool("4-0")])).toEqual([undefined, "read"]);
  });

  it("is the same item before and after the line lands: the id and the time do not change, so nothing remounts", () => {
    const photo = { id: "p".repeat(22), kind: "image" as const, name: "p.webp", mime: "image/webp", size: 10 };
    const t = clock();
    const kept = createStamps(t.now, 2, 5);
    const sentRow = { id: "x1", text: "What is this?", after: 2, to: TO, state: DELIVERED, attachments: [photo] };
    const before = itemsOf(foldLines(["says: Ready.", "says: Hi."], { harness: "claude", working: true, sent: [sentRow] }), {
      state: "working",
      stamps: kept,
      scope: "s",
    });
    const landedLines = [
      "says: Ready.",
      "says: Hi.",
      "you said: What is this?\u2028\u2028The person attached these in Sylo. They are saved on this computer, so read them if they help:\u2028- /w/a.webp (picture)",
    ];
    const after = itemsOf(foldLines(landedLines, { harness: "claude", working: true, taken: [{ line: 2, block: 0, id: "x1", attachments: [photo] }] }), {
      state: "working",
      stamps: kept,
      scope: "s",
    });
    const pick = (list: readonly ChatItem[]) => list.find((it): it is UserItem => it.kind === "user");
    expect(pick(after)?.id).toBe(pick(before)?.id);
    expect(pick(after)?.at).toBe(pick(before)?.at);
    expect(pick(before)?.receipt).toBe("delivered");
    expect(pick(after)).toMatchObject({ receipt: "read", text: "What is this?", attachments: [photo] });
  });
});

describe("a move's takeover prompt", () => {
  const prompt =
    "You were moved from Sylo RS at 10:00. These were running and were stopped by the move:\n1. a shell: sleep 120\nRestart each exactly as it was.";
  const you = (key: string, text: string, mark?: "moved"): ThreadRow => ({ kind: "you", key, text, delivery: "sent", ...(mark === undefined ? {} : { mark }) });

  it("is one quiet line saying how many tasks restart, never the prompt, and a bubble the person typed stays theirs", () => {
    const items = itemsOf([you("0-a", prompt, "moved"), you("sent-x", prompt, "moved")], { state: "working", stamps: stamps(), tools: false });
    const line = items[0];
    expect(line && noteOf(line)).toEqual({ text: "Moved here; restarting 1 task", tone: "plain" });
    expect(JSON.stringify(items[0])).not.toContain("Restart each");
    expect(items[1]?.kind).toBe("user");
  });

  it("is read from the host's mark and never from its words: the same words with no mark stay the person's", () => {
    const [bubble] = itemsOf([you("0-a", prompt)], { state: "working", stamps: stamps(), tools: false });
    expect(bubble?.kind).toBe("user");
  });
});

describe("a compaction", () => {
  const summary =
    "This session is being continued from a previous conversation that ran out of context. The summary below covers the earlier portion of the conversation.\n\nSummary:\n1. Primary Request and Intent: fix the sync bug.";
  const you = (key: string, text: string, mark?: "compaction"): ThreadRow => ({
    kind: "you",
    key,
    text,
    delivery: "sent",
    ...(mark === undefined ? {} : { mark }),
  });
  const says = (key: string): ThreadRow => ({ kind: "says", key, text: "Found it.", streaming: false });

  it("is one small centred Compacted line, not a message of the person's with the whole prompt in it", () => {
    const items = without([you("0-a", "Fix it"), says("1-t"), you("2-a", summary, "compaction"), says("3-t")]);
    expect(items.map((it) => it.kind)).toEqual(["user", "assistant", "assistant", "assistant"]);
    const line = items[2];
    expect(line && noteOf(line)).toEqual({ text: COMPACTED, tone: "plain" });
    expect(items.some((it) => it.kind === "user" && it.text.includes("ran out of context"))).toBe(false);
    expect(JSON.stringify(items)).not.toContain("Primary Request");
  });

  it("closes the turn before it, and is no message of the person's: the next line of the program is not 'reading' it", () => {
    const rows: ThreadRow[] = [
      you("0-a", "Fix it"),
      { kind: "steps", key: "1-s", steps: [step("a", "running")] },
      you("2-a", summary, "compaction"),
      you("3-a", "Go on"),
    ];
    const [first, last] = itemsOf(rows, { state: "working", stamps: stamps(), tools: false }).filter((it): it is UserItem => it.kind === "user");
    expect(first?.receipt).toBeUndefined();
    expect(last?.receipt).toBe("delivered");
  });

  it("the host's own marker row reads the same, by its mark and not its words", () => {
    const [line] = without([{ kind: "note", key: "0-n", text: "Anything the host writes", tone: "plain", mark: "compaction" }]);
    expect(line && noteOf(line)).toEqual({ text: COMPACTED, tone: "plain" });
    const [plain] = without([{ kind: "note", key: "0-n", text: "Compacted", tone: "plain" }]);
    expect(plain && noteOf(plain)).toEqual({ text: "Compacted", tone: "plain" });
  });

  it("keeps words that read like a compaction a bubble of the person's when the host did not mark them", () => {
    for (const text of ["Compacted", "[compacted]", summary]) {
      const items = without([you("sent-abc", text), you("2-a", text)]);
      expect(items.map((it) => it.kind)).toEqual(["user", "user"]);
      expect(items.map((it) => (it.kind === "user" ? it.text : ""))).toEqual([text, text]);
    }
  });

  it("never turns a sent- bubble into the Compacted line, even when it is marked", () => {
    const items = without([you("sent-abc", summary, "compaction")]);
    expect(items.map((it) => it.kind)).toEqual(["user"]);
  });
});

describe("rows of two sessions", () => {
  const rows: ThreadRow[] = [
    { kind: "you", key: "0-0", text: "Hello", delivery: "sent" },
    { kind: "says", key: "1-0", text: "Hi.", streaming: false },
  ];
  it("share no id when each is scoped to its session: a row's key is its place in its own lines, `0-0` in every session", () => {
    const a = itemsOf(rows, { state: "waiting", stamps: stamps(), scope: "session-a" });
    const b = itemsOf(rows, { state: "waiting", stamps: stamps(), scope: "session-b" });
    const plain = itemsOf(rows, { state: "waiting", stamps: stamps() });
    expect(plain.map((it) => it.id)).toEqual(["0-0", "1-0"]);
    expect(a.map((it) => it.id)).toEqual(["0-0@session-a", "1-0@session-a"]);
    expect(a.some((it) => b.some((other) => other.id === it.id))).toBe(false);
    // the session's own stores keep their own ids
    expect(a.map((it) => unscopedId(it.id))).toEqual(["0-0", "1-0"]);
    expect(unscopedId("sent-abc@s-1")).toBe("sent-abc");
    expect(unscopedId("0-0")).toBe("0-0");
  });

  it("do not borrow each other's measured heights (the list's cache is one for the app, keyed by the row's id)", () => {
    forgetRowSizes();
    const [first] = itemsOf(rows, { state: "waiting", stamps: stamps(), scope: "session-a" });
    const [other] = itemsOf(rows, { state: "waiting", stamps: stamps(), scope: "session-b" });
    if (!first || !other) throw new Error("no rows");
    noteRowSize(rowKey(first, 5), 321, 400);
    expect(knownRowSize(first, 5)).toBe(321);
    expect(knownRowSize(other, 5)).toBeUndefined();
    forgetRowSizes();
  });
});
