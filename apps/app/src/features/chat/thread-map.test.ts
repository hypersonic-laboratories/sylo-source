import type { CardFrame, PresenceFrame } from "@sylo/protocol/client/frames";
import type { Run } from "@sylo/protocol/client/session";
import { describe, expect, test, vi } from "vitest";

import type { ChatSnapshot, ChatStore } from "@/core/chat/store";
import type { StepView, ThreadItem } from "@/core/chat/thread";
import type { PresenceSnapshot } from "@/presence/store";
import { LEGACY_SPLIT_UNTIL } from "./legacy-split";
import { answerLive, attach, endLive, liveChat, sendLive, showThread } from "./live-chat";
import { oldestNeed } from "./need-find";
import type { Placed } from "./noted/live";
import type { NotedReceipt } from "./noted/receipt";
import { MARKDOWN_DUMP, ONE_BLOCK } from "./one-bubble.fixtures";
import { openAsks } from "./open-asks";
import { rowFor } from "./open-message-find";
import { repliedRow } from "./replied";
import { messageIdOf, replyInput } from "./reply";
import type { AssistantItem, ChatItem } from "./store";
import {
  type ChatNeeds,
  isWaiting,
  landedSyloReaction,
  landedWords,
  legacyReactions,
  mainReplySeq,
  newMemo,
  presenceOf as presenceFor,
  receiptsShown,
  recordAnswer,
  SETTLE_MS,
  settledPresence,
  shareItems,
  sideThreads,
  syloReactions,
  TYPING_GRACE_MS,
  tellSyloReaction,
  threadItems,
  WAITING_ID,
  writingKeys,
} from "./thread-map";

const NOW = 1_800_000_000_000;

function snapshot(patch: Partial<ChatSnapshot> = {}): ChatSnapshot {
  return {
    items: [],
    documents: [],
    steps: [],
    deletedMessages: [],
    presence: undefined,
    runs: [],
    cards: [],
    settledCards: new Set(),
    answeredCards: new Map(),
    approvals: [],
    approvalReceipts: [],
    routineCards: [],
    confirmCards: [],
    signinAsks: [],
    routineReceipts: [],
    routines: undefined,
    routinesPausing: new Map(),
    routinesRenewing: new Set(),
    status: { kind: "connecting", attempt: 1 },
    isOpen: true,
    isOutdated: false,
    isReplying: false,
    notice: undefined,
    profile: undefined,
    appsRecord: undefined,
    hubStatus: undefined,
    prefsView: undefined,
    prefsHeld: undefined,
    erasing: [],
    erased: [],
    erasures: new Map(),
    historyLagging: false,
    history: {
      window: undefined,
      more: { before: false, after: false },
      exhausted: new Set(),
      opened: new Set(),
      holds: () => true,
      reading: false,
      connection: 1,
    },
    hasSynced: true,
    isRestored: false,
    isSynced: true,
    keepsThreads: true,
    isSyncHeld: false,
    threads: new Map(),
    threadChanges: new Map(),
    hosts: [],
    ...patch,
  };
}

const person = (key: string, text: string, status: "sending" | "sent" | "not_sent" = "sent", at?: number, thread?: string, seq?: number): ThreadItem => ({
  kind: "person",
  key,
  text,
  status,
  ...(at === undefined ? null : { at }),
  ...(thread === undefined ? null : { thread }),
  ...(seq === undefined ? null : { seq }),
});
const sylo = (key: string, text: string, isStreaming = false, at?: number, thread?: string, seq?: number): ThreadItem => ({
  kind: "sylo",
  key,
  text,
  isStreaming,
  ...(at === undefined ? null : { at }),
  ...(thread === undefined ? null : { thread }),
  ...(seq === undefined ? null : { seq }),
});
const presence = (state: PresenceFrame["state"], label?: string): PresenceFrame => ({
  type: "presence",
  state,
  since: NOW - 500,
  ...(label ? { label } : null),
});
const card = (cardId: string, title = "Which time?"): CardFrame => ({
  type: "card",
  cardId,
  kind: "choice",
  state: "open",
  title,
  options: [
    { id: "a", label: "7 pm" },
    { id: "b", label: "8 pm" },
  ],
  multiple: false,
});
/** What the chat's badge counts (store `waitingCount`): the open asks over the rows. */
const waitingCount = (items: readonly ChatItem[]): number => items.reduce((sum, it) => sum + (it.kind === "assistant" ? openAsks(it).length : 0), 0);
const asked = (cardId: string, thread: string, title = "Which table?"): CardFrame => ({ ...card(cardId, title), thread });
const run = (runId: string, title: string, label?: string): Run => ({ runId, title, state: "running", startedAt: 0, ...(label ? { label } : null) });
const searching = (stepId: string, state: "running" | "done" = "running", label = "Searching for flights"): StepView => ({
  stepId,
  state,
  kind: "search",
  label,
  startedAt: NOW - 100,
});

