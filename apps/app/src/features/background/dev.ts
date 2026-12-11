/**
 * DEV ONLY. A pretend session for the helpers icon and its sheet (`/chat?helpers=<state>`, the sample-data build only): src/core's real chat
 * store over a socket that never touches the network, linked exactly as a session links it (the chat's link and the runs' link), so every
 * frame, press and word goes through the code a signed-in person's does. The pretend Sylo answers the way the real one does: a stop ends the
 * helper stopped, words aimed at a helper come back acknowledged and listed in the chat, and the helper notes them in its log.
 *
 *   none    a conversation with nothing in the background: the icon at rest
 *   one     one helper working in the main chat
 *   three   three helpers working
 *   ask     two working and one asking which dinner (the question is in the chat too, as your Sylo's message); a side chat has one asking too
 *   done    two working, and one that finished: its result is in the chat and under Done
 *   step    one working, while the chat's own turn does something itself (checks the calendar): the header says its step, not the task's
 *   long    the same, with a step too long for the header's pill: it ends in an ellipsis, the pill never grows past its room
 *   away    one long errand that holds a key of its own, so its card says it keeps going while the person is away (client protocol, rule 1024)
 *
 * `&side=1` puts a side chat on screen ("Gift for Mom") that has helpers of its own, so a count there is its own and never the main chat's: the
 * main chat keeps its three in the background all the while. `&pace=0` holds the pretend Sylo's later beats off (a still picture).
 *
 * A real session always wins: with one, nothing here runs (and a shipped app has no sample-data switch at all, api/config.ts).
 */
import { decodeClientFrame, encodeServerFrame, OWN_SPEECH } from "@sylo/protocol/client/codec";
import { type ClientFrame, type ServerFrame, TASK_KEY_MINOR } from "@sylo/protocol/client/frames";

import { MOCK } from "@/api";
import type { SocketLike } from "@/core/chat/connection";
import { ChatStore } from "@/core/chat/store";
import { linkChat } from "@/features/chat/link";
import { useSideChats } from "@/features/sidechats/store";
import { linkRuns } from "@/features/things/run-link";
import { useSession } from "@/session/session";

export const HELPERS_DEV_STATES = ["none", "one", "three", "ask", "done", "tasks", "step", "long", "away", "runs"] as const;
export type HelpersDevState = (typeof HELPERS_DEV_STATES)[number];

const SIDE = "dev-side-gift";
const CALENDAR_ASK = "Am I free Friday afternoon?";
/** The turn's own step, and one too long for the pill. */
const CALENDAR_STEP = "Checking your calendar";
const LONG_STEP = "Comparing your calendar, your flight times and the hotel check-in windows for every night of the Lisbon trip";
const MIN = 60_000;

/** `kind` and `site` are what the run's record says of the step (client protocol, rule 635); `steer` and `told` are words that reached the run, not something it did. */
type Step = readonly [
  label: string,
  agoMs: number,
  state?: true | "failed",
  kind?: "search" | "read" | "memory" | "device" | "other" | "steer" | "told",
  site?: string,
  detail?: string,
];
type Plan = {
  readonly id: string;
  readonly title: string;
  readonly startedAgo: number;
  readonly steps: readonly Step[];
  readonly thread?: string;
  readonly progress?: number;
  readonly brief?: string;
  /** The run it works for: a helper, shown inside that one's steps. */
  readonly parent?: string;
  /** The emoji your Sylo picked for it (client protocol, rule 692). */
  readonly emoji?: string;
};

