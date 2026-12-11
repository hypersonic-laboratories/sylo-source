// The person's Mepedia pages on the clients' shared side (client protocol, rules 186 to 195): what a session sends for a screen that lists,
// reads, edits and removes pages, what it holds of every frame your Sylo sends, and what it does across connections, keys and older Sylos.
import { describe, expect, it } from "vitest";
import { decodeClientFrame, encodeServerFrame } from "./codec.ts";
import { type ClientFrame, type ListedPage, MAX_ARTICLE_BYTES, PAGE_RECEIPTS_MINOR, PAGES_MINOR, type ServerFrame } from "./frames.ts";
import { RECEIPTS_MINOR } from "./receipts.ts";
import { ChatSession, NOTE_OP_GIVE_UP_MS, SESSION_MINOR, type SessionSigner, type Step } from "./session.ts";

const AT = Date.UTC(2026, 9, 14, 12, 0, 0);
const ANA = "AAECAwQFBgcICQoLDA0ODw";
const REX = "AAECAwQFBgcICQoLDA0OEA";
const YOU = "AAECAwQFBgcICQoLDA0OEQ";

function session(now: () => number = () => AT, signer?: SessionSigner): ChatSession {
  let next = 0;
  return new ChatSession({
    afterSeq: 0,
    now,
    newId: () => {
      next += 1;
      return `id-${next}`;
    },
    ...(signer === undefined ? {} : { signer }),
  });
}

function sent(step: Step): ClientFrame[] {
  return step.frames.flatMap((wire) => {
    const decoded = decodeClientFrame(wire);
    if (!decoded.ok) {
      throw new Error(`the client wrote a frame the server would refuse: ${decoded.code}`);
    }
    return decoded.frame.type === "ping" ? [] : [decoded.frame];
  });
}

function feed(chat: ChatSession, ...frames: ServerFrame[]): Step {
  const steps = frames.map((frame) => chat.received(encodeServerFrame(frame)));
  return { frames: steps.flatMap((step) => step.frames), events: steps.flatMap((step) => step.events), shouldReconnect: false };
}

const line = (page: string, at: number, version = 1, title = "Ana"): ListedPage => ({
  page,
  address: `person/${title.toLowerCase()}`,
  title,
  version,
  by: "you",
  at,
  size: 10,
});
const pagesSync = (changed: number, store = "store-a", count = 2): Extract<ServerFrame, { type: "pages" }> => ({ type: "pages", store, count, changed });
const whole = {
  store: "store-a",
  page: ANA,
  address: "person/ana",
  title: "Ana",
  article: "Ana is kind.",
  version: 2,
  by: "you",
  at: AT,
  pins: 1,
  conflicts: 0,
} as const;

/** A session on a connection of `minor`, its sync read with `sync` in it. */
function onMinor(minor: number, chat = session(), ...sync: ServerFrame[]): ChatSession {
  chat.connected();
  feed(chat, { type: "welcome", minor, latestSeq: 0, serverMinor: Math.max(minor, 10) }, { type: "presence", state: "idle", since: AT }, ...sync, {
    type: "pong",
  });
  return chat;
}

