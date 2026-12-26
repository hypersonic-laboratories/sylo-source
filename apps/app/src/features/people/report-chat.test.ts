/**
 * A report from a chat (./report-chat.ts): whom the chat's address names and what may go, from the session's chats; and with chats off (`chats` undefined, as
 * until they are switched on, and on the web and the desktop), nobody and nothing, and no chat is opened.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { EXAMPLES, ExampleChats } from "@/core/chats/example-chats";
import { RELEASE } from "@/release";

const at = vi.hoisted(() => ({ session: { chats: undefined as unknown, links: undefined as unknown } }));
vi.mock("@/session/session", () => ({ useSession: { getState: () => at.session } }));

const { chatAccount, chatReads, chatReported, hasChats } = await import("./report-chat");
const { createReportItems, itemsToSend } = await import("./report-items");

const contact = { id: "c1", account: EXAMPLES.talking.account, name: "Sam Lee" };
const links = { load: async () => ({ state: "ready", contacts: [contact] }) };

beforeEach(() => {
  at.session = { chats: undefined, links };
});

describe("a report from a chat", () => {
  it("finds the account by the contact's record id, never an account id, and gives what may go, letting the chat go after", async () => {
    const chats = new ExampleChats({ of: [EXAMPLES.talking] });
    at.session = { chats, links };
    expect(hasChats()).toBe(true);
    expect(await chatAccount("c1")).toEqual({ account: contact.account, name: "Sam Lee" });
    expect(await chatAccount(contact.account)).toBeUndefined();
    expect(await chatAccount(undefined)).toBeUndefined();
    const opened = vi.spyOn(chats, "open");
    const report = chatReported(contact.account, undefined);
    expect(report?.messages.at(-1)?.mine).toBe(false);
    expect(opened).toHaveBeenCalledOnce();
    expect(chatReported(undefined, undefined)).toBeUndefined();
  });

  it("is nobody and nothing with chats off, as in every build today, and opens no chat", async () => {
    expect(RELEASE.chats).toBe(false);
    expect(hasChats()).toBe(false);
    expect(await chatAccount("c1")).toBeUndefined();
    expect(chatReported(contact.account, undefined)).toBeUndefined();
  });
});

describe("what goes from a chat's report", () => {
  const signed = (words: string) => new TextEncoder().encode(words);
  const chatOf = (...said: string[]) => ({
    name: `d.${"A".repeat(43)}`,
    messages: said.map((words, index) => ({ seq: index + 1, mine: false, at: index, words, signed: signed(words) })),
    cards: [signed("card")],
    short: false,
  });

  it("is the part of the read on screen, even when an earlier read ends after a later one began", async () => {
    const reads = chatReads();
    // the first read is slow and holds a message that was taken back before the second
    const gates: ((chat: ReturnType<typeof chatOf>) => void)[] = [];
    const store = createReportItems(() => new Promise((done) => gates.push((chat) => done(reads.read(chat)))));
    store.getState().turn(true);
    store.getState().turn(false);
    store.getState().turn(true);
    gates[1]?.(chatOf("hello", "stop"));
    await Promise.resolve();
    await Promise.resolve();
    gates[0]?.(chatOf("hello", "taken back", "stop"));
    await Promise.resolve();
    await Promise.resolve();
    const shown = store.getState();
    const listed = itemsToSend(shown)?.map((item) => item.says);
    expect(listed).toEqual([{ text: "stop" }, { text: "hello" }]);
    expect(reads.partOf(shown.read)?.messages.map(({ message }) => new TextDecoder().decode(message))).toEqual(["hello", "stop"]);
  });

  it("is nothing for a read that listed nothing, or none", () => {
    const reads = chatReads();
    expect(reads.partOf(reads.read(undefined))).toBeUndefined();
    expect(reads.partOf(undefined)).toBeUndefined();
    expect(reads.partOf({ ok: true, items: [], short: false })).toBeUndefined();
  });
});