const FLIGHTS: Plan = {
  id: "dev-flights",
  title: "Finding flights to Lisbon",
  emoji: "✈️",
  startedAgo: 11 * MIN,
  steps: [
    ["I started looking at flights from SFO to Lisbon on Nov 6", 11 * MIN, undefined, "search"],
    ["I found 14 flights on TAP, United and Lufthansa", 9 * MIN],
    ["I dropped the 6 overnight flights", 5 * MIN],
    ["Two nonstops are under $600: TAP and United", 2 * MIN],
    ["I’m comparing baggage fees on the two nonstops", 40_000, true],
  ],
};
/** `tasks`: the same errand with a bar, a brief, a long record, a steer and what your Sylo passed on, and two helpers of its own. */
const TRIP: Plan = {
  ...FLIGHTS,
  progress: 60,
  brief: "Find a flight from SFO to Lisbon on Nov 6 under $600, and tell me which one to book.",
  steps: [
    ["I started looking at flights from SFO to Lisbon on Nov 6", 11 * MIN, undefined, "search"],
    ["I found 14 flights on TAP, United and Lufthansa", 10 * MIN],
    ["No overnight flights, and a window seat if there is one", 9.5 * MIN, undefined, "told"],
    ["I dropped the 6 overnight flights", 9 * MIN],
    ["I checked which airlines let you change the date", 8 * MIN],
    ["Only after 10am", 7 * MIN, undefined, "steer"],
    ["Two nonstops are under $600: TAP and United", 6 * MIN],
    ["I read the fare rules on both", 5 * MIN, undefined, "read", "tap.pt"],
    ["I checked the change fees on United", 4.8 * MIN, undefined, "read", "united.com"],
    ["I checked the change fees on TAP", 4.6 * MIN, undefined, "read", "flytap.com"],
    ["I confirmed both fares include a carry-on", 4.4 * MIN],
    ["I started a background task to compare baggage fees", 4 * MIN],
    ["I started a background task to check seat choices", 3 * MIN],
    ["I’m putting the two side by side", 40_000, true],
  ],
};
const BAGS: Plan = {
  id: "dev-bags",
  title: "Comparing baggage fees on TAP and United",
  startedAgo: 4 * MIN,
  parent: TRIP.id,
  steps: [
    ["I opened TAP’s baggage page", 3 * MIN, undefined, "read", "flytap.com"],
    ["TAP: first bag $35, second $60", 2 * MIN],
    ["I’m reading United’s page", 30_000, true, "read", "united.com"],
  ],
};
const SEATS: Plan = {
  id: "dev-seats",
  title: "Checking seat choices on both",
  startedAgo: 3 * MIN,
  parent: TRIP.id,
  steps: [
    ["I looked at the TAP seat map", 2 * MIN],
    ["Window seats on TAP are $18 each way", 90_000],
    ["Window seats on United are free at check-in", 40_000],
  ],
};
const HOTELS: Plan = {
  id: "dev-hotels",
  title: "Finding hotels in Alfama",
  emoji: "🏨",
  startedAgo: 10 * MIN,
  steps: [
    ["I started looking at hotels near Alfama for Nov 6 to 10", 10 * MIN],
    ["I found 9 places, and 4 are under $180 a night", 7 * MIN],
    ["I’m reading recent reviews of Hotel Santiago", 95_000, true, "read", "booking.com"],
  ],
};
const DINNER: Plan = {
  id: "dev-dinner",
  title: "Booking Saturday dinner",
  emoji: "🍽️",
  startedAgo: 7 * MIN,
  steps: [
    ["I started looking for a table for two on Saturday", 7 * MIN, undefined, "search"],
    ["I found 5 places with a table near Alfama", 3 * MIN],
    ["I’m checking which of them have a table I like", 50_000, true],
  ],
};
const VISA: Plan = {
  id: "dev-visa",
  title: "Checking the visa rules",
  startedAgo: 12 * MIN,
  steps: [
    ["I started checking if you need a visa for Portugal", 12 * MIN],
    ["I read the Portuguese government’s page for US passports", 9 * MIN, undefined, "read", "portugal.gov.pt"],
    ["I confirmed the 90-day rule", 6 * MIN],
  ],
};
const SCARF: Plan = {
  id: "dev-scarf",
  title: "Finding a green silk scarf",
  startedAgo: 4 * MIN,
  thread: SIDE,
  steps: [
    ["I started looking for green silk scarves under $80", 4 * MIN],
    ["I found 23 and kept the 6 that ship by Friday", 2 * MIN],
    ["I’m comparing prices on the six", 30_000, true],
  ],
};
const PRADO: Plan = {
  id: "dev-prado",
  title: "Booking a table at Prado",
  startedAgo: 8 * MIN,
  steps: [
    ["I opened Prado’s booking page", 8 * MIN, undefined, "read", "prado.pt"],
    ["Saturday at 9:00 shows no tables", 6 * MIN, "failed", "read", "prado.pt", "The page says no tables are available."],
    ["I tried Friday and Sunday too", 5 * MIN],
  ],
};
/** `runs`: a long task that finished with three steps along the way that did not work: its folded row stays quiet. */
const SHOPS: Plan = {
  id: "dev-shops",
  title: "Checking 20 shops for the blue kettle",
  startedAgo: 30 * MIN,
  steps: Array.from({ length: 20 }, (_, i): Step => {
    const ago = (30 - i) * MIN;
    return i === 4 || i === 9 || i === 13
      ? [`shop${i + 1}.example.com would not load`, ago, "failed", "read", `shop${i + 1}.example.com`]
      : [`I checked shop${i + 1}.example.com`, ago, undefined, "read", `shop${i + 1}.example.com`];
  }),
};
/** `runs`: a long task that ended where its steps stopped working: the one row drawn failed. */
const RENEW: Plan = {
  id: "dev-renew",
  title: "Renewing the bookshelf loans",
  startedAgo: 20 * MIN,
  steps: [
    ...Array.from({ length: 9 }, (_, i): Step => [`I read page ${i + 1} of your loans`, (20 - i) * MIN, undefined, "read", "loans.example.com"]),
    ["The renew button gave an error", 10 * MIN, "failed", "read", "loans.example.com", "The page said the loans can't be renewed online."],
    ["The renew button failed again", 9 * MIN, "failed", "read", "loans.example.com"],
  ],
};
/** `tasks`: one the person stops a moment after the page opens, to see a stopped task's detail. */
const REVIEWS: Plan = {
  id: "dev-reviews",
  title: "Reading reviews of Hotel Santiago",
  startedAgo: 6 * MIN,
  steps: [
    ["I’m searching the web for “Hotel Santiago Alfama reviews”", 5 * MIN, undefined, "search"],
    ["I’m reading tripadvisor.com", 3 * MIN, undefined, "read", "tripadvisor.com"],
    ["I’m reading booking.com", 20_000, true, "read", "booking.com"],
  ],
};
const WRAP: Plan = {
  id: "dev-wrap",
  title: "Looking for gift wrap",
  startedAgo: 3 * MIN,
  thread: SIDE,
  steps: [
    ["I started looking for wrapping paper that matches", 3 * MIN],
    ["I’m reading reviews of two paper shops", 20_000, true],
  ],
};
const CARD: Plan = {
  id: "dev-card",
  title: "Writing a card for Mom",
  startedAgo: 3 * MIN,
  thread: SIDE,
  steps: [
    ["I started a few lines for a card", 3 * MIN],
    ["I’m trying three short endings", 15_000, true],
  ],
};