describe("the person's pages on a session", () => {
  it("speaks the minor that added pages or a later one, and takes pages only on a connection of it", () => {
    expect(SESSION_MINOR).toBeGreaterThanOrEqual(PAGES_MINOR);
    const chat = session();
    expect(chat.takesPages).toBe(false);
    expect(onMinor(PAGES_MINOR, chat).takesPages).toBe(true);
    chat.disconnected();
    expect(chat.takesPages).toBe(false);
    expect(onMinor(PAGES_MINOR - 1).takesPages).toBe(false);
  });

  it("lists the newest pages when a screen asks, takes the page asked for, and asks for the next after the last one held", () => {
    const chat = onMinor(PAGES_MINOR, session(), pagesSync(5));
    expect(chat.pages.status).toBe("idle");
    expect(sent(chat.listPages())).toEqual([{ type: "pages_list", requestId: "id-1" }]);
    expect(chat.pages.status).toBe("loading");
    // a page answering another request is dropped
    feed(chat, { type: "pages_page", requestId: "other", pages: [line(REX, AT)], more: false, store: "store-a" });
    expect(chat.pages.pages).toEqual([]);
    const step = feed(chat, { type: "pages_page", requestId: "id-1", pages: [line(ANA, AT + 2)], more: true, store: "store-a" });
    expect(step.events).toEqual([{ kind: "pages" }]);
    expect(chat.pages).toMatchObject({ status: "ready", store: "store-a", pages: [line(ANA, AT + 2)], more: true, count: 2 });
    expect(sent(chat.morePages())).toEqual([{ type: "pages_list", requestId: "id-2", before: { at: AT + 2, page: ANA } }]);
    expect(chat.pages.loadingMore).toBe(true);
    expect(sent(chat.morePages())).toEqual([]);
    feed(chat, { type: "pages_page", requestId: "id-2", pages: [line(REX, AT + 1, 1, "Rex")], more: false, store: "store-a" });
    expect(chat.pages.pages.map((page) => page.page)).toEqual([ANA, REX]);
    expect(chat.pages.more).toBe(false);
    expect(sent(chat.morePages())).toEqual([]);
    expect(sent(chat.forgetPages())).toEqual([]);
    expect(chat.pages).toMatchObject({ status: "idle", pages: [] });
  });

  it("applies each page your Sylo tells of: a change moves it first, a removal takes it out, an older version changes nothing", () => {
    const chat = onMinor(PAGES_MINOR, session(), pagesSync(5));
    chat.listPages();
    feed(chat, { type: "pages_page", requestId: "id-1", pages: [line(ANA, AT + 2, 2), line(REX, AT + 1, 1, "Rex")], more: false, store: "store-a" });
    const changed = feed(chat, { type: "page", ...line(REX, AT + 3, 2, "Rex") }, { ...pagesSync(6), after: 5 });
    expect(changed.events).toEqual([
      { kind: "page", page: { type: "page", ...line(REX, AT + 3, 2, "Rex") }, store: "store-a" },
      { kind: "pages" },
      { kind: "pages" },
    ]);
    expect(chat.pages.pages.map((page) => [page.page, page.version])).toEqual([
      [REX, 2],
      [ANA, 2],
    ]);
    // a `pages` that follows the one read asks for nothing
    expect(sent(changed)).toEqual([]);
    feed(chat, { type: "page", ...line(ANA, AT, 1) });
    expect(chat.pages.pages.find((page) => page.page === ANA)?.version).toBe(2);
    feed(chat, { type: "page", page: ANA, version: 3, gone: AT + 4 }, { type: "page", ...line(YOU, AT + 5, 1, "You") });
    expect(chat.pages.pages.map((page) => page.page)).toEqual([YOU, REX]);
  });

  it("leaves a changed page that sorts after the last one held for its page while more are left", () => {
    const chat = onMinor(PAGES_MINOR, session(), pagesSync(5));
    chat.listPages();
    feed(chat, { type: "pages_page", requestId: "id-1", pages: [line(ANA, AT + 2)], more: true, store: "store-a" });
    feed(chat, { type: "page", ...line(REX, AT + 1, 1, "Rex") });
    expect(chat.pages.pages.map((page) => page.page)).toEqual([ANA]);
    feed(chat, { type: "page", ...line(REX, AT + 3, 2, "Rex") });
    expect(chat.pages.pages.map((page) => page.page)).toEqual([REX, ANA]);
  });

  it("lists again when your Sylo says a change was missed, and drops all it held for another store's pages", () => {
    const chat = onMinor(PAGES_MINOR, session(), pagesSync(5));
    chat.listPages();
    feed(chat, { type: "pages_page", requestId: "id-1", pages: [line(ANA, AT)], more: false, store: "store-a" });
    expect(sent(feed(chat, { ...pagesSync(7), after: 6 }))).toEqual([{ type: "pages_list", requestId: "id-2" }]);
    expect(chat.pages.status).toBe("stale");
    feed(chat, { type: "pages_page", requestId: "id-2", pages: [line(ANA, AT)], more: false, store: "store-a" });
    expect(chat.pages.status).toBe("ready");
    chat.editPage("op-1", "store-a", { page: ANA, version: 1 }, "Ana is kind.");
    const moved = feed(chat, pagesSync(1, "store-b"));
    expect(chat.pages).toMatchObject({ store: "store-b", pages: [], status: "loading" });
    expect(moved.events).toContainEqual({ kind: "page_result", opId: "op-1", outcome: "refused", code: "stale" });
    expect(sent(moved)).toEqual([{ type: "pages_list", requestId: "id-3" }]);
    expect(chat.pages.ops.size).toBe(0);
  });

  it("reads one page whole by its id or address, answered once, and says offline or unavailable where it can't ask", () => {
    const chat = session();
    expect(chat.getPage("get-1", { page: ANA }).events).toEqual([{ kind: "page_article", requestId: "get-1", outcome: "offline" }]);
    expect(onMinor(PAGES_MINOR - 1).getPage("get-1", { page: ANA }).events).toEqual([{ kind: "page_article", requestId: "get-1", outcome: "unavailable" }]);
    onMinor(PAGES_MINOR, chat, pagesSync(5));
    expect(sent(chat.getPage("get-2", { address: "person/you" }))).toEqual([{ type: "page_get", requestId: "get-2", address: "person/you" }]);
    expect(sent(chat.getPage("get-3", { page: ANA }))).toEqual([{ type: "page_get", requestId: "get-3", page: ANA }]);
    const answered = feed(chat, { type: "page_article", requestId: "get-3", ...whole }, { type: "page_article", requestId: "get-3", ...whole });
    expect(answered.events).toEqual([{ kind: "page_article", requestId: "get-3", outcome: "answered", read: whole }]);
    expect(feed(chat, { type: "page_article", requestId: "get-2", code: "gone" }).events).toEqual([
      { kind: "page_article", requestId: "get-2", outcome: "refused", code: "gone" },
    ]);
    chat.getPage("get-4", { page: ANA });
    expect(chat.disconnected().events).toContainEqual({ kind: "page_article", requestId: "get-4", outcome: "offline" });
    // never sent again on the next connection
    chat.connected();
    expect(sent(feed(chat, { type: "welcome", minor: PAGES_MINOR, latestSeq: 0, serverMinor: PAGES_MINOR }))).toEqual([]);
  });

  it("sends the person's edit and removal under the marker they read the page under, and refuses one under another as stale", () => {
    const chat = session();
    expect(chat.editPage("op-1", "store-a", { page: ANA, version: 2 }, "Ana.").events).toEqual([{ kind: "page_result", opId: "op-1", outcome: "offline" }]);
    onMinor(PAGES_MINOR, chat, pagesSync(5));
    expect(sent(chat.editPage("op-2", "store-a", { page: ANA, version: 2 }, "Ana is kind."))).toEqual([
      { type: "page_edit", opId: "op-2", store: "store-a", page: ANA, version: 2, article: "Ana is kind." },
    ]);
    expect(sent(chat.editPage("op-3", "store-a", { subject: { name: "Rex", kind: "pet" } }, "Rex."))).toEqual([
      { type: "page_edit", opId: "op-3", store: "store-a", subject: { name: "Rex", kind: "pet" }, version: 0, article: "Rex." },
    ]);
    expect(sent(chat.editPage("op-4", "store-a", { you: true }, "Me."))).toEqual([
      { type: "page_edit", opId: "op-4", store: "store-a", you: true, version: 0, article: "Me." },
    ]);
    expect(sent(chat.removePage("op-5", "store-a", ANA, 3))).toEqual([{ type: "page_remove", opId: "op-5", store: "store-a", page: ANA, version: 3 }]);
    expect([...chat.pages.ops.keys()]).toEqual(["op-2", "op-3", "op-4", "op-5"]);
    const stale = chat.editPage("op-6", "store-old", { page: ANA, version: 2 }, "Ana.");
    expect(sent(stale)).toEqual([]);
    expect(stale.events).toEqual([{ kind: "page_result", opId: "op-6", outcome: "refused", code: "stale" }]);
    // an op id in use, an article past the store's ceiling, or one with a lone surrogate isn't sent
    expect(chat.editPage("op-2", "store-a", { page: ANA, version: 2 }, "Ana.").events).toEqual([{ kind: "not_sent", problem: "malformed" }]);
    expect(chat.editPage("op-7", "store-a", { page: ANA, version: 2 }, "a".repeat(MAX_ARTICLE_BYTES + 1)).events).toEqual([
      { kind: "not_sent", problem: "too_long" },
    ]);
    expect(chat.editPage("op-8", "store-a", { page: ANA, version: 2 }, "Ana \ud800").events).toEqual([{ kind: "not_sent", problem: "malformed" }]);
    // the largest article goes
    expect(sent(chat.editPage("op-9", "store-a", { page: ANA, version: 2 }, "\u{1F994}".repeat(MAX_ARTICLE_BYTES / 4)))).toHaveLength(1);
  });

  it("tells each answer once, with what your Sylo said, and hands on the page as it is before a refusal for a change meanwhile", () => {
    const chat = onMinor(PAGES_MINOR, session(), pagesSync(5));
    chat.editPage("op-1", "store-a", { page: ANA, version: 1 }, "Ana.");
    chat.editPage("op-2", "store-a", { page: ANA, version: 1 }, "Ana [^n9].");
    chat.removePage("op-3", "store-a", REX, 1);
    expect(feed(chat, { type: "page_result", opId: "op-1", outcome: "done", page: ANA, version: 2, long: true }).events).toEqual([
      { kind: "page_result", opId: "op-1", outcome: "done", page: ANA, version: 2, long: true },
      { kind: "pages" },
    ]);
    const changed = feed(
      chat,
      { type: "page_article", opId: "op-2", ...whole },
      { type: "page_result", opId: "op-2", outcome: "refused", code: "changed" },
      { type: "page_result", opId: "op-2", outcome: "refused", code: "changed" },
    );
    expect(changed.events).toEqual([
      { kind: "page_shown", opId: "op-2", read: whole },
      { kind: "page_result", opId: "op-2", outcome: "refused", code: "changed" },
      { kind: "pages" },
    ]);
    // a page shown for an op this device doesn't keep is dropped
    expect(feed(chat, { type: "page_article", opId: "op-2", ...whole }).events).toEqual([]);
    expect(feed(chat, { type: "page_result", opId: "op-3", outcome: "refused", code: "citation_unknown", ref: "n9", line: 1 }).events).toEqual([
      { kind: "page_result", opId: "op-3", outcome: "refused", code: "citation_unknown", ref: "n9", line: 1 },
      { kind: "pages" },
    ]);
    expect(chat.pages.ops.size).toBe(0);
  });

  it("keeps an op answered without keys, and sends it again once after a session and when your Sylo wakes", () => {
    const signer: SessionSigner = { session: () => ({ type: "session", intent: "aW50ZW50", sealedKeys: "a2V5cw" }) };
    const chat = session(() => AT, signer);
    chat.connected();
    feed(chat, { type: "welcome", minor: PAGES_MINOR, latestSeq: 0, serverMinor: PAGES_MINOR, activationKey: "YWN0aXZl" });
    feed(chat, { type: "presence", state: "sleeping", since: AT });
    chat.listPages();
    expect(chat.pages.status).toBe("locked");
    expect(sent(chat.editPage("op-1", "store-a", { you: true }, "Me."))).toEqual([]);
    feed(chat, { type: "hosts", hosts: [] }, pagesSync(5), { type: "pong" });
    expect(sent(chat.editPage("op-1", "store-a", { you: true }, "Me."))).toEqual([
      { type: "page_edit", opId: "op-1", store: "store-a", you: true, version: 0, article: "Me." },
    ]);
    feed(chat, { type: "page_result", opId: "op-1", outcome: "refused", code: "no_keys" });
    expect(chat.pages.ops.get("op-1")?.waiting).toBe("keys");
    const again = feed(chat, { type: "rekey", activationKey: "YWN0aXZl" });
    expect(sent(again).filter((frame) => frame.type === "page_edit")).toHaveLength(1);
    feed(chat, { type: "page_result", opId: "op-1", outcome: "refused", code: "no_keys" });
    // after one session, only waking sends it again
    expect(sent(feed(chat, { type: "rekey", activationKey: "YWN0aXZl" })).filter((frame) => frame.type === "page_edit")).toHaveLength(0);
    expect(sent(feed(chat, { type: "presence", state: "idle", since: AT })).filter((frame) => frame.type === "page_edit")).toHaveLength(1);
  });

  it("sends the ops it keeps again after each welcome, gives one up after twelve hours, and every one to a Sylo without pages", () => {
    let now = AT;
    const chat = onMinor(
      PAGES_MINOR,
      session(() => now),
      pagesSync(5),
    );
    chat.listPages();
    feed(chat, { type: "pages_page", requestId: "id-1", pages: [line(ANA, AT)], more: false, store: "store-a" });
    chat.editPage("op-1", "store-a", { page: ANA, version: 1 }, "Ana.");
    now += 1000;
    chat.removePage("op-2", "store-a", ANA, 1);
    chat.disconnected();
    chat.connected();
    const resent = feed(chat, { type: "welcome", minor: PAGES_MINOR, latestSeq: 0, serverMinor: PAGES_MINOR });
    expect(sent(resent).map((frame) => (frame.type === "page_edit" || frame.type === "page_remove" ? frame.opId : frame.type))).toEqual(["op-1", "op-2"]);
    chat.disconnected();
    now = AT + NOTE_OP_GIVE_UP_MS;
    chat.connected();
    const late = feed(chat, { type: "welcome", minor: PAGES_MINOR, latestSeq: 0, serverMinor: PAGES_MINOR });
    expect(late.events).toContainEqual({ kind: "page_result", opId: "op-1", outcome: "unknown" });
    expect(sent(late).map((frame) => (frame.type === "page_remove" ? frame.opId : frame.type))).toEqual(["op-2"]);
    chat.disconnected();
    chat.connected();
    const older = feed(chat, { type: "welcome", minor: PAGES_MINOR - 1, latestSeq: 0, serverMinor: PAGES_MINOR - 1 });
    expect(older.events).toContainEqual({ kind: "page_result", opId: "op-2", outcome: "unknown" });
    expect(sent(older)).toEqual([]);
    expect(chat.pages).toMatchObject({ status: "unavailable", pages: [], store: undefined });
    expect(chat.listPages().frames).toEqual([]);
  });

  it("asks for a list it was refused for want of keys again when your Sylo wakes, and one refused as busy only when a screen asks", () => {
    const chat = onMinor(PAGES_MINOR, session(), pagesSync(5));
    chat.listPages();
    feed(chat, { type: "pages_page", requestId: "id-1", pages: [], more: false, code: "no_keys" });
    expect(chat.pages.status).toBe("locked");
    feed(chat, { type: "presence", state: "sleeping", since: AT + 1 });
    expect(sent(feed(chat, { type: "presence", state: "idle", since: AT + 2 }))).toEqual([{ type: "pages_list", requestId: "id-2" }]);
    feed(chat, { type: "pages_page", requestId: "id-2", pages: [], more: false, code: "busy" });
    expect(chat.pages.status).toBe("busy");
    expect(sent(feed(chat, { ...pagesSync(9), after: 8 }))).toEqual([]);
    expect(sent(chat.listPages())).toEqual([{ type: "pages_list", requestId: "id-3" }]);
  });
});

