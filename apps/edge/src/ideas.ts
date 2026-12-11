// The person's ideas: one call a day, made while their app is connected, under the session's keys. One call to the standard model, with no tools, is shown what
// code chose of the person's life (non-sensitive facts from their notes, what is open on their lists, the tasks going, what they said lately) and the
// titles of the ideas they already have, took up or turned down, and answers with a short list of things your Sylo could do for them. Code keeps what the
// record can hold (`@sylo/loop/idea-choose`): an idea must rest on a source the model was shown, not be about a topic the person leaves out, and not be a
// title already made. A getting-started set is written by code, with no model, while the person has few ideas of their own.
//
// When: the app asks (`request`) by showing the Ideas tab. The first call in the person's local day fills the list; one that wrote nothing is tried once
// more after ten minutes. The call shares the Feed's money for the day: the Feed state's spend counter, one cap. A run is queued in storage and driven by
// the object's alarm; a run cut off by a restart is tried once more and then given up, since the person asks again by opening the tab. Nothing here keeps or
// logs a word of an idea, a note or a chat: the log holds counts, codes, durations and spend.
import { kebab } from "@sylo/loop/feed-checks";
import type { FeedStore } from "@sylo/loop/feed-store";
import { canPlan, IDEA_CALL_MARGIN_USD, ideasDue, type RoundRefusal } from "@sylo/loop/idea-budget";
import {
  IDEAS_INSTRUCTION,
  IDEAS_RETRY_TOKENS,
  IDEAS_TOKENS,
  type IdeaCandidate,
  type IdeaDrop,
  type IdeasCheck,
  type IdeasRead,
  ideaStands,
  ideasMessage,
  readIdeas,
  type StandingSources,
} from "@sylo/loop/idea-choose";
import { chatSources, factSources, listSources, type PlanSource } from "@sylo/loop/idea-sources";
import { coveredStarts, startCandidates } from "@sylo/loop/idea-start";
import { type Idea, IdeaRefused, type IdeaStore, newIdeaState } from "@sylo/loop/idea-store";
import type { LatelyInput } from "@sylo/loop/lately";
import { IDEA_LIFE_MAX_DAYS, IDEAS_READ_MAX, type IdeaRating, type IdeaState } from "@sylo/protocol/client/ideas";
import { leftOutBy } from "@sylo/protocol/client/keeping";
import { localDate, newUlid } from "./feed.ts";
import { type Log, logEvent, microUsd } from "./log.ts";
import type { AssistantMessage, Message } from "./model/contract.ts";
import { SealedStoreLocked } from "./sealed-store.ts";
import type { ToolModel } from "./turn-host.ts";

/** The queued run: when it was asked for, and how many times it has been tried. */
const RUN_KEY = "ideas.run";
const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;
/** A run queued longer than this ago is dropped: its day was settled for a session that is gone. */
const STALE_RUN_MS = 60 * MINUTE_MS;
/** How long a run waits before it asks for the next alarm again when the person's own work, the Feed or the slice's end held it back. */
const RETRY_MS = 30_000;
/** How often a run going looks for the person's own work waiting. */
const WATCH_MS = 2_000;
/** A run starts no call with less than this left of the alarm's slice. */
const CALL_ROOM_MS = 90_000;
/** How many times a queued run is driven before it is given up (a restart, the person's work or the slice's end can cut one off). */
const RUN_TRIES = 2;
/** The calls one run may make: a call that failed or an answer that was no list is tried once more. */
const CALL_TRIES = 2;
/** A call that has not answered in this long is given up on: the model layer drops a silent or crawling attempt and retries it elsewhere well inside this; this is the last word. */
const CALL_MS = 90_000;
/** The ideas read to know what was offered, turned down or taken up lately: the newest kept. */
const HISTORY_IDEAS = 300;
/** The titles of recent ideas the model is shown come from this many days back; a no is remembered for months, not weeks. */
const RECENT_DAYS = 30;
const DECLINED_DAYS = 90;

interface Queued {
  readonly at: number;
  readonly attempts: number;
}

/** What the call may read of the person's life, as the host gathers it. Content: all of it. */
export interface IdeaSources {
  readonly input: LatelyInput;
  /** The tasks going, each with its run's id. */
  readonly tasks: readonly { readonly id: string; readonly title: string }[];
  /** Whether the person keeps their conversation (rule 156): with it off, no idea rests on a chat line. */
  readonly remember: boolean;
  /** The person's own recent words in the conversation, each with its message's seq; none when remembering is off. */
  readonly chats: readonly { readonly text: string; readonly at: number; readonly seq: number }[];
  /** Which accounts the person has connected: an idea that needs one they have not is dropped. */
  readonly connected: { readonly mail: boolean; readonly calendar: boolean };
  /** Whether another AI's memories have been brought in, or the person skipped that in the guided start: the getting-started offer to do it is then not made. */
  readonly imported?: boolean;
}

