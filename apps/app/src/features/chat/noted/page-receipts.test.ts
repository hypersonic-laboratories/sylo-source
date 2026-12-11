// Chat's receipts for Mepedia pages in a signed-in build, driven the way the app drives them: src/core's real chat store over a socket that
// never touches the network, a pretend Sylo that writes the conversation (./pretend-chat) and keeps pages (../../mepedia/pages/pretend-pages),
// the holder (./page-receipts) and the chat's own mapping to rows (../thread-map). What a person reads comes through the receipts' own words
// (./page-words); nothing draws. No receipt ever offers an undo.
import { type NoteSubject, PAGE_RECEIPTS_MINOR, type ServerFrame } from "@sylo/protocol/client/frames";
import { RECEIPTS_MINOR } from "@sylo/protocol/client/receipts";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { ChatStore } from "../../../core/chat/store";
import { PretendSylo } from "../../mepedia/noted/pretend";
import { PretendPages } from "../../mepedia/pages/pretend-pages";
import { newMemo, threadItems } from "../thread-map";
import { LivePageReceipts, type PageReceipt } from "./page-receipts";
import { heldWords, opens, pageReceiptTitle, pageReceiptView } from "./page-words";
import { PretendChat } from "./pretend-chat";

const AT = Date.UTC(2026, 9, 14, 9, 41, 0);
const ANA: NoteSubject = { name: "Ana Souza", kind: "person" };
const CASA: NoteSubject = { name: "Casa Lume", kind: "place" };

async function signedIn(minor = PAGE_RECEIPTS_MINOR) {
  const sylo = new PretendSylo({
    now: () => Date.now(),
    minor,
    notes: [
      { text: "Ana likes the back room at Casa Lume", about: [ANA, CASA] },
      { text: "Ana is vegetarian", about: [ANA] },
    ],
  });
  const talk = new PretendChat(sylo, () => Date.now());
  const pages = new PretendPages(sylo, {
    now: () => Date.now(),
    pages: [{ subject: CASA, article: (notes) => `Casa Lume has a back room.[^n${notes.about("Casa Lume")[0]}]` }],
  });
  let ids = 0;
  const chat = new ChatStore({
    url: "wss://edge.example.com/connect",
    token: () => Promise.resolve("t".repeat(40)),
    socket: () => sylo.socket(),
    newId: () => `msg-${++ids}`,
    random: () => 0.5,
    now: () => Date.now(),
  });
  let ops = 0;
  const receipts = new LivePageReceipts({ newId: () => `op-${++ops}`, now: () => Date.now() });
  receipts.link(chat);
  const memo = newMemo();
  chat.start();
  await vi.waitFor(() => expect(sylo.latest).toBeDefined());
  vi.setSystemTime(AT);
  sylo.latest?.open();
  await settled();
  /** The page receipts each reply of the main thread shows, as the chat's rows carry them. */
  const rows = () =>
    threadItems(chat.getSnapshot(), memo, Date.now(), null, undefined, receipts.place(chat.getSnapshot()))
      .items.filter((item) => item.kind === "assistant")
      .map((item) => ({ text: item.kind === "assistant" ? item.text : "", paged: item.kind === "assistant" ? (item.paged ?? []) : [] }));
  /** One turn: the person asks, your Sylo thinks, makes its page changes, writes its reply and rests. */
  const turn = async (asked: string, during: () => void, reply = "Done.") => {
    talk.personSaid(asked);
    talk.thinks();
    during();
    const id = talk.writes(reply);
    talk.lands(id, reply);
    talk.rests();
    await settled();
  };
  return { sylo, talk, pages, chat, receipts, rows, turn };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "setInterval", "clearTimeout", "clearInterval", "Date", "queueMicrotask"] });
  vi.setSystemTime(AT);
});

afterEach(() => {
  vi.useRealTimers();
});

const settled = (): Promise<unknown> => vi.advanceTimersByTimeAsync(0);
const read = (receipt: PageReceipt | undefined) => (receipt === undefined ? undefined : pageReceiptView(receipt, "Sylo"));

