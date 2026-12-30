/**
 * What the chat with a person draws for each state of a message of the person's own, read from the real engine (core/chats/chats.ts over the real crypto core
 * and the relay its own tests use), not from the examples: Sending, then Sent; Waiting; "Not sent. Try again"; "You removed a message"; what the confirm over
 * Remove asks as the message moves on; and what sign-out says of what hasn't gone. The rows go through the screen's own layout (./thread-rows) and words.
 */
import type { SyloCrypto } from "@sylo/crypto";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { createChats, type OwnChats } from "../../core/chats/chats.ts";
import type { ChatRow, OneChat } from "../../core/chats/face.ts";
import type { KeptChats } from "../../core/chats/kept-chats.ts";
import { chainOf, Presence } from "../../core/chats/test-phone.ts";
import { ChatServer, EDGE, refusal, talkOf } from "../../core/chats/test-server.ts";
import { MemoryShelf, storeOn } from "../../core/chats/test-store.ts";
import { b64u, made } from "../../core/chats/test-world.ts";
import type { ChatsSource, PhoneChats } from "../../core/device/phone-chats.ts";
import { noPhoneCore, phoneCore } from "../../core/device/test-core.ts";
import { Mismatched } from "../../core/people/mismatched.ts";
import { PinFollows } from "../../core/people/pin-follows.ts";
import { placeWords, removeWords, underWords, unsentWords } from "./chat-words";
import { createThreadRows, isQuiet } from "./thread-rows";

const MINUTE = 60_000;

const store = vi.hoisted(() => ({ open: (): unknown => undefined }));
vi.mock("../../core/chats/chat-shelf.ts", async (actual) => ({
  ...(await actual<typeof import("../../core/chats/chat-shelf.ts")>()),
  openKeptChats: async () => store.open(),
}));

/** The person's phone with Sam as a contact who has a talk card, over one store: the least of what the engine's own tests set up. */
function handsetOf(core: SyloCrypto, server: ChatServer) {
  const shelf = new MemoryShelf();
  const { me, other } = server.world;
  const talks = [talkOf(core, me)];
  let kept: KeptChats | undefined;
  store.open = () => {
    kept?.close();
    kept = storeOn(shelf);
    return kept;
  };
  const phone: PhoneChats = {
    ...chainOf(me),
    id: made("device 1", 16),
    core,
    livesAtHome: () => false,
    checkOwnCard: (card) => (b64u(card) === b64u(me.card.bytes) ? talks[0]?.keys : undefined),
    sealChats: async (_name, _slot, plaintext) => plaintext,
    openChats: async (_name, _slot, envelope) => envelope,
    openTalk: async ({ id }) => (id === "talk-0" && talks[0] !== undefined ? { ...talks[0], drop: () => undefined } : undefined),
    requestProof: async () => new Uint8Array(3),
  };
  const source: ChatsSource = {
    phone: async () => phone,
    signer: async () => phone,
    talkRecords: async () => [{ id: "talk-0", version: 1, envelope: new Uint8Array() }],
    line: async (account) => (b64u(account) === b64u(me.account) ? me : other).line.map(({ bytes }) => bytes),
    pins: async () => [other.known()],
    talkCard: async (account) => (b64u(account) === b64u(me.account) ? me : other).card.bytes,
    contactCard: async () => ({ card: other.card.bytes, conflict: false }),
    livesAtHome: async () => false,
    cardOwed: async () => undefined,
    cardInChats: async () => undefined,
    cardLooked: () => () => undefined,
    edgeOrigin: EDGE,
  };
  return { source, rest: { fetch: server.fetch, open: server.open, presence: new Presence(), follow: new PinFollows().follow, mismatched: new Mismatched() } };
}

/** What the screen draws for the rows, a line each: a message's words with what stands under it, or the words standing in a message's place. */
function drawn(rows: readonly ChatRow[], mayWrite = true): readonly string[] {
  const thread = createThreadRows();
  return thread.lay(thread.items(rows), Date.now()).map(({ row, under }) => {
    if (row.is === "words") {
      if (!under) return row.words;
      const canRetry = row.state === "failed" && mayWrite;
      return `${row.words} | ${underWords(row.state, canRetry)}${canRetry ? " Try again" : ""}`;
    }
    return isQuiet(row) ? `(${row.is})` : `[${placeWords(row, "Sam")}]`;
  });
}

