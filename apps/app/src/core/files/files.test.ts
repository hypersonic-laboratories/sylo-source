// Asking your Sylo for the person's Files from a chat store: the list read a page at a time by following `next`, the storage, a file's bytes whole or
// refused, and a delete done, refused or unanswered; a connection that takes none is "unavailable".

import { encodeBase64url } from "@sylo/protocol/base64url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AccountEvent, ChatStore, FilesEvent } from "../chat/store.ts";
import { appClear, appFilesKeep, fileBytes, fileCopy, fileDelete, fileLibrary, fileUsage, onFilesKeysAnswered } from "./files.ts";

type Ask = { requestId?: string; opId?: string; cursor?: string };
type Reply = (kind: "list" | "usage" | "get" | "delete", id: string, ask: Ask) => FilesEvent | undefined;

function chat(reply: Reply, takes = true) {
  const listeners = new Set<(event: FilesEvent) => void>();
  const sent: string[] = [];
  const answer = (event: FilesEvent | undefined) => {
    if (event !== undefined) {
      queueMicrotask(() => {
        for (const listener of [...listeners]) {
          listener(event);
        }
      });
    }
  };
  const abandoned: string[] = [];
  const fake = {
    takesFiles: takes,
    // a connection that takes no Files here is stopped, not on its way back, so nothing waits for it (../chat/until-open.ts)
    getSnapshot: () => ({ isOpen: takes, status: { kind: "stopped" } }),
    subscribe: () => () => undefined,
    sent,
    abandoned,
    /** Tells an event now, as your Sylo would, outside any ask. */
    emit: (event: FilesEvent) => {
      for (const listener of [...listeners]) {
        listener(event);
      }
    },
    abandonFiles: (requestId: string) => abandoned.push(requestId),
    onFiles: (listener: (event: FilesEvent) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    listFiles: (requestId: string, cursor?: string) => {
      sent.push(`list ${cursor ?? ""}`);
      answer(reply("list", "", { requestId, ...(cursor === undefined ? {} : { cursor }) }));
    },
    askUsage: (requestId: string) => {
      sent.push("usage");
      answer(reply("usage", "", { requestId }));
    },
    readFile: (requestId: string, id: string) => {
      sent.push(`get ${id}`);
      answer(reply("get", id, { requestId }));
    },
    deleteFile: (opId: string, id: string) => {
      sent.push(`delete ${id}`);
      answer(reply("delete", id, { opId }));
    },
  };
  return fake as typeof fake & ChatStore;
}

const file = (n: number) => ({
  id: `f${n}`.padEnd(22, "A"),
  name: `File ${n}.pdf`,
  media: "application/pdf",
  size: 10,
  sha256: "A".repeat(43),
  source: { kind: "output" as const },
  at: "2026-10-22T10:00:00.000Z",
  waiting: false,
  words: false,
});

describe("the person's Files list", () => {
  it("follows next until there is none, and holds each file once", async () => {
    const asked = chat((kind, _id, { requestId = "", cursor }) => {
      if (kind !== "list") {
        return undefined;
      }
      const first = cursor === undefined;
      return { kind: "files_page", requestId, outcome: "answered", files: first ? [file(1), file(2)] : [file(2), file(3)], ...(first ? { next: "c1" } : {}) };
    });
    expect((await fileLibrary(asked))?.map((f) => f.name)).toEqual(["File 1.pdf", "File 2.pdf", "File 3.pdf"]);
    expect(asked.sent).toEqual(["list ", "list c1"]);
  });

  it("is undefined when it cannot be read: a refusal, or a connection that takes no Files", async () => {
    const refused = chat((kind, _id, { requestId = "" }) =>
      kind === "list" ? { kind: "files_page", requestId, outcome: "refused", code: "no_keys" } : undefined,
    );
    expect(await fileLibrary(refused)).toBeUndefined();
    const none = chat(() => undefined, false);
    expect(await fileLibrary(none)).toBeUndefined();
    expect(none.sent).toEqual([]);
  });
});

describe("the person's storage", () => {
  it("is what is used and the limit", async () => {
    const asked = chat((kind, _id, { requestId = "" }) =>
      kind === "usage" ? { kind: "usage", requestId, outcome: "answered", used: 1_200_000_000, limit: 5_000_000_000 } : undefined,
    );
    expect(await fileUsage(asked)).toEqual({ used: 1_200_000_000, limit: 5_000_000_000 });
  });

  it("carries the five parts and the apps a newer Sylo sends, made to add up to what is used", async () => {
    const parts = [
      { class: "files", bytes: 10 },
      { class: "photos", bytes: 20 },
      { class: "apps", bytes: 30 },
      { class: "memory", bytes: 5 },
      { class: "other", bytes: 5 },
    ];
    const apps = [{ app: "price-watch", files: 20, data: 10, count: 3 }];
    const asked = chat(
      (kind, _id, { requestId = "" }) =>
        (kind === "usage" ? { kind: "usage", requestId, outcome: "answered", used: 72, limit: 500, parts, apps } : undefined) as FilesEvent | undefined,
    );
    const usage = await fileUsage(asked);
    // 2 bytes no part names go to Other, so the bar adds up to the number beside it
    expect(usage?.parts?.map((part) => part.bytes)).toEqual([10, 20, 30, 5, 7]);
    expect(usage?.apps).toEqual(apps);
  });

  it("is undefined when refused", async () => {
    const asked = chat((kind, _id, { requestId = "" }) => (kind === "usage" ? { kind: "usage", requestId, outcome: "refused", code: "busy" } : undefined));
    expect(await fileUsage(asked)).toBeUndefined();
  });
});

describe("a file's bytes", () => {
  it("come whole", async () => {
    const asked = chat((kind, id, { requestId = "" }) =>
      kind === "get" ? { kind: "file_body", requestId, id, outcome: "answered", bytes: Uint8Array.of(1, 2, 3) } : undefined,
    );
    expect(await fileBytes(asked, "x")).toEqual({ kind: "bytes", bytes: Uint8Array.of(1, 2, 3) });
  });

  it("say why when refused, and unavailable for a code it does not know or a connection that takes none", async () => {
    const refused = (code: string) =>
      chat((kind, id, { requestId = "" }) => (kind === "get" ? { kind: "file_body", requestId, id, outcome: "refused", code } : undefined));
    expect(await fileBytes(refused("not_found"), "x")).toEqual({ kind: "refused", code: "not_found" });
    expect(await fileBytes(refused("gap"), "x")).toEqual({ kind: "refused", code: "unavailable" });
    expect(
      await fileBytes(
        chat(() => undefined, false),
        "x",
      ),
    ).toEqual({ kind: "refused", code: "unavailable" });
  });
});

describe("deleting a file", () => {
  const result =
    (outcome: "done" | "refused" | "offline", code?: string): Reply =>
    (kind, _id, { opId = "" }) =>
      kind === "delete" ? { kind: "files_result", opId, outcome, ...(code === undefined ? {} : { code }) } : undefined;

  it("is done when your Sylo did it, or no longer has it", async () => {
    expect(await fileDelete(chat(result("done")), "x")).toBe("done");
    expect(await fileDelete(chat(result("refused", "not_found")), "x")).toBe("done");
  });

  it("fails for a refusal, a closed connection, or a connection that takes none, so the file is put back", async () => {
    expect(await fileDelete(chat(result("refused", "busy")), "x")).toBe("failed");
    expect(await fileDelete(chat(result("offline")), "x")).toBe("failed");
    const none = chat(result("done"), false);
    expect(await fileDelete(none, "x")).toBe("failed");
    expect(none.sent).toEqual([]);
  });
});

describe("one list read for every screen", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const page = (requestId: string, files = [file(1)], next?: string): FilesEvent => ({
    kind: "files_page",
    requestId,
    outcome: "answered",
    files,
    ...(next === undefined ? {} : { next }),
  });

  it("is shared by whoever asks while it runs: one list goes out", async () => {
    const asked = chat((kind, _id, { requestId = "" }) => (kind === "list" ? page(requestId) : undefined));
    const [a, b] = await Promise.all([fileLibrary(asked), fileLibrary(asked)]);
    expect(a).toEqual(b);
    expect(asked.sent).toEqual(["list "]);
    // and it is asked again once it is over
    await fileLibrary(asked);
    expect(asked.sent).toEqual(["list ", "list "]);
  });

  it("reads a long list whole: 5,000 files at 50 to a page, paced under the minute's reads", async () => {
    const all = Array.from({ length: 5000 }, (_, i) => file(i));
    const asked = chat((kind, _id, { requestId = "", cursor }) => {
      if (kind !== "list") {
        return undefined;
      }
      const from = cursor === undefined ? 0 : Number(cursor);
      return page(requestId, all.slice(from, from + 50), from + 50 < all.length ? String(from + 50) : undefined);
    });
    const done: { list?: Awaited<ReturnType<typeof fileLibrary>> } = {};
    void fileLibrary(asked).then((list) => {
      done.list = list;
    });
    // the list waits out the minute's reads as it goes (rule 776), so the clock is moved on until it is over
    for (let minute = 0; minute < 10 && !("list" in done); minute += 1) {
      await vi.advanceTimersByTimeAsync(60_000);
    }
    expect(done.list?.map((f) => f.id)).toEqual(all.map((f) => f.id));
    expect(asked.sent).toHaveLength(100);
  });

  it("is unread when the cursor does not move on or comes back, rather than following it", async () => {
    const same = chat((kind, _id, { requestId = "" }) => (kind === "list" ? page(requestId, [file(1)], "c1") : undefined));
    expect(await fileLibrary(same)).toBeUndefined();
    expect(same.sent).toEqual(["list ", "list c1"]);
    const turn: Record<string, string> = { c1: "c2", c2: "c1" };
    const circle = chat((kind, _id, { requestId = "", cursor }) => (kind === "list" ? page(requestId, [file(1)], turn[cursor ?? ""] ?? "c1") : undefined));
    expect(await fileLibrary(circle)).toBeUndefined();
    expect(circle.sent).toEqual(["list ", "list c1", "list c2"]);
  });

  it("is unread at the first empty page that names a next, rather than following it for ever", async () => {
    const asked = chat((kind, _id, { requestId = "" }) => (kind === "list" ? page(requestId, [], "c1") : undefined));
    expect(await fileLibrary(asked)).toBeUndefined();
    expect(asked.sent).toEqual(["list "]);
  });

  it("does not pause after a busy: the next read goes out at once and is answered", async () => {
    const server: { busy: boolean } = { busy: true };
    const asked = chat((kind, _id, { requestId = "" }) => {
      if (kind !== "list") {
        return undefined;
      }
      return server.busy ? { kind: "files_page", requestId, outcome: "refused", code: "busy" } : page(requestId);
    });
    expect(await fileLibrary(asked)).toBeUndefined();
    expect(asked.sent).toHaveLength(1);
    server.busy = false;
    expect(await fileLibrary(asked)).toHaveLength(1);
    expect(asked.sent).toHaveLength(2);
  });

  it("is not paced by a count of reads: a list of 200 pages goes out as fast as each is answered, far past 29 in a minute", async () => {
    const asked = chat((kind, _id, { requestId = "", cursor }) => {
      if (kind !== "list") {
        return undefined;
      }
      const at = Number(cursor ?? 0) + 1;
      return page(requestId, [file(at)], at < 200 ? String(at) : undefined);
    });
    const list = await fileLibrary(asked);
    expect(list).toHaveLength(200);
    expect(asked.sent).toHaveLength(200);
  });

  it("lays a file kept and a file gone while it read over the list, but not over a page that is newer", async () => {
    const added = file(9);
    const asked = chat((kind, _id, { requestId = "", cursor }) => {
      if (kind !== "list") {
        return undefined;
      }
      if (cursor === undefined) {
        // about File 3, before the page that lists it as stored
        asked.emit({ kind: "file", file: { ...file(3), waiting: true } });
        return page(requestId, [file(1), file(2), file(3)], "c1");
      }
      // news that comes after the first page, while the second is on its way
      asked.emit({ kind: "file", file: added });
      asked.emit({ kind: "file_gone", id: file(2).id });
      return page(requestId, [file(4)]);
    });
    const list = await fileLibrary(asked);
    expect(list?.map((f) => f.name).sort()).toEqual(["File 1.pdf", "File 3.pdf", "File 4.pdf", "File 9.pdf"]);
    // the page came after the event about File 3 and says it is stored
    expect(list?.find((f) => f.name === "File 3.pdf")?.waiting).toBe(false);
  });
});

