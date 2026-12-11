/**
 * A signed-in build's journal: what your Sylo did, read over the chat's own connection (client protocol, rules 312 to 325) and kept current
 * by the entries and summaries it writes as they happen. It is a `JournalSource` (./types.ts), so the Journal store reads it as it reads the sample.
 *
 *   const live = new LiveJournal({ newId });
 *   live.link(chat);                          // for as long as that chat is the session's
 *   const page = await live.list();           // the newest seven days; Today comes with its entries
 *   const day = await live.day("2026-10-14"); // a day's entries, 100 at a time
 *   const run = await live.run("r1");         // what a run did
 *
 * A read waits for the connection a few seconds before it says `offline`, so the first read of an app that has only just started is not a
 * failure. A refusal is a `JournalRefusal` with the reason in the words the screen needs; a read is never sent again by this file: the
 * store asks again when the screen does or the connection comes back.
 *
 * Entries, summaries and run details are the person's content: nothing here logs them, and they are held only for as long as the link.
 */
import type { ChatSnapshot, ChatStore, JournalEvent } from "@/core/chat/store";
import { plainLine } from "../../../fx/markdown";

import type { DayEntries, JournalEntry, JournalPage, JournalSource, JournalWhy, LiveHandlers, RunDetail } from "./types";
import { JournalRefusal } from "./types";

/** What this file needs of the chat: src/core's chat store has it. */
export type JournalLink = Pick<ChatStore, "takesJournal" | "journal" | "listJournal" | "readJournalDay" | "readRunDetail" | "onJournal" | "subscribe"> & {
  getSnapshot(): Pick<ChatSnapshot, "isOpen">;
};

export type LiveJournalOptions = {
  /** A fresh random id for each read. */
  newId: () => string;
  /** How long a read waits for a connection, and for its answer once sent (ms). */
  waitMs?: number;
  answerMs?: number;
  /** Timers, for the tests. */
  setTimer?: (run: () => void, ms: number) => unknown;
  clearTimer?: (timer: unknown) => void;
};

export const WAIT_MS = 8_000;
export const ANSWER_MS = 30_000;

type Answer = Extract<JournalEvent, { kind: "journal_page" | "run_detail" }>;
type Waiting = { settle: (answer: Answer | JournalRefusal) => void };

/** Why your Sylo said no, in the screen's words: a code a later minor adds reads as the journal being unavailable. */
export function whyCode(code: string | undefined): JournalWhy {
  switch (code) {
    case "no_keys":
      return "locked";
    case "busy":
    case "unknown":
    case "unavailable":
      return code;
    default:
      return "unavailable";
  }
}

export class LiveJournal implements JournalSource {
  readonly #o: LiveJournalOptions;
  #chat: JournalLink | undefined;
  #stops: (() => void)[] = [];
  readonly #waiting = new Map<string, Waiting>();
  readonly #handlers = new Set<LiveHandlers>();
  /** The reads that wait for the connection to open, each told when it did or when it will not. */
  readonly #openers = new Set<() => void>();
  /** The day the connection's last sync said, kept while the connection stands: a `journal` that follows another of the same day is only counts. */
  #syncedDay: string | undefined;

  constructor(options: LiveJournalOptions) {
    this.#o = options;
  }

  /** Reads over `chat` until `unlink`. Lets go of everything held before. */
  link(chat: JournalLink): void {
    this.#letGo();
    this.#chat = chat;
    this.#stops = [chat.subscribe(() => this.#changed()), chat.onJournal((event) => this.#heard(event))];
    this.#changed();
    this.#syncedDay = chat.journal?.today;
  }

