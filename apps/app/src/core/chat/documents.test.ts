// Asking your Sylo for documents from a chat store: a body whole, unchanged or refused; a delete and a keep, done or refused; the library read a page at a
// time by following `next`, never by a count of its own; and a connection that takes none, or says nothing, is "unavailable".

import { MAX_ARTIFACT_PAGE, MAX_ARTIFACTS } from "@sylo/protocol/client/artifacts";
import { describe, expect, it, vi } from "vitest";

import { documentBody, documentLibrary, documentLibraryPages, documentLibraryRead, documentOp } from "./documents.ts";
import type { ChatStore, DocumentsEvent } from "./store.ts";

type Reply = (
  kind: "get" | "list" | "delete" | "keep",
  id: string,
  ask: { requestId?: string; opId?: string; cursor?: string; kept?: boolean },
) => DocumentsEvent | undefined;

/**
 * A chat whose asks are answered by `reply`, on the listener the way the store tells them. `takes` false is a connection that takes no documents:
 * stopped, or `connecting` on its way back until `open()`.
 */
function chat(reply: Reply, takes = true, status: "stopped" | "connecting" = "stopped") {
  const listeners = new Set<(event: DocumentsEvent) => void>();
  const watchers = new Set<() => void>();
  const sent: string[] = [];
  let open = takes;
  const answer = (event: DocumentsEvent | undefined) => {
    if (event !== undefined) {
      queueMicrotask(() => {
        for (const listener of [...listeners]) {
          listener(event);
        }
      });
    }
  };
  const fake = {
    get takesDocuments() {
      return open;
    },
    getSnapshot: () => ({ isOpen: open, status: open ? { kind: "connecting", attempt: 1 } : { kind: status, attempt: 1 } }),
    subscribe: (watcher: () => void) => {
      watchers.add(watcher);
      return () => watchers.delete(watcher);
    },
    /** The connection opens (again). */
    open: () => {
      open = true;
      for (const watcher of [...watchers]) {
        watcher();
      }
    },
    /** The connection goes. */
    close: () => {
      open = false;
      for (const watcher of [...watchers]) {
        watcher();
      }
    },
    sent,
    onDocuments: (listener: (event: DocumentsEvent) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    readDocument: (requestId: string, id: string) => {
      sent.push(`get ${id}`);
      answer(reply("get", id, { requestId }));
    },
    listDocuments: (requestId: string, cursor?: string) => {
      sent.push(`list ${cursor ?? ""}`);
      answer(reply("list", "", { requestId, ...(cursor === undefined ? {} : { cursor }) }));
    },
    deleteDocument: (opId: string, id: string) => {
      sent.push(`delete ${id}`);
      answer(reply("delete", id, { opId }));
    },
    keepDocument: (opId: string, id: string, kept: boolean) => {
      sent.push(`keep ${id} ${kept}`);
      answer(reply("keep", id, { opId, kept }));
    },
  };
  return fake as typeof fake & ChatStore;
}

const body = (requestId: string, over: Record<string, unknown>): DocumentsEvent =>
  ({ kind: "artifact_body", requestId, outcome: "answered", body: { type: "artifact_body", requestId, id: "i", ...over } }) as unknown as DocumentsEvent;
const ref = (n: number) => ({
  id: `doc${n}`.padEnd(22, "-"),
  kind: "document",
  format: "md",
  title: `T${n}`,
  version: 1,
  state: "ready",
  excerpt: "",
  bytes: 1,
  at: "x",
  changedAt: "x",
  kept: false,
});

describe("a document's body", () => {
  it("is its words with their version, or unchanged when the version held is the latest", async () => {
    const whole = chat((_k, _i, { requestId = "" }) => body(requestId, { version: 3, format: "md", text: "# Hi", bytes: 4 }));
    expect(await documentBody(whole, "a")).toEqual({ kind: "text", version: 3, text: "# Hi" });
    const same = chat((_k, _i, { requestId = "" }) => body(requestId, { version: 3, unchanged: true }));
    expect(await documentBody(same, "a", 3)).toEqual({ kind: "unchanged", version: 3 });
  });

  it("says why when it is refused, and unavailable for a code it does not know or a connection that is gone", async () => {
    const refused = (code: string) => chat((_k, _i, { requestId = "" }) => body(requestId, { code }));
    expect(await documentBody(refused("not_found"), "a")).toEqual({ kind: "refused", code: "not_found" });
    expect(await documentBody(refused("busy"), "a")).toEqual({ kind: "refused", code: "busy" });
    expect(await documentBody(refused("from_the_future"), "a")).toEqual({ kind: "refused", code: "unavailable" });
    const offline = chat((_k, _i, { requestId = "" }) => ({ kind: "artifact_body", requestId, outcome: "offline" }) as DocumentsEvent);
    expect(await documentBody(offline, "a")).toEqual({ kind: "refused", code: "unavailable" });
  });

  it("is not asked of a connection that takes no documents", async () => {
    const none = chat(() => undefined, false);
    expect(await documentBody(none, "a")).toEqual({ kind: "refused", code: "unavailable" });
    expect(none.sent).toEqual([]);
  });

  it("waits for a connection on its way back, then asks (rule 444): a reconnect is no reason to say it couldn't be had", async () => {
    const back = chat((_k, _i, { requestId = "" }) => body(requestId, { version: 2, format: "webp", text: "UklG", bytes: 4 }), false, "connecting");
    const pending = documentBody(back, "a");
    await Promise.resolve();
    expect(back.sent).toEqual([]);
    back.open();
    expect(await pending).toEqual({ kind: "text", version: 2, text: "UklG" });
    expect(back.sent).toEqual(["get a"]);
  });

  it("gives up on a connection that doesn't come back in time, without asking", async () => {
    vi.useFakeTimers();
    try {
      const never = chat(() => undefined, false, "connecting");
      const pending = documentBody(never, "a");
      await vi.advanceTimersByTimeAsync(21_000);
      expect(await pending).toEqual({ kind: "refused", code: "unavailable" });
      expect(never.sent).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("ignores the answer to another ask, and gives up when none comes", async () => {
    vi.useFakeTimers();
    try {
      const other = chat(() => body("not-mine", { version: 1, format: "md", text: "x", bytes: 1 }));
      const pending = documentBody(other, "a");
      await vi.advanceTimersByTimeAsync(31_000);
      expect(await pending).toEqual({ kind: "refused", code: "unavailable" });
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("a delete or a keep", () => {
  const result = (outcome: string) => chat((_k, _i, { opId = "" }) => ({ kind: "artifact_result", opId, outcome }) as DocumentsEvent);
  it("is done when your Sylo says so, and not when it refuses or says nothing back", async () => {
    expect(await documentOp(result("done"), "delete", "a")).toBe(true);
    expect(await documentOp(result("refused"), "delete", "a")).toBe(false);
    expect(await documentOp(result("offline"), "keep", "a", true)).toBe(false);
  });
  it("sends the one it was asked for, with kept as given", async () => {
    const c = result("done");
    await documentOp(c, "keep", "a", false);
    await documentOp(c, "delete", "b");
    expect(c.sent).toEqual(["keep a false", "delete b"]);
  });
  it("is not sent to a connection that takes no documents", async () => {
    const none = chat(() => undefined, false);
    expect(await documentOp(none, "delete", "a")).toBe(false);
    expect(none.sent).toEqual([]);
  });
});

describe("the library", () => {
  const page = (requestId: string, refs: unknown[], next?: string) =>
    ({ kind: "artifacts_page", requestId, outcome: "answered", artifacts: refs, ...(next === undefined ? {} : { next }) }) as unknown as DocumentsEvent;

  it("follows `next` from page to page until there is none, whatever a page holds", async () => {
    const pages = new Map([
      ["", { refs: [ref(1), ref(2), ref(3)], next: "c1" }],
      ["c1", { refs: [ref(4)], next: "c2" }],
      ["c2", { refs: [ref(5), ref(6)] }],
    ]);
    const c = chat((_k, _i, { requestId = "", cursor = "" }) => page(requestId, pages.get(cursor)?.refs ?? [], pages.get(cursor)?.next));
    const all = await documentLibrary(c);
    expect(all.map((r) => r.title)).toEqual(["T1", "T2", "T3", "T4", "T5", "T6"]);
    expect(c.sent).toEqual(["list ", "list c1", "list c2"]);
  });

  it("is not a part of the library when a page is refused for any reason but busy, and is empty when nothing can be asked", async () => {
    let n = 0;
    const c = chat((_k, _i, { requestId = "" }) => {
      n += 1;
      return n === 1 ? page(requestId, [ref(1)], "more") : ({ kind: "artifacts_page", requestId, outcome: "refused", code: "unavailable" } as DocumentsEvent);
    });
    expect(await documentLibraryRead(c)).toBeUndefined();
    expect(await documentLibrary(chat(() => undefined, false))).toEqual([]);
  });

  it("holds a document once when two pages name it, and gives up on a library that never ends or comes back to a cursor", async () => {
    // a cursor it was given before is a server going in a circle: not a part of the library, and asked no further
    const circle = chat((_k, _i, { requestId = "" }) => page(requestId, [ref(1)], "again"));
    expect(await documentLibraryRead(circle)).toBeUndefined();
    expect(circle.sent).toEqual(["list ", "list again"]);
    // one that never repeats stops at the ceiling
    let n = 0;
    const endless = chat((_k, _i, { requestId = "" }) => {
      n += 1;
      return page(requestId, [ref(1)], `c${n}`);
    });
    expect(await documentLibraryRead(endless)).toBeUndefined();
    expect(endless.sent).toHaveLength(4096);
    const once = chat((_k, _i, { requestId = "", cursor }) => page(requestId, [ref(1), ref(1)], cursor === undefined ? "second" : undefined));
    expect(await documentLibrary(once)).toHaveLength(1);
  });

  it("reads every item a person keeps, a Drive's worth past the 600 a Library once held, and a busy page in the middle is asked for again from its cursor", async () => {
    const total = MAX_ARTIFACTS * 2;
    const pageAt = (cursor: string | undefined) => (cursor === undefined ? 0 : Number(cursor));
    let busyOnce = true;
    const pauses: number[] = [];
    const c = chat((_k, _i, { requestId = "", cursor }) => {
      const from = pageAt(cursor);
      // the page in the middle is busy the first time it is asked for
      if (from === total / 2 && busyOnce) {
        busyOnce = false;
        return { kind: "artifacts_page", requestId, outcome: "refused", code: "busy" } as DocumentsEvent;
      }
      const refs = Array.from({ length: Math.min(MAX_ARTIFACT_PAGE, total - from) }, (_, n) => ref(from + n + 1));
      const next = from + MAX_ARTIFACT_PAGE < total ? String(from + MAX_ARTIFACT_PAGE) : undefined;
      return page(requestId, refs, next);
    });
    const all = await documentLibraryRead(c, async (ms) => void pauses.push(ms));
    expect(all).toHaveLength(total);
    expect(new Set(all?.map((r) => r.id)).size).toBe(total);
    expect(pauses).toHaveLength(1);
    // the busy page was asked for twice, from one cursor, and no page was skipped
    const asked = c.sent.filter((line) => line === `list ${total / 2}`);
    expect(asked).toHaveLength(2);
    expect(c.sent).toHaveLength(total / MAX_ARTIFACT_PAGE + 1);
  });

  it("waits out a page that stays busy for as long as the connection is open, and gives up with nothing, not a part, only when it goes or a page has no answer", async () => {
    let n = 0;
    const stuck = chat((_k, _i, { requestId = "" }) => {
      n += 1;
      return n === 1 ? page(requestId, [ref(1)], "more") : ({ kind: "artifacts_page", requestId, outcome: "refused", code: "busy" } as DocumentsEvent);
    });
    const pauses: number[] = [];
    // far past what two windows once allowed, and still asking from the same cursor
    expect(
      await documentLibraryRead(stuck, async (ms) => {
        pauses.push(ms);
        if (pauses.length === 50) {
          stuck.close();
        }
      }),
    ).toBeUndefined();
    expect(pauses).toHaveLength(50);
    expect(stuck.sent.slice(1).every((line) => line === "list more")).toBe(true);
    // the first page's busy is waited out too
    let first = true;
    const late = chat((_k, _i, { requestId = "" }) => {
      if (first) {
        first = false;
        return { kind: "artifacts_page", requestId, outcome: "refused", code: "busy" } as DocumentsEvent;
      }
      return page(requestId, [ref(1)]);
    });
    expect(await documentLibraryRead(late, async () => undefined)).toHaveLength(1);
  });
});

describe("the library a page at a time", () => {
  const page = (requestId: string, refs: unknown[], next?: string) =>
    ({ kind: "artifacts_page", requestId, outcome: "answered", artifacts: refs, ...(next === undefined ? {} : { next }) }) as unknown as DocumentsEvent;
  const busy = (requestId: string) => ({ kind: "artifacts_page", requestId, outcome: "refused", code: "busy" }) as unknown as DocumentsEvent;

  /**
   * A server that holds `total` documents, 30 to a page, and answers `busy` past `perWindow` reads in a window of 60 seconds of a clock that only the caller's
   * `pause` moves: the pace of rule 438 before change `unpaced-app`, which an older server still keeps.
   */
  function pacedServer(total: number, perWindow = 30) {
    let now = 0;
    let windowStart = 0;
    let reads = 0;
    const c = chat((_k, _i, { requestId = "", cursor }) => {
      if (now - windowStart >= 60_000) {
        windowStart = now - ((now - windowStart) % 60_000);
        reads = 0;
      }
      if (reads >= perWindow) {
        return busy(requestId);
      }
      reads += 1;
      const from = cursor === undefined ? 0 : Number(cursor);
      const refs = Array.from({ length: Math.min(MAX_ARTIFACT_PAGE, total - from) }, (_, n) => ref(from + n + 1));
      return page(requestId, refs, from + MAX_ARTIFACT_PAGE < total ? String(from + MAX_ARTIFACT_PAGE) : undefined);
    });
    return {
      chat: c,
      pause: async (ms: number) => {
        now += ms;
      },
      /** The windows of 60 seconds the read has been through, the one it began in counted. */
      windows: () => Math.floor(now / 60_000) + 1,
    };
  }

  it("delivers all 10000 documents from a server that reads 30 pages in a window, a page at a time as they come", async () => {
    const server = pacedServer(10_000);
    const delivered: number[] = [];
    const seen = new Set<string>();
    const whole = await documentLibraryPages(server.chat, {
      pause: server.pause,
      onPage: (refs) => {
        for (const r of refs) {
          seen.add(r.id);
        }
        delivered.push(seen.size);
      },
    });
    expect(whole).toBe(true);
    expect(seen.size).toBe(10_000);
    // 334 pages of up to 30, the first after no wait at all, each adding to what came before it
    expect(delivered).toHaveLength(Math.ceil(10_000 / MAX_ARTIFACT_PAGE));
    expect(delivered[0]).toBe(MAX_ARTIFACT_PAGE);
    expect(delivered.every((n, i) => i === 0 || n > (delivered[i - 1] ?? 0))).toBe(true);
    // 334 pages at 30 a window is twelve windows: far past the two a read once waited for
    expect(server.windows()).toBe(12);
    // and a caller that needs every item at once gets all of them from the same server
    const again = pacedServer(10_000);
    expect(await documentLibraryRead(again.chat, again.pause)).toHaveLength(10_000);
  });

  it("ends on a cursor it was given before without hanging, having handed over the pages it had", async () => {
    const circle = chat((_k, _i, { requestId = "" }) => page(requestId, [ref(1)], "again"));
    const got: number[] = [];
    expect(await documentLibraryPages(circle, { onPage: (refs) => void got.push(refs.length) })).toBe(false);
    expect(got).toEqual([1, 1]);
    expect(circle.sent).toEqual(["list ", "list again"]);
  });

  it("keeps what it read when a page midway is refused, and says it did not reach the end", async () => {
    let n = 0;
    const c = chat((_k, _i, { requestId = "" }) => {
      n += 1;
      return n < 4
        ? page(requestId, [ref(n * 2 - 1), ref(n * 2)], `c${n}`)
        : ({ kind: "artifacts_page", requestId, outcome: "refused", code: "unavailable" } as DocumentsEvent);
    });
    const got: string[] = [];
    expect(await documentLibraryPages(c, { onPage: (refs) => got.push(...refs.map((r) => r.title)) })).toBe(false);
    expect(got).toEqual(["T1", "T2", "T3", "T4", "T5", "T6"]);
  });

  it("stops asking when told to", async () => {
    let stop = false;
    const c = chat((_k, _i, { requestId = "", cursor }) => page(requestId, [ref(1)], `${Number(cursor ?? 0) + 1}`));
    const got: number[] = [];
    await documentLibraryPages(c, {
      onPage: () => {
        got.push(1);
        stop = got.length === 3;
      },
      stop: () => stop,
    });
    expect(got).toHaveLength(3);
    expect(c.sent).toHaveLength(3);
  });
});