export interface IdeasHost {
  readonly log?: Log;
  readonly storage: Pick<DurableObjectStorage, "kv">;
  readonly ideas: IdeaStore;
  /** The feed's store: its state holds the day's money, which the round shares. */
  readonly feed: Pick<FeedStore, "state" | "updateState">;
  /** What the round may read; undefined where it can't be read now (no keys, or the setting for what is kept is unknown). */
  readonly sources: () => Promise<IdeaSources | undefined>;
  /** Which of these messages (by seq) are still kept: not in a thread that was erased. */
  readonly chatsExist: (seqs: readonly number[]) => Promise<ReadonlySet<number>>;
  /** Runs `task` in the order frames are handled: every read and write of the stores here goes through it, and no model call does. */
  readonly serialize: <T>(task: () => Promise<T>) => Promise<T>;
  /** The ideas changed: what is connected is told. */
  readonly changed: () => void;
  /** The model the planner calls; undefined where none is configured. */
  readonly model: () => ToolModel | undefined;
  /** Whether the stores can be read now: always for a plaintext Sylo, and for a sealed one while it holds a session's keys. */
  readonly ready: () => boolean;
  /** Sets the object's alarm for `at`, unless an earlier one is set. */
  readonly wakeAt: (at: number) => void;
  readonly failed: (error: unknown) => void;
  readonly now: () => number;
  /** The time zone a device reported on a connection this object has held since it woke (memory only). */
  readonly zone: () => string | undefined;
  /** Whether a turn or a run of the person's is going or waiting: the round gives way to it. */
  readonly busy: () => boolean;
  /** Whether the Feed is writing an edition now: the round waits for it, since both add to the day's money. */
  readonly feedWorking: () => boolean;
  /** How long a planner call may run before it is given up on (tests set it short). */
  readonly callMs?: number;
}

/** What asking for the day's call came to. `nextAt` is when the same ask would be taken, for the app's friendly line. */
export type IdeasAnswer =
  | { readonly started: true }
  | { readonly started: false; readonly reason: RoundRefusal | "running" | "unavailable"; readonly nextAt?: number };

/** What an op on an idea came to: the idea changed, was already as asked, or is not kept. */
export type IdeaChange = "changed" | "already" | "missing";

/** How a run went, content-free. */
export interface IdeasReport {
  readonly ended: "done" | "no_model" | "no_plan" | "no_basis" | "spent" | "locked" | "stopped" | "thrown";
  readonly asked: number;
  readonly dropped: Readonly<Record<IdeaDrop, number>> & { readonly refused: number };
  readonly written: number;
  readonly started: number;
  readonly costUsd: number;
}

function emptyReport(): IdeasReport {
  return { ended: "done", asked: 0, dropped: { shape: 0, basis: 0, left_out: 0, repeat: 0, unsafe: 0, refused: 0 }, written: 0, started: 0, costUsd: 0 };
}

/** What the day's call came to: the ideas it gave that the record keeps, what was dropped and why, how the run ended and what the calls cost. */
interface Asked {
  readonly ideas: IdeaCandidate[];
  readonly dropped: Omit<IdeasReport["dropped"], "refused">;
  readonly ended: IdeasReport["ended"];
  readonly costUsd: number;
}

/** A call that failed (a slow or broken provider) or an answer that is no list is tried once more; an answer whose ideas all broke a rule is not. */
const worthAnotherTry = (read: IdeasRead | undefined): boolean => read === undefined || (!read.ok && read.reason === "unreadable");

const stoppedOr = (slow: boolean): "stopped" | "slow" => (slow ? "slow" : "stopped");

const textOf = (reply: AssistantMessage): string => reply.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("");

/** Whether the shared money's `day` is `today`'s: the day only moves forward, so an earlier zone's date is the same day. */
function sameDay(day: string | undefined, today: string): boolean {
  return day !== undefined && today <= day;
}

export class IdeasDesk {
  readonly #host: IdeasHost;
  readonly #log: Log;
  #running: Promise<void> | undefined;
  /** Spend a round could not book because the keys went before it ended (memory only); added at the next request. */
  #owed = 0;
  #controller: AbortController | undefined;
  /** The keys went while the round ran (memory only): the round is not tried again, since it asks the person's app again by opening the tab. */
  #keysWent = false;
  /** Why the last planner call was stopped, for the round's log line (memory only). */
  #halt: "keys" | "busy" | "slice" | undefined;

  constructor(host: IdeasHost) {
    this.#host = host;
    this.#log = host.log ?? logEvent;
  }

  /** Whether a round is going now. */
  get running(): boolean {
    return this.#running !== undefined;
  }

  /** The keys went: a round going is cut off at once, so no model call carries on without them. */
  stop(): void {
    this.#keysWent = true;
    this.#halt ??= "keys";
    this.#controller?.abort();
  }

  /** Whether a round is queued or going. */
  get working(): boolean {
    return this.#running !== undefined || this.#queued() !== undefined;
  }