describe("threadItems", () => {
  test("your messages and your Sylo's are items in order, each Sylo message a finished reply of its own", () => {
    const { items, activeTurnId } = threadItems(
      snapshot({
        items: [person("p:1", "Hi", "sent", NOW - 3000), sylo("s:1", "Hello!", false, NOW - 2000), sylo("s:2", "How can I help?", false, NOW - 1000)],
      }),
      newMemo(),
      NOW,
    );
    expect(items.map((it) => [it.kind, it.id])).toEqual([
      ["user", "p:1"],
      ["assistant", "s:1"],
      ["assistant", "s:2"],
    ]);
    const second = items[2] as AssistantItem;
    expect(second).toMatchObject({ text: "How can I help?", textDone: true, phase: "done", completedAt: NOW - 1000, workedMs: null, steps: [] });
    expect(activeTurnId).toBeNull();
  });

  test("a note from another chat is a row of your Sylo's that keeps its id, and a task's message keeps its run", () => {
    const note = sylo("note-1", "from main\nAsk about the window seat", false, NOW - 2000);
    const said = { ...sylo("s:2", "Which account?", false, NOW - 1000), runId: "run-side" };
    const { items } = threadItems(snapshot({ items: [note, said] }), newMemo(), NOW);
    expect(items.map((it) => [it.kind, it.id, (it as AssistantItem).runId])).toEqual([
      ["assistant", "note-1", undefined],
      ["assistant", "s:2", "run-side"],
    ]);
  });

  test("one message of ten paragraphs, headings and a rule is one row and one reply, whatever its markdown structure", () => {
    const dump = Array.from({ length: 10 }, (_p, i) => `## Part ${i + 1}\n\nWords of part ${i + 1}.`).join("\n\n");
    const text = `Straight dump:\n\n---\nname: audit\n---\n\n# Audit\n\n${dump}`;
    const { items } = threadItems(snapshot({ items: [person("p:1", "Dump it", "sent", NOW - 3000), sylo("s:1", text, false, NOW - 2000)] }), newMemo(), NOW);
    expect(items.map((it) => [it.kind, it.id])).toEqual([
      ["user", "p:1"],
      ["assistant", "s:1"],
    ]);
    expect((items[1] as AssistantItem).text).toBe(text);
  });

  test("one stored message of a full markdown dump, finished or streaming, is one assistant row, as written; a block in it is still the same row", () => {
    for (const isStreaming of [false, true]) {
      for (const text of [MARKDOWN_DUMP, `${MARKDOWN_DUMP}\n\n${ONE_BLOCK}\n\nWant me to hold it?`]) {
        const { items } = threadItems(
          snapshot({
            items: [person("p:1", "Can you give me a raw dump of your audit skill?", "sent", NOW - 3000), sylo("s:1", text, isStreaming, NOW - 2000)],
          }),
          newMemo(),
          NOW,
        );
        expect(
          items.map((it) => [it.kind, it.id]),
          `streaming ${isStreaming}`,
        ).toEqual([
          ["user", "p:1"],
          ["assistant", "s:1"],
        ]);
        expect((items[1] as AssistantItem).text).toBe(text);
      }
    }
  });

  test("a message on its way or refused says so, and one with no time of its own keeps the moment it was first seen", () => {
    const memo = newMemo();
    const first = threadItems(snapshot({ items: [person("p:1", "Hi", "sending"), person("p:2", "Hey", "not_sent", NOW - 10)] }), memo, NOW);
    expect(first.items[0]).toMatchObject({ delivery: "sending", at: NOW });
    expect(first.items[1]).toMatchObject({ delivery: "not_sent", at: NOW - 10 });
    const later = threadItems(snapshot({ items: [person("p:1", "Hi", "sending")] }), memo, NOW + 5000);
    expect(later.items[0]).toMatchObject({ at: NOW });
    const sent = threadItems(snapshot({ items: [person("p:1", "Hi", "sent", NOW + 100)] }), memo, NOW + 6000);
    expect(sent.items[0]).not.toHaveProperty("delivery");
  });

  test("a voice message keeps its length and clip on the row, and a typed one carries none", () => {
    const spoken = {
      ...(person("p:1", "Move my dentist to Thursday", "sent", NOW - 1000) as Extract<ThreadItem, { kind: "person" }>),
      voice: { ms: 4200, clip: "clip-1" },
    };
    const typed = person("p:2", "Thanks", "sent", NOW - 500);
    const { items } = threadItems(snapshot({ items: [spoken, typed] }), newMemo(), NOW);
    expect(items[0]).toMatchObject({ kind: "user", text: "Move my dentist to Thursday", voice: { ms: 4200, clip: "clip-1" } });
    expect(items[1]).not.toHaveProperty("voice");
  });

  test("a message being written is the active reply, still writing", () => {
    const { items, activeTurnId } = threadItems(
      snapshot({ items: [person("p:1", "Hi", "sent", NOW - 1000), sylo("s:9", "Let me", true)], presence: presence("thinking") }),
      newMemo(),
      NOW,
    );
    expect(activeTurnId).toBe("s:9");
    expect(items.at(-1)).toMatchObject({ id: "s:9", text: "Let me", textDone: false, phase: "writing", completedAt: null });
    expect(items.some((it) => it.id === WAITING_ID)).toBe(false);
  });

  test("your message waiting here keeps the dots while another chat's turn writes, or another chat was sent a message since", () => {
    type Mine = Extract<ThreadItem, { kind: "person" }>;
    const mine = (receipt: Mine["receipt"], extra: Partial<Mine> = {}): ThreadItem => ({
      ...(person("p:1", "Is my 3pm moved?", "sent", NOW - 3000, undefined, 1) as Mine),
      receipt,
      ...extra,
    });
    const yours = mine("delivered");
    const sideAsk = (receipt: Mine["receipt"]): ThreadItem => ({ ...(person("p:2", "Plan a trip", "sent", NOW - 1000, "side-1", 2) as Mine), receipt });
    const elsewhere = [sideAsk("delivered"), sylo("s:9", "Looking at", true, undefined, "side-1")];
    const waiting = (items: readonly ThreadItem[]) => threadItems(snapshot({ items, presence: presence("thinking") }), newMemo(), NOW).items.at(-1);
    expect(waiting([yours, ...elsewhere])).toMatchObject({ phase: "waiting" });
    // read: the model started on it, in a turn of its own; the other chat's words still stream
    expect(waiting([mine("read"), ...elsewhere])).toMatchObject({ phase: "waiting" });
    // the other chat shows its own reply being written, never this chat's dots
    const side = threadItems(snapshot({ items: [yours, ...elsewhere], presence: presence("thinking") }), newMemo(), NOW, "side-1").items;
    expect(side.filter((it) => it.kind === "assistant" && it.phase === "waiting")).toEqual([]);
    // not yet with your Sylo, answered with a reaction, or your Sylo idle: no dots
    expect(waiting([mine("sent"), ...elsewhere])).toMatchObject({ id: "p:1" });
    expect(waiting([mine("delivered", { syloReaction: "👍" }), ...elsewhere])).toMatchObject({ id: "p:1" });
    expect(threadItems(snapshot({ items: [yours, ...elsewhere], presence: presence("idle") }), newMemo(), NOW).items.at(-1)).toMatchObject({ id: "p:1" });
    // read, and a later message of another chat was read since: its turn ended with no words, and the dots belong to the newer turn
    expect(waiting([mine("read"), sideAsk("read"), ...elsewhere.slice(1)])).toMatchObject({ id: "p:1" });
  });

  test("an answered side chat shows no dots under its finished reply while the main chat's message still waits", () => {
    type Mine = Extract<ThreadItem, { kind: "person" }>;
    const yours: ThreadItem = { ...(person("p:1", "Is my 3pm moved?", "sent", NOW - 3000, undefined, 1) as Mine), receipt: "delivered" };
    // the side chat's message came after yours and its reply has landed: it is the newest message of any chat, and your Sylo is still busy
    const side: ThreadItem = { ...(person("p:2", "Plan a trip", "sent", NOW - 2000, "side-1", 2) as Mine), receipt: "read" };
    const items = [yours, side, sylo("s:9", "Here is a plan.", false, NOW - 1000, "side-1", 3)];
    const snap = snapshot({ items, presence: presence("thinking") });
    const inSide = threadItems(snap, newMemo(), NOW, "side-1").items;
    expect(inSide.filter((it) => it.kind === "assistant" && it.phase === "waiting")).toEqual([]);
    expect(inSide.at(-1)).toMatchObject({ serverId: "s:9", phase: "done" });
    expect(threadItems(snap, newMemo(), NOW).items.at(-1)).toMatchObject({ phase: "waiting" });
  });

  test("the first message your Sylo writes grows out of the reply in waiting: one row from the dots to its words", () => {
    const memo = newMemo();
    const asked = [person("p:1", "Hi", "sent", NOW - 1000)];
    const thinking = threadItems(snapshot({ items: asked, presence: presence("thinking") }), memo, NOW);
    const row = thinking.items.at(-1)?.id;
    expect(row).toEqual(expect.stringMatching(/^sylo:waiting:/));

    const writing = threadItems(snapshot({ items: [...asked, sylo("s:9", "Let me", true)], presence: presence("thinking") }), memo, NOW + 5);
    expect(writing.items.at(-1)).toMatchObject({ id: row, serverId: "s:9", text: "Let me", phase: "writing" });
    expect(writing.activeTurnId).toBe(row);

    const landed = threadItems(
      snapshot({ items: [...asked, sylo("s:9", "Let me know.", false, NOW + 10)], presence: presence("idle"), cards: [card("c1")] }),
      memo,
      NOW + 20,
    );
    expect(landed.items.at(-1)).toMatchObject({ id: row, serverId: "s:9", text: "Let me know.", phase: "done" });
    expect((landed.items.at(-1) as AssistantItem).requests?.[0]?.request.id).toBe("c1");
    expect(landed.activeTurnId).toBeNull();

    const again = threadItems(snapshot({ items: [...asked, sylo("s:9", "Let me know.", false, NOW + 10)], presence: presence("thinking") }), memo, NOW + 30);
    expect(again.items.map((it) => it.id)).toEqual(["p:1", row, expect.stringMatching(/^sylo:waiting:/)]);
    expect(again.items.at(-1)?.id).not.toBe(row);
  });

  test("a reply in waiting right under your Sylo's own message says so, so its dots can wait a beat; after yours it doesn't", () => {
    const yours = threadItems(snapshot({ items: [person("p:1", "Hi", "sent", NOW - 1000)], presence: presence("thinking") }), newMemo(), NOW);
    expect(yours.items.at(-1)).toMatchObject({ phase: "waiting", afterSylo: false });
    const between = snapshot({
      items: [person("p:1", "Hi", "sent", NOW - 1000), sylo("s:1", "First, the times.", false, NOW - 500)],
      presence: presence("thinking"),
    });
    expect(threadItems(between, newMemo(), NOW).items.at(-1)).toMatchObject({ phase: "waiting", afterSylo: true });
  });

  test("while your Sylo thinks with nothing written, a reply in waiting stands at the end; its errands are the steps it's on", () => {
    const thinking = threadItems(snapshot({ items: [person("p:1", "Book a table", "sent", NOW - 1000)], presence: presence("thinking") }), newMemo(), NOW);
    expect(thinking.activeTurnId).toEqual(expect.stringMatching(/^sylo:waiting:/));
    expect(thinking.items.at(-1)).toMatchObject({
      id: expect.stringMatching(/^sylo:waiting:/),
      phase: "waiting",
      text: "",
      textDone: false,
      firstEventAt: null,
      steps: [],
    });

    const working = threadItems(
      snapshot({
        items: [person("p:1", "Book a table", "sent", NOW - 1000)],
        presence: presence("working"),
        runs: [run("r1", "Booking a table", "Checking times")],
      }),
      newMemo(),
      NOW,
    );
    expect(working.items.at(-1)).toMatchObject({
      id: expect.stringMatching(/^sylo:waiting:/),
      phase: "waiting",
      steps: [],
    });
  });

  test("no reply in waiting while the connection is closed or your Sylo is idle", () => {
    expect(threadItems(snapshot({ presence: presence("thinking"), isOpen: false }), newMemo(), NOW).items).toEqual([]);
    expect(threadItems(snapshot({ presence: presence("idle") }), newMemo(), NOW).items).toEqual([]);
  });

  test("an open question sits under the latest reply and stays there when more come", () => {
    const memo = newMemo();
    const asked = threadItems(snapshot({ items: [sylo("s:1", "A few options:", false, NOW - 1000)], cards: [card("c1")] }), memo, NOW);
    expect((asked.items[0] as AssistantItem).requests).toEqual([
      {
        request: {
          kind: "choice",
          id: "c1",
          question: "Which time?",
          options: [
            { id: "a", label: "7 pm" },
            { id: "b", label: "8 pm" },
          ],
          multi: false,
        },
        at: NOW,
      },
    ]);
    const more = threadItems(
      snapshot({ items: [sylo("s:1", "A few options:", false, NOW - 1000), sylo("s:2", "Take your time.", false, NOW)], cards: [card("c1")] }),
      memo,
      NOW + 10,
    );
    expect((more.items[0] as AssistantItem).requests?.[0]?.request.id).toBe("c1");
    expect((more.items[1] as AssistantItem).requests).toBeUndefined();
  });

  test("a question that arrives while messages are held is not pinned under the one before them: it waits and takes its place under the latest", () => {
    const memo = newMemo();
    const shown = [sylo("s:1", "Let me ask.", false, NOW - 1000)];
    // the message the card belongs to is still held (the snapshot is the paced one, `holding` set): the card must not settle under s:1
    const held = threadItems(snapshot({ items: shown, cards: [card("c1")] }), memo, NOW, null, undefined, undefined, true);
    expect((held.items[0] as AssistantItem).requests).toBeUndefined();
    expect(held.items.flatMap((it) => (it.kind === "assistant" ? (it.requests ?? []) : []))).toEqual([]);
    const both = [...shown, sylo("s:2", "Which time?", false, NOW)];
    const out = threadItems(snapshot({ items: both, cards: [card("c1")] }), memo, NOW + 10);
    expect((out.items[0] as AssistantItem).requests).toBeUndefined();
    expect((out.items[1] as AssistantItem).requests?.[0]?.request.id).toBe("c1");
    // and it stays there when more come
    const more = threadItems(snapshot({ items: [...both, sylo("s:3", "Bye.", false, NOW + 20)], cards: [card("c1")] }), memo, NOW + 30);
    expect((more.items[1] as AssistantItem).requests?.[0]?.request.id).toBe("c1");
  });

  test("a question asked before the turn has any words of its own stands after the message that asked it, never above it under the last turn's reply", () => {
    const memo = newMemo();
    const before = [person("p:1", "Hi", "sent", NOW - 3000), sylo("s:1", "Hello!", false, NOW - 2000)];
    const asking = [...before, person("p:2", "Give me two options for dinner as buttons", "sent", NOW - 500)];
    // the model's first act is the question: it is open, and there is no reply of this turn yet (the dots stand in its place)
    const open = threadItems(snapshot({ items: asking, presence: presence("thinking"), cards: [card("c1", "Which way?")] }), memo, NOW);
    expect(open.items.map((it) => it.kind)).toEqual(["user", "assistant", "user", "assistant"]);
    expect((open.items[1] as AssistantItem).requests).toBeUndefined();
    const dots = open.items[3] as AssistantItem;
    expect(isWaiting(dots.id)).toBe(true);
    expect(dots.requests?.[0]?.request.id).toBe("c1");
    // its words come: the reply grows out of the dots, so the question is under the words that introduce it, below the message that asked
    const words = threadItems(
      snapshot({ items: [...asking, sylo("s:2", "Both on the card.", true, NOW + 10)], presence: presence("thinking"), cards: [card("c1", "Which way?")] }),
      memo,
      NOW + 20,
    );
    expect(words.items.map((it) => it.kind)).toEqual(["user", "assistant", "user", "assistant"]);
    expect((words.items[1] as AssistantItem).requests).toBeUndefined();
    expect((words.items[3] as AssistantItem).requests?.[0]?.request.id).toBe("c1");
    expect(memo.homes.get("c1")).toBe((words.items[3] as AssistantItem).id);
  });

  test("a question answered before its turn writes any words keeps its receipt in that turn, never at the end of the chat below later messages", () => {
    const memo = newMemo();
    const asking = [person("p:1", "Give me two options as buttons", "sent", NOW - 500)];
    threadItems(snapshot({ items: asking, presence: presence("thinking"), cards: [card("c1", "Which way?")] }), memo, NOW);
    recordAnswer(memo, card("c1"), { outcome: "done", at: NOW + 1, picked: ["a"] }, NOW + 1);
    // nothing written and nothing waiting: the receipt stands right after the message that asked
    const bare = threadItems(snapshot({ items: asking, settledCards: new Set(["c1"]) }), memo, NOW + 2);
    expect(bare.items.map((it) => it.kind)).toEqual(["user", "assistant"]);
    // the turn writes (its own id: not the dots'), then later turns come: the receipt is on the turn's reply, and nothing is added at the end
    const later = [
      ...asking,
      sylo("s:1", "Picked.", false, NOW + 10),
      person("p:2", "ok", "sent", NOW + 20),
      sylo("s:2", "Fine.", false, NOW + 30),
      person("p:3", "more", "sent", NOW + 40),
      sylo("s:3", "Done.", false, NOW + 50),
    ];
    const out = threadItems(snapshot({ items: later, settledCards: new Set(["c1"]) }), memo, NOW + 60);
    expect(out.items.map((it) => it.id)).toEqual(["p:1", "s:1", "p:2", "s:2", "p:3", "s:3"]);
    expect((out.items[1] as AssistantItem).requests?.[0]?.request.id).toBe("c1");
    expect(out.items.slice(2).some((it) => it.kind === "assistant" && (it.requests?.length ?? 0) > 0)).toBe(false);
  });

  test("deleting the message that asked leaves the receipt where it settled: on the turn's reply once that is written, never at the end of the chat", () => {
    const memo = newMemo();
    const asking = [sylo("s:0", "Hi", false, NOW - 3000), person("p:1", "Give me two options as buttons", "sent", NOW - 500)];
    threadItems(snapshot({ items: asking, presence: presence("thinking"), cards: [card("c1", "Which way?")] }), memo, NOW);
    recordAnswer(memo, card("c1"), { outcome: "done", at: NOW + 1, picked: ["a"] }, NOW + 1);
    const written = [...asking, sylo("s:1", "Picked.", false, NOW + 10), person("p:2", "ok", "sent", NOW + 20), sylo("s:2", "Fine.", false, NOW + 30)];
    const settled = new Set(["c1"]);
    const before = threadItems(snapshot({ items: written, settledCards: settled }), memo, NOW + 40);
    expect(before.items.map((it) => it.id)).toEqual(["s:0", "p:1", "s:1", "p:2", "s:2"]);
    expect((before.items[2] as AssistantItem).requests?.[0]?.request.id).toBe("c1");
    // the person deletes the message that asked: the receipt stays on the reply it stood on
    const gone = written.filter((it) => it.key !== "p:1");
    const after = threadItems(snapshot({ items: gone, settledCards: settled }), memo, NOW + 50);
    expect(after.items.map((it) => it.id)).toEqual(["s:0", "s:1", "p:2", "s:2"]);
    expect((after.items[1] as AssistantItem).requests?.[0]?.request.id).toBe("c1");
    expect((after.items[3] as AssistantItem).requests).toBeUndefined();
  });

  test("deleting the message that asked, when the turn wrote nothing, keeps the receipt where the question was seen: never below the messages that came after", () => {
    const memo = newMemo();
    const asking = [sylo("s:0", "Hi", false, NOW - 3000), person("p:1", "Give me two options as buttons", "sent", NOW - 500)];
    threadItems(snapshot({ items: asking, presence: presence("thinking"), cards: [card("c1", "Which way?")] }), memo, NOW);
    recordAnswer(memo, card("c1"), { outcome: "done", at: NOW + 1, picked: ["a"] }, NOW + 1);
    const later = [...asking, person("p:2", "ok", "sent", NOW + 20), sylo("s:2", "Fine.", false, NOW + 30)];
    const settled = new Set(["c1"]);
    const gone = later.filter((it) => it.key !== "p:1");
    const out = threadItems(snapshot({ items: gone, settledCards: settled }), memo, NOW + 50);
    expect(out.items.at(-1)?.id).toBe("s:2");
    expect(out.items.map((it) => it.id).slice(0, 1)).toEqual(["s:0"]);
    const at = out.items.findIndex((it) => (it.kind === "assistant" ? (it.requests?.length ?? 0) : 0) > 0);
    expect(at).toBeGreaterThan(-1);
    expect(at).toBeLessThan(out.items.findIndex((it) => it.id === "p:2"));
  });

  test.each([
    ["the device clock 10 minutes ahead of the server's", 600_000],
    ["the device clock 10 minutes behind the server's", -600_000],
    ["the same clock", 0],
  ])(
    "the receipt of a question whose asking message was deleted, with a turn that wrote nothing, stands after the row that came before it (%s)",
    (_name, skew) => {
      const memo = newMemo();
      // the server stamps the items; the device reads its own clock (`now`), so the two differ by the skew
      const device = (at: number) => at + skew;
      const asking = [
        sylo("s:-1", "Earlier", false, NOW - 5000),
        sylo("s:0", "Hi", false, NOW - 3000),
        person("p:1", "Give me two options as buttons", "sent", NOW - 500),
      ];
      threadItems(snapshot({ items: asking, presence: presence("thinking"), cards: [card("c1", "Which way?")] }), memo, device(NOW));
      recordAnswer(memo, card("c1"), { outcome: "done", at: device(NOW + 1), picked: ["a"] }, device(NOW + 1));
      const later = [...asking, person("p:2", "ok", "sent", NOW + 20), sylo("s:2", "Fine.", false, NOW + 30), person("p:3", "more", "sent", NOW + 40)];
      const settled = new Set(["c1"]);
      // seen while the asking message is there, then the person deletes it
      threadItems(snapshot({ items: later, settledCards: settled }), memo, device(NOW + 45));
      const gone = later.filter((it) => it.key !== "p:1");
      const out = threadItems(snapshot({ items: gone, settledCards: settled }), memo, device(NOW + 50));
      const ids = out.items.map((it) => it.id);
      const receipt = out.items.findIndex((it) => it.kind === "assistant" && (it.requests?.length ?? 0) > 0 && it.id !== "s:2");
      // right after the row that stood before the deleted message: not at the end, not at the top
      expect(ids[receipt - 1]).toBe("s:0");
      expect(ids.slice(receipt + 1)).toEqual(["p:2", "s:2", "p:3"]);
      // and the row before it going too leaves it after the one before that
      const fewer = gone.filter((it) => it.key !== "s:0");
      const again = threadItems(snapshot({ items: fewer, settledCards: settled }), memo, device(NOW + 60));
      const at = again.items.findIndex((it) => it.kind === "assistant" && (it.requests?.length ?? 0) > 0 && it.id !== "s:2");
      expect(again.items[at - 1]?.id).toBe("s:-1");
    },
  );

  describe("the receipt of a question whose asking message is gone stands by the server's order, not by a window of remembered rows", () => {
    // forty rows before the asking message, each with the server's seq (client protocol, rule 18); the asking message is seq 100
    const history = Array.from({ length: 40 }, (_, i) =>
      i % 2 === 0
        ? sylo(`s:h${i}`, `Earlier ${i}`, false, NOW - 90_000 + i, undefined, i + 1)
        : person(`p:h${i}`, `Hi ${i}`, "sent", NOW - 90_000 + i, undefined, i + 1),
    );
    const ask = (rows: ThreadItem[]) => {
      const memo = newMemo();
      const asking = [...rows, person("p:ask", "Give me two options as buttons", "sent", NOW - 500, undefined, 100)];
      threadItems(snapshot({ items: asking, presence: presence("thinking"), cards: [card("c1", "Which way?")] }), memo, NOW);
      recordAnswer(memo, card("c1"), { outcome: "done", at: NOW + 1, picked: ["a"] }, NOW + 1);
      const settled = new Set(["c1"]);
      // seen once with the asking message there, as every render before the delete is
      const later = [...asking, person("p:2", "ok", "sent", NOW + 20, undefined, 101), sylo("s:2", "Fine.", false, NOW + 30, undefined, 102)];
      threadItems(snapshot({ items: later, settledCards: settled }), memo, NOW + 45);
      return { memo, later, settled };
    };
    const receiptAt = (out: ReturnType<typeof threadItems>) =>
      out.items.findIndex((it) => it.kind === "assistant" && (it.requests?.length ?? 0) > 0 && it.id !== "s:2" && !it.id.startsWith("s:h"));

    test("every row that stood before it is gone but the oldest few: it is still after the last of the rows the server put before the message, not above all of them", () => {
      const { memo, later, settled } = ask(history);
      // the person deletes the asking message, and the rows around it are gone from the list too (a window that moved): all but the first four remain
      const gone = later.filter((it) => it.key !== "p:ask" && (!it.key.match(/^[sp]:h/) || history.findIndex((h) => h.key === it.key) < 4));
      const out = threadItems(snapshot({ items: gone, settledCards: settled }), memo, NOW + 50);
      const ids = out.items.map((it) => it.id);
      const receipt = receiptAt(out);
      expect(receipt).toBeGreaterThan(0);
      expect(ids.slice(0, receipt)).toEqual(["s:h0", "p:h1", "s:h2", "p:h3"]);
      expect(ids.slice(receipt + 1)).toEqual(["p:2", "s:2"]);
    });

    test("the same when the asking message was the first row of a window the list has loaded: nothing is left behind it to remember", () => {
      const { memo, later, settled } = ask(history);
      // a later render holds only a window that starts at the asking message
      const windowOnly = later.filter((it) => !it.key.match(/^[sp]:h/));
      threadItems(snapshot({ items: windowOnly, settledCards: settled }), memo, NOW + 46);
      const gone = windowOnly.filter((it) => it.key !== "p:ask");
      const out = threadItems(snapshot({ items: gone, settledCards: settled }), memo, NOW + 50);
      // with no row loaded before it the receipt is before the rows that came after it, never below them
      const ids = out.items.map((it) => it.id);
      expect(ids.slice(receiptAt(out) + 1)).toEqual(["p:2", "s:2"]);
      // and the window sliding back to hold the older rows puts it after the last of them
      const wider = gone.concat(history).sort((x, y) => (x.key.match(/^[sp]:h/) ? 0 : 1) - (y.key.match(/^[sp]:h/) ? 0 : 1));
      const back = threadItems(snapshot({ items: wider, settledCards: settled }), memo, NOW + 55);
      const backIds = back.items.map((it) => it.id);
      expect(backIds[receiptAt(back) - 1]).toBe("p:h39");
    });

    test("a message with no seq yet (a send the server has not stored) keeps the rows before it until its seq arrives, then the seq", () => {
      const rows = history.slice(0, 6);
      const memo = newMemo();
      const asking = [...rows, person("p:ask", "Two options as buttons", "sending", NOW - 500)];
      threadItems(snapshot({ items: asking, presence: presence("thinking"), cards: [card("c1", "Which way?")] }), memo, NOW);
      recordAnswer(memo, card("c1"), { outcome: "done", at: NOW + 1, picked: ["a"] }, NOW + 1);
      expect(memo.answered.get("c1")?.stand.afterSeq).toBeUndefined();
      expect(memo.answered.get("c1")?.stand.behind?.[0]).toBe("p:h5");
      const settled = new Set(["c1"]);
      // acknowledged: its seq is now known, and the receipt keeps it
      const stored = [...rows, person("p:ask", "Two options as buttons", "sent", NOW - 500, undefined, 7)];
      threadItems(snapshot({ items: stored, settledCards: settled }), memo, NOW + 10);
      expect(memo.answered.get("c1")?.stand.afterSeq).toBe(7);
      expect(memo.answered.get("c1")?.stand.behind).toBeUndefined();
      const out = threadItems(snapshot({ items: rows.slice(0, 3), settledCards: settled }), memo, NOW + 20);
      expect(out.items.map((it) => it.id).slice(0, 4)).toEqual(["s:h0", "p:h1", "s:h2", out.items[3].id]);
      expect(out.items[3].kind === "assistant" && (out.items[3].requests?.length ?? 0) > 0).toBe(true);
    });
  });

  test("a question asked with no dots standing either (the turn's presence idle) is still drawn after the person's message", () => {
    const memo = newMemo();
    const asking = [sylo("s:1", "Hello!", false, NOW - 2000), person("p:2", "Which of these?", "sent", NOW - 500)];
    const out = threadItems(snapshot({ items: asking, cards: [card("c1")] }), memo, NOW);
    const at = out.items.findIndex((it) => it.kind === "assistant" && (it.requests?.length ?? 0) > 0);
    expect(at).toBeGreaterThan(out.items.findIndex((it) => it.kind === "user"));
    expect(memo.homes.has("c1")).toBe(false);
  });

  test("a question answered here keeps its receipt under its message after your Sylo closes it", () => {
    const memo = newMemo();
    const asking = snapshot({ items: [sylo("s:1", "Which?", false, NOW - 1000)], cards: [card("c1")] });
    threadItems(asking, memo, NOW);
    recordAnswer(memo, card("c1"), { outcome: "done", at: NOW + 1, picked: ["a"] }, NOW + 1);
    const closed = threadItems(snapshot({ items: [sylo("s:1", "Which?", false, NOW - 1000)], settledCards: new Set(["c1"]) }), memo, NOW + 2);
    expect((closed.items[0] as AssistantItem).requests).toEqual([
      { request: expect.objectContaining({ id: "c1" }), at: NOW, answer: { outcome: "done", at: NOW + 1, picked: ["a"] } },
    ]);
  });

  test("a side chat's question sits in that side chat and in no other chat: not in the main chat's rows, nor in its count of what needs you", () => {
    const items = [
      sylo("s:main", "Anything else?", false, NOW - 2000),
      sylo("s:side", "Which table for Friday?", false, NOW - 1000, "side-1"),
      sylo("s:other", "Another chat.", false, NOW - 500, "side-2"),
    ];
    const snap = snapshot({ items, cards: [asked("c-side", "side-1")] });
    const rows = (thread: string | null) => threadItems(snap, newMemo(), NOW, thread).items;
    expect(waitingCount(rows(null))).toBe(0);
    expect(oldestNeed(rows(null))).toBeNull();
    expect(waitingCount(rows("side-2"))).toBe(0);
    expect(waitingCount(rows("side-1"))).toBe(1);
    const side = rows("side-1");
    expect(side.map((it) => it.id)).toEqual(["s:side"]);
    expect((side[0] as AssistantItem).requests?.[0]?.request).toMatchObject({ id: "c-side", question: "Which table?" });
    expect(oldestNeed(side)).toMatchObject({ kind: "ask", ask: { source: "A question" } });
  });

  test("a side chat's answer on its way stands in that side chat, and so do the dots that wait for it", () => {
    const items = [
      sylo("s:main", "Anything else?", false, NOW - 2000),
      sylo("s:side", "Which table?", false, NOW - 1000, "side-1"),
      person("p:answer", "Friday", "sending", NOW, "side-1"),
    ];
    const snap = snapshot({ items, presence: presence("thinking") });
    const rows = (thread: string | null) => threadItems(snap, newMemo(), NOW, thread).items;
    expect(rows(null).map((it) => it.id)).toEqual(["s:main"]);
    expect(rows("side-1").map((it) => it.id)).toEqual(["s:side", "p:answer", expect.stringMatching(/^sylo:waiting:/)]);
  });

  test("a question in a side chat the person can't open shows in the chat on screen, where it can be answered", () => {
    // side-9 is no chat the conversation holds (no message of it, none kept): nobody can open it
    const items = [sylo("s:main", "Anything else?", false, NOW - 2000), sylo("s:side", "Another chat.", false, NOW - 1000, "side-1")];
    const snap = snapshot({ items, cards: [asked("c-gone", "side-9")] });
    expect(waitingCount(threadItems(snap, newMemo(), NOW, null).items)).toBe(1);
    expect(waitingCount(threadItems(snap, newMemo(), NOW, "side-1").items)).toBe(1);
    // an erased chat is as unreachable: its question is answered where the person is
    const erased = snapshot({ items, cards: [asked("c-side", "side-1")], erased: ["side-1"] });
    expect(waitingCount(threadItems(erased, newMemo(), NOW, null).items)).toBe(1);
    const listed = snapshot({ items, cards: [asked("c-side", "side-1")] });
    expect(waitingCount(threadItems(listed, newMemo(), NOW, null).items)).toBe(0);
  });

  test("a question drawn here only because its chat couldn't be opened is pinned to nothing: it takes its own chat's message once that chat is there", () => {
    const memo = newMemo();
    const main = sylo("s:main", "Anything else?", false, NOW - 2000);
    const early = snapshot({ items: [main], cards: [asked("c-late", "side-1")] });
    // drawn in the chat on screen, under its latest reply
    const first = threadItems(early, memo, NOW, null).items;
    expect((first[0] as AssistantItem).requests?.map((r) => r.request.id)).toEqual(["c-late"]);
    expect(memo.homes.has("c-late")).toBe(false);
    // the chat appears: the question moves to it, under its own message, and the main chat is left clear
    const side = sylo("s:side", "Which table for Friday?", false, NOW - 1000, "side-1");
    const later = snapshot({ items: [main, side], cards: [asked("c-late", "side-1")] });
    expect(threadItems(later, memo, NOW + 1, null).items.flatMap((it) => (it.kind === "assistant" ? (it.requests ?? []) : []))).toEqual([]);
    const inSide = threadItems(later, memo, NOW + 1, "side-1").items;
    expect(inSide.map((it) => it.id)).toEqual(["s:side"]);
    expect((inSide[0] as AssistantItem).requests?.map((r) => r.request.id)).toEqual(["c-late"]);
    expect(memo.homes.get("c-late")).toBe("s:side");
  });

  test("the receipt of an answer goes when the answer is refused: the card is open again, and only that is drawn", () => {
    const memo = newMemo();
    const items = [sylo("s:1", "Which?", false, NOW - 1000)];
    threadItems(snapshot({ items, cards: [card("c1", "Which?")] }), memo, NOW);
    recordAnswer(memo, card("c1", "Which?"), { outcome: "done", at: NOW + 1, picked: ["a"] }, NOW + 1);
    const settled = threadItems(snapshot({ items, settledCards: new Set(["c1"]) }), memo, NOW + 2).items;
    expect((settled[0] as AssistantItem).requests?.map((r) => r.answer?.outcome)).toEqual(["done"]);
    // refused: the store lets the card go from the settled set and lists it open again
    const refused = threadItems(snapshot({ items, cards: [card("c1", "Which?")] }), memo, NOW + 3).items;
    expect((refused[0] as AssistantItem).requests?.map((r) => [r.request.id, r.answer?.outcome ?? null])).toEqual([["c1", null]]);
  });

  test("the main chat's question stays in the main chat, a side chat's own sits beside it, and neither shows in the other", () => {
    const items = [sylo("s:main", "Which day?", false, NOW - 2000), sylo("s:side", "Which table?", false, NOW - 1000, "side-1")];
    const snap = snapshot({ items, cards: [card("c-main", "Which day?"), asked("c-side", "side-1")] });
    const memo = newMemo();
    const main = threadItems(snap, memo, NOW, null).items;
    const side = threadItems(snap, memo, NOW, "side-1").items;
    expect(main.flatMap((it) => (it.kind === "assistant" ? (it.requests ?? []).map((r) => r.request.id) : []))).toEqual(["c-main"]);
    expect(side.flatMap((it) => (it.kind === "assistant" ? (it.requests ?? []).map((r) => r.request.id) : []))).toEqual(["c-side"]);
  });

  test("a question answered in a side chat keeps its receipt there and never turns up as a row in the main chat", () => {
    const memo = newMemo();
    const items = [sylo("s:main", "Hello.", false, NOW - 2000), sylo("s:side", "Which table?", false, NOW - 1000, "side-1")];
    threadItems(snapshot({ items, cards: [asked("c-side", "side-1")] }), memo, NOW, "side-1");
    recordAnswer(memo, asked("c-side", "side-1"), { outcome: "done", at: NOW + 1, picked: ["a"] }, NOW + 1);
    const closed = snapshot({ items, settledCards: new Set(["c-side"]) });
    const side = threadItems(closed, memo, NOW + 2, "side-1").items;
    expect((side[0] as AssistantItem).requests).toEqual([
      { request: expect.objectContaining({ id: "c-side" }), at: NOW, answer: { outcome: "done", at: NOW + 1, picked: ["a"] } },
    ]);
    const main = threadItems(closed, memo, NOW + 2, null).items;
    expect(main.map((it) => it.id)).toEqual(["s:main"]);
    expect((main[0] as AssistantItem).requests).toBeUndefined();
  });

  test("a question that closes unanswered stays under its message, told closed, instead of vanishing (the lunch question lost after a reply in words)", () => {
    const memo = newMemo();
    const items = [sylo("s:1", "Where for lunch?", false, NOW - 1000)];
    threadItems(snapshot({ items, cards: [card("c1", "Where for lunch?")] }), memo, NOW);
    // your Sylo closes it (idle, restart, a newer question, words in the chat): no longer open, and this device never answered it
    const closed = threadItems(snapshot({ items }), memo, NOW + 2).items;
    expect((closed[0] as AssistantItem).requests).toEqual([
      { request: expect.objectContaining({ id: "c1" }), at: NOW, answer: { outcome: "expired", at: NOW + 2 } },
    ]);
    // it stays where it was asked: the receipt of a side chat's question is that side chat's alone
    const side = [sylo("s:main", "Hello.", false, NOW - 2000), sylo("s:side", "Which table?", false, NOW - 1000, "side-1")];
    const sideMemo = newMemo();
    threadItems(snapshot({ items: side, cards: [asked("c-side", "side-1")] }), sideMemo, NOW, "side-1");
    const gone = snapshot({ items: side });
    expect((threadItems(gone, sideMemo, NOW + 2, "side-1").items[0] as AssistantItem).requests?.[0]?.answer?.outcome).toBe("expired");
    expect((threadItems(gone, sideMemo, NOW + 2, null).items[0] as AssistantItem).requests).toBeUndefined();
  });

  test("a question answered on this device is not told closed when it closes, and one still open is not either", () => {
    const memo = newMemo();
    const items = [sylo("s:1", "Which?", false, NOW - 1000)];
    threadItems(snapshot({ items, cards: [card("c1", "Which?")] }), memo, NOW);
    expect(
      ((threadItems(snapshot({ items, cards: [card("c1", "Which?")] }), memo, NOW + 1).items[0] as AssistantItem).requests ?? []).map(
        (r) => r.answer?.outcome ?? null,
      ),
    ).toEqual([null]);
    recordAnswer(memo, card("c1", "Which?"), { outcome: "done", at: NOW + 2, picked: ["a"] }, NOW + 2);
    const closed = threadItems(snapshot({ items, settledCards: new Set(["c1"]) }), memo, NOW + 3).items;
    expect((closed[0] as AssistantItem).requests?.map((r) => r.answer?.outcome)).toEqual(["done"]);
  });

  test("a question answered on another device shows what was chosen, not the closed notice; one closed unanswered still shows the notice", () => {
    const memo = newMemo();
    const items = [sylo("s:1", "Which?", false, NOW - 1000)];
    threadItems(snapshot({ items, cards: [card("c1", "Which?"), card("c2", "Which else?")] }), memo, NOW);
    // the laptop answered c1 (your Sylo's `answered` frame names the choice); c2 was closed unanswered; this device settled neither
    const after = threadItems(snapshot({ items, answeredCards: new Map([["c1", ["a"]]]) }), memo, NOW + 2).items;
    const requests = (after[0] as AssistantItem).requests ?? [];
    expect(requests.map((r) => [r.request.id, r.answer?.outcome, r.answer?.picked ?? null])).toEqual([
      ["c1", "done", ["a"]],
      ["c2", "expired", null],
    ]);
    // and it stays so on the next snapshot
    const later = threadItems(snapshot({ items, answeredCards: new Map([["c1", ["a"]]]) }), memo, NOW + 3).items;
    expect((later[0] as AssistantItem).requests?.map((r) => r.answer?.outcome)).toEqual(["done", "expired"]);
  });

  test("a gap in the thread shows nothing", () => {
    const gap: ThreadItem = { kind: "gap", key: "g:1", missing: 3 } as ThreadItem;
    expect(threadItems(snapshot({ items: [gap, sylo("s:1", "Hi", false, NOW)] }), newMemo(), NOW).items.map((it) => it.id)).toEqual(["s:1"]);
  });
});

