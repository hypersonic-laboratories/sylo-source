// The Library kept warm by the connection: read when it takes Files (a moment later than the chat's first draw, at once when a screen waits), again
// each time the connection comes back, and fed by the files and the documents kept, written and deleted on any device.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { AccountEvent, DocumentsEvent, FilesEvent } from "@/core/chat/store";
import { type LibraryChat, linkLibrary, PREFETCH_MS } from "./link";
import type { Reader } from "./reader";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

function rig(held = false) {
  const log: string[] = [];
  const reader = (name: string): Reader => ({
    poke: () => void log.push(`${name} poke`),
    hold: () => () => undefined,
    held: () => name === "list" && held,
    stop: () => void log.push(`${name} stop`),
  });
  let takes = false;
  const subs = new Set<() => void>();
  const files = new Set<(event: FilesEvent) => void>();
  const documents = new Set<(event: DocumentsEvent) => void>();
  const accounts = new Set<(event: AccountEvent) => void>();
  const chat: LibraryChat = {
    get takesFiles() {
      return takes;
    },
    subscribe: (listener) => {
      subs.add(listener);
      return () => subs.delete(listener);
    },
    onFiles: (listener) => {
      files.add(listener);
      return () => files.delete(listener);
    },
    onDocuments: (listener) => {
      documents.add(listener);
      return () => documents.delete(listener);
    },
    onAccounts: (listener) => {
      accounts.add(listener);
      return () => accounts.delete(listener);
    },
  };
  const deps = {
    reader: reader("list"),
    storage: reader("storage"),
    apply: (event: { kind: string }) => void log.push(`apply ${event.kind}`),
    after: (ms: number, run: () => void) => {
      const t = setTimeout(run, ms);
      return () => clearTimeout(t);
    },
  };
  return {
    log,
    chat,
    deps,
    setTakes: (value: boolean) => {
      takes = value;
      for (const listener of [...subs]) listener();
    },
    hear: (event: FilesEvent) => {
      for (const listener of [...files]) listener(event);
    },
    hearDocument: (event: DocumentsEvent) => {
      for (const listener of [...documents]) listener(event);
    },
    account: (event: AccountEvent) => {
      for (const listener of [...accounts]) listener(event);
    },
  };
}

describe("linking the Library to the connection", () => {
  it("reads again at once when the request for the Files key closes", () => {
    const { chat, deps, log, account } = rig();
    linkLibrary(chat, deps);
    const request = (scope: string, state: "open" | "closed") =>
      ({ kind: "intent_request", request: { requestId: "r", scope, state } }) as unknown as AccountEvent;
    account(request("files", "open"));
    account(request("profile", "closed"));
    expect(log).toEqual([]);
    account(request("files", "closed"));
    expect(log).toEqual(["list poke", "storage poke"]);
  });

  it("reads nothing until the connection takes Files, then a moment later", () => {
    const { chat, deps, log, setTakes } = rig();
    linkLibrary(chat, deps);
    expect(log).toEqual([]);
    setTakes(true);
    vi.advanceTimersByTime(PREFETCH_MS - 1);
    expect(log).toEqual([]);
    vi.advanceTimersByTime(2);
    expect(log).toEqual(["list poke", "storage poke"]);
  });

  it("reads at once when a screen is waiting for the list", () => {
    const { chat, deps, log, setTakes } = rig(true);
    linkLibrary(chat, deps);
    setTakes(true);
    expect(log).toEqual(["list poke", "storage poke"]);
  });

  it("reads at once when the connection already takes Files as it is linked", () => {
    const { chat, deps, log, setTakes } = rig(true);
    setTakes(true);
    linkLibrary(chat, deps);
    expect(log).toEqual(["list poke", "storage poke"]);
  });

  it("reads again each time the connection comes back, but not on every change of the chat", () => {
    const { chat, deps, log, setTakes } = rig();
    linkLibrary(chat, deps);
    setTakes(true);
    setTakes(true);
    vi.advanceTimersByTime(PREFETCH_MS + 1);
    setTakes(false);
    setTakes(true);
    vi.advanceTimersByTime(PREFETCH_MS + 1);
    expect(log.filter((l) => l === "list poke")).toHaveLength(2);
  });

  it("lays a file kept and a file gone over the list, and reads the storage after each", () => {
    const { chat, deps, log, hear } = rig();
    linkLibrary(chat, deps);
    hear({ kind: "file", file: {} as never });
    hear({ kind: "file_gone", id: "f1" });
    hear({ kind: "usage", requestId: "r", outcome: "answered" } as FilesEvent);
    expect(log).toEqual(["apply file", "storage poke", "apply file_gone", "storage poke"]);
  });

  it("lays a document written and a document gone over the list, whether or not a screen is open", () => {
    const { chat, deps, log, hearDocument } = rig();
    linkLibrary(chat, deps);
    hearDocument({ kind: "artifact", artifact: {} as never });
    hearDocument({ kind: "artifact_gone", id: "d1" });
    // the answers to this device's own asks are for the ones who asked
    hearDocument({ kind: "artifacts_page", requestId: "r", outcome: "answered" } as unknown as DocumentsEvent);
    expect(log).toEqual(["apply document", "apply document_gone"]);
  });

  it("lets go of the pending prefetch and the readers when the connection is let go", () => {
    const { chat, deps, log, setTakes, hear, hearDocument } = rig();
    const unlink = linkLibrary(chat, deps);
    setTakes(true);
    unlink();
    vi.advanceTimersByTime(PREFETCH_MS * 2);
    hear({ kind: "file_gone", id: "f1" });
    hearDocument({ kind: "artifact_gone", id: "d1" });
    expect(log).toEqual(["list stop", "storage stop"]);
  });
});