  /**
   * The app shows the Ideas tab and asks for a round. Answers at once whether one started; the ideas arrive when it ends. One round at a time.
   * Without a model nothing is ever due.
   */
  async request(): Promise<IdeasAnswer> {
    if (this.#host.model() === undefined) {
      return { started: false, reason: "unavailable" };
    }
    const at = this.#host.now();
    const now = new Date(at).toISOString();
    return this.#host.serialize(async () => {
      // Checked here, in the object's one order of changes, so two asks at once cannot both start a round.
      this.#dropStale(at);
      if (this.working) {
        return { started: false as const, reason: "running" as const };
      }
      const state = (await this.#host.ideas.state()) ?? newIdeaState();
      const today = localDate(at, this.#zoneOf(state.zone));
      const spent = await this.#spent(today);
      const live = await this.#ownLive(at);
      const due = ideasDue(state, { now, localDate: today, live, spentUsd: spent });
      if (!due.run) {
        const nextAt = due.nextAt === undefined ? undefined : Math.min(due.nextAt, nextLocalDay(at, this.#zoneOf(state.zone)));
        return { started: false as const, reason: due.reason, ...(nextAt === undefined ? {} : { nextAt }) };
      }
      const zone = this.#host.zone();
      await this.#host.ideas.updateState((each) => ({ ...each, ...due.started, ...(zone === undefined ? {} : { zone }) }));
      this.#host.storage.kv.put(RUN_KEY, { at, attempts: 0 } satisfies Queued);
      this.#host.wakeAt(at);
      // A round is going: every connection reads `generating`.
      this.#host.changed();
      return { started: true as const };
    });
  }

  /** What the list says of the round: whether one is going, and when the next may begin (undefined when one would begin on the next ask). */
  async status(): Promise<{ readonly generating: boolean; readonly nextAt?: number }> {
    const generating = this.working;
    const at = this.#host.now();
    const now = new Date(at).toISOString();
    return this.#host.serialize(async () => {
      const state = (await this.#host.ideas.state()) ?? newIdeaState();
      const today = localDate(at, this.#zoneOf(state.zone));
      const live = await this.#ownLive(at);
      const due = ideasDue(state, { now, localDate: today, live, spentUsd: await this.#spent(today) });
      if (due.run || generating) {
        return { generating };
      }
      // A gap that ends after the person's local midnight ends at it: the new day's first round waits on no gap.
      const nextDay = nextLocalDay(at, this.#zoneOf(state.zone));
      const nextAt = due.nextAt === undefined ? nextDay : Math.min(due.nextAt, nextDay);
      return { generating, nextAt };
    });
  }

  // A round queued long ago and never driven is let go: its day and its kind were settled for a session that is gone.
  #dropStale(now: number): void {
    const queued = this.#queued();
    if (queued !== undefined && this.#running === undefined && now - queued.at > STALE_RUN_MS) {
      this.#host.storage.kv.delete(RUN_KEY);
      // `generating` was told true when it was queued: it is told false now.
      this.#host.changed();
    }
  }

  /**
   * The person took an idea up in the conversation, turned it down, or brought either back. The next day's call is shown the titles by their state.
   * `already` when it was in that state, `missing` when no idea has the id.
   */
  async setState(id: string, state: IdeaState): Promise<IdeaChange> {
    const now = new Date(this.#host.now()).toISOString();
    return this.#host.serialize(async () => {
      const seen: { outcome: IdeaChange; before?: Idea } = { outcome: "missing" };
      const kept = await this.#host.ideas.update(id, (held) => {
        seen.before = held;
        if (held.state === state) {
          seen.outcome = "already";
          return undefined;
        }
        seen.outcome = "changed";
        const { stateAt: _, ...rest } = held;
        return state === "open" ? { ...rest, state } : { ...rest, state, stateAt: now };
      });
      if (kept === undefined || seen.before === undefined || seen.outcome !== "changed") {
        return seen.outcome;
      }
      this.#host.changed();
      return "changed";
    });
  }

  /** The person gave an idea a thumb up or down, or took it back (`none`). The next day's call is shown the titles by their thumb. */
  async rate(id: string, rating: IdeaRating | "none"): Promise<IdeaChange> {
    return this.#host.serialize(async () => {
      const seen: { outcome: IdeaChange; before?: Idea } = { outcome: "missing" };
      const kept = await this.#host.ideas.update(id, (held) => {
        seen.before = held;
        if (held.rating === (rating === "none" ? undefined : rating)) {
          seen.outcome = "already";
          return undefined;
        }
        seen.outcome = "changed";
        const { rating: _, ...rest } = held;
        return rating === "none" ? rest : { ...rest, rating };
      });
      if (kept === undefined || seen.before === undefined || seen.outcome !== "changed") {
        return seen.outcome;
      }
      this.#host.changed();
      return "changed";
    });
  }

  /** Sets the alarm for a queued round: at start, once keys come, and after a round. */
  wake(): void {
    const queued = this.#queued();
    if (queued !== undefined && this.#host.model() !== undefined) {
      this.#host.wakeAt(queued.at);
    }
  }

  /** The alarm fired: a queued round goes now, within the alarm's slice (`endsAt`). Never fails its caller. */
  async alarm(endsAt: number): Promise<void> {
    if (this.#running !== undefined) {
      return this.#running;
    }
    const queued = this.#queued();
    if (queued === undefined || !this.#host.ready()) {
      return;
    }
    if (this.#host.now() - queued.at > STALE_RUN_MS) {
      this.#host.storage.kv.delete(RUN_KEY);
      this.#log("ideas.run", { outcome: "stale" });
      this.#host.changed();
      return;
    }
    // Not enough of the slice left, the person's own work is waiting, or the Feed is writing: the round stays queued for the next alarm and loses nothing.
    if (endsAt - this.#host.now() < CALL_ROOM_MS || this.#host.busy() || this.#host.feedWorking()) {
      this.#host.wakeAt(this.#host.now() + RETRY_MS);
      return;
    }
    if (queued.attempts >= RUN_TRIES) {
      // Cut off twice: the person asks again by opening the tab.
      this.#host.storage.kv.delete(RUN_KEY);
      this.#log("ideas.run", { outcome: "given_up" });
      this.#host.changed();
      return;
    }
    this.#host.storage.kv.put(RUN_KEY, { ...queued, attempts: queued.attempts + 1 } satisfies Queued);
    this.#keysWent = false;
    this.#halt = undefined;
    const running = this.#run(queued, endsAt).then((ended) => {
      this.#running = undefined;
      // A round the person's own work (or the slice's end) cut off stays queued for one more try: it lost nothing, and the person is waiting for ideas.
      const again = ended === "stopped" && !this.#keysWent && queued.attempts + 1 < RUN_TRIES;
      this.#keysWent = false;
      if (again) {
        this.#host.wakeAt(this.#host.now() + RETRY_MS);
      } else {
        this.#host.storage.kv.delete(RUN_KEY);
      }
      // The round is over only now: `generating` is told false after the queue and the round are gone.
      this.#host.changed();
    });
    this.#running = running;
    return running;
  }

  #zoneOf(kept: string | undefined): string | undefined {
    return this.#host.zone() ?? kept;
  }

  #queued(): Queued | undefined {
    const held: unknown = this.#host.storage.kv.get(RUN_KEY);
    if (typeof held !== "object" || held === null) {
      return undefined;
    }
    const { at, attempts } = held as Partial<Queued>;
    return typeof at === "number" && typeof attempts === "number" ? { at, attempts } : undefined;
  }

  /**
   * The day's money spent so far, in the Feed's counter (read inside the object's order). A new local day starts the counter over, as the Feed's
   * own next run would, so that the round never reads yesterday's money as today's.
   */
  async #spent(today: string): Promise<number> {
    const state = await this.#host.feed.state();
    const spent = state !== undefined && sameDay(state.day, today) ? state.spentTodayUsd : 0;
    return spent + this.#owed;
  }

  /** Adds `usd` (less than nothing for a reservation settled below its margin) to the Feed's counter for the local day `today`, starting the counter over first when the day is new. */
  async #charge(usd: number, today: string, now: string): Promise<void> {
    await this.#host.feed.updateState((state) => {
      if (sameDay(state.day, today)) {
        return { ...state, spentTodayUsd: Math.max(0, state.spentTodayUsd + usd) };
      }
      // The day is new to the Feed's counter: it starts over as the Feed's own next ask would start it, so the Feed's run count for the day is not
      // yesterday's. (Leaving the count would make the Feed read yesterday's runs as today's.)
      return { ...state, day: today, refreshesToday: 0, spentTodayUsd: Math.max(0, usd) };
    }, now);
  }

  async #run(queued: Queued, endsAt: number): Promise<IdeasReport["ended"]> {
    const started = this.#host.now();
    let report = emptyReport();
    try {
      report = await this.#round(endsAt);
    } catch (error) {
      if (!(error instanceof SealedStoreLocked)) {
        this.#host.failed(error);
      }
      report = { ...report, ended: error instanceof SealedStoreLocked ? "locked" : "thrown" };
    }
    this.#log("ideas.run", {
      outcome: report.ended,
      attempt: queued.attempts + 1,
      asked: report.asked,
      written: report.written,
      started: report.started,
      dropped_shape: report.dropped.shape,
      dropped_basis: report.dropped.basis,
      dropped_left_out: report.dropped.left_out,
      dropped_repeat: report.dropped.repeat,
      dropped_unsafe: report.dropped.unsafe,
      refused: report.dropped.refused,
      cost_micro_usd: microUsd(report.costUsd),
      cost_usd: report.costUsd,
      ...(report.ended === "stopped" ? { halt: this.#halt } : {}),
      duration_ms: this.#host.now() - started,
    });
    this.#host.changed();
    return report.ended;
  }

  async #round(endsAt: number): Promise<IdeasReport> {
    const model = this.#host.model();
    const report = emptyReport();
    if (model === undefined) {
      return { ...report, ended: "no_model" };
    }
    const at = this.#host.now();
    const memory = await this.#host.serialize(() => this.#memory(at));
    const today = localDate(at, this.#zoneOf(memory.zone));
    const sources = await this.#host.sources();
    // Getting-started ideas need no model and no reading: they are written first, so the person has something to read while the model thinks, and also
    // when the model cannot be asked. Whether they are offered is settled by the ideas the person already has.
    const starts = startCandidates(
      memory.personalLive,
      memory.keys,
      [...ownWords(sources), ...memory.personalText],
      sources?.imported === true,
      sources?.connected.mail === true,
    );
    const first = starts.length === 0 ? { count: 0, refused: 0 } : await this.#keep(starts, memory, today, at);
    const asked = await this.#ask(model, memory, sources, today, endsAt);
    // A getting-started idea for a need the person's own words name, or an idea of this round covers, was made before those were read: it goes again.
    await this.#withdrawStarts([...ownWords(sources), ...asked.ideas.flatMap((each) => [each.title, each.body, each.why])], sources?.imported === true);
    // Newer than the getting-started ideas above (after the call, and never a millisecond older than the last of them), so the list keeps its order.
    const written = await this.#keep(asked.ideas, memory, today, Math.max(this.#host.now(), at + first.count));
    return {
      ...report,
      ended: asked.ended,
      asked: asked.ideas.length,
      dropped: { ...asked.dropped, refused: first.refused + written.refused },
      written: first.count + written.count,
      started: first.count,
      costUsd: asked.costUsd,
    };
  }

  /** What the person's own notes, chat lines, to-dos and tasks give the model to read. */
  #sources(sources: IdeaSources): PlanSource[] {
    return [
      ...factSources(sources.input.notes, sources.input.leaveOut),
      ...chatSources(sources.chats, sources.input.leaveOut, this.#host.now()),
      ...listSources({ todos: sources.input.todos ?? [], tasks: sources.tasks }, sources.input.leaveOut),
    ];
  }

  /**
   * The day's call, and asked once more when it failed or its answer was no list. Each call's margin is set aside first and its cost booked after, whatever the
   * answer holds.
   */
  async #ask(model: ToolModel, memory: Memory, given: IdeaSources | undefined, today: string, endsAt: number): Promise<Asked> {
    const none = { ideas: [], dropped: emptyReport().dropped, costUsd: 0 };
    if (given === undefined || !this.#host.ready()) {
      return { ...none, ended: "locked" };
    }
    const planSources = this.#sources(given);
    if (planSources.length === 0) {
      return { ...none, ended: "no_basis" };
    }
    // What the model is shown of the ideas before: nothing about a topic the person leaves out now, whatever they thought of it then.
    const leaveOut = given.input.leaveOut;
    const clear = (title: string) => !leftOutBy(leaveOut, [title]);
    const who = ideasMessage({
      today,
      now: this.#host.now(),
      sources: planSources,
      have: memory.have.filter(clear),
      liked: memory.liked.filter(clear),
      declined: memory.declined.filter(clear),
      mail: given.connected.mail,
    });
    const messages: Message[] = [
      { role: "system", content: IDEAS_INSTRUCTION, timestamp: this.#host.now() },
      { role: "user", content: who.text, timestamp: this.#host.now() },
    ];
    return this.#calls(model, messages, { shown: who.shown, leaveOut, have: memory.keys }, today, endsAt);
  }

  /** The call, and once more when it failed or its answer was no list; the ideas of the first answer that has any. */
  async #calls(model: ToolModel, messages: readonly Message[], check: IdeasCheck, today: string, endsAt: number): Promise<Asked> {
    const none = { ideas: [], dropped: emptyReport().dropped, costUsd: 0 };
    let costUsd = 0;
    for (let tries = 1; ; tries += 1) {
      // The retry runs on the same model again, in a larger room and without the provider that served the first call.
      const once = await this.#once(model, messages, check, today, endsAt, tries > 1);
      if ("ended" in once) {
        return { ...none, ended: tries > 1 && once.ended !== "stopped" ? "no_plan" : once.ended, costUsd };
      }
      costUsd += once.costUsd;
      const { read } = once;
      if (read?.ok === true) {
        return { ideas: read.ideas, dropped: { ...none.dropped, ...read.dropped }, ended: "done", costUsd };
      }
      if (tries >= CALL_TRIES || !worthAnotherTry(read)) {
        return { ...none, ended: "no_plan", costUsd, dropped: { ...none.dropped, ...(read === undefined ? {} : read.dropped) } };
      }
    }
  }

  /** One call: its margin set aside, the call, its cost booked, its answer read. Undefined `read` when the call failed; `ended` when it could not be made or was stopped. */
  async #once(
    model: ToolModel,
    messages: readonly Message[],
    check: IdeasCheck,
    today: string,
    endsAt: number,
    retry: boolean,
  ): Promise<{ readonly ended: "spent" | "locked" | "stopped" } | { readonly read: IdeasRead | undefined; readonly costUsd: number }> {
    // The most one call may cost is set aside before it is made, in the object's one order, so that a call cut off, or one the object is evicted in,
    // has paid its margin, and the Feed's own booking never reads a counter that has not seen it.
    const reserved = await this.#reserve(today);
    if (reserved !== "ok") {
      return { ended: reserved };
    }
    const reply = await this.#call(model, messages, endsAt, retry);
    if (reply === "stopped") {
      return { ended: "stopped" };
    }
    // A call that ran past its deadline keeps the margin set aside for it, as a stopped one does, and is a failed call.
    if (reply === "slow") {
      return { read: undefined, costUsd: 0 };
    }
    await this.#book(reply.usage.cost.total - IDEA_CALL_MARGIN_USD, today);
    return { read: reply.stopReason === "stop" ? readIdeas(textOf(reply), check) : undefined, costUsd: reply.usage.cost.total };
  }

  /**
   * One call, stopped at once when the keys go, the person's own work comes or the slice ends ("stopped"), and given up on when it has run
   * past its own deadline ("slow": a provider that has taken the request and says nothing). `retry` asks the same model in a larger room with the provider
   * that served the first call left out, so a retry does not go back to the one that failed.
   */
  async #call(model: ToolModel, messages: readonly Message[], endsAt: number, retry: boolean): Promise<AssistantMessage | "stopped" | "slow"> {
    const controller = new AbortController();
    this.#controller = controller;
    let slow = false;
    const abort = setTimeout(
      () => {
        this.#halt ??= "slice";
        controller.abort();
      },
      Math.max(0, endsAt - this.#host.now()),
    );
    const deadline = setTimeout(() => {
      slow = true;
      controller.abort();
    }, this.#host.callMs ?? CALL_MS);
    // The person's own turn or run comes first: when one is waiting, the call going stops at once and the round ends with what it has.
    const watch = setInterval(() => {
      if (this.#host.busy()) {
        this.#halt ??= "busy";
        controller.abort();
      }
    }, WATCH_MS);
    try {
      const reply = await model(messages, {
        maxTokens: retry ? IDEAS_RETRY_TOKENS : IDEAS_TOKENS,
        signal: controller.signal,
        ...(retry ? { retry: true as const } : {}),
      });
      // The model reports a call that was stopped as a reply, not an error: a stopped call is not a plan that failed.
      return controller.signal.aborted ? stoppedOr(slow) : reply;
    } catch (error) {
      if (controller.signal.aborted) {
        return stoppedOr(slow);
      }
      throw error;
    } finally {
      clearTimeout(abort);
      clearTimeout(deadline);
      clearInterval(watch);
      this.#controller = undefined;
    }
  }

  /**
   * The getting-started ideas are written before the model is asked, so one may turn out to offer what the person's own words or the round's own ideas
   * cover (a thing the person keeps putting off): it is taken off the list again, rather than left to read as not listening.
   */
  async #withdrawStarts(said: readonly string[], imported: boolean): Promise<void> {
    // Connected email is not a reason to delete the email starter: the list hides it while an account is connected and shows it again the moment the
    // last is disconnected (`ideas-wire.ts`), which needs it kept.
    const covered = coveredStarts(said, imported, false);
    if (covered.size === 0) {
      return;
    }
    let removed = 0;
    await this.#host.serialize(async () => {
      const held = await this.#host.ideas.list({ limit: HISTORY_IDEAS });
      const gone = held.filter((idea) => idea.state === "open" && idea.basis.some((each) => each.kind === "start") && covered.has(idea.storyKey));
      removed = gone.length === 0 ? 0 : await this.#host.ideas.remove(gone.map((idea) => idea.id));
    });
    if (removed > 0) {
      this.#host.changed();
    }
  }

  /** Writes the ideas in the model's order (each a millisecond older than the one before it, so the list keeps the order), and counts them in the day. */
  async #keep(ideas: readonly IdeaCandidate[], memory: Memory, today: string, at: number): Promise<{ count: number; refused: number }> {
    const round = { id: `r-${today}-${memory.rounds}`, localDate: today };
    const records: Idea[] = ideas.map((each, index) => ({
      v: 1,
      id: newUlid(at),
      section: each.section,
      icon: each.icon,
      title: each.title,
      body: each.body,
      why: each.why,
      does: [...each.does],
      basis: [...each.basis],
      topic: each.topic,
      storyKey: each.storyKey,
      round,
      createdAt: new Date(at + ideas.length - index).toISOString(),
      expiresAt: new Date(at + ideas.length - index + Math.min(each.days, IDEA_LIFE_MAX_DAYS) * DAY_MS).toISOString(),
      state: "open",
    }));
    const tally = { count: 0, own: 0, refused: 0 };
    try {
      await this.#host.serialize(async () => {
        // What the ideas rest on is read again here, in the one order, after the call: an erase, a forget or a left-out topic that came while the
        // planner was thinking must not be written back. A getting-started idea rests on nothing of the person's and stays.
        const standing = await this.#standing(records);
        for (const record of records) {
          await this.#write(record, standing, tally);
        }
        // Getting-started ideas are not the day's: a round that made only those has not started the person's day, and is retried soon.
        await this.#host.ideas.updateState((state) => ({ ...state, newToday: state.newToday + tally.own }));
        await this.#host.ideas.prune(this.#host.now());
      });
    } finally {
      // Whatever was kept is told, also when a later write or the prune threw: the devices must read the list again.
      this.#host.changed();
    }
    return { count: tally.count, refused: tally.refused };
  }

  /** Writes one idea if it still stands, counting it; one the record refuses costs that idea alone, and a locked store ends the round. */
  async #write(
    record: Idea,
    standing: { readonly live: StandingSources; readonly leaveOut: readonly string[] } | undefined,
    tally: { count: number; own: number; refused: number },
  ): Promise<void> {
    const start = record.basis.every((each) => each.kind === "start");
    if (!start && (standing === undefined || !ideaStands(record, standing.live, standing.leaveOut))) {
      tally.refused += 1;
      return;
    }
    try {
      await this.#host.ideas.put(record);
      tally.count += 1;
      tally.own += start ? 0 : 1;
    } catch (error) {
      if (!(error instanceof IdeaRefused)) {
        throw error;
      }
      tally.refused += 1;
    }
  }

  /** The round's money, added to the Feed's counter while the keys are held. Spend that cannot be written because the keys went is carried to the next request. */
  async #book(usd: number, today: string): Promise<void> {
    const total = usd + this.#owed;
    if (total === 0) {
      return;
    }
    const now = new Date(this.#host.now()).toISOString();
    try {
      await this.#host.serialize(() => this.#charge(total, today, now));
      this.#owed = 0;
    } catch (error) {
      // A thrown error here would hide the round's own.
      if (error instanceof SealedStoreLocked) {
        this.#owed = total;
      } else {
        this.#host.failed(error);
      }
    }
  }

  /**
   * Sets the call's margin aside in the Feed's counter, if the day's money leaves room for it: "spent" when it does not, "locked" when the keys went.
   * The call's real cost settles it afterwards (`#book` of the difference); a call that is stopped keeps the reservation, which may be less than
   * what the provider bills for it. Known and bounded at one margin each: a settle that lands after the Feed's day has moved on counts in the new
   * day, and a Feed run that straddles the reservation overwrites it (the Feed does not start while a round works).
   */
  async #reserve(today: string): Promise<"ok" | "spent" | "locked"> {
    const now = new Date(this.#host.now()).toISOString();
    try {
      return await this.#host.serialize(async () => {
        if (!canPlan(await this.#spent(today))) {
          return "spent" as const;
        }
        await this.#charge(IDEA_CALL_MARGIN_USD + this.#owed, today, now);
        this.#owed = 0;
        return "ok" as const;
      });
    } catch (error) {
      if (error instanceof SealedStoreLocked) {
        return "locked";
      }
      throw error;
    }
  }

  /**
   * What ideas may rest on now, read fresh: the facts, the to-dos and the tasks there are, and which of `ideas`' chat lines are still kept (by the
   * message's seq, not by how far back it is). None where the sources cannot be read now.
   */
  async #standing(ideas: readonly Pick<Idea, "basis">[]): Promise<{ readonly live: StandingSources; readonly leaveOut: readonly string[] } | undefined> {
    const sources = await this.#host.sources();
    if (sources === undefined) {
      return undefined;
    }
    const leaveOut = sources.input.leaveOut;
    const seqs = ideas.flatMap((idea) => idea.basis.flatMap((each) => (each.kind === "chat" && each.ref !== undefined ? [Number(each.ref.slice(1))] : [])));
    const kept = sources.remember && seqs.length > 0 ? await this.#host.chatsExist(seqs.filter((seq) => Number.isSafeInteger(seq))) : new Set<number>();
    const lists = listSources({ todos: sources.input.todos ?? [], tasks: sources.tasks }, leaveOut, {
      todos: Number.POSITIVE_INFINITY,
      tasks: Number.POSITIVE_INFINITY,
    });
    const idsOf = (kind: "todo" | "task") => new Set(lists.filter((source) => source.kind === kind).map((source) => source.id));
    return {
      leaveOut,
      live: {
        notes: new Set(factSources(sources.input.notes, leaveOut, Number.POSITIVE_INFINITY).map((source) => source.id)),
        chats: new Set([...kept].map((seq) => `c${seq}`)),
        todos: idsOf("todo"),
        tasks: idsOf("task"),
      },
    };
  }

  /**
   * Takes away the ideas that no longer stand (`ideaStands`): one that rests on a fact that is forgotten, marked sensitive or changed by someone
   * else, on a message of an erased thread or of a chat no longer kept, on a to-do or a task that is gone, or that is about a topic the person now
   * leaves out. Run after those changes, before a list is read or told, and before a round writes, so that no kept idea shows a line of what is gone.
   * Nothing is done while what the ideas rest on cannot be read. Answers how many ideas it removed; `quiet` tells no one (the caller is about to).
   */
  async recheck(quiet = false): Promise<number> {
    if (!this.#host.ready()) {
      return 0;
    }
    const held = await this.#host.serialize(() => this.#host.ideas.list({ limit: HISTORY_IDEAS }));
    const standing = await this.#standing(held);
    if (standing === undefined) {
      return 0;
    }
    const gone = await this.#host.serialize(async () => {
      // Read again in the one order: an idea written since is checked as well, and a gone one removed.
      const now = await this.#host.ideas.list({ limit: HISTORY_IDEAS });
      const ids = now.filter((idea) => !ideaStands(idea, standing.live, standing.leaveOut)).map((idea) => idea.id);
      return ids.length === 0 ? 0 : this.#host.ideas.remove(ids);
    });
    if (gone > 0 && !quiet) {
      this.#host.changed();
    }
    return gone;
  }

  /** What the call knows of the ideas already made and the day's state, read in one step. */
  async #memory(at: number): Promise<Memory> {
    const state = (await this.#host.ideas.state()) ?? newIdeaState();
    const held = await this.#host.ideas.list({ limit: HISTORY_IDEAS });
    const since = at - RECENT_DAYS * DAY_MS;
    const declinedSince = at - DECLINED_DAYS * DAY_MS;
    const own = (idea: Idea) => !idea.basis.some((each) => each.kind === "start");
    const liked = (idea: Idea) => idea.state === "chatted" || idea.rating === "up";
    const turnedDown = (idea: Idea) => idea.state === "dismissed" || idea.rating === "down";
    const recent = held.filter((idea) => own(idea) && Date.parse(idea.createdAt) >= since);
    return {
      zone: state.zone,
      rounds: state.roundsToday,
      have: recent.filter((idea) => !liked(idea) && !turnedDown(idea)).map((idea) => idea.title),
      liked: recent.filter(liked).map((idea) => idea.title),
      declined: held.filter((idea) => own(idea) && turnedDown(idea) && Date.parse(idea.createdAt) >= declinedSince).map((idea) => idea.title),
      keys: new Set(held.flatMap((idea) => [idea.storyKey, kebab(idea.title)])),
      personalText: held
        .filter((idea) => idea.state === "open" && Date.parse(idea.expiresAt) > at && own(idea))
        .flatMap((idea) => [idea.title, idea.body, idea.why]),
      personalLive: held.filter((idea) => idea.state === "open" && Date.parse(idea.expiresAt) > at && own(idea)).length,
    };
  }

  /** How many ideas of the person's own are on offer: the list is full at `IDEAS_LIVE_MAX`, and a full list asks for no more. */
  async #ownLive(at: number): Promise<number> {
    const live = await this.#host.ideas.list({ limit: IDEAS_READ_MAX, liveAt: at });
    return live.filter((idea) => !idea.basis.some((each) => each.kind === "start")).length;
  }
}