const ASK_TEXT = "Dinner on Saturday: I can get 7:30 at Taberna da Rua das Flores or 9:00 at Prado. Which would you like?";
const SCARF_ASK = "Two I like: the emerald silk at $64 or the sage at $52. Which one for Mom?";
const VISA_RESULT =
  "You don’t need a visa. A US passport gets you 90 days in Portugal without one.\n\nNotes:\n- Your passport has to be valid for 3 months past the day you leave.\n- The 90 days count across the whole Schengen area, so earlier trips this year add up.\n\nNext steps:\n- Check the date on your passport.";

const VISA_DEBRIEF =
  "I checked Portugal’s rules for a US passport. You don’t need a visa for up to 90 days, and your passport only has to be valid for 3 months past your trip, so you’re all set.";
const PRADO_DEBRIEF =
  "Prado had no tables on Saturday, and none on Friday or Sunday either, so I couldn’t book it. Nothing was charged. I can try another place.";

const TRIP_ASK =
  "Plan my Lisbon trip for Nov 6 to 10. Find a flight under $600, a hotel near Alfama and a table for Saturday dinner, and check whether I need a visa.";
const TRIP_REPLY = "On it. I’ve started a few background tasks to take these on, and I’ll stay right here with you.";
const GIFT_ASK = "Find a silk scarf for Mom under $80. Something green.";
const GIFT_REPLY = "On it. I’ll look at a few shops and tell you what I find.";