describe("fetching a file's bytes", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const body = (requestId: string, id: string, bytes = Uint8Array.of(1, 2, 3)): FilesEvent => ({
    kind: "file_body",
    requestId,
    id,
    outcome: "answered",
    bytes,
  });

  it("asks for six at a time and lets the next go when one is answered", async () => {
    const asked = chat(() => undefined);
    const waiting: string[] = [];
    asked.readFile = (requestId: string, id: string) => {
      asked.sent.push(`get ${id}`);
      waiting.push(requestId);
    };
    const ids = ["a", "b", "c", "d", "e", "f", "g"];
    const all = ids.map((id) => fileBytes(asked, id));
    await vi.advanceTimersByTimeAsync(0);
    expect(asked.sent).toEqual(ids.slice(0, 6).map((id) => `get ${id}`));
    asked.emit(body(waiting[0] ?? "", "a"));
    await vi.advanceTimersByTimeAsync(0);
    expect(asked.sent).toEqual(ids.map((id) => `get ${id}`));
    for (const [at, id] of ids.slice(1).entries()) {
      asked.emit(body(waiting[at + 1] ?? "", id));
    }
    expect((await Promise.all(all)).map((each) => each.kind)).toEqual(ids.map(() => "bytes"));
  });

  it("tells the chat to let go of a fetch nobody waits for any longer: on a timeout, and when the asker aborts", async () => {
    const asked = chat(() => undefined);
    const lost = fileBytes(asked, "a");
    await vi.advanceTimersByTimeAsync(301_000);
    expect(await lost).toEqual({ kind: "refused", code: "unavailable" });
    expect(asked.abandoned).toHaveLength(1);
    const controller = new AbortController();
    const left = fileBytes(asked, "b", { signal: controller.signal });
    await vi.advanceTimersByTimeAsync(0);
    controller.abort();
    expect(await left).toEqual({ kind: "refused", code: "unavailable" });
    expect(asked.abandoned).toHaveLength(2);
  });

  it("is checked the same where the platform has no Web Crypto (Hermes), with the digest worked out in the app", async () => {
    const bytes = Uint8Array.of(1, 2, 3);
    const hash = encodeBase64url(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)));
    const asked = chat((kind, id, { requestId = "" }) => (kind === "get" ? body(requestId, id, bytes) : undefined));
    // the platform's random source stays; its digest goes
    vi.stubGlobal("crypto", Object.fromEntries([crypto.getRandomValues, crypto.randomUUID].map((fn) => [fn.name, fn.bind(crypto)])));
    try {
      expect(await fileBytes(asked, "x", { expect: { size: 3, sha256: hash } })).toEqual({ kind: "bytes", bytes });
      expect(await fileBytes(asked, "x", { expect: { size: 3, sha256: "A".repeat(43) } })).toEqual({ kind: "refused", code: "mismatch" });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("is refused as a mismatch when the bytes are not the size and hash the list gave", async () => {
    const bytes = Uint8Array.of(1, 2, 3);
    const hash = encodeBase64url(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)));
    const asked = chat((kind, id, { requestId = "" }) => (kind === "get" ? body(requestId, id, bytes) : undefined));
    expect(await fileBytes(asked, "x", { expect: { size: 3, sha256: hash } })).toEqual({ kind: "bytes", bytes });
    expect(await fileBytes(asked, "x", { expect: { size: 4, sha256: hash } })).toEqual({ kind: "refused", code: "mismatch" });
    expect(await fileBytes(asked, "x", { expect: { size: 3, sha256: "A".repeat(43) } })).toEqual({ kind: "refused", code: "mismatch" });
  });
});

