import type { ListedPage } from "@sylo/protocol/client/frames";
import type { PageRead, PagesView } from "@sylo/protocol/client/pages";
import { describe, expect, it } from "vitest";

import type { PageEvent } from "@/core/chat/store";

import { LivePages, type PagesLink } from "./live";

const ANA = "AAECAwQFBgcICQoLDA0ODw";
const line: ListedPage = { page: ANA, address: "person/ana", title: "Ana", version: 2, by: "you", at: 1000, size: 12 };
const read: PageRead = {
  store: "store-a",
  page: ANA,
  address: "person/ana",
  title: "Ana",
  article: "Ana is kind.",
  version: 2,
  by: "you",
  at: 1000,
  pins: 1,
  conflicts: 0,
};

/** A chat that holds `view`, records what it is asked, and tells what a test hands it. */
function fakeChat(view: Partial<PagesView> = {}) {
  const asked: unknown[] = [];
  let hear: ((event: PageEvent) => void) | undefined;
  let refuse = false;
  const chat: PagesLink = {
    pages: { status: "ready", store: "store-a", pages: [line], more: false, loadingMore: false, count: 1, ops: new Map(), ...view },
    listPages: () => asked.push("list"),
    morePages: () => asked.push("more"),
    forgetPages: () => asked.push("forget"),
    getPage: (requestId, which) => asked.push(["get", requestId, which]),
    editPage: (opId, store, target, article) => {
      asked.push(["edit", opId, store, target, article]);
      return !refuse;
    },
    removePage: (opId, store, page, version) => {
      asked.push(["remove", opId, store, page, version]);
      return !refuse;
    },
    setPageImportance: (opId, store, page, version, importance) => {
      asked.push(["importance", opId, store, page, version, importance]);
      return !refuse;
    },
    onPages: (listener) => {
      hear = listener;
      return () => {
        hear = undefined;
      };
    },
    subscribe: () => () => undefined,
    getSnapshot: () => ({ isOpen: true, status: { kind: "connecting", attempt: 1 } }),
  };
  return {
    chat,
    asked,
    tell: (event: PageEvent) => hear?.(event),
    refuseNext: () => {
      refuse = true;
    },
  };
}

function live() {
  let next = 0;
  return new LivePages({
    newId: () => {
      next += 1;
      return `id-${next}`;
    },
  });
}

describe("the person's messages a page cites", () => {
  it("says when one of the main thread's was sent, where the chat holds it, and nothing of a side thread's or one not held", () => {
    const pages = live();
    const { chat } = fakeChat();
    const items = [
      { kind: "person" as const, key: "a", text: "x", status: "sent" as const, seq: 3, at: 3000 },
      { kind: "person" as const, key: "b", text: "y", status: "sent" as const, seq: 4, at: 4000, thread: "side" },
    ];
    pages.link({ ...chat, getSnapshot: () => ({ isOpen: true, status: { kind: "connecting", attempt: 1 }, items }) });
    expect(pages.messageAt(3)).toBe(3000);
    expect(pages.messageAt(4)).toBeUndefined();
    expect(pages.messageAt(9)).toBeUndefined();
  });
});