/** Who is working in each chat, by state. The main chat's keep going while a side chat is on screen. */
function plans(state: HelpersDevState): { readonly main: readonly Plan[]; readonly side: readonly Plan[] } {
  switch (state) {
    case "none":
      return { main: [], side: [] };
    case "one":
    case "step":
    case "long":
      return { main: [FLIGHTS], side: [SCARF] };
    case "three":
      return { main: [FLIGHTS, HOTELS, DINNER], side: [SCARF, WRAP, CARD] };
    case "ask":
      return { main: [FLIGHTS, HOTELS, DINNER], side: [SCARF, WRAP] };
    case "done":
      return { main: [FLIGHTS, HOTELS, VISA], side: [SCARF, WRAP] };
    case "away":
      return { main: [TRIP], side: [] };
    case "runs":
      return { main: [SHOPS, RENEW], side: [] };
    case "tasks":
      return { main: [TRIP, BAGS, SEATS, HOTELS, DINNER, PRADO, VISA, REVIEWS], side: [{ ...SCARF, progress: 45 }, WRAP] };
  }
}

class PretendSocket implements SocketLike {
  readyState = 0;
  protocol = "";
  onopen: SocketLike["onopen"] = null;
  onmessage: SocketLike["onmessage"] = null;
  onclose: SocketLike["onclose"] = null;
  onerror: SocketLike["onerror"] = null;
  readonly sent: ClientFrame[] = [];
  #seq = 0;
  readonly #timers: ReturnType<typeof setTimeout>[] = [];
  readonly #state: HelpersDevState;
  readonly #still: boolean;

  constructor(state: HelpersDevState, still: boolean) {
    this.#state = state;
    this.#still = still;
  }