describe("a page your Sylo changed in a turn", () => {
  test("shows under that turn's reply, named by the page's title, with Open and Remove this article, and never an undo", async () => {
    const t = await signedIn();
    await t.turn("Write up Ana.", () => t.pages.syloWrites(ANA, "Ana is vegetarian.[^n2]", t.talk.where()), "Ana has a page now.");
    const [reply] = t.rows();
    expect(reply?.text).toBe("Ana has a page now.");
    expect(reply?.paged).toHaveLength(1);
    const view = read(reply?.paged[0]);
    expect(view).toMatchObject({ title: "Wrote Ana Souza’s page", mark: "plus", quiet: false, label: "Wrote Ana Souza’s page." });
    expect(view?.acts.map((act) => act.label)).toEqual(["Open", "Remove this article"]);
    expect(view?.acts.map((act) => act.label).join(" ")).not.toMatch(/undo|put back/i);
  });

  test("a write held to the person's pins says how many places kept their words, and nothing of what was proposed", async () => {
    const t = await signedIn();
    await t.turn("Add the back room.", () => t.pages.syloWrites(CASA, "Casa Lume has a back room Ana likes.[^n1]", t.talk.where(), 2));
    const view = read(t.rows()[0]?.paged[0]);
    expect(view).toMatchObject({ title: "Changed Casa Lume’s page", mark: "pencil", line: "2 changes kept your words." });
    expect(heldWords(1)).toBe("One change kept your words.");
    expect(heldWords(undefined)).toBeUndefined();
  });

  test("a forgotten article: removed, quiet, with nothing to open or remove", async () => {
    const t = await signedIn();
    const casa = t.pages.pageOf(CASA)?.page ?? "";
    // its title heard before, on a page frame (a removal's own frame carries none)
    t.pages.elsewhereWrites(casa, "Casa Lume has a back room.[^n1]");
    await settled();
    await t.turn("Forget Casa Lume's page.", () => t.pages.syloForgets(casa, t.talk.where()));
    const view = read(t.rows()[0]?.paged[0]);
    expect(view).toMatchObject({ title: "Removed Casa Lume’s article", mark: "minus", quiet: true, acts: [] });
  });

  test("Remove this article is the person's own removal at the version the receipt names, and the receipt says it went; the facts stay", async () => {
    const t = await signedIn();
    await t.turn("Write up Ana.", () => t.pages.syloWrites(ANA, "Ana is vegetarian.[^n2]", t.talk.where()));
    const receipt = t.rows()[0]?.paged[0];
    const page = t.pages.pageOf(ANA);
    t.receipts.act(receipt?.id ?? "");
    expect(t.pages.asked.at(-1)).toMatchObject({ type: "page_remove", page: page?.page, version: page?.version, store: t.sylo.marker });
    await settled();
    const view = read(t.rows()[0]?.paged[0]);
    expect(view).toMatchObject({ line: "Its article is removed. The facts it cites stay.", quiet: true, acts: [] });
    expect(t.pages.pageOf(ANA)).toBeUndefined();
    expect(t.sylo.notes).toHaveLength(2);
    // pressed again: nothing more is sent
    const sent = t.pages.asked.length;
    t.receipts.act(receipt?.id ?? "");
    expect(t.pages.asked).toHaveLength(sent);
  });

  test("a page changed again since says so, and offers no removal of words that are no longer the page's", async () => {
    const t = await signedIn();
    await t.turn("Write up Ana.", () => t.pages.syloWrites(ANA, "Ana is vegetarian.[^n2]", t.talk.where()));
    t.pages.elsewhereWrites(t.pages.pageOf(ANA)?.page ?? "", "Ana is kind.[^n2]");
    await settled();
    const view = read(t.rows()[0]?.paged[0]);
    expect(view).toMatchObject({ line: "This page changed since." });
    expect(view?.acts.map((act) => act.label)).toEqual(["Open"]);
    t.receipts.act(t.rows()[0]?.paged[0]?.id ?? "");
    expect(t.pages.asked.filter((frame) => frame.type === "page_remove")).toEqual([]);
  });

  test("a receipt heard after the page moved on (another change told first) offers no removal of words no longer the page's", async () => {
    const t = await signedIn();
    const casa = t.pages.pageOf(CASA);
    if (casa === undefined) throw new Error("no page");
    const version = casa.version;
    await t.turn("Add the back room.", () => {
      // the change after your Sylo's write is told before the receipt for it lands
      t.pages.elsewhereWrites(casa.page, "Casa Lume is closed on Mondays.[^n1]");
      t.sylo.say({ type: "page_receipt", page: casa.page, version, change: "written", cause: "turn", ...t.talk.where() });
    });
    const view = read(t.rows()[0]?.paged[0]);
    expect(view).toMatchObject({ line: "This page changed since." });
    expect(view?.acts.map((act) => act.label)).toEqual(["Open"]);
    t.receipts.act(t.rows()[0]?.paged[0]?.id ?? "");
    expect(t.pages.asked.filter((frame) => frame.type === "page_remove")).toEqual([]);
  });

  test("a page removed since: nothing to open, nothing to remove", async () => {
    const t = await signedIn();
    await t.turn("Write up Ana.", () => t.pages.syloWrites(ANA, "Ana is vegetarian.[^n2]", t.talk.where()));
    t.pages.elsewhereRemoves(t.pages.pageOf(ANA)?.page ?? "");
    await settled();
    expect(read(t.rows()[0]?.paged[0])).toMatchObject({ line: "This page’s article was removed since.", acts: [] });
  });

  test("a removal your Sylo turns down says why, and can be tried again", async () => {
    const t = await signedIn();
    await t.turn("Write up Ana.", () => t.pages.syloWrites(ANA, "Ana is vegetarian.[^n2]", t.talk.where()));
    t.pages.refuse = () => ({ code: "busy" });
    t.receipts.act(t.rows()[0]?.paged[0]?.id ?? "");
    await settled();
    const view = read(t.rows()[0]?.paged[0]);
    expect(view?.line).toBe("Sylo is busy just now, so nothing was removed. Try again in a minute.");
    expect(view?.acts.map((act) => act.label)).toEqual(["Open", "Remove this article"]);
  });

  test("is one receipt however many times the same change is told", async () => {
    const t = await signedIn();
    await t.turn("Write up Ana.", () => {
      const page = t.pages.syloWrites(ANA, "Ana is vegetarian.[^n2]", t.talk.where());
      const kept = t.pages.pageOf(ANA);
      t.sylo.say({ type: "page_receipt", page, version: kept?.version ?? 1, change: "made", cause: "turn", ...t.talk.where() });
    });
    expect(t.rows()[0]?.paged).toHaveLength(1);
  });

  test("goes under its own turn's reply, not the next one's, and is let go with the chat", async () => {
    const t = await signedIn();
    await t.turn("Write up Ana.", () => t.pages.syloWrites(ANA, "Ana is vegetarian.[^n2]", t.talk.where()), "First.");
    await t.turn("Thanks.", () => undefined, "Second.");
    expect(t.rows().map((row) => [row.text, row.paged.length])).toEqual([
      ["First.", 1],
      ["Second.", 0],
    ]);
    t.receipts.unlink();
    expect(t.receipts.place(t.chat.getSnapshot()).under.size).toBe(0);
  });
});

