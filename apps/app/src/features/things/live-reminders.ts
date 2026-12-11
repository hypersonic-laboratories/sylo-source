/**
 * A signed-in build's reminders: the person's list as their Sylo keeps it, read over the chat's own connection (client protocol, rules 877 to
 * 881), and the cancels this device makes. Only their Sylo sets a reminder; this file shows what it said and carries a cancel back.
 *
 *   const live = new LiveReminders({ now });
 *   live.link(chat);              // for as long as that chat is the session's
 *   live.cancel("m-abcdefghij");  // gone from the list at once, and from the next `reminders` for good
 *
 * WHAT IT SHOWS
 * - Nothing (`null`) until the first `reminders` frame lands; a Sylo older than reminders never sends one. A closed connection keeps the list it
 *   last read (the Tasks screen says the list is how it last stood), but a connection that is open and does not take reminders has none.
 * - A cancel made here hides its reminder at once. The next `reminders` is the truth: it stops hiding the ids it no longer lists, and one it
 *   still lists (a frame already on its way when the cancel was sent) stays hidden for a few seconds more, until the answer to the cancel comes.
 *   A cancel is a set, so it is sent once and never again; if it did not take, the reminder is back after that wait.
 *
 * Reminders are the person's words: nothing here logs them, and the list is not kept on the device between launches.
 */

import type { ListedReminder } from "@sylo/protocol/client/reminders";
import type { ChatSnapshot, ChatStore } from "@/core/chat/store";

/** What this file needs of the chat: src/core's chat store has it. */
export type RemindersLink = Pick<ChatStore, "takesReminders" | "reminders" | "cancelReminder" | "onReminders" | "subscribe"> & {
  getSnapshot(): Pick<ChatSnapshot, "isOpen">;
};

export type LiveRemindersOptions = {
  /** Timers, for the tests. */
  setTimer?: (run: () => void, ms: number) => unknown;
  clearTimer?: (timer: unknown) => void;
};

/** How long a reminder cancelled here stays hidden while the list still names it: a `reminders` frame that was on its way when the cancel went. */
export const CANCEL_GRACE_MS = 6_000;

export class LiveReminders {
  readonly #o: LiveRemindersOptions;
  readonly #listeners = new Set<() => void>();
  #chat: RemindersLink | undefined;
  #stops: (() => void)[] = [];
  /** The latest `reminders` read under this link, kept while the connection comes back. */
  #frame: readonly ListedReminder[] | undefined;
  /** The ids cancelled here that the list may still name. */
  #cancelled = new Set<string>();
  #timer: unknown;
  #could = false;
  #list: readonly ListedReminder[] | null = null;

  constructor(options: LiveRemindersOptions = {}) {
    this.#o = options;
  }

  /** The reminders as they show now, soonest first, or null where there is no list to show. */
  read = (): readonly ListedReminder[] | null => this.#list;

  /** The ids cancelled here that still count as gone. */
  gone = (): ReadonlySet<string> => this.#cancelled;

  /** Whether a cancel sent now would reach your Sylo: the connection is open and takes reminders. */
  canCancel = (): boolean => this.#chat?.takesReminders === true;

  subscribe = (onChange: () => void): (() => void) => {
    this.#listeners.add(onChange);
    return () => {
      this.#listeners.delete(onChange);
    };
  };

  /** Reads `chat`'s reminders, and sends this device's cancels over it, until `unlink`. Lets go of everything held before. */
  link(chat: RemindersLink): void {
    this.#letGo();
    this.#chat = chat;
    this.#stops = [chat.subscribe(() => this.#check()), chat.onReminders(() => this.#read())];
    this.#could = this.canCancel();
    this.#read();
    this.#check();
  }

  unlink(chat: RemindersLink): void {
    if (this.#chat !== chat) return;
    this.#letGo();
    this.#could = false;
    this.#changed();
  }

  /** Cancels the reminder `id`. Shown at once; false where it could not be sent (no connection that takes reminders, or the id is not listed). */
  cancel = (id: string): boolean => {
    const chat = this.#chat;
    if (!chat?.takesReminders || !this.#frame?.some((each) => each.id === id)) return false;
    if (!chat.cancelReminder(id)) return false;
    this.#cancelled.add(id);
    this.#arm();
    this.#changed();
    return true;
  };

  #letGo(): void {
    for (const stop of this.#stops) stop();
    this.#stops = [];
    this.#chat = undefined;
    this.#frame = undefined;
    this.#cancelled = new Set();
    this.#stopTimer();
  }

  /** What the connection says now: an open connection of a Sylo older than reminders keeps none; whether a cancel can go may have changed. */
  #check(): void {
    const chat = this.#chat;
    if (!chat) return;
    if (chat.getSnapshot().isOpen && !chat.takesReminders && this.#frame !== undefined) {
      this.#frame = undefined;
      this.#cancelled = new Set();
      this.#stopTimer();
      this.#changed();
      return;
    }
    const could = this.canCancel();
    if (could !== this.#could) {
      this.#could = could;
      this.#changed();
    }
  }

  /** The chat's latest `reminders`: kept in place of the last. A closed connection keeps the last. */
  #read(): void {
    const frame = this.#chat?.reminders;
    if (frame === undefined) return;
    this.#frame = frame.reminders;
    const named = new Set(frame.reminders.map((each) => each.id));
    // an id the list no longer names is cancelled for good; one it still names waits out the grace for the answer to the cancel
    this.#cancelled = new Set([...this.#cancelled].filter((id) => named.has(id)));
    if (this.#cancelled.size === 0) this.#stopTimer();
    this.#changed();
  }

  #arm(): void {
    if (this.#timer !== undefined) return;
    const set = this.#o.setTimer ?? ((run, ms) => setTimeout(run, ms));
    this.#timer = set(() => {
      this.#timer = undefined;
      this.#cancelled = new Set();
      this.#changed();
    }, CANCEL_GRACE_MS);
  }

  #stopTimer(): void {
    if (this.#timer === undefined) return;
    (this.#o.clearTimer ?? ((timer) => clearTimeout(timer as ReturnType<typeof setTimeout>)))(this.#timer);
    this.#timer = undefined;
  }

  #changed(): void {
    this.#list = this.#frame ?? null;
    for (const listener of this.#listeners) listener();
  }
}
