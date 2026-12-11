/**
 * The person's details, read from and changed on their Sylo (client protocol, rules 827 to 835). One ask, one answer: a `details` (the list, or a
 * `code` and nothing else) or a `journal_result` that says why not. The list is also pushed with no ask whenever anything changes it (another device,
 * the person telling their Sylo in chat), so a list held is replaced by each push (`hear`).
 *
 *   useDetails.getState().load();                  // the list: when the screen opens, and on Try again
 *   useDetails.getState().change({ op: "put", … }) // keep or change one; the answer is the list after, or why not
 *   useDetails.getState().hear(list);              // the push: the held list is replaced
 *   useDetails.getState().reset();                 // the chat is gone: nothing of one person's details is kept for the next
 *
 * The details are the person's own content and are held only in this store, in memory: they go with `reset()`. A change shows nothing until its
 * answer comes; one that cannot be answered leaves what was held and asks the Sylo again, since it may have gone through. Changes go one at a time,
 * in the order they were asked. The sample-data build asks nobody: it applies each change to a fixed sample with the protocol's own rules.
 */
import { applyDetailChange, applyPersonChange, type BookFor, type Detail, type DetailChange, personRemoval } from "@sylo/protocol/client/details";
import { create } from "zustand";

import { MOCK } from "@/api";
import type { ChatStore, JournalEvent } from "@/core/chat/store";
import { newId } from "@/core/platform/random";
import { liveChat } from "../../chat/live-chat";
import { clockNow } from "../../things/time";

import { type Failure, ownDetails, type Problem, problemOf } from "./model";
import { nextSampleId, nextSamplePersonId, sampleDetails, samplePeople } from "./sample";

/** How long to wait for one answer, and how soon to look again while the connection is still opening. */
export const ANSWER_WAIT_MS = 8_000;
const CONNECTING_RETRY_MS = 2_000;
const MAX_TRIES = 6;

type Answer = Extract<JournalEvent, { kind: "details" | "journal_result" }>;
type Chat = NonNullable<ReturnType<typeof liveChat>>["chat"];

/** What became of a change: the detail it was about and the list after, or why it did not go through. */
export type ChangeResult = { readonly ok: true; readonly id: string } | { readonly ok: false; readonly failure: Failure };

/** One ask, one answer: undefined when it cannot be sent (no chat yet) or is not answered in time. */
function ask(send: (chat: Chat, opId: string) => boolean): Promise<Answer | undefined> {
  const live = liveChat();
  if (live === null) return Promise.resolve(undefined);
  const opId = newId();
  return new Promise((resolve) => {
    let stop = () => {};
    const hear = live.chat.onJournal((event) => {
      if ((event.kind !== "details" && event.kind !== "journal_result") || event.opId !== opId) return;
      stop();
      resolve(event);
    });
    const timer = setTimeout(() => {
      stop();
      resolve(undefined);
    }, ANSWER_WAIT_MS);
    stop = () => {
      hear();
      clearTimeout(timer);
    };
    if (!send(live.chat, opId)) {
      stop();
      resolve(undefined);
    }
  });
}

/** Why a change got no list: the code the Sylo answered, or that no answer came, or that its Sylo is older. */
function failureOf(answer: Answer | undefined): Failure {
  if (answer === undefined) return "offline";
  if (answer.kind === "details") return answer.code ?? "refused";
  return answer.outcome === "offline" ? "offline" : answer.outcome === "unsupported" ? "unsupported" : "refused";
}

/**
 * Hears the list pushed with no ask (rule 830) for as long as `chat` is the app's, and hands it to the store. Returns the unlink.
 * A push that arrives before the screen was ever opened is kept too, so Settings can say how many details there are.
 */
export function linkDetails(chat: ChatStore): () => void {
  return chat.onJournal((event) => {
    if (event.kind === "details" && event.opId === undefined) useDetails.getState().hear(event.details, event.people);
  });
}