const PAGE = "AAECAwQFBgcICQoLDA0ODw";

/** A page receipt as a sync tells it (client protocol, rule 860). */
const told = (extra: Record<string, unknown> = {}) =>
  Object.fromEntries(
    Object.entries({
      type: "receipt",
      kind: "page",
      target: PAGE,
      change: "made",
      version: 1,
      at: AT - 60_000,
      turn: "turn-1",
      standing: "current",
      shown: { page: PAGE, address: "person/ana", title: "Ana Souza", version: 1, by: "sylo", at: AT - 60_000, size: 23 },
      ...extra,
    }).filter(([, value]) => value !== undefined),
  ) as ServerFrame;

describe("a page card told again in a sync", () => {
  async function away() {
    const t = await signedIn(RECEIPTS_MINOR);
    const seq = t.talk.personSaid("Write up Ana.");
    t.talk.thinks();
    const id = t.talk.writes("Ana has a page now.");
    t.talk.lands(id, "Ana has a page now.");
    t.talk.rests();
    await settled();
    return { t, seq };
  }

  test("stands under the reply of the turn this device was away for, named by the page's title, as it did", async () => {
    const { t, seq } = await away();
    t.sylo.latest?.say(told({ seq }));
    await settled();
    const [reply] = t.rows();
    expect(reply?.paged).toHaveLength(1);
    const view = read(reply?.paged[0]);
    expect(view).toMatchObject({ title: "Wrote Ana Souza’s page", quiet: false });
    expect(view?.acts.map((act) => act.label)).not.toContain("Undo");
  });

  test("a page whose article is out of the pages now stands where it did and says so, with nothing to open or remove", async () => {
    const { t, seq } = await away();
    t.sylo.latest?.say(told({ seq, standing: "gone", shown: undefined }));
    await settled();
    expect(read(t.rows()[0]?.paged[0])).toMatchObject({ line: "This page’s article was removed since.", acts: [] });
  });

  test("a page changed since says so and offers no removal of words that are no longer the page's", async () => {
    const { t, seq } = await away();
    t.sylo.latest?.say(
      told({ seq, standing: "changed", shown: { page: PAGE, address: "person/ana", title: "Ana Souza", version: 3, by: "you", at: AT, size: 40 } }),
    );
    await settled();
    const view = read(t.rows()[0]?.paged[0]);
    expect(view?.acts.map((act) => act.label)).not.toContain("Remove this article");
  });

  test("a card told again for a change this device heard live is one card", async () => {
    const t = await signedIn(RECEIPTS_MINOR);
    await t.turn("Write up Ana.", () => t.pages.syloWrites(ANA, "Ana is vegetarian.[^n2]", t.talk.where()), "Ana has a page now.");
    const page = t.pages.pageOf(ANA);
    t.sylo.latest?.say(
      told({ target: page?.page ?? PAGE, version: page?.version ?? 1, turn: t.talk.where().turn ?? "turn-1", change: "written", shown: undefined }),
    );
    await settled();
    expect(t.rows()[0]?.paged).toHaveLength(1);
  });

  test("a turn that wrote nothing has its card after the person's message; one for a message not held is dropped", async () => {
    const t = await signedIn(RECEIPTS_MINOR);
    const seq = t.talk.personSaid("Write up Ana.");
    t.sylo.latest?.say(told({ seq }), told({ seq: 999, turn: "turn-9", target: "BBECAwQFBgcICQoLDA0ODw", shown: undefined }));
    await settled();
    const items = threadItems(t.chat.getSnapshot(), newMemo(), Date.now(), null, undefined, t.receipts.place(t.chat.getSnapshot())).items;
    expect(items.map((item) => (item.kind === "assistant" ? `sylo:${item.paged?.length ?? 0}` : item.kind))).toEqual(["user", "sylo:1"]);
  });
});