  unlink(chat: JournalLink): void {
    if (this.#chat !== chat) return;
    this.#letGo();
  }

  /** Where the person's own day stands, as the latest sync said: undefined before one came. */
  today = (): string | undefined => this.#chat?.journal?.today;

  list = async (before?: string): Promise<JournalPage> => {
    const answer = await this.#read((chat, opId) => chat.listJournal(opId, before));
    if (answer.kind !== "journal_page") throw new JournalRefusal("unavailable");
    return { days: answer.days, more: answer.more };
  };

  day = async (day: string, before?: string): Promise<DayEntries> => {
    const seq = before === undefined ? undefined : Number(before.slice(1));
    const answer = await this.#read((chat, opId) => chat.readJournalDay(opId, day, seq));
    if (answer.kind !== "journal_page") throw new JournalRefusal("unavailable");
    const found = answer.days.find((each) => each.day === day);
    return { entries: found?.entries ?? [], more: answer.more };
  };

  run = async (runId: string, before?: string): Promise<RunDetail> => {
    const answer = await this.#read((chat, opId) => chat.readRunDetail(opId, runId, before));
    if (answer.kind !== "run_detail") throw new JournalRefusal("unavailable");
    const { detail } = answer;
    return {
      runId: detail.runId,
      title: detail.title,
      ...(detail.kind === undefined ? {} : { kind: detail.kind }),
      ...(detail.emoji === undefined ? {} : { emoji: detail.emoji }),
      ...(detail.source === undefined ? {} : { source: detail.source }),
      ...(detail.brief === undefined ? {} : { brief: detail.brief }),
      steps: detail.steps.map((step) => ({
        id: step.stepId,
        state: step.state,
        label: plainLine(step.label),
        at: step.at,
        ...(step.kind === undefined ? {} : { kind: step.kind }),
        ...(step.site === undefined ? {} : { site: step.site }),
        ...(step.detail === undefined ? {} : { detail: step.detail }),
        ...(step.words === undefined ? {} : { words: step.words }),
        ...(step.call === undefined ? {} : { call: step.call }),
        ...(step.result === undefined ? {} : { result: step.result }),
      })),
      ...(detail.earlier === true ? { earlier: true as const } : {}),
      ...(detail.outcome === undefined ? {} : { outcome: detail.outcome }),
      startedAt: detail.startedAt,
      ...(detail.endedAt === undefined ? {} : { endedAt: detail.endedAt }),
      ...(detail.thread === undefined ? {} : { thread: detail.thread }),
      ...(detail.parent === undefined ? {} : { parent: detail.parent }),
      ...(detail.turn === undefined ? {} : { turn: detail.turn }),
      ...(detail.helpers === undefined ? {} : { helpers: detail.helpers }),
      ...(detail.summary === undefined ? {} : { summary: plainLine(detail.summary) }),
      ...(detail.debrief === undefined ? {} : { debrief: plainLine(detail.debrief) }),
      ...(detail.sparks === undefined ? {} : { sparks: detail.sparks }),
      ...(detail.record === undefined ? {} : { record: detail.record }),
      ...(detail.kept === undefined ? {} : { kept: detail.kept }),
    };
  };

  live = (on: LiveHandlers): (() => void) => {
    this.#handlers.add(on);
    const today = this.#chat?.journal?.today;
    if (today !== undefined) on.synced(today);
    return () => {
      this.#handlers.delete(on);
    };
  };

  #letGo(): void {
    for (const stop of this.#stops) stop();
    this.#stops = [];
    this.#chat = undefined;
    this.#syncedDay = undefined;
    for (const waiting of [...this.#waiting.values()]) waiting.settle(new JournalRefusal("offline"));
    this.#waiting.clear();
    this.#wake();
  }

  #wake(): void {
    for (const opener of [...this.#openers]) opener();
  }

  /** The connection opened, closed or changed its minor: reads waiting for it look again. */
  #changed(): void {
    this.#wake();
  }

  #heard(event: JournalEvent): void {
    switch (event.kind) {
      case "journal": {
        // Your Sylo says its counts again after each entry and summary; only the first on a connection, or one that names a new day, is a sync.
        const today = this.#chat?.journal?.today;
        const synced = today !== undefined && today !== this.#syncedDay;
        this.#syncedDay = today;
        if (synced) this.#tell(today);
        return;
      }
      case "journal_entry":
        for (const on of this.#handlers) on.entry(event.entry as JournalEntry);
        return;
      case "journal_summary":
        for (const on of this.#handlers) on.summary(event.day, event.summary, event.at);
        return;
      case "journal_page":
      case "run_detail":
        this.#waiting.get(event.opId)?.settle(event);
        return;
      case "journal_result":
        this.#waiting
          .get(event.opId)
          ?.settle(new JournalRefusal(event.outcome === "refused" ? whyCode(event.code) : event.outcome === "offline" ? "offline" : "unsupported"));
    }
  }

  #tell(today: string): void {
    for (const on of [...this.#handlers]) on.synced(today);
  }

  /** Sends a read once the connection is open and takes the journal, and gives its answer. */
  async #read(send: (chat: JournalLink, opId: string) => boolean): Promise<Answer> {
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
      // A read the session would not send is one that was malformed: nothing to wait for.
      if (!send(chat, opId)) this.#waiting.get(opId)?.settle(new JournalRefusal("unavailable"));
    });
  }

  /** The chat once its connection is open and its Sylo keeps a journal: waits a few seconds for a connection, then says offline. */
  #ready(): Promise<JournalLink> {
    return new Promise<JournalLink>((resolve, reject) => {
      const clear = this.#o.clearTimer ?? ((timer) => clearTimeout(timer as ReturnType<typeof setTimeout>));
      const set = this.#o.setTimer ?? ((run, ms) => setTimeout(run, ms));
      let timer: unknown;
      const look = (): void => {
        const chat = this.#chat;
        if (!chat) end(new JournalRefusal("offline"));
        else if (chat.getSnapshot().isOpen) end(chat.takesJournal ? chat : new JournalRefusal("unsupported"));
      };
      const end = (result: JournalLink | JournalRefusal): void => {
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