  send(data: string): void {
    const decoded = decodeClientFrame(data);
    if (!decoded.ok) return;
    const frame = decoded.frame;
    this.sent.push(frame);
    // the connection pings an idle socket and takes silence for a dead one: answer, as the runtime does
    if (frame.type === "ping") {
      this.say({ type: "pong" });
      return;
    }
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
      if (frame.type === "steer") {
        const runId = frame.runId;
        this.later(900, () => {
          this.say({ type: "run_step", runId, stepId: `steer-${seq}`, state: "done", label: frame.text, at, kind: "steer" });
          // an answer to a question: it goes on working
          this.say({ type: "run_update", runId, state: "running" });
        });
      }
      return;
    }
    if (frame.type === "stop" && frame.runId !== undefined) {
      const runId = frame.runId;
      this.later(1200, () => this.say({ type: "run_end", runId, outcome: "stopped", at: Date.now() }));
    }
  }

  close(): void {
    this.readyState = 3;
    for (const timer of this.#timers) clearTimeout(timer);
  }

  /** The network blinks: the socket dies under the connection, which reconnects and has its history replayed. */
  drop(): void {
    if (this.readyState !== 1) return;
    this.close();
    this.onclose?.({ code: 1006 });
  }

  later(ms: number, run: () => void): void {
    if (this.#still) return;
    this.#timers.push(setTimeout(run, ms));
  }

  say(...frames: ServerFrame[]): void {
    if (this.readyState !== 1) return;
    // written as a session that speaks this build's capabilities gets it, so a member a capability carries (an end's reason) reaches the page
    for (const frame of frames) this.onmessage?.({ data: encodeServerFrame(frame, OWN_SPEECH) });
  }

  #person(text: string, at: number, thread?: string): ServerFrame {
    return { type: "message", seq: ++this.#seq, at, from: "person", text, clientMessageId: `dev-p-${this.#seq}`, ...(thread ? { thread } : {}) };
  }

  #sylo(text: string, at: number, extra: { runId?: string; thread?: string } = {}): ServerFrame {
    return { type: "message", seq: ++this.#seq, at, from: "sylo", text, messageId: `dev-m-${this.#seq}`, ...extra };
  }

  #run(p: Plan, now: number, waiting: boolean): ServerFrame[] {
    const frames: ServerFrame[] = [
      {
        type: "run_start",
        runId: p.id,
        title: p.title,
        at: now - p.startedAgo,
        ...(p.thread ? { thread: p.thread } : {}),
        ...(p.progress === undefined ? {} : { progress: p.progress }),
        ...(p.brief === undefined ? {} : { brief: p.brief }),
        ...(p.parent === undefined ? {} : { parent: p.parent }),
        ...(p.emoji === undefined ? {} : { emoji: p.emoji }),
      },
      ...p.steps.map(
        ([label, ago, running, kind, site, detail]): ServerFrame => ({
          type: "run_step",
          runId: p.id,
          stepId: `${p.id}-${label.length}-${ago}`,
          state: running === "failed" ? "failed" : running ? "running" : "done",
          label,
          at: now - ago,
          ...(kind === undefined ? {} : { kind }),
          ...(site === undefined ? {} : { site }),
          ...(detail === undefined ? {} : { detail }),
        }),
      ),
    ];
    if (waiting)
      frames.push({ type: "run_update", runId: p.id, state: "waiting", label: "Waiting for you", ...(p.id === DINNER.id ? { question: ASK_TEXT } : {}) });
    return frames;
  }

  open(): void {
    this.readyState = 1;
    this.protocol = "sylo";
    this.onopen?.({});
    const now = Date.now();
    const { main, side } = plans(this.#state);
    const asking = this.#state === "ask" || this.#state === "tasks";
    const frames: ServerFrame[] = [
      this.#state === "away"
        ? { type: "welcome", minor: TASK_KEY_MINOR, serverMinor: TASK_KEY_MINOR, latestSeq: 0 }
        : { type: "welcome", minor: 3, latestSeq: 0 },
      this.#person(TRIP_ASK, now - 12 * MIN),
      this.#sylo(TRIP_REPLY, now - 12 * MIN + 4000),
      // a side chat is listed by its first message
      this.#person(GIFT_ASK, now - 5 * MIN, SIDE),
      this.#sylo(GIFT_REPLY, now - 5 * MIN + 3000, { thread: SIDE }),
    ];
    for (const p of main) frames.push(...this.#run(p, now, asking && p.id === DINNER.id));
    for (const p of side) frames.push(...this.#run(p, now, asking && p.id === SCARF.id && this.#state === "ask"));
    // the key lasts 31 days from when it was signed, a few minutes ago
    if (this.#state === "away")
      frames.push({ type: "task_key", state: "held", task: "AAECAwQFBgcICQoLDA0ODw", run: TRIP.id, until: now + 31 * 86_400_000 - 5 * MIN });
    if (asking) frames.push(this.#sylo(ASK_TEXT, now - 50_000, { runId: DINNER.id }));
    if (this.#state === "ask") frames.push(this.#sylo(SCARF_ASK, now - 40_000, { runId: SCARF.id, thread: SIDE }));
    if (this.#state === "step" || this.#state === "long") {
      // the chat's own turn, at a step of its own: the person asked something it does itself
      // a step is never replayed: it comes once the sync is over (the pong), as a live one does
      frames.push(
        this.#person(CALENDAR_ASK, now - 6000),
        { type: "presence", state: "thinking", since: now - 5000 },
        { type: "pong" },
        { type: "step", stepId: "dev-calendar", state: "running", kind: "other", label: this.#state === "long" ? LONG_STEP : CALENDAR_STEP },
      );
    } else frames.push({ type: "presence", state: main.length + side.length ? "working" : "idle", since: now }, { type: "pong" });
    this.say(...frames);
    // and once more a beat later, live, whatever the sync made of the first (a still page too: it is the state itself, not a later beat)
    if (this.#state === "step" || this.#state === "long")
      this.#timers.push(
        setTimeout(
          () => this.say({ type: "step", stepId: "dev-calendar", state: "running", kind: "other", label: this.#state === "long" ? LONG_STEP : CALENDAR_STEP }),
          1200,
        ),
      );
    if (this.#state === "runs")
      this.later(500, () =>
        this.say(
          { type: "run_end", runId: SHOPS.id, outcome: "done", at: Date.now(), summary: "Two shops have it under $40." },
          // the week's Sparks refused its call: its card says so, as the chat does
          { type: "run_end", runId: RENEW.id, outcome: "failed", at: Date.now(), reason: "sparks_out" },
        ),
      );
    if (this.#state === "done" || this.#state === "tasks") {
      // the finished one lands in Done a moment after the page opens, with what it found written in the chat
      this.later(500, () => {
        this.say(this.#sylo(VISA_RESULT, Date.now(), { runId: VISA.id }), {
          type: "run_end",
          runId: VISA.id,
          outcome: "done",
          at: Date.now(),
          summary: "No visa needed for 90 days.",
          debrief: VISA_DEBRIEF,
        });
        if (this.#state === "tasks") {
          this.say({ type: "run_end", runId: PRADO.id, outcome: "failed", at: Date.now(), debrief: PRADO_DEBRIEF });
          this.say({ type: "run_end", runId: REVIEWS.id, outcome: "stopped", at: Date.now() });
        }
      });
    }
  }
}

let lastSocket: PretendSocket | null = null;
let opened = 0;
let standing = false;

/**
 * Stands the pretend session up for `state` (`?helpers=`), once per load of the page. Nothing happens outside the sample-data build, or with a real
 * chat, or for a name that isn't a state. `side`: puts the side chat on screen once it is listed.
 */
export function standInHelpers(state: string | undefined, options: { side?: boolean; still?: boolean } = {}): void {
  if (!__DEV__ || !MOCK || standing || useSession.getState().chat !== undefined) return;
  const which = HELPERS_DEV_STATES.find((each) => each === state);
  if (!which) return;
  standing = true;
  const store = new ChatStore({
    url: "wss://stand-in.invalid/connect",
    token: () => Promise.resolve("stand-in"),
    socket: () => {
      const socket = new PretendSocket(which, options.still === true);
      lastSocket = socket;
      opened += 1;
      setTimeout(() => socket.open(), 30);
      return socket;
    },
  });
  const dev = () => lastSocket?.sent ?? [];
  // `__syloHelpersDev.drop()` forces a reconnect, as a phone's network blinking does; `.opened()` counts the sockets the connection has made
  (globalThis as { __syloHelpersDev?: typeof dev & { drop: () => void; opened: () => number } }).__syloHelpersDev = Object.assign(dev, {
    drop: () => lastSocket?.drop(),
    opened: () => opened,
  });
  linkChat(store, "stand-in");
  linkRuns(store);
  store.start();
  if (options.side) {
    // the side chat is listed by its first message: it goes on screen as soon as it is
    const unsub = useSideChats.subscribe((s) => {
      if (!s.threads.some((t) => t.id === SIDE)) return;
      unsub();
      useSideChats.getState().open(SIDE);
    });
  }
}
