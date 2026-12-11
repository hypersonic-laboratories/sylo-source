/**
 * The live source of the Journal's items: a day's items and a week, month or year, read over the chat's own connection (client protocol, rules 1046 to
 * 1050) and told when they change. It is an `ItemsSource`, so the store reads it as it reads the sample.
 *
 *   const live = new LiveItems({ newId });
 *   live.link(chat);                          // for as long as that chat is the session's
 *   await live.day("2026-11-04");             // the day's first 40 items, its summary, and Today's live lines
 *   await live.period("week", "2026-11-02");  // the week's summary, its days' counts and its parts
 *
 * A read waits for the connection a few seconds before it says `offline`; a refusal is a `JournalRefusal` with the reason; a read is never sent again by
 * this file. Nothing here logs a word of what it reads.
 */
import type { ChatSnapshot, ChatStore, JournalEvent } from "@/core/chat/store";

import { whyCode } from "../live";
import { JournalRefusal } from "../types";
import type { Changed, DayPage, ItemsSource, PeriodKind, PeriodPage } from "./types";

export type ItemsLink = Pick<ChatStore, "takesJournal" | "journal" | "readJournalItems" | "readJournalPeriod" | "onJournal" | "subscribe"> & {
  getSnapshot(): Pick<ChatSnapshot, "isOpen">;
};

export type LiveItemsOptions = {
  newId: () => string;
  waitMs?: number;
  answerMs?: number;
  setTimer?: (run: () => void, ms: number) => unknown;
  clearTimer?: (timer: unknown) => void;
};

export const WAIT_MS = 8_000;
export const ANSWER_MS = 30_000;

type Answer = Extract<JournalEvent, { kind: "journal_items" | "journal_period" }>;
type Waiting = { settle: (answer: Answer | JournalRefusal) => void };

export class LiveItems implements ItemsSource {
  readonly #o: LiveItemsOptions;
  #chat: ItemsLink | undefined;
  #stops: (() => void)[] = [];
  readonly #waiting = new Map<string, Waiting>();
  readonly #listeners = new Set<(change: Changed | "open") => void>();
  readonly #openers = new Set<() => void>();
  #wasOpen = false;

  constructor(options: LiveItemsOptions) {
    this.#o = options;
  }

  link(chat: ItemsLink): void {
    this.#letGo();
    this.#chat = chat;
    this.#stops = [chat.subscribe(() => this.#opened()), chat.onJournal((event) => this.#heard(event))];
    this.#wasOpen = false;
    this.#opened();
  }

  unlink(chat: ItemsLink): void {
    if (this.#chat === chat) this.#letGo();
  }

  /** The person's own day as the connection's last sync said it (the old journal's `journal` frame), where there is one. */
  today = (): string | undefined => this.#chat?.journal?.today;

  day = async (day: string, after?: number): Promise<DayPage> => {
    const answer = await this.#read((chat, opId) => chat.readJournalItems(opId, day, after));
    if (answer.kind !== "journal_items") throw new JournalRefusal("unavailable");
    const { frame } = answer;
    return { items: frame.items, more: frame.more, live: frame.live ?? [], ...(frame.summary === undefined ? {} : { summary: frame.summary }) };
  };

  period = async (kind: Exclude<PeriodKind, "day">, key: string): Promise<PeriodPage> => {
    const answer = await this.#read((chat, opId) => chat.readJournalPeriod(opId, kind, key));
    if (answer.kind !== "journal_period") throw new JournalRefusal("unavailable");
    const { frame } = answer;
    return { kind, key, state: frame.state, days: frame.days, parts: frame.parts, ...(frame.summary === undefined ? {} : { summary: frame.summary }) };
  };

  changed = (on: (change: Changed | "open") => void): (() => void) => {
    this.#listeners.add(on);
    return () => {
      this.#listeners.delete(on);
    };
  };

  #letGo(): void {
    for (const stop of this.#stops) stop();
    this.#stops = [];
    this.#chat = undefined;
    this.#wasOpen = false;
    for (const waiting of [...this.#waiting.values()]) waiting.settle(new JournalRefusal("offline"));
    this.#waiting.clear();
    for (const opener of [...this.#openers]) opener();
  }

  /** The connection opened, closed or changed its minor: reads waiting for it look again, and a connection that opened again is told. */
  #opened(): void {
    for (const opener of [...this.#openers]) opener();
    const open = this.#chat?.getSnapshot().isOpen === true;
    if (open && !this.#wasOpen) for (const on of [...this.#listeners]) on("open");
    this.#wasOpen = open;
  }

  #heard(event: JournalEvent): void {
    switch (event.kind) {
      case "journal_items":
      case "journal_period":
        this.#waiting.get(event.opId)?.settle(event);
        return;
      case "journal_changed": {
        const change: Changed = { days: event.days, periods: event.periods };
        for (const on of [...this.#listeners]) on(change);
        return;
      }
      case "journal_result":
        this.#waiting
          .get(event.opId)
          ?.settle(new JournalRefusal(event.outcome === "refused" ? whyCode(event.code) : event.outcome === "offline" ? "offline" : "unsupported"));
    }
  }

  async #read(send: (chat: ItemsLink, opId: string) => boolean): Promise<Answer> {
    const chat = await this.#ready();
    const opId = this.#o.newId();
    return new Promise<Answer>((resolve, reject) => {
      const clear = this.#o.clearTimer ?? ((timer) => clearTimeout(timer as ReturnType<typeof setTimeout>));
      const set = this.#o.setTimer ?? ((run, ms) => setTimeout(run, ms));
      const timer = set(() => {
        this.#waiting.delete(opId);
        reject(new JournalRefusal("unavailable"));
      }, this.#o.answerMs ?? ANSWER_MS);
      this.#waiting.set(opId, {
        settle: (answer) => {
          clear(timer);
          this.#waiting.delete(opId);
          if (answer instanceof JournalRefusal) reject(answer);
          else resolve(answer);
        },
      });
      if (!send(chat, opId)) this.#waiting.get(opId)?.settle(new JournalRefusal("unavailable"));
    });
  }

  #ready(): Promise<ItemsLink> {
    return new Promise<ItemsLink>((resolve, reject) => {
      const clear = this.#o.clearTimer ?? ((timer) => clearTimeout(timer as ReturnType<typeof setTimeout>));
      const set = this.#o.setTimer ?? ((run, ms) => setTimeout(run, ms));
      let timer: unknown;
      const look = (): void => {
        const chat = this.#chat;
        if (!chat) end(new JournalRefusal("offline"));
        else if (chat.getSnapshot().isOpen) end(chat.takesJournal ? chat : new JournalRefusal("unsupported"));
      };
      const end = (result: ItemsLink | JournalRefusal): void => {
        this.#openers.delete(look);
        clear(timer);
        if (result instanceof JournalRefusal) reject(result);
        else resolve(result);
      };
      this.#openers.add(look);
      timer = set(() => end(new JournalRefusal("offline")), this.#o.waitMs ?? WAIT_MS);
      look();
    });
  }
}