describe("receipts for the pages your Sylo writes", () => {
  it("are told once, as they come, with the store they came under, and send nothing back (rule 201)", () => {
    const chat = onMinor(PAGE_RECEIPTS_MINOR, session(), { type: "notes", store: "store-a", count: 0, changed: AT }, pagesSync(AT));
    const receipt = { type: "page_receipt", page: ANA, version: 2, change: "written", cause: "turn", turn: "turn-1", seq: 4, held: 1 } as const;
    const step = feed(chat, receipt);
    expect(step.events).toEqual([{ kind: "page_receipt", receipt, store: "store-a" }]);
    expect(sent(step)).toEqual([]);
  });

  it("never reach a connection of an older minor: the server writes none for it (rule 203)", () => {
    const receipt = { type: "page_receipt", page: ANA, version: 2, change: "made", cause: "turn" } as const;
    expect(() => encodeServerFrame(receipt, PAGE_RECEIPTS_MINOR - 1)).toThrow();
    expect(encodeServerFrame(receipt, PAGE_RECEIPTS_MINOR)).toContain('"page_receipt"');
  });
});

describe("receipts told again in a sync", () => {
  const told = { type: "receipt", kind: "page", target: ANA, change: "made", version: 2, at: AT, turn: "turn-1", seq: 4, standing: "gone" } as const;

  it("are handed on as they come, with the store they came under, and send nothing back (rule 860)", () => {
    const chat = onMinor(RECEIPTS_MINOR, session(), { type: "notes", store: "store-a", count: 0, changed: AT }, pagesSync(AT));
    // The server writes it at the connection's minor, 120, which is above what the codec's default speaks.
    const step = chat.received(encodeServerFrame(told, RECEIPTS_MINOR));
    expect(step.events).toEqual([{ kind: "receipt", receipt: told, store: "store-a" }]);
    expect(sent(step)).toEqual([]);
  });

  it("never reach a connection of an older minor: the server writes none for it (rule 865)", () => {
    expect(() => encodeServerFrame(told, RECEIPTS_MINOR - 1)).toThrow();
    expect(encodeServerFrame(told, RECEIPTS_MINOR)).toContain('"receipt"');
  });

  it("are refused when a card holds words its standing says it should not (rule 862)", () => {
    const shown = { page: ANA, address: "person/ana", title: "Ana", version: 2, by: "sylo", at: AT, size: 3 };
    expect(() => encodeServerFrame({ ...told, shown }, RECEIPTS_MINOR)).toThrow();
    expect(encodeServerFrame({ ...told, standing: "current", shown }, RECEIPTS_MINOR)).toContain('"shown"');
  });
});
