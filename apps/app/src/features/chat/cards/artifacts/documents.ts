/**
 * The documents of a chat, and one document's life on this device: which there are (for the reader's switcher), how a body arrives
 * (loading, whole, failed, or no longer kept), and Delete with its Undo window.
 *
 *   useChatDocuments()           // this chat's documents, newest first, one entry per id (the highest version)
 *   useDocumentBody(doc)         // { phase: loading | ready | failed | gone, text, retry }: asks the source, follows a rising version
 *   removeDocument(id) / undoRemoval(id) / useRemoved(id)
 *
 * - A document is "gone" when the source says it is not there (deleted on another device), when its card
 *   says so, or while the person's own Delete waits out its Undo window (the backend forgets it only when the window closes).
 * - A body that is still being written is asked for again each time its version rises, at most once a second.
 */
import { useEffect, useRef, useState } from "react";
import { create } from "zustand";

import { useAskAgainWhenOpen } from "@/core/chat/ask-again";
import { type ChatItem, useChat } from "@/features/chat/store";
import type { DocumentArtifact } from "@/mock/cards/types";

import { undoWindowMs } from "../props";
import { type DocumentEntry, documentsIn } from "./list";
import { artifactSource } from "./source";
import { documentFromRef } from "./wire";

export type { DocumentEntry } from "./list";

/** A listed document as an entry no card holds: the person's own list, for a document opened from a task. */
export function listedEntry(id: string): DocumentEntry | undefined {
  const ref = artifactSource.listed().find((r) => r.id === id);
  return ref && ref.kind !== "picture" ? { turn: "", at: Date.parse(ref.at), doc: documentFromRef(ref) } : undefined;
}

/**
 * The entry for a document no card in the chat holds (opened from a task or the Library), reading the library when the connection has not
 * listed it yet (artifacts_list, following `next`): undefined until it is there, and for good when the library does not have it; `reading` while that
 * read is on its way.
 */
export function useListedEntry(id: string, needed: boolean): { entry: DocumentEntry | undefined; reading: boolean } {
  // the id whose read of the list has ended (found or not): until then the reader shows its bones, never "isn't here" for a document on its way
  const [read, setRead] = useState<string | null>(null);
  const known = needed ? listedEntry(id) : undefined;
  useEffect(() => {
    if (!needed || known !== undefined) return;
    let live = true;
    const ended = () => {
      if (live) setRead(id);
    };
    artifactSource.library().then(ended, ended);
    return () => {
      live = false;
    };
  }, [id, needed, known]);
  return { entry: known, reading: needed && known === undefined && read !== id };
}

/** The documents of the items last read, and the list given for them: a streamed word builds the reply's row again, documents and all, with nothing changed. */
let readItems: readonly ChatItem[] | undefined;
let readDocuments: DocumentEntry[] = [];

const sameDocument = (a: DocumentArtifact, b: DocumentArtifact): boolean => {
  const keys = Object.keys(a) as (keyof DocumentArtifact)[];
  return keys.length === Object.keys(b).length && keys.every((key) => Object.is(a[key], b[key]));
};

/** The chat's documents, the very list it gave before while none of them changed, so the reader beside the chat draws only for a change of its own. */
function chatDocuments(items: readonly ChatItem[]): DocumentEntry[] {
  if (items === readItems) return readDocuments;
  readItems = items;
  const next = documentsIn(items);
  const same =
    next.length === readDocuments.length &&
    next.every((entry, i) => {
      const was = readDocuments[i] as DocumentEntry;
      return entry.turn === was.turn && entry.at === was.at && (entry.doc === was.doc || sameDocument(entry.doc, was.doc));
    });
  if (!same) readDocuments = next;
  return readDocuments;
}

export function useChatDocuments(): DocumentEntry[] {
  return useChat((s) => chatDocuments(s.items));
}

