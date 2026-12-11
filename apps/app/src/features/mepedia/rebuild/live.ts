/**
 * A signed-in build's "Rebuild Mepedia": one ask to the person's Sylo over the chat's own connection (client protocol, rules 969 to
 * 971). It writes the pages again from the notes it keeps, which takes a while; this file sends the ask and turns the answer into what
 * the row says. The answer is content-free: whether it started, why not, and how many pages.
 *
 *   const rebuild = new LiveRebuild({ newId });   // ./live-link.ts makes the app's one, and links it to the session's chat
 *   rebuild.link(chat);
 *
 * WHAT IT WILL NOT DO
 * - Send while not connected, or to a Sylo that doesn't take it: it says so and sends nothing.
 * - Send twice at once: a press while an ask is on its way does nothing. Your Sylo answers `running` to a second ask anyway.
 * - Leave a spinner for good: an ask unanswered for SLOW_MS reads `silent`; an answer that comes later still lands.
 * - Stay "rebuilding" for good: nothing tells the app a rebuild ended, so after REBUILD_MAY_TAKE_MS it reads idle and a press asks again. If pages
 *   are still being written, your Sylo answers `running` and the row says so for another stretch.
 * - Keep anything: the state is in memory, one session's, and linking or unlinking lets go of it.
 */
import type { ChatSnapshot, ChatStore, RebuildEvent } from "@/core/chat/store";

import type { RebuildSource, RebuildState } from "./source";
import { rebuilding } from "./view";

/** What this file needs of the chat: src/core's chat store has it. */
export type RebuildLink = Pick<ChatStore, "takesRebuild" | "takesRebuildProgress" | "checkRebuild" | "rebuildPages" | "onRebuild" | "subscribe"> & {
  getSnapshot(): Pick<ChatSnapshot, "isOpen">;
};

/** How long an ask may go unanswered on an open connection before the row says so. */
export const SLOW_MS = 20_000;

/** How long a rebuild is taken to run after it started (the sheet says 10 to 20 minutes), the longest the row says "Rebuilding" without being told again. */
export const REBUILD_MAY_TAKE_MS = 20 * 60_000;

const IDLE: RebuildState = { status: "idle" };

function countsOf(event: RebuildEvent): { done?: number; total?: number } {
  return event.done === undefined || event.total === undefined ? {} : { done: event.done, total: event.total };
}

export class LiveRebuild implements RebuildSource {
  readonly #newId: () => string;
  readonly #listeners = new Set<() => void>();
  #chat: RebuildLink | undefined;
  #unhear: (() => void) | undefined;
  #unwatch: (() => void) | undefined;
  #was = true;
  #opId: string | undefined;
  #checkId: string | undefined;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #ending: ReturnType<typeof setTimeout> | undefined;
  #state: RebuildState = IDLE;

  constructor(options: { newId: () => string }) {
    this.#newId = options.newId;
  }

  /** Hears `chat`'s answers from now on, in place of any linked before. */
  link(chat: RebuildLink): void {
    if (this.#chat === chat) return;
    this.#let();
    this.#chat = chat;
    this.#unhear = chat.onRebuild((event) => this.#heard(event));
    // the row appears and goes as the connection opens and the Sylo on it is known to take the ask or not
    this.#unwatch = chat.subscribe(() => this.#availability());
    this.#availability();
  }

  unlink(chat: RebuildLink): void {
    if (this.#chat !== chat) return;
    this.#let();
    this.#chat = undefined;
    this.#was = true;
    this.#publish(IDLE);
  }

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  getState = (): RebuildState => this.#state;

  available = (): boolean => {
    const chat = this.#chat;
    return chat === undefined || !chat.getSnapshot().isOpen || chat.takesRebuild;
  };

  #availability(): void {
    const now = this.available();
    if (now === this.#was) return;
    this.#was = now;
    for (const listener of [...this.#listeners]) listener();
  }

  start = (): void => {
    if (this.#state.status === "asking") return;
    const chat = this.#chat;
    if (chat === undefined || !chat.getSnapshot().isOpen) {
      this.#publish({ status: "offline" });
      return;
    }
    if (!chat.takesRebuild) {
      this.#publish({ status: "older" });
      return;
    }
    const opId = this.#newId();
    this.#opId = opId;
    this.#publish({ status: "asking" });
    this.#timer = setTimeout(() => {
      this.#timer = undefined;
      if (this.#state.status === "asking") this.#publish({ status: "silent" });
    }, SLOW_MS);
    chat.rebuildPages(opId);
  };

  refresh = (): void => {
    const chat = this.#chat;
    if (chat === undefined || !chat.getSnapshot().isOpen || !chat.takesRebuildProgress || this.#state.status === "asking") return;
    this.#checkId = this.#newId();
    chat.checkRebuild(this.#checkId);
  };

  settle = (): void => {
    if (this.#state.status === "asking") return;
    this.#opId = undefined;
    this.#publish(IDLE);
  };

  #heard(event: RebuildEvent): void {
    if (event.opId === this.#checkId) {
      this.#checkId = undefined;
      this.#counted(event);
      return;
    }
    if (event.opId !== this.#opId) return;
    this.#clock();
    if (event.outcome === "started") this.#publish({ status: "started", ...(event.pages === undefined ? {} : { pages: event.pages }) });
    else if (event.outcome === "offline") this.#publish({ status: "offline" });
    else this.#publish({ status: event.why === "idle" ? "unavailable" : (event.why ?? "unavailable"), ...countsOf(event) });
  }

  /** The answer to a check: where the rebuild stands, shown in place of the last ask's, and never over an ask on its way. */
  #counted(event: RebuildEvent): void {
    if (event.outcome === "started" || event.outcome === "offline" || this.#state.status === "asking") return;
    const counts = countsOf(event);
    if (event.why === "running") this.#publish({ status: "running", ...counts });
    else if (event.why === "idle" && counts.done !== undefined && counts.done >= (counts.total ?? 1)) this.#publish({ status: "done", ...counts });
    else if (event.why === "idle" && rebuilding(this.#state)) this.#publish(IDLE);
  }

  #clock(): void {
    if (this.#timer !== undefined) clearTimeout(this.#timer);
    this.#timer = undefined;
  }

  #endClock(): void {
    if (this.#ending !== undefined) clearTimeout(this.#ending);
    this.#ending = undefined;
  }

  #let(): void {
    this.#clock();
    this.#endClock();
    this.#unhear?.();
    this.#unhear = undefined;
    this.#unwatch?.();
    this.#unwatch = undefined;
    this.#opId = undefined;
  }

  #publish(next: RebuildState): void {
    this.#state = next;
    this.#endClock();
    // pages waiting for the nights are told by the Sylo, not timed out
    if (rebuilding(next) && next.done === undefined) {
      this.#ending = setTimeout(() => {
        this.#ending = undefined;
        if (rebuilding(this.#state)) this.#publish(IDLE);
      }, REBUILD_MAY_TAKE_MS);
    }
    for (const listener of [...this.#listeners]) listener();
  }
}