describe("the beat after your Sylo's message lands", () => {
  const asked = [person("p:1", "Tips for sleeping better?", "sent", NOW - 1000)];
  const thinking = (items: ThreadItem[], patch: Partial<ChatSnapshot> = {}) =>
    snapshot({ items: [...asked, ...items], presence: presence("thinking"), ...patch });
  /** A memo that saw s:1 being written; the snapshot where it lands is the caller's. */
  function written() {
    const memo = newMemo();
    const writing = threadItems(thinking([sylo("s:1", "First, keep a", true)]), memo, NOW - 50);
    expect(writing.items.some((it) => isWaiting(it.id))).toBe(false);
    return memo;
  }

  test("mid-reply, the reply in waiting holds back a beat, the message that landed still the active reply, then comes", () => {
    const memo = written();
    const landed = thinking([sylo("s:1", "First, keep a schedule.", false, NOW)]);
    const beat = threadItems(landed, memo, NOW);
    expect(beat.items.map((it) => it.id)).toEqual(["p:1", "s:1"]);
    expect(beat.activeTurnId).toBe("s:1");
    expect(beat.recheckAt).toBe(NOW + TYPING_GRACE_MS);
    expect(threadItems(landed, memo, NOW + TYPING_GRACE_MS - 1).items.some((it) => isWaiting(it.id))).toBe(false);

    const after = threadItems(landed, memo, NOW + TYPING_GRACE_MS);
    expect(after.items.at(-1)).toMatchObject({ id: expect.stringMatching(/^sylo:waiting:/), phase: "waiting", afterSylo: true });
    expect(after.activeTurnId).toBe(after.items.at(-1)?.id);
    expect(after).not.toHaveProperty("recheckAt");
  });

  test("a first message that grew out of the dots stays the active reply in the beat under the dots' row", () => {
    const memo = newMemo();
    const row = threadItems(thinking([]), memo, NOW - 100).items.at(-1)?.id;
    threadItems(thinking([sylo("s:1", "First, keep a", true)]), memo, NOW - 50);
    const landed = thinking([sylo("s:1", "First, keep a schedule.", false, NOW)]);
    const beat = threadItems(landed, memo, NOW);
    expect(beat.items.map((it) => it.id)).toEqual(["p:1", row]);
    expect(beat.activeTurnId).toBe(row);
    const after = threadItems(landed, memo, NOW + TYPING_GRACE_MS);
    expect(after.items.map((it) => it.id)).toEqual(["p:1", row, expect.stringMatching(/^sylo:waiting:/)]);
    expect(after.items.at(-1)?.id).not.toBe(row);
  });

  test("its next message in the beat is a reply of its own, and the active one", () => {
    const memo = written();
    threadItems(thinking([sylo("s:1", "First, keep a schedule.", false, NOW)]), memo, NOW);
    const next = threadItems(thinking([sylo("s:1", "First, keep a schedule.", false, NOW), sylo("s:2", "Second", true)]), memo, NOW + 40);
    expect(next.items.map((it) => it.id)).toEqual(["p:1", "s:1", "s:2"]);
    expect(next.activeTurnId).toBe("s:2");
    expect(next).not.toHaveProperty("recheckAt");
  });

  test("a step that starts in the beat ends it at once: the dots stand, and no step is drawn", () => {
    const memo = written();
    const stepping = threadItems(thinking([sylo("s:1", "Let me look.", false, NOW)], { steps: [searching("step-1")] }), memo, NOW + 10);
    expect(stepping.items.at(-1)).toMatchObject({ id: expect.stringMatching(/^sylo:waiting:/), phase: "waiting", steps: [] });
    expect(stepping).not.toHaveProperty("recheckAt");
  });

  test("a task working meanwhile is a helper: the thread shows no line for it, in the beat or after", () => {
    const memo = written();
    const landed = [sylo("s:1", "On it.", false, NOW)];
    threadItems(thinking(landed, { runs: [run("r1", "Finding flights")] }), memo, NOW);
    const working = thinking(landed, { presence: presence("working"), runs: [run("r1", "Finding flights")] });
    expect(threadItems(working, memo, NOW + 10).items.some((it) => isWaiting(it.id))).toBe(false);
    expect(threadItems(working, memo, NOW + TYPING_GRACE_MS).items.some((it) => isWaiting(it.id))).toBe(false);
  });

  test("the reply's end never shows the dots", () => {
    const memo = written();
    const landed = [sylo("s:1", "Sleep well.", false, NOW)];
    expect(threadItems(thinking(landed), memo, NOW).items.some((it) => isWaiting(it.id))).toBe(false);
    const ended = threadItems(thinking(landed, { presence: presence("idle") }), memo, NOW + 5);
    expect(ended.items.map((it) => it.id)).toEqual(["p:1", "s:1"]);
    expect(ended.activeTurnId).toBeNull();
    expect(ended).not.toHaveProperty("recheckAt");
  });

  test("messages that arrive whole (a replay) don't hold the dots back, nor does your message after one", () => {
    const replayed = threadItems(thinking([sylo("s:1", "First, keep a schedule.", false, NOW)]), newMemo(), NOW);
    expect(replayed.items.at(-1)).toMatchObject({ id: expect.stringMatching(/^sylo:waiting:/), afterSylo: true });

    const memo = written();
    threadItems(thinking([sylo("s:1", "First, keep a schedule.", false, NOW)]), memo, NOW);
    const yours = threadItems(thinking([sylo("s:1", "First, keep a schedule.", false, NOW), person("p:2", "And naps?", "sending")]), memo, NOW + 50);
    expect(yours.items.at(-1)).toMatchObject({ id: expect.stringMatching(/^sylo:waiting:/), afterSylo: false });
    expect(yours.activeTurnId).toBe(yours.items.at(-1)?.id);
  });

  test("a turn that starts after the last one ended shows its dots at once", () => {
    const memo = written();
    const landed = [sylo("s:1", "Sleep well.", false, NOW)];
    threadItems(thinking(landed), memo, NOW);
    threadItems(thinking(landed, { presence: presence("idle") }), memo, NOW + 5);
    expect(threadItems(thinking(landed), memo, NOW + 10).items.at(-1)).toMatchObject({ id: expect.stringMatching(/^sylo:waiting:/) });
  });
});