/** What the person deleted: `removed` from the Delete until Undo or a refusal, `settled` once your Sylo has taken it (the Undo window is over). */
type Removals = { removed: ReadonlySet<string>; settled: ReadonlySet<string> };
export const useRemovals = create<Removals>()(() => ({ removed: new Set(), settled: new Set() }));
const timers = new Map<string, ReturnType<typeof setTimeout>>();

const setRemoved = (id: string, on: boolean) =>
  useRemovals.setState((s) => {
    const next = new Set(s.removed);
    if (on) next.add(id);
    else next.delete(id);
    return { removed: next };
  });

/** Delete: the document leaves at once; the source is told when the Undo window closes. */
export function removeDocument(id: string) {
  setRemoved(id, true);
  clearTimeout(timers.get(id));
  timers.set(
    id,
    setTimeout(() => {
      timers.delete(id);
      void artifactSource.remove(id).then((ok) => {
        if (!ok) setRemoved(id, false);
        else useRemovals.setState((s) => ({ settled: new Set(s.settled).add(id) }));
      });
    }, undoWindowMs()),
  );
}

export function undoRemoval(id: string) {
  clearTimeout(timers.get(id));
  timers.delete(id);
  setRemoved(id, false);
}

export const useRemoved = (id: string) => useRemovals((s) => s.removed.has(id));
/** Deleted here and not yet final: the person may still take it back. */
export const useUndoable = (id: string) => useRemovals((s) => s.removed.has(id) && !s.settled.has(id));

export type BodyView = {
  phase: "loading" | "ready" | "failed" | "gone";
  /** The words so far: whole once `ready`, what arrived before when a later ask failed. */
  text: string;
  retry: () => void;
};

/** How soon a body being written is asked for again. */
const REFETCH_MS = 1000;

/** Asks for a document's body. Mount it per document (`key={doc.id}`): another document is a fresh ask, never the last one's words. */
export function useDocumentBody(doc: DocumentArtifact | undefined): BodyView {
  const id = doc?.id;
  const version = doc?.version;
  const inline = doc?.body;
  const [view, setView] = useState<{ phase: BodyView["phase"]; text: string }>(() => ({
    phase: inline !== undefined ? "ready" : "loading",
    text: inline ?? "",
  }));
  const [attempt, setAttempt] = useState(0);
  const have = useRef<number | undefined>(undefined);
  const last = useRef(0);

  useEffect(() => {
    if (!id || inline !== undefined) return;
    let live = true;
    const ask = async () => {
      last.current = Date.now();
      const a = await artifactSource.body(id, have.current);
      if (!live) return;
      if (a.kind === "text") {
        have.current = a.version;
        setView({ phase: "ready", text: a.text });
      } else if (a.kind === "unchanged") setView((v) => (v.phase === "ready" ? v : { phase: "ready", text: v.text }));
      else if (a.code === "not_found") setView({ phase: "gone", text: "" });
      else setView((v) => ({ phase: "failed", text: v.text }));
    };
    const wait = Math.max(0, last.current + REFETCH_MS - Date.now());
    if (attempt > 0) setView((v) => ({ phase: "loading", text: v.text }));
    const t = setTimeout(() => void ask(), attempt > 0 ? 0 : wait);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [id, version, inline, attempt]);

  // a body that couldn't be had for a passing reason is asked for again by the one rule every reader follows (rule 444, core/chat/ask-again.ts)
  const retry = () => setAttempt((n) => n + 1);
  useAskAgainWhenOpen(!id || inline !== undefined ? "idle" : view.phase, retry, artifactSource.onOpen);

  return { ...view, retry };
}

/** A document's whole words now: what its card holds, or what the source answers. Null when they cannot be had (an action on the card says so). */
export async function fetchBody(doc: DocumentArtifact): Promise<string | null> {
  if (doc.body !== undefined) return doc.body;
  const a = await artifactSource.body(doc.id);
  return a.kind === "text" ? a.text : null;
}