/**
 * The person's own words, whole and unfiltered, for one local question: does a getting-started idea offer what they already say. They go to no model
 * and no log (a line the planner is never shown, a passport or a diagnosis, still tells the starter apart), and nothing is made from them.
 */
function ownWords(sources: IdeaSources | undefined): string[] {
  return sources === undefined
    ? []
    : [...sources.chats.map((line) => line.text), ...sources.input.notes.map((note) => note.text), ...(sources.input.todos ?? [])];
}

interface Memory {
  readonly zone: string | undefined;
  /** Rounds begun today, this one included. */
  readonly rounds: number;
  /** The titles of ideas on offer lately, those taken up or thumbed up, and those turned down. */
  readonly have: readonly string[];
  readonly liked: readonly string[];
  readonly declined: readonly string[];
  /** The story keys of every idea kept, whatever its state: what a new idea must not repeat. */
  readonly keys: ReadonlySet<string>;
  readonly personalLive: number;
  /** The words of the person's own ideas on offer: a getting-started idea for a need they already name is not made. */
  readonly personalText: readonly string[];
}

/** The start of the person's next local day, in milliseconds: the first moment `localDate` reads a later date than at `at`. */
export function nextLocalDay(at: number, zone: string | undefined): number {
  const today = localDate(at, zone);
  // A local day is 23 to 25 hours: step by an hour from a day's guess, and the first hour that reads a later date is its start to the hour.
  let probe = at + 20 * 60 * MINUTE_MS;
  while (localDate(probe, zone) <= today && probe < at + 3 * DAY_MS) {
    probe += 60 * MINUTE_MS;
  }
  // Then back to the minute within that hour.
  let start = probe;
  while (localDate(start - MINUTE_MS, zone) > today && start > at) {
    start -= MINUTE_MS;
  }
  return start;
}