describe("holding messages back a beat (./pacing)", () => {
  const idle = (items: ThreadItem[]) => snapshot({ items, presence: presence("idle") });

  test("stands the dots at the end while a message is held, though your Sylo is idle, and takes them away when it shows", () => {
    const memo = newMemo();
    const holding = threadItems(idle([sylo("a", "Hi, I'm Sylo.")]), memo, NOW, null, undefined, undefined, true);
    expect(holding.items.map((it) => it.id)).toEqual(["a", expect.stringMatching(/^sylo:waiting:/)]);
    expect(holding.items.at(-1)).toMatchObject({ phase: "waiting", afterSylo: true });
    expect(holding.activeTurnId).toBe(holding.items.at(-1)?.id);

    const shown = threadItems(idle([sylo("a", "Hi, I'm Sylo."), sylo("b", "To do that, I need a couple of things.")]), memo, NOW + 900);
    expect(shown.items.map((it) => it.id)).toEqual(["a", "b"]);
    expect(shown.activeTurnId).toBeNull();
  });

  test("keeps the same dots row while it holds, and never waits out the beat after a landed message", () => {
    const memo = newMemo();
    const first = threadItems(idle([sylo("a", "One")]), memo, NOW, null, undefined, undefined, true);
    const again = threadItems(idle([sylo("a", "One"), sylo("b", "Two")]), memo, NOW + 900, null, undefined, undefined, true);
    expect(again.items.at(-1)?.id).toBe(first.items.at(-1)?.id);
    expect(again).not.toHaveProperty("recheckAt");
  });

  test("shows no dots when nothing is held and your Sylo is idle", () => {
    expect(threadItems(idle([sylo("a", "One")]), newMemo(), NOW).items.map((it) => it.id)).toEqual(["a"]);
  });
});

describe("shareItems", () => {
  test("only the rows that changed are new: the reply growing, never your messages or finished replies, nor anything on a presence change", () => {
    const memo = newMemo();
    const base = [person("p:1", "Hi", "sent", NOW - 3000), sylo("s:1", "Hello!", false, NOW - 2000)];
    const at = (text: string, state: PresenceFrame["state"], now: number) =>
      threadItems(snapshot({ items: [...base, sylo("s:2", text, true)], presence: presence(state) }), memo, now).items;
    const first = at("Let", "thinking", NOW);
    const grown = shareItems(first, at("Let me", "thinking", NOW + 50));
    expect(grown[0]).toBe(first[0]);
    expect(grown[1]).toBe(first[1]);
    expect(grown[2]).not.toBe(first[2]);
    expect(grown[2]).toMatchObject({ text: "Let me", textAt: NOW + 50 });
    const presenceOnly = shareItems(grown, at("Let me", "working", NOW + 90));
    expect(presenceOnly[2]).toBe(grown[2]);
  });
});

describe("landedWords", () => {
  test("a message being written here is read out once it lands whole; replayed history and other threads aren't", () => {
    const was = writingKeys(snapshot({ items: [sylo("s:1", "Let", true), sylo("s:2", "Over", true, undefined, "side-1")] }));
    expect([...was]).toEqual(["s:1", "s:2"]);
    const landed = snapshot({
      items: [sylo("s:0", "Earlier.", false, NOW - 1000), sylo("s:1", "Let me look.", false, NOW), sylo("s:2", "Over here.", false, NOW, "side-1")],
    });
    expect(landedWords(landed, was, null)).toEqual(["Let me look."]);
    expect(landedWords(landed, was, "side-1")).toEqual(["Over here."]);
    expect(landedWords(landed, writingKeys(landed), null)).toEqual([]);
  });
});

describe("threads", () => {
  const conversation = [
    person("p:1", "Hi", "sent", NOW - 5000),
    sylo("s:1", "Hello!", false, NOW - 4000, undefined, 2),
    person("p:2", "Which dentists take my insurance?", "sent", NOW - 3000, "side-1"),
    sylo("s:2", "Two of them do.", false, NOW - 2000, "side-1", 4),
    person("p:3", "Thanks", "sent", NOW - 1000),
  ];

  test("each screen shows one thread: the main chat, or one side chat", () => {
    expect(threadItems(snapshot({ items: conversation }), newMemo(), NOW).items.map((it) => it.id)).toEqual(["p:1", "s:1", "p:3"]);
    expect(threadItems(snapshot({ items: conversation }), newMemo(), NOW, "side-1").items.map((it) => it.id)).toEqual(["p:2", "s:2"]);
    expect(threadItems(snapshot({ items: conversation }), newMemo(), NOW, "side-2").items).toEqual([]);
  });

  test("the reply in waiting stands in the thread of the newest message, and nowhere else", () => {
    const asking = snapshot({ items: [...conversation, person("p:4", "One more", "sent", NOW - 500, "side-1")], presence: presence("thinking") });
    expect(threadItems(asking, newMemo(), NOW, "side-1").items.at(-1)?.id).toEqual(expect.stringMatching(/^sylo:waiting:/));
    expect(threadItems(asking, newMemo(), NOW).items.some((it) => isWaiting(it.id))).toBe(false);
    const writingInSide = snapshot({ items: [...conversation, sylo("s:3", "Let me", true, undefined, "side-1")], presence: presence("thinking") });
    expect(threadItems(writingInSide, newMemo(), NOW).items.some((it) => isWaiting(it.id))).toBe(false);
    expect(threadItems(writingInSide, newMemo(), NOW, "side-1").activeTurnId).toBe("s:3");
  });

  test("a task working in the background is not a line in any thread: the helpers icon carries it", () => {
    const tasks = [{ ...run("r1", "Comparing prices"), thread: "side-1" }, run("r2", "Booking a table")];
    const working = snapshot({ items: conversation, presence: presence("working"), runs: tasks });
    for (const thread of [null, "side-1", "side-2"] as const) {
      const shown = threadItems(working, newMemo(), NOW, thread ?? undefined).items;
      const lines = shown.flatMap((it) => ("steps" in it ? it.steps : [])).map((s) => s.id);
      expect(lines).not.toContain("r1");
      expect(lines).not.toContain("r2");
    }
  });

  test("a message of yours waiting for its answer still shows the dots while a task works, without a line for the task", () => {
    const asked = snapshot({ items: [person("p:1", "Book a table", "sent", NOW - 1000)], presence: presence("working"), runs: [run("r1", "Finding flights")] });
    expect(threadItems(asked, newMemo(), NOW).items.at(-1)).toMatchObject({ id: expect.stringMatching(/^sylo:waiting:/), phase: "waiting", steps: [] });
  });

  test("a task that waits on you isn't work: your Sylo answering you meanwhile shows its dots, not the task", () => {
    const waiting: Run = { ...run("r1", "Finding flights"), state: "waiting" };
    const answering = snapshot({ items: [...conversation, sylo("s:3", "Which day?", false, NOW - 500)], presence: presence("thinking"), runs: [waiting] });
    const asked = { ...answering, items: [...answering.items, person("p:4", "What's the time?", "sent", NOW - 10)] };
    expect(threadItems(asked, newMemo(), NOW).items.at(-1)).toMatchObject({ id: expect.stringMatching(/^sylo:waiting:/), phase: "waiting", steps: [] });
    const elsewhere = { ...asked, items: [...asked.items, person("p:5", "Over here", "sent", NOW - 5, "side-1")] };
    expect(threadItems(elsewhere, newMemo(), NOW).items.some((it) => isWaiting(it.id))).toBe(false);
  });

  test("lists each side thread once, by its first words and its newest reply, and the main chat's newest reply apart", () => {
    expect(sideThreads(snapshot({ items: conversation }), newMemo(), NOW)).toEqual([
      { id: "side-1", firstText: "Which dentists take my insurance?", firstAt: NOW - 3000, lastAt: NOW - 2000, lastReplySeq: 4 },
    ]);
    expect(mainReplySeq(snapshot({ items: conversation }))).toBe(2);
  });
});

describe("steps", () => {
  const view = (stepId: string, state: "running" | "done", extra = {}) => ({
    stepId,
    state,
    kind: "read" as const,
    label: "Reading example.com",
    site: "example.com",
    startedAt: NOW - 900,
    ...(state === "done" ? { endedAt: NOW - 400 } : null),
    ...extra,
  });

  test("the reply in waiting is the dots while the turn takes steps: none is drawn in the thread", () => {
    const asking = snapshot({ items: [person("p:1", "Is it open?", "sent", NOW - 1000)], presence: presence("working"), steps: [view("step-1", "running")] });
    expect(threadItems(asking, newMemo(), NOW).items.at(-1)).toMatchObject({
      id: expect.stringMatching(/^sylo:waiting:/),
      phase: "waiting",
      firstEventAt: null,
      steps: [],
    });
  });

  test("a reply carries no steps: they are on its task's detail", () => {
    const reply: ThreadItem = { kind: "sylo", key: "s:1", text: "It opens at 9.", isStreaming: false, at: NOW, seq: 3, steps: [view("step-1", "done")] };
    const replied = snapshot({ items: [reply] });
    expect(threadItems(replied, newMemo(), NOW).items[0]).toMatchObject({ startedAt: NOW, steps: [] });
  });
});

/** `presenceFor` with what the chat's own rows and asks hold: by default something waits in this chat, so `needs-you` reads as it does in a chat that owns the ask. */
const presenceOf = (snap: ChatSnapshot, needs: ChatNeeds = { asks: snap.cards.length, rows: true }) => presenceFor(snap, needs);

