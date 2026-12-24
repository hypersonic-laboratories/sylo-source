// Rule 40 of the people spec as a property, not as cases: a sender that is blocked, or not admitted, is answered exactly as it would be otherwise, over any
// run of events, and what is kept of it is the same. Seeded random sequences over several days are run against a small mailbox that keeps what a person's Sylo
// keeps (./peers.ts) and decides each `peerPut` with the code a Sylo runs (`peerStore`, ./peer-store.ts): the same sequence with X blocked from the start, with
// X admitted, with X not admitted, and with X blocked and unblocked partway. X's answers must be the same in all of them, and so must whether a pass comes
// due (the count a device releases the secret by) and which of X's ids a pass reaches, through the chain's links too.
//
// The second property is the rule's stated residue. The receiver's shared totals are charged for an admitted sender's items and not for a blocked one's, so
// a THIRD account's answer can differ between the runs, and only where a shared total is the check that decides. The test names the checks it saw decide.
//
// The mailbox here is a model: it holds the rules of `#store`, `#block`, `#sweep` and `#pass` in a few lines each, with no SQL and no crypto. The same
// property is run through the real desk, with real seals and real opening passes, for fewer sequences, in ./peers.test.ts. A failure prints its seed.
import { describe, expect, it } from "vitest";
import {
  DAY_MS,
  type EnvelopeHeader,
  HOUR_CALLS,
  HOUR_MS,
  type PeersEpochs,
  type PeersLink,
  peerStore,
  reachable,
  SHARED_CHECKS,
  type StoreCheck,
  type StoreView,
  utcDay,
} from "./peer-store.ts";

const MINUTE = 60_000;
const START = 1_800_000_000_000;
const ME = new Uint8Array(32).fill(250);
/** The sender the property is about. Every other account is a number above it. */
const X = 0;

/** A small seeded generator (mulberry32): the same seed gives the same sequence on every machine. */
function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = state;
    mixed = Math.imul(mixed ^ (mixed >>> 15), mixed | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
  };
}

const accountOf = (who: number): Uint8Array => new Uint8Array(32).fill(who + 1);
const kidOf = (epoch: number): Uint8Array => new Uint8Array(32).fill(epoch);
function idOf(id: number): Uint8Array {
  const bytes = new Uint8Array(16);
  new DataView(bytes.buffer).setUint32(0, id);
  return bytes;
}

type Event =
  | {
      readonly do: "put";
      readonly who: number;
      readonly id: number;
      readonly life: number;
      readonly back: boolean;
      readonly junk?: "large" | "garbage" | "kid";
    }
  | { readonly do: "block" | "unblock"; readonly who: number }
  | { readonly do: "pass"; readonly secrets: "none" | "current" | "previous" | "both"; readonly cut: number }
  | { readonly do: "turn"; readonly linked: boolean }
  // X hands its line on or turns its card: the next pass that reads X's record makes X's contact moved, and walks none of X's ids from then on.
  | { readonly do: "xmove" }
  | { readonly do: "wait"; readonly ms: number }
  | { readonly do: "midnight" }
  | { readonly do: "self"; readonly known: boolean };

interface Entry {
  readonly sender: number;
  readonly id: number;
  readonly exp: number;
  readonly epoch: number;
  readonly size: number;
  held: boolean;
  kept: boolean;
  charged: boolean;
}

/** An envelope's size, by its id: in a heavy sequence most are the longest taken, so the bytes held are what fills; in a light one most are short. */
const sizeOf = (id: number, heavy: boolean): number => ((id % 8 === 0) === heavy ? 300 : 65_536);
const BYTES = new Uint8Array(65_537);

interface Row {
  readonly calls: readonly number[];
  readonly day: number;
  readonly items: number;
  readonly charged: number;
  readonly heard: number;
}

interface Said {
  readonly who: number;
  readonly answer: string;
  readonly check: StoreCheck | "self";
}

