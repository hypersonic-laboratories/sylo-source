// Asking your Sylo for the documents it wrote (client protocol rules 434 to 440), from a chat store: the library a page at a time, a body, a delete or
// a keep. Each ask goes out with its own id and waits for the event that names it, on the store's `onDocuments`; one that finds no connection that takes
// documents, or gets no answer in time, is "unavailable", so a caller says it couldn't and offers to try again.
//
//   const refs = await documentLibrary(chat);                  // artifacts_list, following `next`
//   const answer = await documentBody(chat, id, have);         // artifact_get
//   const done = await documentOp(chat, "delete", id);         // artifact_delete; "keep" with `kept`
//
// A written, changed or gone document comes to the chat's snapshot by itself (core/chat/thread.ts), not through here.
import type { ArtifactRef } from "@sylo/protocol/client/artifacts";

import { newId } from "../platform/random.ts";
import type { ChatStore, DocumentsEvent } from "./store.ts";
import { untilOpen } from "./until-open.ts";

/** What asking for a body comes to: its words, that the version held is the latest, or why not. */
export type BodyAnswer =
  | { kind: "text"; version: number; text: string }
  | { kind: "unchanged"; version: number }
  | { kind: "refused"; code: "not_found" | "no_keys" | "busy" | "unavailable" };

/** How long an ask waits: a body can run to 2 MiB over a slow connection. */
const ASK_MS = 30_000;
/**
 * How many pages of the library one read follows at most. A Sylo whose documents are held in the Drive has no count of them as a limit (rule 430, change
 * `docs_in_drive`), so the read is not cut at the 600 a Library once held: it ends when the server says there is no more, or on a cursor it was already given (a
 * server that is not answering as the protocol says), and this is the ceiling for one that never repeats (123,000 items at the server's page size of 30).
 */
const MAX_PAGES = 4096;
/** A page refused `busy` (rule 438: an older server's 30 reads in any 60 seconds, shared with pictures and bodies) is asked for again after this, from the same cursor, with no total to give up at. */
const BUSY_WAIT_MS = 10_000;
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const REFUSALS = ["not_found", "no_keys", "busy", "unavailable"] as const;

type Refusal = Extract<BodyAnswer, { kind: "refused" }>["code"];
const refusalOf = (code: string | undefined): Refusal => REFUSALS.find((known) => known === code) ?? "unavailable";

/**
 * Sends one ask and waits for the event `pick` takes as its answer (by the ask's id), or undefined when none comes in time. The listener is in
 * place before the ask goes, so an answer that comes at once (a refusal when the connection is gone) is never missed.
 */
function ask<T>(chat: ChatStore, send: (id: string) => void, pick: (event: DocumentsEvent, id: string) => T | undefined): Promise<T | undefined> {
  const id = newId();
  return new Promise((resolve) => {
    let off = (): void => undefined;
    const timer = setTimeout(() => {
      off();
      resolve(undefined);
    }, ASK_MS);
    off = chat.onDocuments((event) => {
      const found = pick(event, id);
      if (found !== undefined) {
        clearTimeout(timer);
        off();
        resolve(found);
      }
    });
    send(id);
  });
}

/** What an `artifact_body` event comes to as an answer to the body asked for as `requestId`, or undefined when it is another's. */
function bodyOf(event: DocumentsEvent, requestId: string): BodyAnswer | undefined {
  if (event.kind !== "artifact_body" || event.requestId !== requestId) {
    return undefined;
  }
  if (event.outcome !== "answered") {
    return { kind: "refused", code: event.outcome === "refused" ? refusalOf(event.code) : "unavailable" };
  }
  const frame = event.body;
  if (frame.code !== undefined) {
    return { kind: "refused", code: refusalOf(frame.code) };
  }
  if (frame.version === undefined) {
    return { kind: "refused", code: "unavailable" };
  }
  if (frame.unchanged === true) {
    return { kind: "unchanged", version: frame.version };
  }
  return frame.text === undefined ? { kind: "refused", code: "unavailable" } : { kind: "text", version: frame.version, text: frame.text };
}

/** A document's body (rule 436), `have` being the version already held. */
export async function documentBody(chat: ChatStore, id: string, have?: number): Promise<BodyAnswer> {
  if (!(await untilOpen(chat, () => chat.takesDocuments))) {
    return { kind: "refused", code: "unavailable" };
  }
  const answer = await ask<BodyAnswer>(chat, (requestId) => chat.readDocument(requestId, id, have), bodyOf);
  return answer ?? { kind: "refused", code: "unavailable" };
}