describe("presenceOf", () => {
  test("each presence state as the hedgehog shows it", () => {
    expect(presenceOf(snapshot({ presence: presence("thinking") }))).toMatchObject({ activity: { label: "Thinking", thinking: true }, podState: "working" });
    expect(presenceOf(snapshot({ presence: presence("working"), runs: [run("r1", "Booking a table")] }))).toMatchObject({
      activity: { label: "Booking a table", reading: false },
      podState: "working",
    });
    expect(presenceOf(snapshot({ presence: presence("making", "Drafting the email") }))).toMatchObject({ activity: { label: "Drafting the email" } });
    expect(presenceOf(snapshot({ presence: presence("needs-you"), cards: [card("c1"), card("c2")] }))).toMatchObject({
      activity: null,
      pendingApprovals: 2,
      approvalKind: "other",
    });
    expect(presenceOf(snapshot({ presence: presence("sleeping") }))).toMatchObject({ activity: null, podState: "sealed" });
    expect(presenceOf(snapshot({ presence: presence("idle") }))).toMatchObject({ activity: null, podState: "awake", pendingApprovals: 0 });
  });

  test("needs-you is for every chat at once, but a chat shows it only when an ask or a row of its own waits: a side chat's ask is no hand up in Main", () => {
    const snap = snapshot({ presence: presence("needs-you") });
    expect(presenceFor(snap, { asks: 0, rows: false })).toMatchObject({
      activity: null,
      pendingApprovals: 0,
      lastReplyNeedsApproval: false,
      podState: "awake",
    });
    expect(presenceFor(snap, { asks: 2, rows: false })).toMatchObject({ pendingApprovals: 2, approvalKind: "other", lastReplyNeedsApproval: true });
    expect(presenceFor(snap, { asks: 0, rows: true })).toMatchObject({ pendingApprovals: 1, lastReplyNeedsApproval: true });
  });

  test("thinking shows the thinking pose only until your Sylo starts something or writes", () => {
    const since = NOW - 500;
    expect(presenceOf(snapshot({ presence: presence("thinking") }))).toMatchObject({ activity: { label: "Thinking", thinking: true }, podState: "working" });
    const stepping = presenceOf(snapshot({ presence: presence("thinking"), steps: [searching("step-1", "done", "Read the reviews"), searching("step-2")] }));
    expect(stepping).toMatchObject({ activity: { label: "Searching for flights" }, podState: "working" });
    expect(stepping.activity).not.toHaveProperty("thinking");
    const writing = presenceOf(snapshot({ presence: presence("thinking"), items: [sylo("s:1", "Let me", true)] }));
    expect(writing.activity).toEqual({ label: "Writing", reading: false, turn: true });
    const between = presenceOf(snapshot({ presence: presence("thinking"), items: [sylo("s:1", "First, keep a schedule.", false, since + 1)] }));
    expect(between.activity).toEqual({ label: "Working on it", reading: false, turn: true });
    const before = presenceOf(snapshot({ presence: presence("thinking"), items: [sylo("s:0", "Earlier.", false, since)] }));
    expect(before.activity).toEqual({ label: "Thinking", reading: false, turn: true, thinking: true });
  });

  test("work after the turn (a task, a command) is the presence's, not the turn's: no `turn` on it", () => {
    for (const state of ["working", "making"] as const) {
      const after = presenceOf(snapshot({ presence: presence(state, "Working in the browser"), runs: [run("r1", "Lisbon hotels")] }));
      expect(after.activity).toMatchObject({ label: "Working in the browser" });
      expect(after.activity).not.toHaveProperty("turn");
    }
  });

  test("a turn waiting on the person's answer on their Mac says so, over the Mac step it waits in", () => {
    const step = { ...searching("step-1"), kind: "device" as const, label: "Sending a message in Messages from your Mac" };
    const waiting = presenceOf(snapshot({ presence: presence("thinking", "Waiting for you on your Mac"), steps: [step] }));
    expect(waiting).toMatchObject({ activity: { label: "Waiting for you on your Mac" }, podState: "working" });
    // once answered, the label goes and the step says what it does
    expect(presenceOf(snapshot({ presence: presence("thinking"), steps: [step] })).activity?.label).toBe("Sending a message in Messages from your Mac");
  });

  test("a restart's quick reconnect isn't offline; a failed retry is", () => {
    const closed = (status: ChatSnapshot["status"]) => presenceOf(snapshot({ isOpen: false, status })).isOffline;
    expect(closed({ kind: "retrying", attempt: 1, delayMs: 250, wasOpened: true })).toBe(false);
    expect(closed({ kind: "connecting", attempt: 2 })).toBe(false);
    expect(closed({ kind: "retrying", attempt: 2, delayMs: 1000, wasOpened: false })).toBe(true);
    expect(closed({ kind: "connecting", attempt: 3 })).toBe(true);
    expect(closed({ kind: "no_credentials", reason: "signed_out" })).toBe(true);
    expect(closed({ kind: "wrong_protocol" })).toBe(true);
    expect(presenceOf(snapshot({ isOpen: true, status: { kind: "retrying", attempt: 4, delayMs: 2000, wasOpened: true } })).isOffline).toBe(false);
  });

  test("a phone that can't reach its Sylo is offline whatever the connection is doing, and a restart's reconnect still isn't", () => {
    const down = (isOpen: boolean, status: ChatSnapshot["status"]) => presenceOf(snapshot({ isOpen, status, isLinkDown: true })).isOffline;
    // the first retry and the first reconnect would not be: the link is what says it
    expect(down(false, { kind: "retrying", attempt: 1, delayMs: 500, wasOpened: true })).toBe(true);
    expect(down(false, { kind: "connecting", attempt: 1 })).toBe(true);
    // an open socket gone quiet
    expect(down(true, { kind: "connecting", attempt: 1 })).toBe(true);
    // stopped (the app in the background) is never offline
    expect(down(false, { kind: "stopped" })).toBe(false);
    // the link up again: back to the attempts' own rule
    expect(presenceOf(snapshot({ isOpen: false, status: { kind: "retrying", attempt: 1, delayMs: 500, wasOpened: true } })).isOffline).toBe(false);
  });

  test("offline only once the connection has dropped or can't sign in, never while it first connects", () => {
    expect(presenceOf(snapshot({ isOpen: false }))).toMatchObject({ isOffline: false });
    expect(presenceOf(snapshot({ isOpen: false, status: { kind: "retrying", attempt: 2, delayMs: 1000, wasOpened: true } }))).toMatchObject({
      isOffline: true,
    });
    expect(presenceOf(snapshot({ isOpen: false, status: { kind: "no_credentials", reason: "signed_out" } }))).toMatchObject({ isOffline: true });
  });
});

describe("settledPresence", () => {
  const AT_REST: PresenceSnapshot = {
    agentName: "Sylo",
    species: "hedgehog",
    activity: null,
    repliedAt: null,
    lastReplyNeedsApproval: false,
    pendingApprovals: 0,
    takeover: null,
    podState: "awake",
    isOffline: false,
    vaultFilling: false,
    milestoneAt: null,
  };
  const of = (state: PresenceFrame["state"], patch: Partial<ChatSnapshot> = {}) => presenceOf(snapshot({ presence: presence(state), ...patch }));
  /** What the store holds after `settledPresence`'s answer is written into it. */
  const apply = (shown: PresenceSnapshot, settled: ReturnType<typeof settledPresence>): PresenceSnapshot => ({ ...shown, ...settled.presence });
  const working = { ...AT_REST, ...of("working", { runs: [run("r1", "Booking a table")] }) } as PresenceSnapshot;

  test("a spell of work shows as ended only after it stays ended", () => {
    const memo = newMemo();
    const ending = settledPresence(working, of("idle"), memo, NOW);
    expect(ending.recheckAt).toBe(NOW + SETTLE_MS);
    const held = apply(working, ending);
    expect(held).toMatchObject({ activity: working.activity, podState: "working" });
    expect(settledPresence(held, of("idle"), memo, NOW + SETTLE_MS - 1).recheckAt).toBe(NOW + SETTLE_MS);
    const ended = settledPresence(held, of("idle"), memo, NOW + SETTLE_MS);
    expect(ended).not.toHaveProperty("recheckAt");
    expect(apply(held, ended)).toMatchObject({ activity: null, podState: "awake" });
  });

  test("back-to-back turns never blink idle, and the next end waits its own hold", () => {
    const memo = newMemo();
    const held = apply(working, settledPresence(working, of("idle"), memo, NOW));
    const again = settledPresence(held, of("thinking"), memo, NOW + 20);
    expect(again).not.toHaveProperty("recheckAt");
    const thinking = apply(held, again);
    expect(thinking).toMatchObject({ activity: { label: "Thinking", thinking: true }, podState: "working" });
    expect(settledPresence(thinking, of("idle"), memo, NOW + 600).recheckAt).toBe(NOW + 600 + SETTLE_MS);
  });

  test("needing you, sealing and going offline show at once", () => {
    const offline = presenceOf(snapshot({ isOpen: false, status: { kind: "retrying", attempt: 2, delayMs: 1000, wasOpened: true } }));
    for (const next of [of("needs-you"), of("sleeping"), offline]) {
      const settled = settledPresence(working, next, newMemo(), NOW);
      expect(settled).toEqual({ presence: next });
    }
    expect(apply(working, settledPresence(working, of("needs-you"), newMemo(), NOW))).toMatchObject({ activity: null, pendingApprovals: 1 });
  });

  test("nothing to settle when nothing was shown working", () => {
    expect(settledPresence(AT_REST, of("idle"), newMemo(), NOW)).toEqual({ presence: of("idle") });
  });
});

describe("what a link to a message names", () => {
  test("a person's message carries its seq, and the one about a paste its import source", () => {
    const plain: ThreadItem = { kind: "person", key: "p:1", text: "Hi", status: "sent", seq: 3, at: NOW - 500 };
    const paste: ThreadItem = {
      kind: "person",
      key: "p:2",
      text: "Pasted 3 lines from ChatGPT",
      status: "sent",
      seq: 4,
      at: NOW - 400,
      importSource: "AAECAwQFBgcICQoLDA0ODw",
    };
    const { items } = threadItems(snapshot({ items: [plain, paste] }), newMemo(), NOW);
    expect(items[0]).toMatchObject({ id: "p:1", seq: 3 });
    expect(items[0]).not.toHaveProperty("importSource");
    expect(items[1]).toMatchObject({ id: "p:2", seq: 4, importSource: "AAECAwQFBgcICQoLDA0ODw" });
    expect(threadItems(snapshot({ items: [person("p:3", "Sending", "sending")] }), newMemo(), NOW).items[0]).not.toHaveProperty("seq");
  });
});