/** The sample build's states for a headless look (`?state=`), each held until another is asked for. */
export type DevState = "list" | "empty" | "loading" | "sealed" | "busy" | "unavailable" | "offline" | "unsupported";
export const DEV_STATES: readonly DevState[] = ["list", "empty", "loading", "sealed", "busy", "unavailable", "offline", "unsupported"];

type DetailsState = {
  /**
   * The person's own details, and only theirs: every view of the owner's details (the Vault form, the counts, the birthday) reads this, so a detail kept for
   * someone they book for can never be shown, counted, filled or removed as the owner's. It is always `ownDetails(kept)`, set in one place (`hold`).
   */
  details: readonly Detail[];
  /** Every detail the Sylo keeps: the person's own and those kept for the people they book for (rule 1017), told apart by `for`. Only Personal Info's own screens read it. */
  kept: readonly Detail[];
  /** The people they book for (rule 1017), whose details are among `kept` by their `for`; none from a Sylo older than that. */
  people: readonly BookFor[];
  /** `idle` before the first ask, `loading` while the first is out, `ready` once a list is held, `problem` when none could be read. */
  status: "idle" | "loading" | "ready" | "problem";
  /** Why the last read found no list (with `status: "problem"`), or why the last refresh failed (with `status: "ready"`). */
  problem: Problem | undefined;
  /** A change is out. */
  busy: boolean;
  dev: DevState;
  load: () => Promise<void>;
  change: (change: DetailChange) => Promise<ChangeResult>;
  /** Takes someone they book for away, with every detail kept for them. */
  removePerson: (id: string) => Promise<ChangeResult>;
  hear: (details: readonly Detail[], people?: readonly BookFor[]) => void;
  setDev: (state: string | undefined) => void;
  reset: () => void;
};

let inflight: Promise<void> | undefined;
/** The changes asked in order, one at a time. */
let queue: Promise<unknown> = Promise.resolve();
/** Which person's chat the store is for: `reset()` moves it on, so an answer to an earlier chat's ask is never kept for the next. */
let epoch = 0;
// How many pushes were heard: an answer sent before a later push holds an older list, so it never replaces that push's.
let heard = 0;

/** What the store holds of a list: every detail, the person's own among them told apart, and the people. The one place the two lists are made, so they cannot disagree. */
function hold(kept: readonly Detail[], people: readonly BookFor[] | undefined): Pick<DetailsState, "details" | "kept" | "people"> {
  return { details: ownDetails(kept), kept, people: people ?? [] };
}

const BLANK = { details: [], kept: [], people: [], status: "idle", problem: undefined, busy: false } as const;