describe.skipIf(noPhoneCore)("a chat with a person over the real engine", async () => {
  const core = noPhoneCore ? undefined : await phoneCore();
  if (core === undefined) return;
  const ends: (() => void)[] = [];

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
    vi.setSystemTime(Date.UTC(2026, 11, 24, 12, 0, 0));
  });
  afterEach(() => {
    for (const end of ends.splice(0)) end();
    vi.useRealTimers();
  });

  const pass = async (ms = 0): Promise<void> => {
    for (let turn = 0; turn < 12; turn += 1) await vi.advanceTimersByTimeAsync(0);
    if (ms > 0) {
      await vi.advanceTimersByTimeAsync(ms);
      await pass();
    }
  };
  const open = async (...said: readonly string[]): Promise<{ server: ChatServer; chats: OwnChats; chat: OneChat }> => {
    const server = new ChatServer(core);
    for (const [at, words] of said.entries()) server.say(at % 2 === 0 ? server.world.other : server.world.me, words);
    const { source, rest } = handsetOf(core, server);
    const chats = createChats({ ...source, ...rest });
    ends.push(chats.start());
    await pass();
    const chat = chats.open(b64u(server.world.pair.other));
    if (chat === undefined) throw new Error("no chat");
    await pass();
    return { server, chats, chat };
  };

  test("draws a message as on its way, then Waiting while it can't go, then Sent under the newest alone", async () => {
    const { server, chats, chat } = await open("Friday?", "Yes");
    expect(drawn(chat.view.rows)).toEqual(["Friday?", "Yes | Sent"]);
    server.answer = (what) => (what === "messages" ? Response.error() : undefined);
    expect(chat.send("At eight")).toBe(true);
    // on its way: nothing under it, and Sent moves off the one before
    expect(drawn(chat.view.rows)).toEqual(["Friday?", "Yes", "At eight"]);
    expect(unsentWords(chats.view.unsent)).toBe("1 message or removal is waiting and won’t be sent.");
    await pass();
    expect(drawn(chat.view.rows)).toEqual(["Friday?", "Yes", "At eight | Waiting"]);
    server.answer = undefined;
    await pass(MINUTE);
    expect(drawn(chat.view.rows)).toEqual(["Friday?", "Yes", "At eight | Sent"]);
    expect(unsentWords(chats.view.unsent)).toBeUndefined();
  });

  test("draws one that didn't go as Not sent. Try again, sent again by its row, then removed in its place", async () => {
    const { server, chat } = await open("Friday?");
    server.answer = (what) => (what === "messages" ? refusal("day_full") : undefined);
    chat.send("Yes");
    await pass(MINUTE);
    expect(drawn(chat.view.rows)).toEqual(["Friday?", "Yes | Not sent. Try again"]);
    const failed = chat.view.rows.at(-1);
    expect(removeWords(failed?.is === "words" ? failed.state : undefined, "Sam").title).toBe("Remove message?");
    server.answer = undefined;
    chat.retry(failed?.key ?? "");
    await pass();
    expect(drawn(chat.view.rows)).toEqual(["Friday?", "Yes | Sent"]);
    // the confirm reads the row afresh: the same key now asks as one that went
    const sent = chat.view.rows.find((row) => row.key === failed?.key);
    expect(removeWords(sent?.is === "words" ? sent.state : undefined, "Sam").title).toBe("Remove for everyone?");
    chat.remove(failed?.key ?? "");
    expect(drawn(chat.view.rows)).toEqual(["Friday?", "[You removed a message]"]);
  });

  test("takes nothing, and offers no Try again, where the person may not write", async () => {
    const server = new ChatServer(core);
    server.say(server.world.other, "Friday?");
    server.can = "read";
    const { source, rest } = handsetOf(core, server);
    const chats = createChats({ ...source, ...rest });
    ends.push(chats.start());
    await pass();
    const chat = chats.open(b64u(server.world.pair.other));
    await pass();
    expect(chat?.view.writing).toEqual({ may: false, why: "not_connected" });
    expect(chat?.send("Yes")).toBe(false);
    expect(drawn(chat?.view.rows ?? [], false)).toEqual(["Friday?"]);
  });
});