describe("reactions", () => {
  const reacted = (key: string, seq: number, reaction?: string, thread?: string): ThreadItem => ({
    kind: "sylo",
    key,
    text: "Two places have room.",
    isStreaming: false,
    at: NOW - 1000,
    seq,
    ...(thread === undefined ? null : { thread }),
    ...(reaction === undefined ? null : { reaction }),
  });

  test("a reply carries its seq and the person's reaction; the person's own message never takes theirs as your Sylo's", () => {
    const yours: ThreadItem = { kind: "person", key: "p:1", text: "Thanks", status: "sent", seq: 3, at: NOW - 500, reaction: "👍" };
    const { items } = threadItems(snapshot({ items: [reacted("s:1", 2, "❤️"), yours] }), newMemo(), NOW);
    expect(items[0]).toMatchObject({ id: "s:1", serverId: "s:1", seq: 2, reaction: "❤️" });
    expect(items[1]).toMatchObject({ kind: "user", id: "p:1", text: "Thanks", at: NOW - 500 });
    expect(threadItems(snapshot({ items: [sylo("s:2", "Let me", true)] }), newMemo(), NOW).items[0]).not.toHaveProperty("seq");
  });

  const yours = (key: string, seq: number, more: { reaction?: string; syloReaction?: string; thread?: string; at?: number } = {}): ThreadItem => ({
    kind: "person",
    key,
    text: "Thanks",
    status: "sent",
    seq,
    at: more.at ?? NOW - 500,
    ...(more.thread === undefined ? null : { thread: more.thread }),
    ...(more.reaction === undefined ? null : { reaction: more.reaction }),
    ...(more.syloReaction === undefined ? null : { syloReaction: more.syloReaction }),
  });

  test("each reaction goes to its own bubble: your Sylo's to your message, yours to its reply, and neither is shown as the other's", () => {
    const thread = [reacted("s:1", 2, "👍"), yours("p:1", 3, { reaction: "🙏", syloReaction: "❤️" }), yours("p:2", 4, { reaction: "🔥" }), reacted("s:2", 5)];
    const { items } = threadItems(snapshot({ items: thread }), newMemo(), NOW);
    expect(items[0]).toMatchObject({ kind: "assistant", id: "s:1", reaction: "👍" });
    expect(items[1]).toMatchObject({ kind: "user", id: "p:1", text: "Thanks", at: NOW - 500, reaction: "❤️" });
    expect(items[2]).toMatchObject({ kind: "user", id: "p:2", text: "Thanks", at: NOW - 500 });
    expect(items[3]).not.toHaveProperty("reaction");
  });

  test("your Sylo's reaction comes, changes and goes on the same row: only that row is new, and its id never changes", () => {
    const memo = newMemo();
    const reply = reacted("s:1", 4);
    const first = person("p:0", "Hi", "sent", NOW - 3000);
    const at = (syloReaction?: string) => threadItems(snapshot({ items: [first, yours("p:1", 3, { syloReaction }), reply] }), memo, NOW).items;
    const before = at();
    const landed = shareItems(before, at("❤️"));
    expect(landed.map((it) => it.id)).toEqual(before.map((it) => it.id));
    expect(landed[1]).toMatchObject({ id: "p:1", reaction: "❤️" });
    expect(landed[0]).toBe(before[0]);
    expect(landed[2]).toBe(before[2]);
    const changed = shareItems(landed, at("🎉"));
    expect(changed[1]).toMatchObject({ id: "p:1", reaction: "🎉" });
    expect(changed[0]).toBe(before[0]);
    expect(changed[2]).toBe(before[2]);
    const takenBack = shareItems(changed, at());
    expect(takenBack[1]).toMatchObject({ kind: "user", id: "p:1", text: "Thanks", at: NOW - 500 });
    expect(takenBack[0]).toBe(before[0]);
    expect(takenBack[2]).toBe(before[2]);
  });

  test("a message still on its way has no reaction to show, and takes your Sylo's on the same row once your Sylo has it", () => {
    const memo = newMemo();
    const sending = threadItems(snapshot({ items: [person("p:1", "Thanks", "sending")] }), memo, NOW).items;
    expect(sending[0]).toMatchObject({ kind: "user", id: "p:1", text: "Thanks", at: NOW, delivery: "sending" });
    const sent = threadItems(snapshot({ items: [yours("p:1", 1, { syloReaction: "❤️", at: NOW + 5 })] }), memo, NOW + 10).items;
    expect(sent[0]).toMatchObject({ kind: "user", id: "p:1", text: "Thanks", at: NOW + 5, reaction: "❤️" });
  });

  test("a Sylo that sends none of its own (an older one) leaves every bubble as it was, your reactions to its replies too", () => {
    const thread = [yours("p:1", 1, { reaction: "🙏" }), reacted("s:1", 2, "👍"), yours("p:2", 3)];
    const { items } = threadItems(snapshot({ items: thread }), newMemo(), NOW);
    expect(items.map((it) => ("reaction" in it ? it.reaction : undefined))).toEqual([undefined, "👍", undefined]);
    expect(syloReactions(snapshot({ items: thread })).size).toBe(0);
    expect(landedSyloReaction(snapshot({ items: thread }), new Map(), null)).toBeNull();
  });

  test("your Sylo's reaction is told when it lands on your newest message in the chat on screen, and when it changes there", () => {
    const thread = (syloReaction?: string) =>
      snapshot({ items: [yours("p:1", 1, { syloReaction: "👍" }), reacted("s:1", 2), yours("p:2", 3, { syloReaction })] });
    const before = syloReactions(thread());
    expect([...before]).toEqual([["p:1", "👍"]]);
    expect(landedSyloReaction(thread(), before, null)).toBeNull();
    expect(landedSyloReaction(thread("❤️"), before, null)).toBe("❤️");
    expect(landedSyloReaction(thread("❤️"), syloReactions(thread("❤️")), null)).toBeNull();
    expect(landedSyloReaction(thread("🎉"), syloReactions(thread("❤️")), null)).toBe("🎉");
    expect(landedSyloReaction(thread(), syloReactions(thread("❤️")), null)).toBeNull();
  });

  test("one on an earlier message of yours, or in a chat that isn't on screen, isn't told", () => {
    const main = [yours("p:1", 1), reacted("s:1", 2), yours("p:2", 3)];
    const side = [yours("p:3", 4, { thread: "side-1" }), reacted("s:2", 5, undefined, "side-1")];
    const none = syloReactions(snapshot({ items: [...main, ...side] }));
    const earlier = snapshot({ items: [yours("p:1", 1, { syloReaction: "❤️" }), ...main.slice(1), ...side] });
    expect(landedSyloReaction(earlier, none, null)).toBeNull();
    const elsewhere = snapshot({ items: [...main, yours("p:3", 4, { thread: "side-1", syloReaction: "👍" }), side[1] as ThreadItem] });
    expect(landedSyloReaction(elsewhere, none, null)).toBeNull();
    expect(landedSyloReaction(elsewhere, none, "side-1")).toBe("👍");
    // moving to the chat it's in afterwards tells nothing: it was there at the last mirror
    expect(landedSyloReaction(elsewhere, syloReactions(elsewhere), "side-1")).toBeNull();
  });

  test("what a sync brings is history and never told: the first one, one after a dropped connection, and a sealed Sylo's that waited for keys", () => {
    const thread = (syloReaction?: string) => [yours("p:1", 1), reacted("s:1", 2), yours("p:2", 3, { syloReaction })];
    // the first sync brings one that was already there
    let step = tellSyloReaction(snapshot({ items: thread("❤️"), isSynced: false }), null, null);
    expect(step).toEqual({ told: null, reacted: null });
    step = tellSyloReaction(snapshot({ items: thread("❤️") }), step.reacted, null);
    expect(step.told).toBeNull();
    // caught up: one that lands now is told, once
    step = tellSyloReaction(snapshot({ items: thread("🎉") }), step.reacted, null);
    expect(step.told).toBe("🎉");
    step = tellSyloReaction(snapshot({ items: thread("🎉") }), step.reacted, null);
    expect(step.told).toBeNull();
    // the connection drops, and the sync after it brings one set meanwhile
    step = tellSyloReaction(snapshot({ items: thread("🎉"), isOpen: false, isSynced: false }), step.reacted, null);
    step = tellSyloReaction(snapshot({ items: thread("👍"), isSynced: false }), step.reacted, null);
    step = tellSyloReaction(snapshot({ items: thread("👍") }), step.reacted, null);
    expect(step.told).toBeNull();
    // a sealed Sylo without keys ends its sync having read nothing: what it sends once keys come is the rest of that sync
    step = tellSyloReaction(snapshot({ items: thread(), isSyncHeld: true }), null, null);
    step = tellSyloReaction(snapshot({ items: thread("❤️"), isSyncHeld: true }), step.reacted, null);
    expect(step.told).toBeNull();
    step = tellSyloReaction(snapshot({ items: thread("❤️") }), step.reacted, null);
    expect(step.told).toBeNull();
    step = tellSyloReaction(snapshot({ items: thread("😂") }), step.reacted, null);
    expect(step.told).toBe("😂");
  });

  test("a message that didn't change is the row it was, and a list with no row changed is the list it was", () => {
    const memo = newMemo();
    const settled = [person("p:1", "Hi", "sent", NOW - 3000), reacted("s:1", 2)];
    const first = threadItems(snapshot({ items: settled }), memo, NOW).items;
    const again = threadItems(snapshot({ items: settled }), memo, NOW + 500).items;
    expect(again[0]).toBe(first[0]);
    expect(again[1]).toBe(first[1]);
    expect(shareItems(first, again)).toBe(first);
    const changed = threadItems(snapshot({ items: [settled[0] as ThreadItem, reacted("s:1", 2, "🔥")] }), memo, NOW + 600).items;
    const shared = shareItems(first, changed);
    expect(shared).not.toBe(first);
    expect(shared[0]).toBe(first[0]);
    expect(shared[1]).toMatchObject({ reaction: "🔥" });
  });

  test("a reaction an earlier build kept here goes up once your Sylo's message is in the snapshot, unless your Sylo shows one", () => {
    const items = [reacted("s:1", 2), reacted("s:2", 4, "❤️"), reacted("s:3", 6, undefined, "side-1"), sylo("s:4", "Let me", true), person("p:1", "Hi")];
    const kept = { "s:1": "👍", "s:2": "😂", "s:3": "like", "s:4": "🔥", "p:1": "🙏", "s:9": "🎉" };
    expect(legacyReactions(snapshot({ items }), kept)).toEqual([
      { key: "s:1", seq: 2, emoji: "👍", send: true },
      { key: "s:2", seq: 4, emoji: "😂", send: false },
      { key: "s:3", seq: 6, emoji: "like", thread: "side-1", send: true },
    ]);
    expect(legacyReactions(snapshot({ items }), {})).toEqual([]);
  });
});

describe("receipts for what your Sylo noted", () => {
  const noted = (id: string, text: string): NotedReceipt => ({ id, what: "added", standing: "made", text, can: "remove" });
  const placed = (under: [string, NotedReceipt[]][], loose: Placed["loose"] = []): Placed => ({ under: new Map(under), loose });
  const thread = [
    person("p:1", "I like the aisle", "sent", NOW - 5000),
    sylo("s:1", "Noted.", false, NOW - 4000, undefined, 2),
    person("p:2", "Thanks", "sent", NOW - 3000),
  ];
  const shape = (items: readonly { kind: string; id: string; noted?: unknown[] }[]) => items.map((it) => `${it.kind}:${it.id}:${it.noted?.length ?? 0}`);

  test("sit under the message of your Sylo's they belong to, in the order they came, and nowhere else", () => {
    const { items } = threadItems(snapshot({ items: thread }), newMemo(), NOW, null, placed([["s:1", [noted("n-1", "One"), noted("n-2", "Two")]]]));
    expect(shape(items)).toEqual(["user:p:1:0", "assistant:s:1:2", "user:p:2:0"]);
    expect((items[1] as AssistantItem).noted?.map((each) => each.text)).toEqual(["One", "Two"]);
    // a message with none carries no member for them at all
    expect("noted" in (items[0] ?? {})).toBe(false);
    // and with nothing placed the rows are as they always were
    expect(threadItems(snapshot({ items: thread }), newMemo(), NOW).items.some((it) => "noted" in it)).toBe(false);
  });

  describe("on a reply joined from old split messages (./legacy-split)", () => {
    const old = LEGACY_SPLIT_UNTIL - 3_600_000;
    const part = (n: number): ThreadItem => ({ kind: "sylo", key: `s:${n}`, text: `Part ${n}.`, isStreaming: false, at: old + n, seq: n, turn: "t1" });
    const parts = [part(1), part(2), part(3)];
    const paged = (id: string) => ({ id, change: "kept" }) as never;

    test("a receipt placed under any part, the last one a turn's receipts stand under included, shows on the one row, none lost", () => {
      for (const id of ["s:1", "s:2", "s:3"]) {
        const { items } = threadItems(snapshot({ items: parts }), newMemo(), NOW, null, placed([[id, [noted(`n-${id}`, "One")]]]));
        expect(shape(items), id).toEqual(["assistant:s:1:1"]);
      }
      const both = threadItems(
        snapshot({ items: parts }),
        newMemo(),
        NOW,
        null,
        placed([
          ["s:1", [noted("n-1", "One")]],
          ["s:3", [noted("n-3", "Three")]],
        ]),
      ).items;
      expect((both[0] as AssistantItem).noted?.map((each) => each.id)).toEqual(["n-1", "n-3"]);
    });

    test("page receipts under the last part show on the row too", () => {
      const under = { under: new Map([["s:3", [paged("pg-1")]]]), loose: [] };
      const { items } = threadItems(snapshot({ items: parts }), newMemo(), NOW, null, undefined, under as never);
      expect((items[0] as AssistantItem).paged).toHaveLength(1);
    });

    test("a row of receipts that follows any part stands after the joined row, not nowhere", () => {
      for (const after of ["s:1", "s:2", "s:3"]) {
        const loose = [{ id: `loose-${after}`, thread: null, after, at: NOW, receipts: [noted("n-9", "Nine")] }];
        const { items } = threadItems(snapshot({ items: [...parts, person("p:2", "Thanks", "sent", NOW - 100)] }), newMemo(), NOW, null, placed([], loose));
        expect(
          items.map((it) => it.id),
          after,
        ).toEqual(["s:1", `loose-${after}`, "p:2"]);
      }
    });

    test("a search hit, link or quote aimed at any part finds the joined row, and a message that is one message is found as before", () => {
      const rows = threadItems(
        snapshot({ items: [person("p:1", "Audit it", "sent", old - 5, undefined, 9), ...parts, sylo("s:9", "After.", false, NOW, undefined, 20)] }),
        newMemo(),
        NOW,
      ).items;
      expect(rows.map((it) => it.id)).toEqual(["p:1", "s:1", "s:9"]);
      for (const seq of [1, 2, 3]) expect(rowFor(rows, seq), `seq ${seq}`).toBe(1);
      expect(rowFor(rows, 9)).toBe(0);
      expect(rowFor(rows, 20)).toBe(2);
      expect(rowFor(rows, 4)).toBe(-1);
    });

    test("a reply that names any part by its id finds the joined row", () => {
      const asks = (replyToId: string): ThreadItem =>
        ({ ...person("p:c2", "> Part\n\nwhich one?", "sent", NOW - 100, undefined, 30), replyToId }) as ThreadItem;
      for (const id of ["1", "2", "3"]) {
        const rows = threadItems(snapshot({ items: [...parts, asks(id)] }), newMemo(), NOW).items;
        expect(repliedRow(rows, "p:c2")?.id, `names s:${id}`).toBe("s:1");
      }
    });

    test("it names every message it is made of and which of them hold a reaction", () => {
      const reacted = [parts[0], { ...part(2), reaction: "👍" }, { ...part(3), reaction: "❤️" }] as ThreadItem[];
      const row = threadItems(snapshot({ items: reacted }), newMemo(), NOW).items[0] as AssistantItem;
      expect(row).toMatchObject({ seq: 1, seqs: [1, 2, 3], serverIds: ["s:1", "s:2", "s:3"], reaction: "👍", reactedSeqs: [2, 3] });
    });
  });

  test("stay with the row a reply grew out of: the reply in waiting, then the words, then the whole message", () => {
    const memo = newMemo();
    const thinking = snapshot({ items: [person("p:1", "I like the aisle", "sent", NOW - 900)], presence: presence("thinking"), isReplying: true });
    const waiting = threadItems(thinking, memo, NOW).items.at(-1);
    expect(isWaiting(waiting?.id ?? "")).toBe(true);
    const writing = snapshot({ ...thinking, items: [...thinking.items, sylo("s:1", "Not", true)] });
    const under = placed([["s:1", [noted("n-1", "One")]]]);
    const written = threadItems(writing, memo, NOW + 100, null, under).items.at(-1) as AssistantItem;
    expect(written).toMatchObject({ id: waiting?.id, serverId: "s:1", noted: [{ id: "n-1" }] });
    const landed = snapshot({ items: [...thinking.items, sylo("s:1", "Noted.", false, NOW + 200, undefined, 2)] });
    expect(threadItems(landed, memo, NOW + 300, null, under).items.at(-1)).toMatchObject({ id: waiting?.id, text: "Noted.", noted: [{ id: "n-1" }] });
  });

  test("a detail your Sylo kept is on its reply as `detailed`, or on a row of its own when the turn wrote nothing", () => {
    const card = { id: "detailed-1", change: "kept", type: "email", detail: "d-abcdefghij" } as const;
    const under = threadItems(snapshot({ items: thread }), newMemo(), NOW, null, undefined, undefined, false, {
      under: new Map([["s:1", [card]]]),
      loose: [{ id: "detailed:1", thread: null, after: "p:2", at: NOW - 2000, receipts: [{ ...card, id: "detailed-2" }] }],
    });
    expect(under.items.find((it) => it.id === "s:1")).toMatchObject({ detailed: [{ id: "detailed-1", type: "email" }] });
    expect(shape(under.items)).toEqual(["user:p:1:0", "assistant:s:1:0", "user:p:2:0", "assistant:detailed:1:0"]);
    expect(under.items.at(-1)).toMatchObject({ text: "", textDone: true, detailed: [{ id: "detailed-2" }] });
    expect(under.activeTurnId).toBeNull();
  });

  test("a to-do or reminder the server saved is on its reply as `todoed`, or on a row of its own when the turn wrote nothing", () => {
    const card = { id: "todoed-1", kind: "todo", target: "t-abcdefg234", change: "added", standing: "current", title: "Buy oat milk", count: 8 } as const;
    const under = threadItems(snapshot({ items: thread }), newMemo(), NOW, null, undefined, undefined, false, undefined, {
      under: new Map([["s:1", [card]]]),
      loose: [{ id: "todoed:1", thread: null, after: "p:2", at: NOW - 2000, receipts: [{ ...card, id: "todoed-2" }] }],
    });
    expect(under.items.find((it) => it.id === "s:1")).toMatchObject({ todoed: [{ id: "todoed-1", title: "Buy oat milk" }] });
    expect(shape(under.items)).toEqual(["user:p:1:0", "assistant:s:1:0", "user:p:2:0", "assistant:todoed:1:0"]);
    expect(under.items.at(-1)).toMatchObject({ text: "", textDone: true, todoed: [{ id: "todoed-2" }] });
  });

  test("a turn that wrote nothing has them on a row of their own after the message it follows, as a finished reply with no words", () => {
    const loose = [{ id: "noted:1", thread: null, after: "p:2", at: NOW - 2000, receipts: [noted("n-1", "One")] }];
    const { items, activeTurnId } = threadItems(snapshot({ items: thread }), newMemo(), NOW, null, placed([], loose));
    expect(shape(items)).toEqual(["user:p:1:0", "assistant:s:1:0", "user:p:2:0", "assistant:noted:1:1"]);
    expect(items.at(-1)).toMatchObject({ kind: "assistant", text: "", textDone: true, phase: "done", steps: [], startedAt: NOW - 2000 });
    // nothing is running because of it
    expect(activeTurnId).toBeNull();
  });

  test("a row of their own keeps its place as the conversation goes on, above the reply in waiting, and rows that follow one message keep their order", () => {
    const loose = [
      { id: "noted:1", thread: null, after: "s:1", at: NOW - 3500, receipts: [noted("n-1", "One")] },
      { id: "noted:2", thread: null, after: "s:1", at: NOW - 3400, receipts: [noted("n-2", "Two")] },
      { id: "noted:3", thread: null, after: null, at: NOW - 9000, receipts: [noted("n-3", "Three")] },
    ];
    const busy = snapshot({ items: thread, presence: presence("thinking"), isReplying: true });
    const { items, activeTurnId } = threadItems(busy, newMemo(), NOW, null, placed([], loose));
    expect(shape(items).slice(0, 6)).toEqual([
      "assistant:noted:3:1",
      "user:p:1:0",
      "assistant:s:1:0",
      "assistant:noted:1:1",
      "assistant:noted:2:1",
      "user:p:2:0",
    ]);
    // the reply in waiting still ends the chat, and is the one running
    expect(isWaiting(items.at(-1)?.id ?? "")).toBe(true);
    expect(activeTurnId).toBe(items.at(-1)?.id);
  });

  test("show only in their own thread, and not at all when the message they follow isn't in it", () => {
    const side = [...thread, person("p:9", "In here", "sent", NOW - 2500, "side-1"), sylo("s:9", "Yes.", false, NOW - 2400, "side-1", 9)];
    const loose = [
      { id: "noted:1", thread: "side-1", after: "p:9", at: NOW - 2450, receipts: [noted("n-1", "One")] },
      { id: "noted:2", thread: null, after: "p:404", at: NOW - 2450, receipts: [noted("n-2", "Two")] },
      // at the top of another side chat: it follows no message, and still belongs only there
      { id: "noted:4", thread: "side-2", after: null, at: NOW - 2450, receipts: [noted("n-4", "Four")] },
    ];
    const where = placed([["s:9", [noted("n-3", "Three")]]], loose);
    expect(shape(threadItems(snapshot({ items: side }), newMemo(), NOW, null, where).items)).toEqual(["user:p:1:0", "assistant:s:1:0", "user:p:2:0"]);
    expect(shape(threadItems(snapshot({ items: side }), newMemo(), NOW, "side-1", where).items)).toEqual([
      "user:p:9:0",
      "assistant:noted:1:1",
      "assistant:s:9:1",
    ]);
  });

  test("a row whose receipts read the same is the row it was, and one whose receipt changed is not", () => {
    const memo = newMemo();
    const under = (text: string) => placed([["s:1", [noted("n-1", text)]]]);
    const first = threadItems(snapshot({ items: thread }), memo, NOW, null, under("One")).items;
    const again = shareItems(first, threadItems(snapshot({ items: thread }), memo, NOW + 500, null, under("One")).items);
    expect(again).toBe(first);
    const changed = shareItems(first, threadItems(snapshot({ items: thread }), memo, NOW + 600, null, under("Two")).items);
    expect(changed[0]).toBe(first[0]);
    expect(changed[1]).not.toBe(first[1]);
    expect(changed[2]).toBe(first[2]);
  });

  test("are listed by id for what is said aloud", () => {
    const loose = [{ id: "noted:1", thread: null, after: "p:2", at: NOW, receipts: [noted("n-2", "Two")] }];
    const { items } = threadItems(snapshot({ items: thread }), newMemo(), NOW, null, placed([["s:1", [noted("n-1", "One")]]], loose));
    expect([...receiptsShown(items).keys()]).toEqual(["n-1", "n-2"]);
    expect(receiptsShown(threadItems(snapshot({ items: thread }), newMemo(), NOW).items).size).toBe(0);
  });

  test("count as shown only once their reply is whole: one under words still being written isn't drawn yet, so it isn't told yet", () => {
    const writing = [person("p:1", "I like the aisle", "sent", NOW - 900), sylo("s:1", "Not", true)];
    const under = placed([["s:1", [noted("n-1", "One")]]]);
    const busy = snapshot({ items: writing, presence: presence("thinking"), isReplying: true });
    const memo = newMemo();
    expect(receiptsShown(threadItems(busy, memo, NOW, null, under).items).size).toBe(0);
    const landed = snapshot({ items: [writing[0] as ThreadItem, sylo("s:1", "Noted.", false, NOW, undefined, 2)] });
    expect([...receiptsShown(threadItems(landed, memo, NOW + 100, null, under).items).keys()]).toEqual(["n-1"]);
  });
});

