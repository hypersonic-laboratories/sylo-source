// Forgetting an import ends on the "gone" page and stays there: the Importing view takes the store's word once and keeps it, because the record that
// asked settles that word whenever it mounts or leaves (which it does as the view swaps itself for the page).
import type { ListedSource } from "@sylo/protocol/client/frames";
import type { SourcesView } from "@sylo/protocol/client/sources";
import { describe, expect, test } from "vitest";

import type { NoteEvent, SourceEvent } from "../../../core/chat/store";
import { LiveSources, type SourcesLink } from "../sources/live";
import type { SourceAct } from "../sources/source";
import { type Forgotten, holdForgotten } from "./forgot-hold";
import { nothingWords, worthAsking } from "./nothing-words";

const ID = "AAECAwQFBgcICQoLDA0ODw";
const listed = (over: Partial<ListedSource> = {}): ListedSource =>
  ({ source: ID, kind: "import", at: Date.UTC(2026, 9, 13, 9, 41, 0), version: 1, state: "kept", facts: 3, ...over }) as ListedSource;

class Chat implements SourcesLink {
  view: SourcesView = { status: "idle", store: undefined, sources: [], more: false, loadingMore: false, count: undefined, kind: undefined };
  takesSources = true;
  takesImports = true;
  readonly forgets: { opId: string }[] = [];
  readonly #sources = new Set<(event: SourceEvent) => void>();
  readonly #notes = new Set<(event: NoteEvent) => void>();
  get sources(): SourcesView {
    return this.view;
  }
  listSources(): void {}
  resumeSource(): boolean {
    return true;
  }
  moreSources(): void {}
  forgetSources(): void {}
  getSource(): void {}
  deleteImportBody(): boolean {
    return true;
  }
  forgetSource(opId: string): boolean {
    this.forgets.push({ opId });
    return true;
  }
  onSources = (listener: (event: SourceEvent) => void) => {
    this.#sources.add(listener);
    return () => this.#sources.delete(listener);
  };
  onNotes = (listener: (event: NoteEvent) => void) => {
    this.#notes.add(listener);
    return () => this.#notes.delete(listener);
  };
  subscribe = () => () => undefined;
  getSnapshot() {
    return { isOpen: true };
  }
  list(sources: readonly ListedSource[]): void {
    this.view = { ...this.view, status: "ready", store: "store-1", sources, count: sources.length };
    for (const listener of [...this.#sources]) listener({ kind: "sources" });
  }
  noteResult(event: Extract<NoteEvent, { kind: "note_result" }>): void {
    for (const listener of [...this.#notes]) listener(event);
  }
}

function linked() {
  const chat = new Chat();
  let ids = 0;
  const live = new LiveSources({ newId: () => `id-${++ids}` });
  live.link(chat);
  chat.list([listed()]);
  return { chat, live };
}

/** The screen's own reading of the store, in the order it does it: render, then the record's mount and leave settle what the store says. */
function screen(target: string | undefined) {
  const { chat, live } = linked();
  const stale: SourceAct | undefined = live.getState().forgetting;
  let held: Forgotten | undefined;
  const render = () => {
    held = holdForgotten(held, live.getState().forgetting, target, stale);
    return held;
  };
  return { chat, live, render };
}

describe("holdForgotten: the page that says an import is gone", () => {
  test("outlasts the record settling the store when it remounts (the old view's page vanished here, and the forgotten import's page came back)", () => {
    const { chat, live, render } = screen(ID);
    live.forget(listed());
    expect(render()).toBeUndefined();
    chat.noteResult({ kind: "note_result", opId: "id-1", outcome: "done", count: 3 });
    expect(live.getState().forgetting).toEqual({ kind: "done", source: ID, removed: 3 });
    expect(render()).toEqual({ source: ID, removed: 3 });
    // the record remounts under the new page (useForgetting settles on mount and on leave): the store forgets the word, the view does not
    live.settleForget();
    expect(live.getState().forgetting).toBeUndefined();
    expect(render()).toEqual({ source: ID, removed: 3 });
    live.settleForget();
    chat.list([]);
    expect(render()).toEqual({ source: ID, removed: 3 });
  });

  test("an import with no extraction, gone from the list, still ends on the page", () => {
    const { chat, live, render } = screen(ID);
    live.forget(listed({ extraction: undefined }));
    // the list lets the source go before Sylo's word reaches the view
    chat.list([]);
    expect(render()).toBeUndefined();
    chat.noteResult({ kind: "note_result", opId: "id-1", outcome: "done", count: 0 });
    expect(render()).toEqual({ source: ID, removed: 0 });
  });

  test("takes the word of its own import only, and only when it is done", () => {
    const own = screen(ID);
    own.live.forget(listed({ source: "OTHER" }));
    own.chat.noteResult({ kind: "note_result", opId: "id-1", outcome: "done", count: 2 });
    expect(own.render()).toBeUndefined();
    const failed = screen(ID);
    failed.live.forget(listed());
    failed.chat.noteResult({ kind: "note_result", opId: "id-1", outcome: "refused", code: "busy" });
    expect(failed.render()).toBeUndefined();
    expect(holdForgotten(undefined, { kind: "done", source: ID, removed: 1 }, undefined, undefined)).toBeUndefined();
  });

  test("keeps the words the hold named, whatever count the op answers (D5)", () => {
    const { chat, live, render } = screen(ID);
    live.forget(listed(), "Forgot 3 facts.");
    // the op answers 5: facts removed and facts only trimmed of this import's mention
    chat.noteResult({ kind: "note_result", opId: "id-1", outcome: "done", count: 5 });
    expect(live.getState().forgetting).toEqual({ kind: "done", source: ID, removed: 5, said: "Forgot 3 facts." });
    expect(render()).toEqual({ source: ID, removed: 5, said: "Forgot 3 facts." });
    // a forgetting that named nothing leaves the screen to its own words
    const plain = screen(ID);
    plain.live.forget(listed());
    plain.chat.noteResult({ kind: "note_result", opId: "id-1", outcome: "done", count: 5 });
    expect(plain.render()).toEqual({ source: ID, removed: 5 });
  });

  test("leaves a forgetting an earlier visit left behind alone, and takes the next", () => {
    const old: SourceAct = { kind: "done", source: ID, removed: 9 };
    expect(holdForgotten(undefined, old, ID, old)).toBeUndefined();
    expect(holdForgotten(undefined, { kind: "done", source: ID, removed: 4 }, ID, old)).toEqual({ source: ID, removed: 4 });
  });
});

describe("nothingWords", () => {
  const name = "Sylo";
  test("a read that was busy or locked is not 'gone': it says so, and is worth asking again", () => {
    for (const why of ["busy", "locked"] as const) {
      const standing = { kind: "unread", why } as const;
      const words = nothingWords({ source: ID, waiting: false, standing, name });
      expect(words).not.toContain("isn’t here anymore");
      expect(words).toContain(why === "busy" ? "busy" : "sealed");
      expect(worthAsking(standing)).toBe(true);
    }
  });
  test("offline is said as such and is not asked again; gone and unknown say it is not here", () => {
    expect(nothingWords({ source: ID, waiting: false, standing: { kind: "unread", why: "offline" }, name })).toContain("Not connected");
    expect(worthAsking({ kind: "unread", why: "offline" })).toBe(false);
    expect(nothingWords({ source: ID, waiting: false, standing: { kind: "gone" }, name })).toBe("This import isn’t here anymore.");
    expect(nothingWords({ source: ID, waiting: false, standing: undefined, name })).toBe("This import isn’t here anymore.");
    expect(worthAsking({ kind: "gone" })).toBe(false);
  });
  test("waiting and nothing-at-all keep their words", () => {
    expect(nothingWords({ source: ID, waiting: true, standing: { kind: "reading" }, name })).toBe("Reading…");
    expect(nothingWords({ source: undefined, waiting: false, standing: undefined, name })).toBe("Nothing is being imported.");
  });
});