describe("the words", () => {
  const base: PageReceipt = { id: "r", change: "made", standing: "made", title: "Ana", address: "person/ana" };
  test("say whose page, the person's own as theirs, and a page whose name was never heard as a page", () => {
    expect(pageReceiptTitle(base)).toBe("Wrote Ana’s page");
    expect(pageReceiptTitle({ ...base, change: "written", address: "person/you", title: "You" })).toBe("Changed your page");
    expect(pageReceiptTitle({ change: "forgotten" })).toBe("Removed a page’s article");
    expect(opens({ ...base, title: undefined, address: undefined })).toBe(false);
    expect(opens({ ...base, standing: "removed" })).toBe(false);
    expect(opens(base)).toBe(true);
  });

  test("never offer an undo, a put-back or anything but Open and Remove this article", () => {
    const all: PageReceipt["standing"][] = ["made", "removing", "removed", "changed_since", "gone_since", "reread", "unsure"];
    for (const change of ["made", "written", "forgotten"] as const) {
      for (const standing of all) {
        const view = pageReceiptView({ ...base, change, standing, can: "remove" }, "Sylo");
        for (const act of view.acts) expect(["Open", "Remove this article"]).toContain(act.label);
        expect(`${view.title} ${view.line ?? ""} ${view.label}`).not.toMatch(/\bundo\b|put back/i);
      }
    }
    expect(pageReceiptView({ ...base, standing: "removing", can: "remove" }, "Sylo")).toMatchObject({ pending: "Removing…", acts: [] });
  });
});