describe("the documents under your Sylo's message", () => {
  const ref = {
    id: "report".padEnd(22, "-"),
    kind: "document" as const,
    format: "md" as const,
    title: "Report",
    version: 2,
    state: "ready" as const,
    excerpt: "# Report",
    bytes: 3100,
    at: "2026-10-16T09:00:00.000Z",
    changedAt: "2026-10-16T09:04:12.000Z",
    kept: true,
  };
  const withDocs = (gone?: string[]): ThreadItem => ({
    kind: "sylo",
    key: "s:1",
    text: "Here is the report.",
    isStreaming: false,
    at: NOW,
    seq: 1,
    artifacts: [ref],
    ...(gone ? { goneArtifacts: gone } : {}),
  });

  test("each becomes a document card, with the ref's own state, size and kept", () => {
    const { items } = threadItems(snapshot({ items: [withDocs()] }), newMemo(), NOW);
    const row = items[0] as AssistantItem;
    expect(row.artifacts).toEqual([
      {
        artifact: expect.objectContaining({ kind: "document", id: ref.id, title: "Report", state: "ready", version: 2, kept: true, pages: 2 }),
        at: Date.parse(ref.at),
      },
    ]);
  });

  test("one your Sylo said is gone is a card that says it is no longer kept", () => {
    const { items } = threadItems(snapshot({ items: [withDocs([ref.id])] }), newMemo(), NOW);
    expect((items[0] as AssistantItem).artifacts?.[0]?.artifact).toMatchObject({ state: "gone" });
  });

  test("a message without documents has no cards of this kind", () => {
    const { items } = threadItems(snapshot({ items: [sylo("s:1", "Hello", false, NOW, undefined, 1)] }), newMemo(), NOW);
    expect(items[0]).not.toHaveProperty("artifacts");
  });
});

describe("words written in one chat answer that chat's questions alone", () => {
  test("a message in a side chat answers the side chat's open question and leaves the main chat's, as the server closes a chat's alone", () => {
    const snap = snapshot({ cards: [card("c-main", "Which day?"), asked("c-side", "side-1"), asked("c-other", "side-2")] });
    const send = vi.fn();
    const settleCard = vi.fn();
    attach({ send, steer: vi.fn(), settleCard, getSnapshot: () => snap } as unknown as ChatStore, vi.fn(), "user-1");
    // the rows of the chat on screen say which questions it shows (link.ts draws them on every snapshot)
    const draw = (thread: string | null) => threadItems(snap, liveChat()?.memo ?? newMemo(), NOW, thread);
    showThread("side-1");
    draw("side-1");
    sendLive("Friday works.");
    expect([...(liveChat()?.memo.answered.keys() ?? [])]).toEqual(["c-side"]);
    expect(settleCard.mock.calls).toEqual([["c-side"]]);
    showThread(null);
    draw(null);
    sendLive("Not today.");
    expect([...(liveChat()?.memo.answered.keys() ?? [])].sort()).toEqual(["c-main", "c-side"]);
    expect(settleCard.mock.calls).toEqual([["c-side"], ["c-main"]]);
    endLive();
  });
});

describe("words written in the chat a question is drawn in, though it was asked in another", () => {
  test("leave a question that only shows here open: the server closes a chat's questions by the chat the words go to", () => {
    // side-9 can't be opened, so its question shows in the main chat; words to the main chat close the main chat's questions, not side-9's
    const snap = snapshot({ cards: [card("c-main", "Which day?"), asked("c-lost", "side-9")] });
    const send = vi.fn();
    const settleCard = vi.fn();
    attach({ send, steer: vi.fn(), settleCard, getSnapshot: () => snap } as unknown as ChatStore, vi.fn(), "user-1");
    threadItems(snap, liveChat()?.memo ?? newMemo(), NOW, null);
    sendLive("Not today.");
    expect(settleCard.mock.calls).toEqual([["c-main"]]);
    expect([...(liveChat()?.memo.answered.keys() ?? [])]).toEqual(["c-main"]);
    endLive();
  });
});

describe("a question answered or turned down on this device", () => {
  const linkedChat = () => {
    const snap = snapshot({ items: [sylo("s:side", "Which table?", false, NOW - 1000, "side-1")], cards: [asked("q1", "side-1")] });
    const chat = { answer: vi.fn(), settleCard: vi.fn(), getSnapshot: () => snap };
    attach(chat as unknown as ChatStore, vi.fn(), "user-1");
    // the question is on screen before it can be answered
    showThread("side-1");
    threadItems(snap, liveChat()?.memo ?? newMemo(), NOW, "side-1");
    return chat;
  };

  test("Not now settles it in the store, the one fact every count reads, and keeps its receipt in the memo", () => {
    const chat = linkedChat();
    answerLive("q1", "declined");
    expect(chat.settleCard.mock.calls).toEqual([["q1"]]);
    expect(chat.answer).not.toHaveBeenCalled();
    expect(liveChat()?.memo.answered.get("q1")?.answer).toMatchObject({ outcome: "declined" });
    endLive();
  });

  test("an answer goes to the store, which settles it with the send", () => {
    const chat = linkedChat();
    answerLive("q1", "done", ["a"]);
    expect(chat.answer.mock.calls).toEqual([["q1", ["a"]]]);
    expect(chat.settleCard).not.toHaveBeenCalled();
    endLive();
  });

  test("a card the snapshot no longer holds open (settled already) is not answered again", () => {
    const chat = linkedChat();
    answerLive("gone", "declined");
    expect(chat.settleCard).not.toHaveBeenCalled();
    endLive();
  });
});

describe("the id a reply names the message by", () => {
  /** The rows as the chat draws them, each swiped or held for Reply, and what the send then carries: the one `replyTo` the wire gets. */
  const replied = (items: ThreadItem[], presenceNow: ReturnType<typeof presence> | undefined, memo = newMemo()) => {
    const { items: rows } = threadItems(snapshot({ items, presence: presenceNow }), memo, NOW);
    const send = vi.fn();
    attach({ send, steer: vi.fn(), getSnapshot: () => snapshot({ items }) } as unknown as ChatStore, vi.fn(), "user-1");
    const sent = rows.flatMap((row) => {
      if (row.kind !== "user" && row.kind !== "assistant") return [];
      const input = replyInput({
        id: row.id,
        ...(row.kind === "assistant" && row.serverId !== undefined ? { serverId: row.serverId } : null),
        who: row.kind === "user" ? "you" : "sylo",
        text: row.text,
      });
      if (input === null || input.messageId === undefined) return [];
      send.mockClear();
      sendLive(`> ${input.label}\n\nyes`, { rowId: input.messageId, quote: input.label });
      return [{ row: row.id, wire: send.mock.calls[0]?.[1] }];
    });
    endLive();
    return { rows, sent };
  };

  test("is the message's own id for your words and for your Sylo's replies alike", () => {
    const { sent } = replied(
      [person("p:c-1", "Is cowsay there?", "sent", NOW - 3000, undefined), sylo("s:m-2", "Nope. Want me to install it?", false, NOW - 2000, undefined, 2)].map(
        (it, at) => (it.kind === "person" ? { ...it, seq: 1 + at } : it),
      ),
      undefined,
    );
    expect(sent).toEqual([
      { row: "p:c-1", wire: { clientMessageId: expect.any(String), replyTo: { messageId: "c-1", quote: "Is cowsay there?" } } },
      { row: "s:m-2", wire: { clientMessageId: expect.any(String), replyTo: { messageId: "m-2", quote: "Nope. Want me to install it?" } } },
    ]);
  });

  test("is the server's id for a bubble that grew out of the typing dots, drawn under a row id the server never held", () => {
    const memo = newMemo();
    const asked = [{ ...person("p:c-1", "Is cowsay there?", "sent", NOW - 3000), seq: 1 }];
    threadItems(snapshot({ items: asked, presence: presence("thinking") }), memo, NOW);
    threadItems(snapshot({ items: [...asked, sylo("s:m-2", "Nope. Want", true)], presence: presence("thinking") }), memo, NOW + 5);
    const offered = sylo("s:m-2", "Nope. Want me to install it?", false, NOW + 10, undefined, 2);
    const { rows, sent } = replied([...asked, offered], presence("idle"), memo);
    const grown = rows.at(-1);
    expect(grown?.id).toEqual(expect.stringMatching(/^sylo:waiting:/));
    expect(grown).toMatchObject({ kind: "assistant", serverId: "s:m-2" });
    expect(sent.at(-1)).toEqual({
      row: grown?.id,
      wire: { clientMessageId: expect.any(String), replyTo: { messageId: "m-2", quote: "Nope. Want me to install it?" } },
    });
    expect(messageIdOf(grown as AssistantItem)).toBe("s:m-2");
  });

  test("leaves a message still on its way to its quote lines: nothing names it yet", () => {
    const { sent } = replied([sylo("s:m-9", "Writing it up", true, NOW)], presence("thinking"));
    expect(sent.map((each) => each.wire)).toEqual([{ clientMessageId: expect.any(String) }]);
  });
});

describe("the words under your messages (client protocol, rules 1012 and 1013)", () => {
  const person = (key: string, seq: number, receipt?: "sent" | "delivered" | "read"): ThreadItem => ({
    kind: "person",
    key,
    text: key,
    status: "sent",
    seq,
    at: NOW,
    ...(receipt === undefined ? null : { receipt }),
  });
  const words = (items: ThreadItem[], thread: string | null = null) =>
    threadItems(snapshot({ items }), newMemo(), NOW, thread).items.map((it) => (it.kind === "user" ? (it.receipt ?? "-") : it.kind));

  test("a double text says its one word under the second only", () => {
    expect(words([person("p:a", 1, "read"), person("p:b", 2, "delivered")])).toEqual(["-", "delivered"]);
    expect(words([person("p:a", 1, "read"), person("p:b", 2, "read")])).toEqual(["-", "read"]);
  });

  test("Sylo's answer takes the word away: it was read", () => {
    const answered = [person("p:a", 1, "read"), person("p:b", 2, "read"), sylo("s:m-3", "Done.", false, NOW + 5, undefined, 3)];
    expect(words(answered)).toEqual(["-", "-", "assistant"]);
    expect(words([...answered, person("p:c", 4, "delivered")])).toEqual(["-", "-", "assistant", "delivered"]);
  });

  test("a word stays under a side thread's own newest message, not the main thread's", () => {
    const side = { ...person("p:s", 3, "read"), thread: "t-1" } as ThreadItem;
    expect(words([person("p:a", 1, "read"), side], "t-1")).toEqual(["read"]);
    expect(words([person("p:a", 1, "read"), side], null)).toEqual(["read"]);
  });
});

