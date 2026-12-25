/**
 * Dev states for a signed-in build's Things (`/things?runs=<name>`, the sample-data build only): the designed screens on background runs
 * shaped as your Sylo's real ones, without signing in. A pretend session stands in for the live one: src/core's real chat store over a
 * socket that never touches the network, linked exactly as a session links it (the chat's link and the runs' link), so every word, press
 * and frame goes through the code a signed-in person's does. The pretend Sylo on the other end of the socket answers the way the real one
 * does: a stop ends the run stopped, a message comes back acknowledged and listed.
 *
 *   going      three runs: one waiting on you (no label of its own), one in the main chat with a live label, one in a side chat
 *   labels     the same, the running one changing its label every few seconds (the page's words move; Stop rests)
 *   needs      two waiting on you, one saying what for
 *   hand       a browser task waiting on your hand, as a hand-over is: its own title, "Needs you", and the question it asks under it
 *   stills     browser tasks that wear the still of their page where the emoji is (one waiting on your hand, two going, one old still, one
 *              with none yet, one done), as the box's stills would come
 *   queued     browser tasks: one in line for a browser (it reads as waiting, never "Needs you"), one asking a question (it keeps "Needs you"), one going
 *   marks      browser tasks whose words carry a model's emoji and Markdown marks (a label, a question, what one found): the rows say them as words alone
 *   import     a memories import under way: a bar that moves, a brief, and steps that land, then it finishes
 *   done       one of each ending, a moment apart, then nothing going (Done, and what it says of itself)
 *   history    one run going, one stopped a moment in, and forty-five finished ones over ten days in the pretend journal: Done pages
 *              them twenty at a time ("Show more" reads further back, month headings and all)
 *   resyncs    `history`, and the connection drops six seconds after each of the first three opens and syncs again: Done stays as far back as
 *              it was read (re-syncs refresh it, never page it; only "Show more" does); the running task's label counts the syncs
 *              (a pretend connection nobody pings drops by itself now and then, which is one more re-sync)
 *   empty      a session with nothing in the background
 *   slow       Stop is sent and never answered: "Stopping…", then the words for a stop your Sylo hasn't confirmed
 *   first      a run that finishes just as Stop is pressed: said to have finished, not stopped
 *   offline    the connection drops for good a moment after the list shows
 *   unread     a connection that never opens: the list says it can't reach your Sylo
 *
 * Press the screens' own buttons to play any of them on: nothing here presses for you. A real session always wins: with one, nothing
 * here runs (and a shipped app has no sample-data switch at all, api/config.ts). The pretend session stays until the page is loaded again.
 */
import { decodeClientFrame, encodeServerFrame } from "@sylo/protocol/client/codec";
import type { ClientFrame, ServerFrame } from "@sylo/protocol/client/frames";

import { MOCK } from "@/api";
import type { SocketLike } from "@/core/chat/connection";
import { ChatStore } from "@/core/chat/store";
import { linkChat } from "@/features/chat/link";
import { useSession } from "@/session/session";

import { type JournalEntry, JournalRefusal, type RunDetail } from "../sylo/journal/types";
import { useTaskThumbs } from "../sylo/taskThumbs";

import type { PastReads } from "./restore";
import { linkRuns } from "./run-link";

// `__DEV__` first, so Metro drops the samples from what ships (samples-not-shipped.guard.test.ts)
const stills = __DEV__ ? (require("../sylo/devStills") as typeof import("../sylo/devStills")).SAMPLE_STILLS : undefined;

export const RUNS_DEV_STATES = [
  "going",
  "labels",
  "needs",
  "hand",
  "queued",
  "stills",
  "import",
  "marks",
  "done",
  "history",
  "resyncs",
  "empty",
  "slow",
  "first",
  "offline",
  "unread",
] as const;
export type RunsDevState = (typeof RUNS_DEV_STATES)[number];

const SIDE = "dev-side-lisbon";
const LABELS = ["Reading reviews of three clinics", "Checking Saturday mornings", "Comparing what each one charges for a first visit, which takes a while"];

