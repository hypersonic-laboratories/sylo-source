// The live sources over a stand-in for the chat store: what it asks of the session, and what a screen reads back. The wire itself is the
// protocol package's and the chat store's own tests.
import type { ListedSource } from "@sylo/protocol/client/frames";
import type { SourcesView } from "@sylo/protocol/client/sources";
import { describe, expect, test } from "vitest";

import type { NoteEvent, SourceEvent } from "../../../core/chat/store";
import { LiveSources, type SourcesLink } from "./live";

const AT = Date.UTC(2026, 9, 13, 9, 41, 0);
const ID = "AAECAwQFBgcICQoLDA0ODw";
const listed = (over: Partial<ListedSource> = {}): ListedSource =>
  ({ source: ID, kind: "import", at: AT, version: 1, state: "kept", facts: 3, ...over }) as ListedSource;

class Chat implements SourcesLink {
  view: SourcesView = { status: "idle", store: undefined, sources: [], more: false, loadingMore: false, count: undefined, kind: undefined };
  takesSources = true;
  takesImports = true;
  open = true;
  readonly calls: string[] = [];
  readonly gets: { requestId: string; source: string; store: string; part?: number }[] = [];
  readonly forgets: { opId: string; store: string; source: string; facts: number }[] = [];
  readonly deletes: { opId: string; store: string; source: string }[] = [];
  readonly resumes: { opId: string; store: string; source: string }[] = [];
  takes = true;
  readonly #sources = new Set<(event: SourceEvent) => void>();
  readonly #notes = new Set<(event: NoteEvent) => void>();
  readonly #changes = new Set<() => void>();

  get sources(): SourcesView {
    return this.view;
  }
  listSources(): void {
    this.calls.push("list");
  }
  moreSources(): void {
    this.calls.push("more");
  }
  forgetSources(): void {
    this.calls.push("let go");
  }
  getSource(requestId: string, source: string, store: string, part?: number): void {
    this.gets.push({ requestId, source, store, ...(part === undefined ? {} : { part }) });
  }
  forgetSource(opId: string, store: string, source: string, facts: number): boolean {
    this.forgets.push({ opId, store, source, facts });
    return this.takes;
  }
  resumeSource(opId: string, store: string, source: string): boolean {
    this.resumes.push({ opId, store, source });
    return this.takes;
  }
  deleteImportBody(opId: string, store: string, source: string): boolean {
    this.deletes.push({ opId, store, source });
    return this.takes;
  }
  onSources = (listener: (event: SourceEvent) => void) => {
    this.#sources.add(listener);
    return () => this.#sources.delete(listener);
  };
  onNotes = (listener: (event: NoteEvent) => void) => {
    this.#notes.add(listener);
    return () => this.#notes.delete(listener);
  };
  subscribe = (listener: () => void) => {
    this.#changes.add(listener);
    return () => this.#changes.delete(listener);
  };
  getSnapshot() {
    return { isOpen: this.open };
  }