/** What a person's Sylo keeps of the route, and the rules it changes it by: `#store`, `#block`, `#sweep` and `#pass` of ./peers.ts, without storage. */
class Mailbox {
  now = START;
  readonly #entries = new Map<string, Entry>();
  readonly #rows = new Map<number, Row>();
  #totals = { day: utcDay(START), items: 0 };
  readonly #blocked = new Set<number>();
  readonly #admitted: Set<number>;
  readonly #pinned: ReadonlySet<number>;
  readonly #cardless: ReadonlySet<number>;
  readonly #heavy: boolean;
  readonly #epochs: { epoch: number; kid: Uint8Array; from: number }[] = [{ epoch: 1, kid: kidOf(1), from: START - 30 * DAY_MS }];
  /** The links a linked turn's head carries: the new epoch's secret opens the one before it (the crypto objects spec, rule 291). */
  readonly #links: PeersLink[] = [];
  /** Senders whose record now shows a handoff, not read yet; and senders a pass's read made moved. */
  readonly #moving = new Set<number>();
  readonly #moved = new Set<number>();
  /** How many ids a pass reached through a link, under no secret of their own epoch: what the runs did exercise. */
  linkedReaches = 0;
  #selfKnown: boolean = true;
  #swept = Number.NaN;

  constructor(options: {
    readonly admitted: readonly number[];
    readonly blocked: readonly number[];
    readonly pinned: ReadonlySet<number>;
    readonly cardless: ReadonlySet<number>;
    readonly heavy: boolean;
  }) {
    this.#admitted = new Set(options.admitted);
    for (const who of options.blocked) {
      this.#blocked.add(who);
    }
    this.#pinned = options.pinned;
    this.#cardless = options.cardless;
    this.#heavy = options.heavy;
  }

  #peers(): PeersEpochs {
    return { rotation: 0, epochs: this.#epochs };
  }