describe("an old reply stored one message per paragraph is one row", () => {
  const OLD = LEGACY_SPLIT_UNTIL - 3_600_000;
  const paragraph = (n: number, text: string, turn = "t1", at = OLD + n): ThreadItem => ({
    kind: "sylo",
    key: `s:${n}`,
    text,
    isStreaming: false,
    at,
    seq: n,
    turn,
  });
  const AUDIT = ["Here is the audit.", "The rule: one reply is one message.", "# Audit", "First finding.", "Second finding."];

  test("a reported reply's shape gives one assistant row with the exact joined words, the first message's id and seq, and every seq to delete", () => {
    const { items } = threadItems(
      snapshot({ items: [person("p:1", "Audit it", "sent", OLD - 5, undefined, 1), ...AUDIT.map((text, i) => paragraph(i + 2, text))] }),
      newMemo(),
      NOW,
    );
    expect(items.map((it) => it.kind)).toEqual(["user", "assistant"]);
    expect(items[1]).toMatchObject({ id: "s:2", serverId: "s:2", seq: 2, text: AUDIT.join("\n\n"), seqs: [2, 3, 4, 5, 6] });
  });

  test("different turns, and messages after the cutover, stay one row each", () => {
    const { items } = threadItems(
      snapshot({
        items: [
          paragraph(1, "A."),
          paragraph(2, "B.", "t2"),
          paragraph(3, "C.", "t2", LEGACY_SPLIT_UNTIL + 1),
          paragraph(4, "D.", "t2", LEGACY_SPLIT_UNTIL + 2),
        ],
      }),
      newMemo(),
      NOW,
    );
    expect(items.map((it) => (it.kind === "assistant" ? it.text : ""))).toEqual(["A.", "B.", "C.", "D."]);
    expect(items.some((it) => it.kind === "assistant" && it.seqs !== undefined)).toBe(false);
  });

  test("a stored step of a task (a message with a progress- id, written by an older build) draws no row and does not split the reply it stands in", () => {
    const step = (n: number, id: string, text: string): ThreadItem => ({
      kind: "sylo",
      key: `s:${id}`,
      text,
      isStreaming: false,
      at: OLD + n,
      seq: n,
      turn: "t1",
      runId: "r1",
    });
    const { items } = threadItems(
      snapshot({
        items: [paragraph(1, "On it."), step(2, "progress-x", "Opened wise.com"), step(3, "progress-y", "Clicked 'Decline'"), paragraph(4, "Done.")].map(
          (it) => ({ ...it, turn: "t1" }) as ThreadItem,
        ),
      }),
      newMemo(),
      NOW,
    );
    expect(items.map((it) => it.kind)).toEqual(["assistant"]);
    expect(items[0]).toMatchObject({ text: "On it.\n\nDone.", seqs: [1, 4] });
    expect(JSON.stringify(items)).not.toContain("wise.com");
    // a task's own reply keeps its row: only a progress id is a step
    const reply = threadItems(snapshot({ items: [step(5, "reply-r1", "All set.")] }), newMemo(), NOW).items;
    expect(reply.map((it) => it.kind)).toEqual(["assistant"]);
  });

  describe("a task's progress lines (messages with a progress- id) are no row", () => {
    const line = (n: number, id: string, text: string, runId: string, patch: Partial<Extract<ThreadItem, { kind: "sylo" }>> = {}): ThreadItem => ({
      kind: "sylo",
      key: `s:${id}`,
      text,
      isStreaming: false,
      at: OLD + n,
      seq: n,
      runId,
      ...patch,
    });
    const rows = (items: readonly ChatItem[]) => items.flatMap((it) => (it.kind === "assistant" ? [it.text] : []));

    test("however many lines a task that goes on has written, none is drawn: no row, so none sits at the end of the thread", () => {
      for (const n of [1, 3, 30]) {
        const lines = Array.from({ length: n }, (_, i) => line(2 + i, `progress-${i}`, `Finding hotels, so far: searched ${i + 1} times.`, "r1"));
        const { items } = threadItems(snapshot({ runs: [run("r1", "Finding hotels")], items: [paragraph(1, "On it."), ...lines] }), newMemo(), NOW);
        expect(JSON.stringify(items)).not.toContain("so far");
        expect(rows(items)).toEqual(["On it."]);
      }
    });

    test("a line between two messages does not split them: the reply stays one row", () => {
      const { items } = threadItems(
        snapshot({
          runs: [run("r1", "Finding hotels")],
          items: [
            paragraph(1, "On it."),
            line(2, "progress-a", "Finding hotels, so far: searched once.", "r1"),
            line(3, "progress-b", "Finding hotels, so far: searched 3 times.", "r1"),
            paragraph(4, "Here they are."),
          ],
        }),
        newMemo(),
        NOW,
      );
      expect(JSON.stringify(items)).not.toContain("so far");
      expect(rows(items)).toEqual(["On it.\n\nHere they are."]);
    });

    test("an open question is pinned under the reply, never under a progress line", () => {
      const memo = newMemo();
      const { items } = threadItems(
        snapshot({
          runs: [run("r1", "Finding hotels")],
          items: [paragraph(1, "A few options:"), line(2, "progress-a", "Finding hotels, so far: searched once.", "r1")],
          cards: [card("c1")],
        }),
        memo,
        NOW,
      );
      const withCard = items.filter((it) => it.kind === "assistant" && it.requests !== undefined && it.requests.length > 0);
      expect(withCard.map((it) => (it as AssistantItem).text)).toEqual(["A few options:"]);
    });

    test("lines of two tasks in the same chat draw nothing either", () => {
      const { items } = threadItems(
        snapshot({
          runs: [run("r1", "Finding hotels"), run("r2", "Finding flights")],
          items: [
            line(2, "progress-a", "Hotels, so far: searched once.", "r1"),
            line(3, "progress-b", "Flights, so far: searched 2 times.", "r2"),
            line(4, "progress-c", "Hotels, so far: searched 4 times.", "r1"),
          ],
        }),
        newMemo(),
        NOW,
      );
      expect(rows(items)).toEqual([]);
    });

    test("a line is never the chat's latest reply: it marks neither the main chat nor a side chat unread", () => {
      const going = snapshot({
        runs: [run("r1", "Finding hotels")],
        items: [
          paragraph(1, "On it."),
          line(2, "progress-a", "Hotels, so far: searched once.", "r1"),
          line(3, "progress-b", "Hotels, so far: searched once.", "r1", { thread: "side-1" }),
        ],
      });
      expect(mainReplySeq(going)).toBe(1);
      expect(sideThreads(going, newMemo(), NOW).find((thread) => thread.id === "side-1")?.lastReplySeq).toBe(0);
    });
  });

  test("a joined row is the same object on the next snapshot, so it is not drawn again", () => {
    const memo = newMemo();
    const list = AUDIT.map((text, i) => paragraph(i + 1, text));
    const first = threadItems(snapshot({ items: list }), memo, NOW).items[0];
    expect(threadItems(snapshot({ items: [...list] }), memo, NOW + 10).items[0]).toBe(first);
  });
});

// Two messages are two bubbles and one message is one bubble: nothing written now is ever joined to another, by its turn, its task or its time (the
// invariant behind "land in separate bubbles, like iMessage"). Only replies the old loop stored one message per paragraph are joined (above).
describe("one stored message is one row, and two are two", () => {
  const sylo = (n: number, text: string, patch: Partial<Extract<ThreadItem, { kind: "sylo" }>> = {}): ThreadItem => ({
    kind: "sylo",
    key: `s:m${n}`,
    text,
    isStreaming: false,
    at: NOW + n * 1000,
    seq: n,
    ...patch,
  });
  const texts = (items: readonly ChatItem[]) => items.flatMap((it) => (it.kind === "assistant" ? [it.text] : []));

  test("a message with headings, lists and blank lines is one row, its words as written", () => {
    const { items } = threadItems(snapshot({ items: [sylo(1, MARKDOWN_DUMP, { turn: "t1" })] }), newMemo(), NOW + 5000);
    expect(items.map((it) => it.kind)).toEqual(["assistant"]);
    expect(texts(items)).toEqual([MARKDOWN_DUMP]);
  });

  test("an opener, a task's answer and a follow-up are three rows, whatever turn and opener they name, live and after a reload", () => {
    const ask = person("p:1", "Find desks", "sent", NOW, undefined, 0);
    const opener = sylo(1, "On it. I'll look up desks.", { turn: "t1" });
    const answer = sylo(2, "# Desks\n\n- A\n- B\n\nThe first is best.", { turn: "t1", runId: "r1", opener: "m1" });
    const follow = sylo(3, "Anything else?", { turn: "t2" });
    const all = [ask, opener, answer, follow];
    const expected = ["On it. I'll look up desks.", "# Desks\n\n- A\n- B\n\nThe first is best.", "Anything else?"];

    // after a reload: every row at once, in a fresh memo
    expect(texts(threadItems(snapshot({ items: all }), newMemo(), NOW + 9000).items)).toEqual(expected);

    // live: the same memo from one frame to the next, the task's answer written word by word and then landing
    const memo = newMemo();
    const rows = (list: ThreadItem[], at: number) => threadItems(snapshot({ items: list }), memo, at).items;
    expect(texts(rows([ask, opener], NOW + 1500))).toEqual([expected[0]]);
    const writing = sylo(2, "# Desks", { turn: "t1", runId: "r1", opener: "m1", isStreaming: true, seq: undefined });
    const during = rows([ask, opener, writing], NOW + 2000);
    expect(texts(during)).toEqual([expected[0], "# Desks"]);
    expect(during.at(2)).toMatchObject({ id: "s:m2" });
    expect(texts(rows([ask, opener, answer], NOW + 3000))).toEqual(expected.slice(0, 2));
    const last = rows(all, NOW + 4000);
    expect(texts(last)).toEqual(expected);
    expect(last.filter((it) => it.kind === "assistant").every((it) => it.kind === "assistant" && it.seqs === undefined)).toBe(true);
  });

  test("two messages of one turn stay two rows, with the second still being written", () => {
    const first = sylo(1, "On it.", { turn: "t1" });
    const second = sylo(2, "Found", { turn: "t1", isStreaming: true, seq: undefined });
    const { items } = threadItems(snapshot({ items: [first, second] }), newMemo(), NOW + 5000);
    expect(texts(items)).toEqual(["On it.", "Found"]);
  });
});

describe("a picture your Sylo is making", () => {
  const making = (stepId: string, state: "running" | "done" | "failed", label = "Making a picture", startedAt = NOW - 3000): StepView => ({
    stepId,
    state,
    kind: "other",
    label,
    startedAt,
  });
  const pictureRef = {
    id: "horse".padEnd(22, "-"),
    kind: "picture" as const,
    format: "webp" as const,
    title: "A chestnut horse in the last of the light",
    version: 1,
    state: "ready" as const,
    excerpt: "1024x1024",
    bytes: 90_000,
    at: "2026-10-16T09:00:00.000Z",
    changedAt: "2026-10-16T09:00:00.000Z",
    kept: false,
  };
  const asked = [person("p:1", "Generate a picture of a horse", "sent", NOW - 5000)];
  const placesOf = (it: ChatItem | undefined) => (it?.kind === "assistant" ? (it.artifacts ?? []) : []);

  test("holds its place on the reply in waiting, in the shape its step names, with no body and nothing else", () => {
    const { items } = threadItems(snapshot({ items: asked, presence: presence("thinking"), steps: [making("st-1", "running")] }), newMemo(), NOW);
    const row = items.at(-1);
    expect(row).toMatchObject({ id: expect.stringMatching(/^sylo:waiting:/), phase: "waiting" });
    expect(placesOf(row)).toEqual([{ artifact: { id: "making:st-1", kind: "picture", title: "", width: 1, height: 1, state: "making" }, at: NOW - 3000 }]);
    const wide = threadItems(
      snapshot({ items: asked, presence: presence("thinking"), steps: [making("st-1", "running", "Making a wide picture")] }),
      newMemo(),
      NOW,
    );
    expect(placesOf(wide.items.at(-1))[0]?.artifact).toMatchObject({ width: 16, height: 9 });
  });

  test("says the maker finished once its step is done, and holds no place for a step that failed or another step", () => {
    const done = threadItems(snapshot({ items: asked, presence: presence("thinking"), steps: [making("st-1", "done")] }), newMemo(), NOW);
    expect(placesOf(done.items.at(-1))[0]?.artifact).toMatchObject({ state: "making", made: true });
    const failed = threadItems(snapshot({ items: asked, presence: presence("thinking"), steps: [making("st-1", "failed")] }), newMemo(), NOW);
    expect(failed.items.at(-1)).not.toHaveProperty("artifacts");
    const other = threadItems(snapshot({ items: asked, presence: presence("thinking"), steps: [searching("st-2")] }), newMemo(), NOW);
    expect(other.items.at(-1)).not.toHaveProperty("artifacts");
  });

  test("the reply grows out of the row that held the place, and the picture its message carries stands there in its stead", () => {
    const memo = newMemo();
    const steps = [making("st-1", "done")];
    const waiting = threadItems(snapshot({ items: asked, presence: presence("thinking"), steps }), memo, NOW);
    const row = waiting.items.at(-1)?.id;

    const writing = threadItems(snapshot({ items: [...asked, sylo("s:9", "Here is your horse", true)], presence: presence("thinking"), steps }), memo, NOW + 5);
    expect(writing.items.at(-1)).toMatchObject({ id: row, phase: "writing" });
    expect(placesOf(writing.items.at(-1)).map((a) => a.artifact.id)).toEqual(["making:st-1"]);

    // the message lands with the picture, and the turn's steps are its own: the place is gone and the picture is on the same row
    const carried: ThreadItem = { ...sylo("s:9", "Here is your horse.", false, NOW + 10, undefined, 2), artifacts: [pictureRef] } as ThreadItem;
    const landed = threadItems(snapshot({ items: [...asked, carried], presence: presence("idle") }), memo, NOW + 20);
    expect(landed.items.at(-1)?.id).toBe(row);
    expect(placesOf(landed.items.at(-1)).map((a) => a.artifact)).toEqual([expect.objectContaining({ id: pictureRef.id, kind: "picture", width: 1024 })]);
  });

  test("a place in the waiting row is the same item while nothing changes, so the row is not drawn again", () => {
    const memo = newMemo();
    const snap = snapshot({ items: asked, presence: presence("thinking"), steps: [making("st-1", "running")] });
    const first = threadItems(snap, memo, NOW).items;
    const again = threadItems(snap, memo, NOW + 16).items;
    expect(shareItems(first, again)).toBe(first);
  });
});

describe("the dots are the main thread composing, and nothing else", () => {
  const items = [person("p:1", "Look up Ramp", "sent", NOW - 1000), sylo("s:1", "On it; I'll report back.", false, NOW - 500)];
  const dots = (patch: Partial<ChatSnapshot>) =>
    threadItems(snapshot({ items, ...patch }), newMemo(), NOW + 10_000).items.some((it) => it.id.startsWith("sylo:waiting:"));

  test("tasks running and the thread idle (presence working) show none, however many tasks run", () => {
    expect(dots({ presence: presence("working"), runs: [run("r1", "Ramp", "Reading"), run("r2", "Ramp again", "Reading")] })).toBe(false);
    expect(dots({ presence: presence("working"), runs: [] })).toBe(false);
  });

  test("the main thread composing shows them, with tasks running or not", () => {
    expect(dots({ presence: presence("thinking"), runs: [run("r1", "Ramp", "Reading")] })).toBe(true);
    expect(dots({ presence: presence("thinking"), runs: [] })).toBe(true);
  });
});