describe("a read that found no keys", () => {
  function accounts() {
    const listeners = new Set<(event: AccountEvent) => void>();
    return {
      emit: (event: AccountEvent) => {
        for (const listener of [...listeners]) {
          listener(event);
        }
      },
      onAccounts: (listener: (event: AccountEvent) => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      count: () => listeners.size,
    };
  }
  const request = (scope: "files" | "profile", state: "open" | "closed"): AccountEvent => ({
    kind: "intent_request",
    request: { type: "intent_request", requestId: "r1", state, scope, reason: "use" },
  });

  it("goes again when the request for the files sub-intent closes, and not for another scope or for its opening", () => {
    const source = accounts();
    const goes = vi.fn();
    const stop = onFilesKeysAnswered(source, goes);
    source.emit(request("files", "open"));
    source.emit(request("profile", "closed"));
    expect(goes).not.toHaveBeenCalled();
    source.emit(request("files", "closed"));
    expect(goes).toHaveBeenCalledTimes(1);
    stop();
    expect(source.count()).toBe(0);
    source.emit(request("files", "closed"));
    expect(goes).toHaveBeenCalledTimes(1);
  });
});

describe("an app's folder: keep, clear and copy", () => {
  /** A chat that takes Files and, when `folders`, app folders; every folder ask is answered by `verdict`. */
  function folderChat(verdict: (opId: string) => FilesEvent | undefined, folders = true) {
    const base = chat(() => undefined);
    const sent: string[] = [];
    const answer = (event: FilesEvent | undefined) => event && queueMicrotask(() => base.emit(event));
    return Object.assign(base, {
      takesAppFolders: folders,
      sent,
      keepAppFiles: (opId: string, app: string) => {
        sent.push(`keep ${app}`);
        answer(verdict(opId));
      },
      clearAppData: (opId: string, app: string) => {
        sent.push(`clear ${app}`);
        answer(verdict(opId));
      },
      copyFile: (opId: string, id: string) => {
        sent.push(`copy ${id}`);
        answer(verdict(opId));
      },
    }) as unknown as ChatStore & { sent: string[] };
  }
  const result = (outcome: "done" | "refused" | "unsupported", code?: string) => (opId: string) =>
    ({ kind: "files_result", opId, outcome, ...(code === undefined ? {} : { code }) }) as FilesEvent;

  it("each ask goes out once and reads the verdict that names it", async () => {
    const done = folderChat(result("done"));
    expect(await appFilesKeep(done, "price-watch")).toBe("done");
    expect(await appClear(done, "price-watch")).toBe("done");
    expect(await fileCopy(done, "fAAAAAAAAAAAAAAAAAAAAA")).toBe("done");
    expect(done.sent).toEqual(["keep price-watch", "clear price-watch", "copy fAAAAAAAAAAAAAAAAAAAAA"]);
  });

  it("a copy into a full Drive is full, and any other refusal is failed", async () => {
    expect(await fileCopy(folderChat(result("refused", "full")), "x")).toBe("full");
    expect(await fileCopy(folderChat(result("refused", "not_found")), "x")).toBe("failed");
    expect(await appFilesKeep(folderChat(result("refused", "unavailable")), "price-watch")).toBe("failed");
  });

  it("a connection that does not take app folders sends nothing and says unsupported", async () => {
    const old = folderChat(result("done"), false);
    expect(await appFilesKeep(old, "price-watch")).toBe("unsupported");
    expect(await appClear(old, "price-watch")).toBe("unsupported");
    expect(await fileCopy(old, "x")).toBe("unsupported");
    expect(old.sent).toEqual([]);
  });
});