  #today(): { day: number; items: number } {
    const day = utcDay(this.now);
    return this.#totals.day === day ? this.#totals : { day, items: 0 };
  }

  #row(who: number): { readonly known: boolean; readonly calls: number[]; readonly day: number; readonly items: number; readonly charged: number } {
    const row = this.#rows.get(who);
    const day = utcDay(this.now);
    const today = row?.day === day;
    return {
      known: row !== undefined,
      calls: (row?.calls ?? []).filter((at) => at > this.now - HOUR_MS),
      day,
      items: today ? (row?.items ?? 0) : 0,
      charged: today ? (row?.charged ?? 0) : 0,
    };
  }

  #sweep(): void {
    if (this.#swept === this.now) {
      return;
    }
    this.#swept = this.now;
    for (const [key, entry] of this.#entries) {
      if (entry.exp <= this.now) {
        this.#entries.delete(key);
      }
    }
    const live = new Set([...this.#entries.values()].map((entry) => entry.sender));
    const quiet = [...this.#rows].filter(([who, row]) => row.heard <= this.now - HOUR_MS && row.day < utcDay(this.now) && !live.has(who));
    for (const [who] of quiet) {
      this.#rows.delete(who);
    }
  }

  /** What `#senderView` reads, and the flag beside it. */
  #view(who: number): StoreView {
    const row = this.#row(who);
    const entries = [...this.#entries.values()];
    const count = (of: (entry: Entry) => boolean): number => entries.filter(of).length;
    const bytes = (of: (entry: Entry) => boolean): number => entries.reduce((sum, entry) => sum + (of(entry) ? entry.size : 0), 0);
    // Every id counts as held, with its bytes, until its `exp`, whatever a pass did with it (from a review of 1.6).
    const own = (entry: Entry): boolean => entry.sender === who;
    const others = (entry: Entry): boolean => entry.sender !== who && entry.charged;
    return {
      production: false,
      account: ME,
      chain: "held",
      peers: this.#peers(),
      card: undefined,
      // Admitted: a test pair, or from 1.6 a contact neither moved nor changed (rule 38).
      hidden: this.#blocked.has(who) || !(this.#admitted.has(who) || this.#openable(who)),
      sender: {
        known: row.known,
        calls: row.calls,
        items: row.items,
        held: count(own),
        heldBytes: bytes(own),
        seen: (id) => this.#entries.has(`${who}:${new DataView(id.buffer).getUint32(0)}`),
      },
      others: { items: Math.max(0, this.#today().items - row.charged), held: count(others), heldBytes: bytes(others) },
      senders: this.#rows.size,
    };
  }

  #current(): number {
    return this.#epochs.reduce((best, each) => (each.from <= this.now && each.epoch > best ? each.epoch : best), 1);
  }

  put(event: Extract<Event, { do: "put" }>): Said {
    if (!this.#selfKnown) {
      // A Sylo that doesn't know whom it admits answers everyone `busy` and counts nothing.
      return { who: event.who, answer: "busy", check: "self" };
    }
    this.#sweep();
    const from = accountOf(event.who);
    const epoch = event.junk === "kid" ? 200 : Math.max(1, this.#current() - (event.back ? 1 : 0));
    const exp = this.now + event.life;
    const header: EnvelopeHeader | undefined =
      event.junk === "large" || event.junk === "garbage"
        ? undefined
        : { kid: kidOf(epoch), auth: false, ctx: { use: "peer-item", from, to: ME, id: idOf(event.id), at: this.now, exp } };
    const envelope = BYTES.subarray(0, event.junk === "large" ? 65_537 : sizeOf(event.id, this.#heavy));
    const outcome = peerStore(this.#view(event.who), from, envelope, header, this.now);
    const row = this.#row(event.who);
    let { items, charged } = row;
    if (outcome.taken !== undefined) {
      this.#entries.set(`${event.who}:${event.id}`, {
        sender: event.who,
        id: event.id,
        exp,
        epoch,
        size: envelope.length,
        held: true,
        kept: true,
        charged: outcome.charge,
      });
      items += 1;
      if (outcome.charge) {
        charged += 1;
        const today = this.#today();
        this.#totals = { day: today.day, items: today.items + 1 };
      }
    }
    if (outcome.counted) {
      this.#rows.set(event.who, { calls: [...row.calls, this.now].slice(-HOUR_CALLS), day: row.day, items, charged, heard: this.now });
    }
    const { answer } = outcome;
    return { who: event.who, answer: answer.answer === "refused" ? `refused/${answer.code}` : answer.answer, check: outcome.check };
  }

  /** `#block`: the envelopes go, what they charged is taken back, and nothing of the sender's own is touched. */
  block(who: number): void {
    this.#blocked.add(who);
    for (const entry of this.#entries.values()) {
      if (entry.sender === who) {
        entry.charged = false;
      }
    }
    const row = this.#rows.get(who);
    if (row !== undefined && row.charged > 0) {
      if (row.day === this.#today().day) {
        this.#totals = { day: row.day, items: Math.max(0, this.#today().items - row.charged) };
      }
      this.#rows.set(who, { ...row, charged: 0 });
    }
  }

  unblock(who: number): void {
    this.#blocked.delete(who);
  }

  /**
   * The count a device releases the secret by (`frame().openable`): the ids of a pinned sender no pass has reached, stored or not. A pass comes due only while it
   * is above 0, so it is part of what must be the same whichever way X's flag stands.
   */
  due(): number {
    this.#sweep();
    return [...this.#entries.values()].filter((entry) => entry.kept && this.#openable(entry.sender)).length;
  }

  #openable(who: number): boolean {
    return this.#pinned.has(who) && !this.#moved.has(who);
  }

  /** X's line hands on: Ben's Sylo learns it at the next pass that walks an id of X's, whose record it reads for every sender it walks. */
  move(who: number): void {
    this.#moving.add(who);
  }

  /** Whether a sender was made moved, for the trace of what is kept of it. */
  movedNow(who: number): boolean {
    return this.#moved.has(who);
  }

  /**
   * `#pass`: every id of a pinned sender no pass has reached, oldest first, until the secret goes after `cut` of them. An id is reached when the pass can have
   * the secret of its epoch, held or through the links (`reachable`, as `SyloKeys.peersReach` asks it), and nothing about it was stored decides that.
   */
  pass(secrets: "none" | "current" | "previous" | "both", cut: number): void {
    this.#sweep();
    const current = this.#current();
    const back = { none: [], current: [0], previous: [1], both: [0, 1] }[secrets];
    const held = new Set(back.map((by) => current - by));
    const walked = [...this.#entries.values()].filter((entry) => entry.kept && this.#openable(entry.sender));
    for (const entry of held.size === 0 ? [] : walked.slice(0, cut)) {
      if (this.#moving.has(entry.sender) || this.#moved.has(entry.sender)) {
        // The record read at this id shows the handoff: the contact is moved, and nothing more of it is walked.
        this.#moving.delete(entry.sender);
        this.#moved.add(entry.sender);
        continue;
      }
      if (this.#cardless.has(entry.sender)) {
        // No card to check it under: it waits for the record, unreached, and counts as held to its `exp` like every id.
      } else if (reachable(this.#peers(), this.#links, (epoch) => held.has(epoch), kidOf(entry.epoch))) {
        this.linkedReaches += held.has(entry.epoch) ? 0 : 1;
        entry.kept = false;
      }
    }
  }

  turn(linked: boolean): void {
    const epoch = this.#epochs.length + 1;
    this.#epochs.push({ epoch, kid: kidOf(epoch), from: this.now });
    if (linked) {
      this.#links.push({ epoch: epoch - 1, to: epoch });
    }
  }

  self(known: boolean): void {
    this.#selfKnown = known;
  }

  /** What is kept of one sender, as a text: the row, and each of its ids with what it counts as. Nothing here says what was charged. */
  kept(who: number): string {
    this.#sweep();
    const row = this.#rows.get(who);
    const ids = [...this.#entries.values()]
      .filter((entry) => entry.sender === who)
      .map((entry) => `${entry.id}:${entry.exp}:${entry.epoch}:${entry.size}:${entry.held ? 1 : 0}${entry.kept ? 1 : 0}`);
    return JSON.stringify([row === undefined ? null : [row.calls, row.day, row.items, row.heard], ids]);
  }
}

interface Plan {
  readonly events: readonly Event[];
  readonly helpers: readonly number[];
  readonly pinned: ReadonlySet<number>;
  readonly cardless: ReadonlySet<number>;
  readonly heavy: boolean;
}

const LIVES = [HOUR_MS, DAY_MS, 7 * DAY_MS] as const;

/**
 * A sequence of events over several days. `crowd` is how many accounts send beside X: with three, no shared total can be reached (4 senders hold at most 26214400
 * bytes and send at most 120 a day), so nothing but X's own state can decide X's answers; with many, the shared totals do decide.
 */
function plan(seed: number, crowd: number, steps: number): Plan {
  const random = seeded(seed);
  const pick = (below: number): number => Math.floor(random() * below);
  const chance = (p: number): boolean => random() < p;
  const helpers = Array.from({ length: crowd }, (_, n) => n + 1);
  const strangers = [900, 901, 902];
  const many = crowd > 3;
  const pinned = new Set<number>([...(chance(0.6) ? [X] : []), ...helpers.filter(() => chance(many ? 0.8 : 0.5))]);
  // A crowd of an even seed is mostly senders with a pin and no card yet: what they leave stays stored, unreached, and held to its `exp`.
  const cardless = new Set<number>(helpers.filter((who) => pinned.has(who) && chance(many && seed % 2 === 0 ? 0.85 : 0.15)));
  const events: Event[] = [];
  const sent = new Map<number, number[]>();
  let next = 1;
  const life = (long: number): number => (chance(long) ? 7 * DAY_MS : (LIVES[pick(LIVES.length)] ?? DAY_MS));
  const fresh = (who: number, long: number): Event => {
    const id = next;
    next += 1;
    sent.set(who, [...(sent.get(who) ?? []), id]);
    return { do: "put", who, id, life: life(long), back: chance(0.08) };
  };
  const again = (who: number): Event => {
    const ids = sent.get(who) ?? [];
    return ids.length === 0 ? fresh(who, 0.5) : { do: "put", who, id: ids[pick(ids.length)] ?? 1, life: life(0.5), back: false };
  };
  const repeat = (times: number, make: () => Event): Event[] => Array.from({ length: times }, make);
  /** What can come next, each with its share of the steps where few send and where many do, and the events it adds for one helper. */
  const kinds: readonly (readonly [few: number, crowded: number, add: (helper: number) => Event[]])[] = [
    [0.22, 0.22, () => [fresh(X, 0.6)]],
    [0.08, 0.08, () => [again(X)]],
    // A burst from X: enough new ids to pass its day's 30.
    [0.04, 0.04, () => repeat(pick(40) + 5, () => fresh(X, 0.8))],
    // One id sent again and again: past the hour's 120 calls.
    [
      0.01,
      0.01,
      () => {
        const one = again(X);
        return repeat(125, () => one);
      },
    ],
    [0.03, 0.03, () => [{ ...fresh(X, 0.5), junk: (["large", "garbage", "kid"] as const)[pick(3)] ?? "kid" }]],
    // The crowd sends in runs, so a day's 300 and the bytes everyone holds are reached.
    [0.2, 0.42, (helper) => repeat(many ? pick(25) + 1 : 1, () => fresh(helper, many ? 0.9 : 0.5))],
    [0.03, 0.01, (helper) => [again(helper)]],
    // The person blocks and unblocks OTHER accounts: never X, whose flag is what the runs differ in.
    [0.05, 0.02, (helper) => [{ do: chance(0.6) ? "block" : "unblock", who: chance(0.5) ? helper : (strangers[pick(strangers.length)] ?? 900) }]],
    [
      0.08,
      0.05,
      () => [
        { do: "pass", secrets: (["current", "current", "both", "previous", "none"] as const)[pick(5)] ?? "current", cut: chance(0.2) ? pick(6) : 100_000 },
      ],
    ],
    // Every other turn carries a link back, without drawing from the generator, so the sequences are the ones they were before links.
    [0.015, 0.005, () => [{ do: "turn", linked: next % 2 === 0 }]],
    [0.003, 0.001, () => [{ do: "xmove" }]],
    [0.092, 0.044, () => [{ do: "wait", ms: (pick(20) + 1) * MINUTE }]],
    [0.08, 0.03, () => [{ do: "wait", ms: (pick(9) + 1) * HOUR_MS }]],
    [0.03, 0.025, () => [{ do: "midnight" }]],
    [0.015, 0.005, () => [{ do: "wait", ms: (pick(3) + 1) * DAY_MS + pick(HOUR_MS) }]],
    // A read of the Sylo's own account fails, or goes stale, for a while.
    [0.025, 0.01, (helper) => [{ do: "self", known: false }, fresh(X, 0.5), fresh(helper, 0.5), { do: "wait", ms: 11 * MINUTE }, { do: "self", known: true }]],
  ];
  while (events.length < steps) {
    let roll = random();
    const helper = helpers[pick(helpers.length)] ?? 1;
    const chosen = kinds.find(([few, crowded]) => {
      roll -= many ? crowded : few;
      return roll < 0;
    });
    const add = (chosen ?? kinds.at(-1))?.[2];
    events.push(...(add === undefined ? [] : add(helper)));
  }
  return { events, helpers, pinned, cardless, heavy: seed % 2 === 0 };
}

/**
 * Days on which twelve senders with a pin and no card yet send 22 items, and X with no pin its day's 30, each with a week to live, with opening passes between. The
 * passes leave the twelve's items stored and unreached, each counting as held to its `exp`, so the bytes everyone holds are reached.
 */
function slowPlan(seed: number): Plan {
  const random = seeded(seed);
  const helpers = Array.from({ length: 12 }, (_, n) => n + 1);
  const events: Event[] = [];
  let next = 1;
  for (let day = 0; day < 6; day += 1) {
    const senders = [X, ...helpers].flatMap((who) => Array.from({ length: who === X ? 30 : 22 }, () => who));
    for (let at = senders.length - 1; at > 0; at -= 1) {
      const other = Math.floor(random() * (at + 1));
      [senders[at], senders[other]] = [senders[other] ?? X, senders[at] ?? X];
    }
    for (const [at, who] of senders.entries()) {
      events.push({ do: "put", who, id: next, life: 7 * DAY_MS, back: false });
      next += 1;
      if (at % 40 === 39) {
        events.push({ do: "pass", secrets: "current", cut: 100_000 });
      }
    }
    events.push({ do: "pass", secrets: "current", cut: 100_000 }, { do: "midnight" });
  }
  return { events, helpers, pinned: new Set(helpers), cardless: new Set(helpers), heavy: true };
}

interface Ran {
  readonly said: readonly Said[];
  /** The count a pass comes due by, after each event: the same in every run, or a pass would come due for X's ids in one run and not in another. */
  readonly due: readonly number[];
  /** How many ids passes reached through a link. */
  readonly linked: number;
  /** What is kept of X after each event. */
  readonly kept: readonly string[];
  /** The event each put of `said` was. */
  readonly steps: readonly number[];
}

/** One run of a plan. `flag` is how X stands: blocked from the start, admitted, not admitted, or blocked at one step and unblocked at a later one. */
// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: one case for each kind of event, in the order a plan names them
function run(
  made: Plan,
  flag: "blocked" | "plain" | "unadmitted" | { readonly block: number; readonly unblock: number },
  pinX: boolean = flag !== "unadmitted",
): Ran {
  // An unadmitted X has no pin: from 1.6 a contact neither moved nor changed is admitted (rule 38).
  const pinned = new Set([...made.pinned].filter((who) => who !== X || pinX));
  const box = new Mailbox({
    admitted: [...made.helpers, ...(flag === "unadmitted" ? [] : [X])],
    blocked: flag === "blocked" ? [X] : [],
    pinned,
    cardless: made.cardless,
    heavy: made.heavy,
  });
  const said: Said[] = [];
  const kept: string[] = [];
  const due: number[] = [];
  const steps: number[] = [];
  for (const [step, event] of made.events.entries()) {
    if (typeof flag === "object" && step === flag.block) {
      box.block(X);
    }
    if (typeof flag === "object" && step === flag.unblock) {
      box.unblock(X);
    }
    switch (event.do) {
      case "put":
        said.push(box.put(event));
        steps.push(step);
        break;
      case "block":
        box.block(event.who);
        break;
      case "unblock":
        box.unblock(event.who);
        break;
      case "pass":
        // A device releases the secret only while the count says a pass would come to something.
        if (box.due() > 0) {
          box.pass(event.secrets, event.cut);
        }
        break;
      case "turn":
        box.turn(event.linked);
        break;
      case "xmove":
        box.move(X);
        break;
      case "wait":
        box.now += event.ms;
        break;
      case "midnight":
        box.now = (utcDay(box.now) + 1) * DAY_MS + 1;
        break;
      default:
        box.self(event.known);
    }
    kept.push(`${box.kept(X)}${box.movedNow(X) ? " moved" : ""}`);
    due.push(box.due());
  }
  return { said, kept, due, steps, linked: box.linkedReaches };
}

const own = (ran: Ran): string[] => ran.said.filter((each) => each.who === X).map((each) => each.answer);

/** The first put two runs answered differently, or none. */
function firstDifference(a: Ran, b: Ran): number {
  return a.said.findIndex((each, at) => each.answer !== b.said[at]?.answer);
}

describe("a sender that is blocked, or not admitted, can't tell (the people spec, rule 40)", { timeout: 300_000 }, () => {
  /** One plan run every way X's flag can stand, each against the run where X is admitted: X's answers, what is kept of X, and everyone's answers. */
  function alike(seed: number, made: Plan): Ran {
    const plain = run(made, "plain");
    // An unadmitted X has no pin, so it is compared with a plain run whose X, in a test pair, has none either: the two differ in admission alone.
    const unpinned = made.pinned.has(X) ? run(made, "plain", false) : plain;
    const flips = seeded(seed + 10_000);
    const block = Math.floor(flips() * made.events.length);
    const others = [
      ["blocked from the start", run(made, "blocked"), plain],
      ["not admitted", run(made, "unadmitted"), unpinned],
      ["blocked and unblocked partway", run(made, { block, unblock: block + Math.floor(flips() * (made.events.length - block)) }), plain],
    ] as const;
    for (const [name, other, base] of others) {
      // X's own answers, call for call.
      expect(own(other), `seed ${seed}: ${name}, X's answers`).toEqual(own(base));
      // And what is kept of X after every event: its row, its ids, what each counts as.
      const at = other.kept.findIndex((each, step) => each !== base.kept[step]);
      expect(at === -1 ? "the same" : `step ${at}: ${other.kept[at]} / ${base.kept[at]}`, `seed ${seed}: ${name}, what is kept of X`).toBe("the same");
      // And whether a pass comes due, after every event: the count is of ids, stored or not.
      const differs = other.due.findIndex((each, step) => each !== base.due[step]);
      expect(differs === -1 ? "the same" : `step ${differs}: ${other.due[differs]} / ${base.due[differs]}`, `seed ${seed}: ${name}, a pass due`).toBe(
        "the same",
      );
      // With four senders no shared total is ever reached, so nobody else's answers differ either.
      expect(firstDifference(other, base), `seed ${seed}: ${name}, everyone's answers`).toBe(-1);
    }
    return plain;
  }

  it("is answered the same, and kept the same, over 240 random sequences of several days, whichever way its flag stands", () => {
    const reached = new Set<string>();
    let [puts, linked, moved] = [0, 0, 0];
    for (let seed = 1; seed <= 240; seed += 1) {
      const plain = alike(seed, plan(seed, 3, 420));
      puts += plain.said.length;
      linked += plain.linked;
      moved += plain.kept.at(-1)?.endsWith(" moved") === true ? 1 : 0;
      for (const each of plain.said.filter((said) => said.who === X)) {
        reached.add(each.check);
      }
    }
    // The sequences did reach what they are for: X was answered by every check of its own, its hour's, its day's and its held bytes among them. Its 270 held can't come
    // first: the 30 a day that make them leave no day in which a 271st is not the 31st (peer-store.test.ts holds that bound by its vectors).
    expect([...reached].sort()).toEqual(["envelope", "hour", "key", "seen", "self", "sender_bytes", "sender_day", "size", "taken"]);
    expect(puts).toBeGreaterThan(60_000);
    // And passes reached ids through a link, under the secret of a newer epoch alone, in runs that agreed on every one.
    expect(linked).toBeGreaterThan(20);
    // And X's contact was made moved by a pass's read of its record, in every run alike, in some of them.
    expect(moved).toBeGreaterThan(5);
  });

  /** One plan run with X blocked and with X admitted: the check that decided the first answer to differ, or none where every answer was the same. */
  function residue(name: string, made: Plan): StoreCheck | "self" | undefined {
    const [blocked, plain] = [run(made, "blocked"), run(made, "plain")];
    const at = firstDifference(blocked, plain);
    if (at === -1) {
      expect(blocked.kept, `${name}: what is kept of X`).toEqual(plain.kept);
      return undefined;
    }
    const [hidden, shown] = [blocked.said[at], plain.said[at]];
    const where = `${name}, put ${at}`;
    // Up to the first answer that differs, the same was kept of X in both runs.
    const before = blocked.steps[at] ?? 0;
    expect(blocked.kept.slice(0, before), `${where}: what was kept of X before it`).toEqual(plain.kept.slice(0, before));
    // The first answer to differ is never X's own: up to there X heard the same in both runs.
    expect(shown?.who, `${where}: whose answer differed first`).not.toBe(X);
    // It is a third account's, taken where X is blocked and told `busy` where X's items were charged, by a check that reads what the others charged.
    expect([hidden?.answer, shown?.answer], where).toEqual(["held", "busy"]);
    expect(hidden?.check, where).toBe("taken");
    expect(SHARED_CHECKS, where).toContain(shown?.check);
    return shown?.check;
  }

  it("shows through only where a shared total decides a third account's answer: the day's total and the bytes held, and no other check", () => {
    // 80 crowded sequences and 12 slow ones, where the day's 300 and the bytes everyone holds are what is reached. The 2700 held are the 300 a day over the
    // 9 UTC days an id can touch, so the day's total always comes first.
    const plans = [
      ...Array.from({ length: 80 }, (_, n) => ({ name: `seed ${n + 5001}`, made: plan(n + 5001, 16, 900) })),
      ...Array.from({ length: 12 }, (_, n) => ({ name: `slow seed ${n + 7001}`, made: slowPlan(n + 7001) })),
    ];
    const decided = plans.map(({ name, made }) => residue(name, made));
    const times = (check: StoreCheck): number => decided.filter((each) => each === check).length;
    // The residue, by name. The senders' table is not among them: a row is kept for a blocked sender as for any other, so it fills the same either way.
    expect([...new Set(decided.filter((each) => each !== undefined))].sort()).toEqual(["bytes_total", "day_total"]);
    expect(decided.filter((each) => each !== undefined).length).toBeGreaterThan(30);
    expect(times("day_total")).toBeGreaterThanOrEqual(5);
    expect(times("bytes_total")).toBeGreaterThanOrEqual(5);
  });
});