describe("the pages your Sylo keeps, live", () => {
  it("lists them while a screen watches, and holds what the chat holds", () => {
    const pages = live();
    const { chat, asked } = fakeChat();
    pages.watch();
    expect(pages.getState()).toMatchObject({ status: "offline", pages: [] });
    pages.link(chat);
    expect(asked).toEqual(["list"]);
    expect(pages.getState()).toMatchObject({ status: "ready", pages: [line], store: "store-a", total: 1 });
    pages.loadMore();
    expect(asked.at(-1)).toBe("more");
  });

  it("reads an article whole, reads it again when your Sylo says the page changed, and lets it go when it went", () => {
    const pages = live();
    const { chat, asked, tell } = fakeChat();
    pages.link(chat);
    pages.watch();
    pages.read(ANA);
    expect(asked.at(-1)).toEqual(["get", "id-1", { page: ANA }]);
    tell({ kind: "page_article", requestId: "id-1", outcome: "answered", read });
    expect(pages.getState().articles.get(ANA)).toEqual(read);
    // the same version again changes nothing; a newer one is read again
    tell({ kind: "page", page: { type: "page", ...line }, store: "store-a" });
    expect(asked.filter((each) => Array.isArray(each) && each[0] === "get")).toHaveLength(1);
    tell({ kind: "page", page: { type: "page", ...line, version: 3 }, store: "store-a" });
    // the article held stays drawn while the newer one is read (a change of importance re-reads the page: never bones over it)
    expect(pages.getState().articles.get(ANA)?.version).toBe(2);
    expect(asked.at(-1)).toEqual(["get", "id-2", { page: ANA }]);
    tell({ kind: "page_article", requestId: "id-2", outcome: "answered", read: { ...read, version: 3, article: "Ana is kinder." } });
    expect(pages.getState().articles.get(ANA)?.article).toBe("Ana is kinder.");
    tell({ kind: "page", page: { type: "page", page: ANA, version: 4, gone: 2000 }, store: "store-a" });
    expect(pages.getState().articles.has(ANA)).toBe(false);
    expect(asked.filter((each) => Array.isArray(each) && each[0] === "get")).toHaveLength(2);
  });

  it("sends the person's edit from the page as they read it, and says what became of it, the page as it is when it moved on", () => {
    const pages = live();
    const { chat, asked, tell } = fakeChat();
    pages.link(chat);
    pages.edit(read, "Ana is kind [^n9].");
    expect(asked.at(-1)).toEqual(["edit", "id-1", "store-a", { page: ANA, version: 2 }, "Ana is kind [^n9]."]);
    expect(pages.getState().doing.get(ANA)).toEqual({ kind: "saving" });
    tell({ kind: "page_result", opId: "id-1", outcome: "refused", code: "citation_unknown", ref: "n9" });
    expect(pages.getState().doing.get(ANA)).toEqual({ kind: "failed", why: "refused", code: "citation_unknown", ref: "n9" });
    pages.settle(ANA);
    expect(pages.getState().doing.has(ANA)).toBe(false);
    pages.remove(read);
    expect(asked.at(-1)).toEqual(["remove", "id-2", "store-a", ANA, 2]);
    const now = { ...read, version: 3, article: "Ana is kinder." };
    tell({ kind: "page_shown", opId: "id-2", read: now });
    tell({ kind: "page_result", opId: "id-2", outcome: "refused", code: "changed" });
    expect(pages.getState().doing.get(ANA)).toEqual({ kind: "failed", why: "changed" });
    expect(pages.getState().articles.get(ANA)).toEqual(now);
    pages.start("store-a", "you", "Me.");
    expect(asked.at(-1)).toEqual(["edit", "id-3", "store-a", { you: true }, "Me."]);
    tell({ kind: "page_result", opId: "id-3", outcome: "done", page: "AAECAwQFBgcICQoLDA0OEA", version: 1 });
    expect(pages.getState().doing.get("you")).toEqual({ kind: "done", page: "AAECAwQFBgcICQoLDA0OEA" });
  });

  it("lets go of the article held, with the reason, when the newer one can't be read", () => {
    const pages = live();
    const { chat, tell } = fakeChat();
    pages.link(chat);
    pages.watch();
    pages.read(ANA);
    tell({ kind: "page_article", requestId: "id-1", outcome: "answered", read });
    tell({ kind: "page", page: { type: "page", ...line, version: 3 }, store: "store-a" });
    expect(pages.getState().articles.get(ANA)?.version).toBe(2);
    tell({ kind: "page_article", requestId: "id-2", outcome: "offline" } as never);
    expect(pages.getState().articles.has(ANA)).toBe(false);
    expect(pages.getState().unread.has(ANA)).toBe(true);
  });

  it("sets how much a page matters at the version listed, and says what became of it", () => {
    const pages = live();
    const { chat, asked, tell } = fakeChat();
    pages.link(chat);
    pages.setImportance({ page: ANA, version: 2 }, 70);
    expect(asked.at(-1)).toEqual(["importance", "id-1", "store-a", ANA, 2, 70]);
    expect(pages.getState().doing.get(ANA)).toEqual({ kind: "saving" });
    tell({ kind: "page_result", opId: "id-1", outcome: "refused", code: "changed" });
    expect(pages.getState().doing.get(ANA)).toEqual({ kind: "failed", why: "changed" });
  });

  it("tells its readers nothing when the chat tells of something that is not the pages: a sync's frames and a reply's words draw no page again", () => {
    const pages = live();
    const { chat: fake } = fakeChat();
    // the chat as the app's is: a copy of the list on every read, and a tell for every frame
    let lines = fake.pages.pages;
    let toldByChat: (() => void) | undefined;
    const chat: PagesLink = {
      ...fake,
      get pages() {
        return { ...fake.pages, pages: [...lines] };
      },
      subscribe: (listener: () => void) => {
        toldByChat = listener;
        return () => undefined;
      },
    };
    pages.link(chat);
    pages.watch();
    let told = 0;
    pages.subscribe(() => {
      told += 1;
    });
    const before = pages.getState();
    for (let frame = 0; frame < 200; frame += 1) {
      toldByChat?.();
    }
    expect(told).toBe(0);
    expect(pages.getState()).toBe(before);
    // the list itself moving is told, once
    lines = [{ ...line, version: 3 }];
    toldByChat?.();
    toldByChat?.();
    expect(told).toBe(1);
    expect(pages.getState().pages[0]?.version).toBe(3);
  });

  it("holds an article the list says moved on while the newer is read, lets go of one of another store, and reads it again: a change missed while away", () => {
    const pages = live();
    const { chat, asked, tell } = fakeChat();
    const listed = (view: Partial<PagesView>) => {
      (chat as { pages: PagesView }).pages = { ...chat.pages, ...view };
      tell({ kind: "pages" });
    };
    const reads = () => asked.filter((each) => Array.isArray(each) && each[0] === "get");
    pages.link(chat);
    pages.watch();
    pages.read(ANA);
    tell({ kind: "page_article", requestId: "id-1", outcome: "answered", read });
    // the list read again after a reconnect holds the page at a later version: the article held is stale, and drawn until the newer is read
    listed({ pages: [{ ...line, version: 3 }] });
    expect(pages.getState().articles.get(ANA)?.version).toBe(2);
    expect(reads()).toEqual([
      ["get", "id-1", { page: ANA }],
      ["get", "id-2", { page: ANA }],
    ]);
    // while that read is on its way, another list asks nothing more
    listed({ pages: [{ ...line, version: 3 }], count: 1 });
    expect(reads()).toHaveLength(2);
    tell({ kind: "page_article", requestId: "id-2", outcome: "answered", read: { ...read, version: 3 } });
    expect(pages.getState().articles.get(ANA)?.version).toBe(3);
    // the same version, or a list that hasn't paged it in, changes nothing
    listed({ pages: [{ ...line, version: 3 }] });
    listed({ pages: [], more: true });
    expect(pages.getState().articles.get(ANA)?.version).toBe(3);
    expect(reads()).toHaveLength(2);
    // another store's list: a version there may stand for other words
    listed({ store: "store-b", pages: [{ ...line, version: 1 }], more: false });
    expect(pages.getState().articles.has(ANA)).toBe(false);
    expect(reads()).toHaveLength(3);
    tell({ kind: "page_article", requestId: "id-3", outcome: "answered", read: { ...read, store: "store-b", version: 1 } });
    // a whole list without the page: it went while the device was away
    listed({ store: "store-b", pages: [], more: false });
    expect(pages.getState().articles.has(ANA)).toBe(false);
    expect(reads()).toHaveLength(3);
  });

  it("keeps only what its own ops are shown, and asks the person to read again for an op under another store", () => {
    const pages = live();
    const { chat, tell } = fakeChat();
    pages.link(chat);
    tell({ kind: "page_shown", opId: "not-mine", read });
    expect(pages.getState().articles.size).toBe(0);
    pages.edit(read, "Ana.");
    tell({ kind: "page_result", opId: "id-1", outcome: "refused", code: "stale" });
    expect(pages.getState().doing.get(ANA)).toEqual({ kind: "failed", why: "reread" });
  });

  it("says offline with no chat linked, unsendable for what the chat wouldn't send, and lets everything go when unlinked", () => {
    const pages = live();
    pages.edit(read, "Ana.");
    expect(pages.getState().doing.get(ANA)).toEqual({ kind: "failed", why: "offline" });
    const { chat, asked, tell, refuseNext } = fakeChat();
    pages.link(chat);
    expect(pages.getState().doing.size).toBe(0);
    refuseNext();
    pages.edit(read, "Ana.");
    expect(pages.getState().doing.get(ANA)).toEqual({ kind: "failed", why: "unsendable" });
    pages.read(ANA);
    tell({ kind: "page_article", requestId: "id-2", outcome: "answered", read });
    expect(pages.getState().articles.size).toBe(1);
    pages.unlink(chat);
    expect(asked.at(-1)).toBe("forget");
    expect(pages.getState()).toMatchObject({ status: "idle", pages: [] });
    expect(pages.getState().articles.size).toBe(0);
    // a chat no longer linked is heard no more
    tell({ kind: "page_article", requestId: "id-2", outcome: "answered", read });
    expect(pages.getState().articles.size).toBe(0);
  });
});