  ready(sources: readonly ListedSource[] = [listed()]): void {
    this.view = { ...this.view, status: "ready", store: "store-1", sources, count: sources.length };
    this.tellSource({ kind: "sources" });
  }
  tellSource(event: SourceEvent): void {
    for (const listener of [...this.#sources]) listener(event);
  }
  tellNote(event: NoteEvent): void {
    for (const listener of [...this.#notes]) listener(event);
  }
}

function linked() {
  const chat = new Chat();
  let ids = 0;
  const waiting: (() => void)[] = [];
  const live = new LiveSources({
    newId: () => `id-${++ids}`,
    later: (run) => {
      waiting.push(run);
      return () => {
        const at = waiting.indexOf(run);
        if (at >= 0) waiting.splice(at, 1);
      };
    },
  });
  live.link(chat);
  const flush = () => {
    for (const run of waiting.splice(0)) run();
  };
  return { chat, live, flush };
}

describe("the list", () => {
  test("is asked for while a screen shows it, and let go when the last one leaves", () => {
    const { chat, live, flush } = linked();
    const stop = live.watch();
    const again = live.watch();
    expect(chat.calls).toEqual(["list"]);
    stop();
    expect(chat.calls).toEqual(["list"]);
    again();
    flush();
    expect(chat.calls).toEqual(["list", "let go"]);
  });

  test("is kept, not let go and asked for again, when one screen hands over to another in the same moment (New's segment to Sources')", () => {
    const { chat, live, flush } = linked();
    const leaving = live.watch();
    chat.ready([listed(), listed({ source: "B", facts: 1 })]);
    // React runs the pane that goes away's cleanup before the pane that comes's effect
    leaving();
    const coming = live.watch();
    flush();
    expect(chat.calls).toEqual(["list"]);
    expect(live.getState().sources).toHaveLength(2);
    coming();
    flush();
    expect(chat.calls).toEqual(["list", "let go"]);
  });

  test("shows what the session holds", () => {
    const { chat, live } = linked();
    live.watch();
    chat.ready([listed(), listed({ source: "B", facts: 1 })]);
    expect(live.getState()).toMatchObject({ status: "ready", count: 2, imports: true });
    expect(live.getState().sources.map((source) => source.source)).toEqual([ID, "B"]);
  });
});

describe("reading one source whole", () => {
  test("waits for the store's marker, then asks once and keeps what was answered", () => {
    const { chat, live } = linked();
    live.read(ID);
    expect(chat.gets).toEqual([]);
    chat.ready([]);
    expect(chat.gets).toEqual([{ requestId: "id-1", source: ID, store: "store-1" }]);
    expect(live.getState().standing.get(ID)).toEqual({ kind: "reading" });
    chat.tellSource({ kind: "source_view", requestId: "id-1", outcome: "answered", read: { store: "store-1", source: listed({ facts: 5 }) } });
    expect(live.getState().standing.get(ID)).toEqual({ kind: "read", source: listed({ facts: 5 }) });
    chat.tellSource({ kind: "sources" });
    expect(chat.gets).toHaveLength(1);
  });

  test("a source that is gone says so; one refused for now says why", () => {
    const { chat, live } = linked();
    chat.ready([]);
    live.read("x");
    live.read("y");
    chat.tellSource({ kind: "source_view", requestId: "id-1", outcome: "refused", code: "gone" });
    chat.tellSource({ kind: "source_view", requestId: "id-2", outcome: "refused", code: "busy" });
    expect(live.getState().standing.get("x")).toEqual({ kind: "gone" });
    expect(live.getState().standing.get("y")).toEqual({ kind: "unread", why: "busy" });
  });
});

describe("a part of a paste", () => {
  test("is handed to whoever asked and kept nowhere", async () => {
    const { chat, live } = linked();
    chat.ready();
    const read = live.readPart(ID, 2);
    expect(chat.gets[0]).toMatchObject({ source: ID, part: 2 });
    chat.tellSource({
      kind: "source_view",
      requestId: chat.gets[0]?.requestId ?? "",
      outcome: "answered",
      read: { store: "store-1", source: listed({ hasBody: true }), body: { part: 2, parts: 3, text: "My dog is Biscuit" } },
    });
    expect(await read).toEqual({ kind: "read", part: 2, parts: 3, text: "My dog is Biscuit" });
    expect(JSON.stringify(live.getState())).not.toContain("Biscuit");
  });

  test("without a store, or when the session ends first, is told it never came", async () => {
    const { chat, live } = linked();
    expect(await live.readPart(ID, 1)).toEqual({ kind: "failed", why: "offline" });
    chat.ready();
    const waiting = live.readPart(ID, 1);
    live.unlink(chat);
    expect(await waiting).toEqual({ kind: "failed", why: "offline" });
  });

  test("a source that keeps no words reads as none", async () => {
    const { chat, live } = linked();
    chat.ready();
    const read = live.readPart(ID, 1);
    chat.tellSource({ kind: "source_view", requestId: chat.gets[0]?.requestId ?? "", outcome: "refused", code: "gone" });
    expect(await read).toEqual({ kind: "none" });
  });
});

describe("forgetting everything from a source", () => {
  test("sends the count the person saw, and says your Sylo's own count when it answers", () => {
    const { chat, live } = linked();
    chat.ready();
    live.forget(listed({ facts: 3 }));
    expect(chat.forgets).toEqual([{ opId: "id-1", store: "store-1", source: ID, facts: 3 }]);
    expect(live.getState().forgetting).toEqual({ kind: "working", source: ID });
    chat.tellNote({ kind: "note_result", opId: "id-1", outcome: "done", count: 2 });
    expect(live.getState().forgetting).toEqual({ kind: "done", source: ID, removed: 2 });
    live.settleForget();
    expect(live.getState().forgetting).toBeUndefined();
  });

  test("a second press while it is on its way asks nothing more", () => {
    const { chat, live } = linked();
    chat.ready();
    live.forget(listed());
    live.forget(listed());
    expect(chat.forgets).toHaveLength(1);
  });

  test("a refusal says why and leaves the source", () => {
    const { chat, live } = linked();
    chat.ready();
    live.forget(listed());
    chat.tellNote({ kind: "note_result", opId: "id-1", outcome: "refused", code: "changed" });
    expect(live.getState().forgetting).toEqual({ kind: "failed", source: ID, why: "changed" });
  });

  test("with the session unable to send it, fails at once and does not wait", () => {
    const { chat, live } = linked();
    chat.ready();
    chat.takes = false;
    live.forget(listed());
    expect(live.getState().forgetting).toMatchObject({ kind: "failed", why: "refused" });
  });

  test("an answer to an op that is not this file's is not read", () => {
    const { chat, live } = linked();
    chat.ready();
    chat.tellNote({ kind: "note_result", opId: "someone-else", outcome: "done", count: 9 });
    expect(live.getState().forgetting).toBeUndefined();
  });
});

describe("deleting the pasted words", () => {
  test("is an op of its own and ends done or failed", () => {
    const { chat, live } = linked();
    chat.ready();
    live.deleteBody(listed({ hasBody: true }));
    expect(chat.deletes).toEqual([{ opId: "id-1", store: "store-1", source: ID }]);
    chat.tellNote({ kind: "note_result", opId: "id-1", outcome: "done" });
    expect(live.getState().deleting).toEqual({ kind: "done", source: ID, removed: 0 });
    expect(live.getState().forgetting).toBeUndefined();
  });
});

describe("carrying on a history that stopped for want of its allowance", () => {
  test("sends the source_resume and says done when it is taken", () => {
    const { chat, live } = linked();
    chat.ready();
    live.resume(ID);
    expect(chat.resumes).toEqual([{ opId: "id-1", store: "store-1", source: ID }]);
    expect(live.getState().resuming).toEqual({ kind: "working", source: ID });
    chat.tellNote({ kind: "note_result", opId: "id-1", outcome: "done" });
    expect(live.getState().resuming).toMatchObject({ kind: "done", source: ID });
    live.settleResume();
    expect(live.getState().resuming).toBeUndefined();
  });

  test("a second press while it is on its way asks nothing more", () => {
    const { chat, live } = linked();
    chat.ready();
    live.resume(ID);
    live.resume(ID);
    expect(chat.resumes).toHaveLength(1);
  });

  test("a refusal, or a session that cannot send it, fails and can be tried again", () => {
    const { chat, live } = linked();
    chat.ready();
    live.resume(ID);
    chat.tellNote({ kind: "note_result", opId: "id-1", outcome: "refused", code: "changed" });
    expect(live.getState().resuming).toMatchObject({ kind: "failed", source: ID });
    live.settleResume();
    chat.takes = false;
    live.resume(ID);
    expect(live.getState().resuming).toMatchObject({ kind: "failed", why: "refused" });
  });

  test("does not touch the forgetting", () => {
    const { chat, live } = linked();
    chat.ready();
    live.resume(ID);
    expect(live.getState().forgetting).toBeUndefined();
  });
});

describe("a session that ends", () => {
  test("lets go of everything held", () => {
    const { chat, live } = linked();
    live.watch();
    chat.ready();
    live.read("x");
    live.unlink(chat);
    expect(chat.calls.at(-1)).toBe("let go");
    expect(live.getState()).toMatchObject({ status: "idle", sources: [] });
    expect(live.getState().standing.size).toBe(0);
  });
});