/** The pretend Sylo's end of the socket. */
class PretendSocket implements SocketLike {
  readyState = 0;
  protocol = "";
  onopen: SocketLike["onopen"] = null;
  onmessage: SocketLike["onmessage"] = null;
  onclose: SocketLike["onclose"] = null;
  onerror: SocketLike["onerror"] = null;
  /** What the app sent, for a dev look at the frames (never logged). */
  readonly sent: ClientFrame[] = [];
  #seq = 0;
  readonly #state: RunsDevState;
  /** Which connection of this page load this is: 0 for the first, then one more for each reconnect. */
  readonly nth: number;
  readonly #timers: ReturnType<typeof setTimeout>[] = [];

  /** Whether this connection ever opens: none does for `unread`, and only the first for `offline`. */
  readonly #opens: boolean;

  constructor(state: RunsDevState, nth: number) {
    this.#state = state;
    this.nth = nth;
    this.#opens = state !== "unread" && (state !== "offline" || nth === 0);
  }

  send(data: string): void {
    const decoded = decodeClientFrame(data);
    if (!decoded.ok) return;
    const frame = decoded.frame;
    this.sent.push(frame);
    const at = Date.now();
    if (frame.type === "send" || frame.type === "steer") {
      const seq = ++this.#seq;
      this.say(
        { type: "ack", clientMessageId: frame.clientMessageId, seq, at },
        {
          type: "message",
          seq,
          at,
          from: "person",
          text: frame.text,
          clientMessageId: frame.clientMessageId,
          ...(frame.type === "steer" ? { runId: frame.runId } : {}),
          ...(frame.thread === undefined ? {} : { thread: frame.thread }),
        },
      );
      return;
    }
    if (frame.type === "stop" && frame.runId !== undefined) {
      const runId = frame.runId;
      if (this.#state === "slow") return;
      // as soon as a real connection could answer: the run had finished before the stop reached it
      if (this.#state === "first") this.later(0, () => this.say({ type: "run_end", runId, outcome: "done", at: Date.now() }));
      else this.later(1400, () => this.say({ type: "run_end", runId, outcome: "stopped", at: Date.now() }));
    }
  }

  close(): void {
    this.readyState = 3;
    for (const timer of this.#timers) clearTimeout(timer);
  }

  later(ms: number, run: () => void): void {
    this.#timers.push(setTimeout(run, ms));
  }

  say(...frames: ServerFrame[]): void {
    if (this.readyState !== 1) return;
    for (const frame of frames) this.onmessage?.({ data: encodeServerFrame(frame) });
  }

  /** The connection opens and your pretend Sylo says what it holds. */
  open(): void {
    if (!this.#opens) {
      this.readyState = 3;
      this.onclose?.({ code: 1006 });
      return;
    }
    this.readyState = 1;
    this.protocol = "sylo";
    this.onopen?.({});
    const at = Date.now();
    const run = (runId: string, title: string, thread?: string): ServerFrame => ({
      type: "run_start",
      runId,
      title,
      at: at - 300_000,
      ...(thread ? { thread } : {}),
    });
    const waits = (runId: string, label?: string): ServerFrame => ({ type: "run_update", runId, state: "waiting", ...(label ? { label } : {}) });
    const says = (runId: string, label: string, site?: string): ServerFrame => ({
      type: "run_update",
      runId,
      state: "running",
      label,
      ...(site === undefined ? null : { site }),
    });
    const holds: ServerFrame[] =
      this.#state === "empty"
        ? []
        : this.#state === "import"
          ? [
              {
                type: "run_start",
                runId: "dev-import",
                title: "Adding memories from ChatGPT",
                at: at - 20_000,
                kind: "import",
                progress: 10,
                brief: "Bringing in the 48 facts you pasted, then filing them under the people and topics they belong to.",
              },
              { type: "run_step", runId: "dev-import", stepId: "kept", state: "done", label: "Brought in 48 facts", at: at - 15_000 },
              { type: "run_step", runId: "dev-import", stepId: "filing", state: "running", label: "Filing them", at: at - 5_000 },
            ]
          : this.#state === "marks"
            ? [
                { type: "run_start", runId: "dev-mouse", title: "MX Master 3S prices", at: at - 600_000, kind: "browser", emoji: "🖱️" },
                says("dev-mouse", "🖱️ **MX Master 3S** prices - got both shops", "amazon.com"),
                {
                  type: "run_end",
                  runId: "dev-mouse",
                  outcome: "done",
                  at: at - 300_000,
                  summary: "🖱️ **MX Master 3S** prices - got both shops",
                },
                { type: "run_start", runId: "dev-keys", title: "Keyboard reviews", at: at - 200_000, kind: "browser", emoji: "⌨️" },
                says("dev-keys", "🔔 **Reading** the reviews 🔔", "rtings.com"),
              ]
            : this.#state === "stills"
              ? [
                  { type: "run_start", runId: "dev-hand", title: "Hold seat on UA 837", at: at - 540_000, kind: "browser", emoji: "✈️" },
                  {
                    type: "run_update",
                    runId: "dev-hand",
                    state: "waiting",
                    handover: true,
                    site: "united.com",
                    label: "Sign in to hold the seat",
                    question: "united.com needs you to sign in.",
                  },
                  { type: "run_start", runId: "dev-flights", title: "Flights to Tokyo", at: at - 360_000, kind: "browser", emoji: "🛫" },
                  says("dev-flights", "Comparing fares", "google.com"),
                  { type: "run_start", runId: "dev-cars", title: "Used cars under $20,000", at: at - 180_000, kind: "browser", emoji: "🚗" },
                  says("dev-cars", "Reading the listings", "cars.com"),
                  { type: "run_start", runId: "dev-table", title: "Table at Lume for 7pm", at: at - 120_000, kind: "browser", emoji: "🍽️" },
                  says("dev-table", "Opening the page", "opentable.com"),
                  { type: "run_start", runId: "dev-checkin", title: "Check in for AC 881", at: at - 3_600_000, kind: "browser", emoji: "🧳" },
                  { type: "run_end", runId: "dev-checkin", outcome: "done", at: at - 3_000_000 },
                ]
              : this.#state === "queued"
                ? [
                    { type: "run_start", runId: "dev-going", title: "Reading Lisbon populations", at: at - 300_000, kind: "browser", emoji: "🌐" },
                    says("dev-going", "On en.wikipedia.org", "en.wikipedia.org"),
                    { type: "run_start", runId: "dev-queued", title: "Reading Oslo populations", at: at - 200_000, kind: "browser", emoji: "🌐" },
                    waits("dev-queued", "Waiting for the browser"),
                    { type: "run_start", runId: "dev-asking", title: "Booking Lume for 7pm", at: at - 100_000, kind: "browser", emoji: "🍽️" },
                    {
                      type: "run_update",
                      runId: "dev-asking",
                      state: "waiting",
                      site: "opentable.com",
                      label: "Asked you a question",
                      question: "Do you want the patio or a table inside?",
                    },
                  ]
                : this.#state === "hand"
                  ? [
                      { type: "run_start", runId: "dev-hand", title: "Booking Lume for 7pm Thursday", at: at - 240_000, kind: "browser", emoji: "🍽️" },
                      {
                        type: "run_update",
                        runId: "dev-hand",
                        state: "waiting",
                        handover: true,
                        site: "opentable.com",
                        label: "7:00 PM is open for two",
                        question: "Tap Reserve to finish, or tell me to go ahead.",
                      },
                      run("dev-run-2", "Finding a dentist near the office"),
                      says("dev-run-2", LABELS[0]),
                    ]
                  : this.#state === "needs"
                    ? [
                        run("dev-run-1", "Renewing Maya’s passport"),
                        waits("dev-run-1", "Which photo should I send?"),
                        run("dev-run-2", "Booking the dentist"),
                        waits("dev-run-2"),
                      ]
                    : [
                        run("dev-run-1", "Booking the dentist"),
                        waits("dev-run-1"),
                        run("dev-run-2", "Finding a dentist near the office"),
                        says("dev-run-2", this.#state === "resyncs" ? `Synced ${this.nth + 1} times` : LABELS[0]),
                        run("dev-run-3", "Planning the Lisbon weekend", SIDE),
                        says("dev-run-3", "Comparing four flights"),
                      ];
    // what a run wrote to the person, as a run's message does (client protocol, rule 172): it is in the run's activity
    const wrote: ServerFrame[] =
      this.#state === "needs" || this.#state === "hand" || this.#state === "queued" || this.#state === "stills" || this.#state === "empty"
        ? []
        : [
            {
              type: "message",
              seq: ++this.#seq,
              at: at - 90_000,
              from: "sylo",
              messageId: "dev-m-2",
              runId: "dev-run-2",
              text: "Three clinics have a Saturday morning slot: Bloor Dental at 9, Annex Smiles at 10:30 and Dr. Park at 11. Bloor is closest to the office.",
            },
          ];
    // a side thread's first message lists it, so the run's side chat is in the list as a session's would be
    const side: ServerFrame = {
      type: "message",
      seq: ++this.#seq,
      at: at - 60_000,
      from: "sylo",
      messageId: "dev-m-1",
      text: "On it. I’ll compare the flights.",
      thread: SIDE,
    };
    if (stills && this.#state === "stills") {
      // the stills the box would have sent, opened: one a minute old, the table task's not yet taken
      const meta = (ago: number) => ({ at: at - ago, w: 128, h: 256 });
      const { set } = useTaskThumbs.getState();
      set("dev-hand", stills.united, meta(4000));
      set("dev-flights", stills.google, meta(75_000));
      set("dev-cars", stills.cars, meta(2000));
      set("dev-checkin", stills.aircanada, meta(3_000_000));
    }
    this.say(
      { type: "welcome", minor: 3, latestSeq: this.#seq },
      { type: "presence", state: holds.length ? "working" : "idle", since: at },
      ...wrote,
      side,
      ...holds,
      {
        type: "pong",
      },
    );
    if (this.#state === "labels") {
      const next = (i: number) => {
        this.say(says("dev-run-2", LABELS[i % LABELS.length]));
        this.later(3000, () => next(i + 1));
      };
      this.later(3000, () => next(1));
    }
    if (this.#state === "import") {
      const bar = (percent: number): ServerFrame => ({ type: "run_update", runId: "dev-import", state: "running", progress: percent });
      this.later(2500, () => this.say(bar(55)));
      this.later(5000, () => this.say(bar(80)));
      this.later(7500, () =>
        this.say(
          { type: "run_step", runId: "dev-import", stepId: "filing", state: "done", label: "Filed: 6 people, 9 topics", at: Date.now() },
          { type: "run_end", runId: "dev-import", outcome: "done", at: Date.now() },
        ),
      );
    }
    if (this.#state === "done") {
      this.later(1200, () => this.say({ type: "run_end", runId: "dev-run-2", outcome: "done", at: Date.now() }));
      this.later(2400, () => this.say({ type: "run_end", runId: "dev-run-3", outcome: "failed", at: Date.now() }));
      this.later(3600, () => this.say({ type: "run_end", runId: "dev-run-1", outcome: "stopped", at: Date.now() }));
    }
    if (this.#state === "resyncs" && this.nth < 3) {
      // a re-sync as a dropped connection brings one: the store reconnects and your pretend Sylo says what it holds again
      this.later(6000, () => {
        this.readyState = 3;
        this.onclose?.({ code: 1006 });
      });
    }
    if (this.#state === "history" || this.#state === "resyncs") {
      this.later(1200, () => this.say({ type: "run_end", runId: "dev-run-1", outcome: "stopped", at: Date.now() }));
    }
    if (this.#state === "offline") {
      this.later(1500, () => {
        this.readyState = 3;
        this.onclose?.({ code: 1006 });
      });
    }
  }
}

const PAST_TITLES = [
  ["🧳", "Carry-on suitcases under $250"],
  ["🪥", "Electric toothbrush comparison"],
  ["🍝", "Cooking classes in the neighbourhood"],
  ["🛫", "Flights to Lisbon in March"],
  ["🧾", "Renewing the car insurance"],
  ["🎁", "Gift ideas for Mum"],
  ["🏨", "Hotels near the conference"],
  ["📚", "Reading list on urban design"],
] as const;

/**
 * The pretend journal behind `?runs=history`: forty-five finished tasks, five or so a day (a stopped one now and then) for ten days back,
 * read the way a real journal is: seven days a page (older days as a count, their entries asked for by day), a run's record by its id.
 */
export function pretendJournal(now: number): PastReads {
  const DAY = 86_400_000;
  const dayName = (at: number) => new Date(at).toISOString().slice(0, 10);
  const days: { day: string; entries: JournalEntry[] }[] = [];
  const records = new Map<string, RunDetail>();
  // new ids for each load of the page: a device that signs in has never told any of them (the banner remembers the ids it told)
  const load = now.toString(36);
  let n = 0;
  for (let back = 1; back <= 10; back++) {
    const entries: JournalEntry[] = [];
    for (let i = 0; i < (back % 2 ? 5 : 4); i++, n++) {
      const [emoji, title] = PAST_TITLES[n % PAST_TITLES.length]!;
      const endedAt = now - back * DAY + 3_600_000 * (9 + i);
      const runId = `dev-past-${load}-${n}`;
      const outcome = n % 9 === 4 ? "stopped" : "done";
      records.set(runId, {
        runId,
        title: n < PAST_TITLES.length ? title : `${title} (${n})`,
        emoji,
        startedAt: endedAt - 240_000,
        endedAt,
        outcome,
        brief: `Looking into: ${title.toLowerCase()}.`,
        steps: [{ id: "s1", state: "done", label: "Read what people say", at: endedAt - 120_000 }],
        summary: outcome === "done" ? "Here is what I found, ranked, with the reasons for each." : undefined,
      });
      entries.push({
        id: `dev-e-${n}`,
        at: endedAt,
        day: dayName(endedAt),
        kind: outcome === "done" ? "task.finished" : "task.stopped",
        ref: { run: runId },
      });
    }
    days.push({ day: dayName(now - back * DAY), entries });
  }
  return {
    list: async (before) => {
      const from = before === undefined ? 0 : days.findIndex((each) => each.day === before) + 1;
      const page = days.slice(from, from + 7);
      return { days: page.map((each) => ({ day: each.day, count: each.entries.length, notable: 0 })), more: from + 7 < days.length };
    },
    day: async (day) => ({ entries: days.find((each) => each.day === day)?.entries ?? [], more: false }),
    run: async (runId) => {
      const record = records.get(runId);
      if (record === undefined) throw new JournalRefusal("unknown");
      return record;
    },
  };
}

/** What the last pretend socket was sent, for a dev look from the page (`globalThis.__syloRunsDev()`); null with no pretend session. */
let lastSocket: PretendSocket | null = null;

let standing = false;

/**
 * Stands the pretend session up for `state` (`?runs=`), once per load of the page. Nothing happens outside the sample-data build, or with
 * a real chat, or for a name that isn't a state.
 */
export function standInRuns(state: string | undefined): void {
  if (!__DEV__ || !MOCK || standing || useSession.getState().chat !== undefined) return;
  const which = RUNS_DEV_STATES.find((each) => each === state);
  if (!which) return;
  standing = true;
  let opens = 0;
  const store = new ChatStore({
    url: "wss://stand-in.invalid/connect",
    token: () => Promise.resolve("stand-in"),
    socket: () => {
      const nth = opens++;
      const socket = new PretendSocket(which, nth);
      lastSocket = socket;
      // after the store has taken it: a connection opens a moment later, as a real one does (one that never opens fails every time)
      setTimeout(() => socket.open(), nth === 0 ? 30 : 300);
      return socket;
    },
  });
  (globalThis as { __syloRunsDev?: () => readonly ClientFrame[] }).__syloRunsDev = () => lastSocket?.sent ?? [];
  linkChat(store, "stand-in");
  linkRuns(store, Date.now, which === "history" || which === "resyncs" ? pretendJournal(Date.now()) : undefined);
  store.start();
}
