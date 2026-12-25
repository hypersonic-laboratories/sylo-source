/**
 * Mepedia state: the pages (typed mocks for now; the real ones arrive from the pod) and the three
 * honest things you can do to them in this build. Not persisted: a relaunch starts the story again.
 *
 *   useMepedia.getState().forget('you', 'penicillin')     // the line is gone, with Undo
 *   useMepedia.getState().forgetPage('raptors')           // the whole page, with Undo
 *   useMepedia.getState().importLines(lines, 'ChatGPT')   // memories from another assistant, onto your page
 *   useMepedia.getState().remember({ text, quote, mark, reply })   // "Remember that …" in Chat
 *   useMepedia.getState().undo()                          // puts it back exactly as it was
 *
 * Every change recomputes the changed page's relevance (relevance.ts), so it moves as memory does:
 * a forgotten line takes its share.
 *
 * Undo instead of confirm: every change here can be put back, so it happens at once and
 * the Toast offers Undo for 6 s (30 s with VoiceOver). Forgetting for real on the pod, with its
 * receipt, comes later; in this build nothing leaves the phone.
 */
import { t } from "@lingui/core/macro";
import { create } from "zustand";

import { clockNow } from "@/features/things/time";

import type { MepediaDevSet } from "./mock";
import { IMPORTED } from "./refs";
import { confidenceFor, relevanceOf } from "./relevance";
import { type Fact, type Page, type Source, YOU } from "./types";

export type MepediaUndo = { id: number; pageId: string; message: string; previous: Page[] };

type MepediaStore = {
  pages: Page[];
  /**
   * The pages' first read is still on its way (the pod answers when it answers): Mepedia shows its
   * bones (ui/Skeleton), never "Your Mepedia is empty". The samples are here at once, so it starts
   * false; the backend's first fetch sets it.
   */
  loading: boolean;
  /** The last change you can take back (the Toast shows it). */
  undoable: MepediaUndo | null;
  load: (set: MepediaDevSet, now?: number) => void;
  forget: (pageId: string, factId: string, now?: number) => void;
  forgetPage: (pageId: string) => void;
  /** Lines brought in from another assistant: each a line on your own page, sourced to that app. */
  importLines: (lines: readonly string[], app: string, now?: number) => void;
  /**
   * A line you asked Sylo to keep in Chat ("Remember that …"): onto your page, sourced to your words
   * (`mark`, the part it kept, inside `quote`) and its reply. Chat's line under the reply carries the
   * Undo, so no Toast here. Null when there's no page of yours to put it on.
   */
  remember: (kept: { text: string; quote: string; mark: string; reply: string }, now?: number) => { pageId: string; factId: string } | null;
  /** Takes a kept line back out (Chat's Undo), quietly. */
  unremember: (pageId: string, factId: string) => void;
  undo: () => void;
  dismissUndo: () => void;
};

// `__DEV__` first, so Metro drops the samples from what ships (samples-not-shipped.guard.test.ts)
const buildPages: typeof import("./mock").buildPages = __DEV__ ? (require("./mock") as typeof import("./mock")).buildPages : () => [];

let seq = 1;

/** A page with its relevance worked out again from its lines (after any change to them). */
function refreshed(page: Page, now: number): Page {
  return { ...page, relevance: relevanceOf(page.facts, now) };
}

/** A line, as sure as its source makes it (relevance.ts). */
function line(id: string, text: string, source: Source): Fact {
  return { id, text, source, confidence: confidenceFor(source) };
}

export const useMepedia = create<MepediaStore>()((set, get) => {
  /** Apply a change to the pages and keep the whole list before it, so Undo is one swap back. */
  const change = (pageId: string, message: string, next: (pages: Page[]) => Page[]) => {
    const previous = get().pages;
    set({ pages: next(previous), undoable: { id: seq++, pageId, message, previous } });
  };

  return {
    pages: buildPages(clockNow(), "default"),
    loading: false,
    undoable: null,

    load: (which, now = clockNow()) => set({ pages: buildPages(now, which), undoable: null }),

    forget: (pageId, factId, now = clockNow()) => {
      const page = get().pages.find((p) => p.id === pageId);
      if (!page?.facts.some((f) => f.id === factId)) return;
      change(pageId, t`Forgotten`, (pages) =>
        pages.map((p) => (p.id !== pageId ? p : refreshed({ ...p, updatedAt: now, facts: p.facts.filter((f) => f.id !== factId) }, now))),
      );
    },

    forgetPage: (pageId) => {
      const page = get().pages.find((p) => p.id === pageId);
      if (!page) return;
      const name = page.name;
      // its links go with it, so no other page points at a page that's gone
      change(pageId, t`Forgot ${name}`, (pages) =>
        pages.filter((p) => p.id !== pageId).map((p) => (p.links.some((l) => l.to === pageId) ? { ...p, links: p.links.filter((l) => l.to !== pageId) } : p)),
      );
    },

    importLines: (lines, app, now = clockNow()) => {
      const clean = lines.map((l) => l.trim()).filter(Boolean);
      if (!clean.length || !get().pages.some((p) => p.id === YOU)) return;
      const facts = clean.map((text, i) => line(`imported-${now}-${i}`, text, { kind: "app", at: now, app, item: IMPORTED }));
      const count = clean.length;
      change(YOU, app === "Another app" ? t`Imported ${count} to Mepedia` : t`Imported ${count} from ${app}`, (pages) =>
        pages.map((p) => (p.id !== YOU ? p : refreshed({ ...p, updatedAt: now, facts: [...p.facts, ...facts] }, now))),
      );
    },

    remember: ({ text, quote, mark, reply }, now = clockNow()) => {
      const clean = text.trim();
      if (!clean || !get().pages.some((p) => p.id === YOU)) return null;
      const fact = line(`kept-${now}-${seq++}`, clean, { kind: "chat", at: now, quote, mark, reply });
      set({ pages: get().pages.map((p) => (p.id !== YOU ? p : refreshed({ ...p, updatedAt: now, facts: [...p.facts, fact] }, now))) });
      return { pageId: YOU, factId: fact.id };
    },

    unremember: (pageId, factId) =>
      set({ pages: get().pages.map((p) => (p.id !== pageId ? p : refreshed({ ...p, facts: p.facts.filter((f) => f.id !== factId) }, clockNow()))) }),

    undo: () => {
      const u = get().undoable;
      if (!u) return;
      set({ pages: u.previous, undoable: null });
    },

    dismissUndo: () => set({ undoable: null }),
  };
});

/** One page by id. */
export function usePage(id: string | undefined): Page | undefined {
  return useMepedia((s) => s.pages.find((p) => p.id === id));
}