export const useDetails = create<DetailsState>((set, get) => {
  /** The list, or the reason there is none. Retried while the connection is still opening. */
  async function read(mine: number): Promise<void> {
    let problem: Problem = "offline";
    for (let tries = 0; tries < MAX_TRIES; tries += 1) {
      const answer = await ask((chat, opId) => chat.readDetails(opId));
      if (mine !== epoch) return;
      if (answer?.kind === "details" && answer.code === undefined) {
        set({ ...hold(answer.details, answer.people), status: "ready", problem: undefined });
        return;
      }
      problem = answer === undefined ? "offline" : problemOf(answer);
      // only a connection still opening may pass on another try now
      if (problem !== "offline") break;
      await new Promise((resolve) => setTimeout(resolve, CONNECTING_RETRY_MS));
      if (mine !== epoch) return;
    }
    // a list already held stays; a refresh that fails says so without taking it away
    set({ status: get().status === "ready" ? "ready" : "problem", problem });
  }

  /** One change, now: the answer is the list after it. */
  async function changeNow(change: DetailChange, mine: number): Promise<ChangeResult> {
    if (MOCK) {
      return sampleChange(() => {
        const outcome = applyDetailChange(get().kept, change, clockNow(), nextSampleId, get().people);
        return outcome.ok ? { ok: true, id: outcome.id, details: outcome.list, people: get().people } : outcome;
      }, mine);
    }
    return askChange((chat, opId) => chat.changeDetail(opId, change), mine);
  }

  /** Taking a person away, now. */
  async function removeNow(id: string, mine: number): Promise<ChangeResult> {
    if (MOCK) {
      return sampleChange(() => {
        const outcome = applyPersonChange(get().people, get().kept, personRemoval(id), clockNow(), nextSamplePersonId);
        return outcome.ok ? { ok: true, id: outcome.id, details: outcome.details, people: outcome.people } : outcome;
      }, mine);
    }
    return askChange((chat, opId) => chat.changePerson(opId, personRemoval(id)), mine);
  }

  /** A change in the sample build: the protocol's own rules applied to what is held, nobody asked. */
  function sampleChange(
    apply: () =>
      | { readonly ok: true; readonly id: string; readonly details: readonly Detail[]; readonly people: readonly BookFor[] }
      | { readonly ok: false; readonly code: Failure },
    mine: number,
  ): ChangeResult {
    if (mine !== epoch) return { ok: false, failure: "offline" };
    const outcome = apply();
    if (!outcome.ok) return { ok: false, failure: outcome.code };
    set(hold(outcome.details, outcome.people));
    return { ok: true, id: outcome.id };
  }

  /** A change asked of the Sylo: nothing shows until its answer comes, and one that goes unanswered asks for the list again. */
  async function askChange(send: (chat: Chat, opId: string) => boolean, mine: number): Promise<ChangeResult> {
    if (mine !== epoch) return { ok: false, failure: "offline" };
    set({ busy: true });
    const before = heard;
    const answer = await ask(send);
    if (mine !== epoch) return { ok: false, failure: "offline" };
    set({ busy: false });
    if (answer?.kind === "details" && answer.code === undefined) {
      if (heard === before) set({ ...hold(answer.details, answer.people), status: "ready", problem: undefined });
      return { ok: true, id: answer.id ?? "" };
    }
    const failure = failureOf(answer);
    // a change that got no answer may have gone through, and a detail gone already means the list held is stale: read it again
    if (failure === "offline" || failure === "unknown") void get().load();
    return { ok: false, failure };
  }

  /** The sample build, in its dev state. */
  function sampleRead(): void {
    const { dev } = get();
    if (dev === "loading") set({ ...BLANK, status: "loading" });
    else if (dev === "empty") set({ ...hold([], []), status: "ready", problem: undefined });
    else if (dev === "list") {
      const held = get();
      // what was changed stays changed, as the sample is walked through
      const now = clockNow();
      set({
        ...hold(held.status === "ready" ? held.kept : sampleDetails(now), held.status === "ready" ? held.people : samplePeople(now)),
        status: "ready",
        problem: undefined,
      });
    } else set({ ...BLANK, status: "problem", problem: dev });
  }

  return {
    ...BLANK,
    dev: "list",
    load: () => {
      if (inflight !== undefined) return inflight;
      const mine = epoch;
      if (MOCK) {
        sampleRead();
        return Promise.resolve();
      }
      set({ status: get().status === "ready" ? "ready" : "loading", problem: undefined });
      const run = read(mine).finally(() => {
        if (inflight === run) inflight = undefined;
      });
      inflight = run;
      return run;
    },
    change: (change) => {
      const mine = epoch;
      const run = queue.then(() => changeNow(change, mine));
      queue = run;
      return run;
    },
    removePerson: (id) => {
      const mine = epoch;
      const run = queue.then(() => removeNow(id, mine));
      queue = run;
      return run;
    },
    hear: (details, people) => {
      heard += 1;
      set({ ...hold(details, people), status: "ready", problem: undefined });
    },
    setDev: (state) => {
      const dev = DEV_STATES.find((each) => each === state);
      if (!MOCK || dev === undefined || dev === get().dev) return;
      inflight = undefined;
      set({ ...BLANK, dev });
    },
    reset: () => {
      epoch += 1;
      inflight = undefined;
      queue = Promise.resolve();
      set({ ...BLANK });
    },
  };
});