/** A delete or a keep (rules 439 and 440): whether your Sylo did it. A refusal and a silence are both "no". */
export async function documentOp(chat: ChatStore, op: "delete" | "keep", id: string, kept = true): Promise<boolean> {
  if (!(await untilOpen(chat, () => chat.takesDocuments))) {
    return false;
  }
  const done = await ask<boolean>(
    chat,
    (opId) => (op === "delete" ? chat.deleteDocument(opId, id) : chat.keepDocument(opId, id, kept)),
    (event, opId) => (event.kind === "artifact_result" && event.opId === opId ? event.outcome === "done" : undefined),
  );
  return done === true;
}

/** What `documentLibraryPages` is given: where each page goes as it arrives, and whether to go on. */
export type LibraryPages = {
  /** Called with each page's references, in the order the server sends them (newest first), as that page arrives: a page may name a document an earlier one did. */
  onPage: (refs: readonly ArtifactRef[]) => void;
  /** Asked before each page and after each wait: true ends the pass (the screen went, or a newer read took over). */
  stop?: () => boolean;
  pause?: (ms: number) => Promise<void>;
};

/**
 * The library a page at a time (rule 434), following `next`, each page handed over as it arrives, so a screen can show what has come while the rest is read. A
 * page refused `busy` (rule 438, an older server's pace) is asked for again from the same cursor after a wait, and there is no total to give up at: the read goes
 * on for as long as the connection stays open and `stop` says no. True when the last page came (a page with no `next`). False when it ended before that, and
 * what was handed over is then a part of the library, not the library: no connection that takes documents, a page with no answer or refused for another reason,
 * a cursor it was given before (a server going in a circle), or the ceiling of pages.
 */
export async function documentLibraryPages(chat: ChatStore, pages: LibraryPages): Promise<boolean> {
  const { onPage, stop = () => false, pause = sleep } = pages;
  if (!(await untilOpen(chat, () => chat.takesDocuments))) {
    return false;
  }
  const given = new Set<string>();
  let cursor: string | undefined;
  while (given.size < MAX_PAGES) {
    const answer = await askPageUnlessBusy(chat, cursor, pause, stop);
    if (!answer) {
      return false;
    }
    onPage(answer.refs);
    if (answer.next === undefined) {
      return true;
    }
    if (given.has(answer.next)) {
      return false;
    }
    given.add(answer.next);
    cursor = answer.next;
  }
  // pages past the ceiling: the server is not answering as the protocol says
  return false;
}

/**
 * The whole library at once, for a caller that needs every item before it can start (the export, a chat card's source): the pages of `documentLibraryPages`,
 * kept until the last. Undefined when it could not be read whole, never a part of it. Not the same as a library that is empty.
 */
export async function documentLibraryRead(chat: ChatStore, pause: (ms: number) => Promise<void> = sleep): Promise<ArtifactRef[] | undefined> {
  const all = new Map<string, ArtifactRef>();
  const whole = await documentLibraryPages(chat, {
    onPage: (refs) => {
      for (const ref of refs) {
        all.set(ref.id, ref);
      }
    },
    pause,
  });
  return whole ? [...all.values()] : undefined;
}

/** One page after `cursor`, asked again from it after a wait while it is refused `busy`; null for any other refusal, no answer, the connection gone, or `stop`. */
async function askPageUnlessBusy(chat: ChatStore, cursor: string | undefined, pause: (ms: number) => Promise<void>, stop: () => boolean) {
  while (!stop()) {
    const answer = await askPage(chat, cursor);
    if (answer !== "busy") {
      return stop() ? null : answer;
    }
    await pause(BUSY_WAIT_MS);
    if (!(await untilOpen(chat, () => chat.takesDocuments))) {
      return null;
    }
  }
  return null;
}

/** One page of the library after `cursor`: its references and `next`, `busy` (rule 438), or null for no answer or any other refusal. */
function askPage(chat: ChatStore, cursor: string | undefined): Promise<{ refs: readonly ArtifactRef[]; next?: string } | "busy" | null | undefined> {
  return ask(
    chat,
    (requestId) => chat.listDocuments(requestId, cursor),
    (event, requestId) => {
      if (event.kind !== "artifacts_page" || event.requestId !== requestId) {
        return undefined;
      }
      if (event.outcome === "answered") {
        return { refs: event.artifacts, ...(event.next === undefined ? {} : { next: event.next }) };
      }
      return event.outcome === "refused" && event.code === "busy" ? "busy" : null;
    },
  );
}

/** The whole library, empty when it can't be read (`documentLibraryRead` tells the two apart). */
export async function documentLibrary(chat: ChatStore): Promise<ArtifactRef[]> {
  return (await documentLibraryRead(chat)) ?? [];
}
