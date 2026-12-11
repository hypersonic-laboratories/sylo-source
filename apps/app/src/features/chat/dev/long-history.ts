/**
 * Dev states for a very long conversation (/chat?state=long-history, ?state=long-history-side; the sample-data build only): the real chat store on
 * a pretend Sylo that holds thousands of messages of mixed shapes (short and long, lists, pictures, replies, reactions) in the main thread and in one
 * side chat, and answers as the edge does: the latest 200 in the sync (rule 39), a page around a message (rules 387 to 395), a search (rules 509 to
 * 517), and a turn that streams a reply when you write. `?size=3200` sets how many messages each thread holds; `?keep=200` how many the chat keeps drawn far from the ends (the app keeps 1,500); `?delay=60` the milliseconds every
 * answer takes. `globalThis.__syloLong` holds the numbers a run wants: the frames asked, the bytes sent, and the pretend Sylo to write with.
 */
import { type ClientFrame, PROTOCOL_MINOR, type ServerFrame } from "@sylo/protocol/client/frames";
import { findIn, searchTerms, searchWords } from "@sylo/protocol/client/search";
import { MOCK } from "@/api";
import { openCache, readCached, shelfNamed, writeCached } from "@/core/cache/cache";
import type { CacheSealer } from "@/core/cache/sealed-cache";
import { ChatStore } from "@/core/chat/store";
import { keepChat, readKeptChat } from "@/core/chat/use-chat";
import { type PretendSocket, PretendSylo } from "@/features/mepedia/noted/pretend";
import { useSideChats } from "@/features/sidechats/store";
import { pretendJournal } from "@/features/things/dev-runs";
import { isKeptRuns, RUNS_SLOT, type RunKeeper } from "@/features/things/kept-runs";
import { linkRuns } from "@/features/things/run-link";
import { useSession } from "@/session/session";

import { linkChat } from "../link";
import { openMessage } from "../open-message";
import { useSearchOpen } from "../search/open-search";
import { useChat } from "../store";
import { probeOf, startProbe } from "./list-probe";
import { LUMP_SIZE, LUMP_STATE, linkAsTheAppDoes, runStress, STRESS_SIZE, STRESS_STATE, stressLines } from "./stress";
import { arrivalText, personText, rng, sameLine, syloText, words } from "./talk-text";

/** How long (ms) after you write the pretend Sylo's first words come (the typing dots show until then): `?lead=4000` keeps the dots up for a send made while they show. */
export const lead = { ms: 400 };

/**
 * `long-history-probe`: `long-history` with the list probe on (./list-probe.ts, for scripts/history-stress), for a phone, where the address carries no `?probe=1`.
 * The probe is on for any long state asked `?probe=1`. `__syloLong.burst` and `.outage` are the rig's arrivals and its dropped connection.
 */
export const PROBE_STATE = "long-history-probe";
/**
 * `long-history-probe-tall` / `-picture`: the probe state with a real-shaped end, for what the uniform rows hide (a swipe to reply or a jump to the latest on the newest message):
 * `tall` ends on an answer of several screens (a long text, a list, a code block), `picture` on a picture the person sent. The pretend Sylo's own script (probeScript) is the probe state's only.
 */
export const TAIL_STATES = ["long-history-probe-tall", "long-history-probe-picture"] as const;
const isProbe = (state: string) => state === PROBE_STATE || TAIL_STATES.some((each) => each === state);

export const LONG_DEV_STATES = [
  "long-history",
  "long-history-side",
  "long-history-keep",
  "long-history-open",
  "long-history-paced",
  "long-history-relaunch",
  PROBE_STATE,
  ...TAIL_STATES,
  STRESS_STATE,
  LUMP_STATE,
] as const;
/**
 * `long-history-paced`: a device's first sync as a network brings it, the frames in pieces (`?pace=4,8`: this many frames every this many
 * milliseconds; a phone takes 4 every 8, the sync of 215 frames in about 0.45 s) instead of all in the one turn of the loop the stand-in
 * otherwise answers in, and the account's finished tasks read back from the journal. A log line (`ND n`) says each time the chat's rows change, for counting how often the screen is asked to move.
 */
const PACED = { frames: 4, ms: 8 };
/**
 * `long-history-relaunch`: the paced state on a device that ran it before: the chat it kept (core/cache) shows at once and the sync brings only
 * what is newer. The sample build has no device keys, so its cache is sealed by a stand-in that only marks the bytes (sample data, never a person's).
 */
const RELAUNCH = "long-history-relaunch";
/** The relaunch state's journal is the same day's on every launch, as a real one is: the same runs, not new ones each time. */
const startOfToday = () => new Date().setHours(0, 0, 0, 0);
const sampleSealer: CacheSealer = {
  owner: "sample",
  seal: (_slot, plaintext) => plaintext.slice(),
  open: (_slot, envelope) => envelope.slice(),
};
/** `long-history-open`: a link to this message (seq of the main chat, far from both ends) is followed four seconds after the chat is on screen. */
const OPEN_SEQ = 1400;

const DAY = 24 * 3600 * 1000;
/** The phrase planted deep in each thread, for the search checks. */
export const PLANTED = "zebra-quartz marmalade";
const SIDE = "side-1";
const MAX_AROUND_TEXT = 16_000;
const MAX_LOOK = 2000;
const MAX_HITS = 30;

type Line = {
  seq: number;
  at: number;
  from: "person" | "sylo";
  text: string;
  id: string;
  turn?: string;
  thread?: string;
  replyTo?: string;
  image?: { w: number; h: number };
  reaction?: string;
};

/** An answer taller than a phone screen several times over: prose, a list, a code block, prose again. */
function tallAnswer(): string {
  const random = rng(11);
  const para = (n: number) => `${words(random, n)}.`;
  return [
    `## ${words(random, 4)}`,
    para(180),
    `- ${words(random, 14)}\n- ${words(random, 14)}\n- ${words(random, 14)}\n- ${words(random, 14)}`,
    para(220),
    `\`\`\`\n${Array.from({ length: 18 }, () => words(random, 9)).join("\n")}\n\`\`\``,
    para(260),
    para(200),
  ].join("\n\n");
}

/** `each` messages in the main thread and in the side chat, interleaved in blocks of 40, oldest first, numbered from 1. */
export function makeLines(each: number, now: number): Line[] {
  const random = rng(7);
  const lines: Line[] = [];
  const counts = { main: 0, side: 0 };
  const total = each * 2;
  for (let n = 0; n < total; n++) {
    const side = Math.floor(n / 40) % 2 === 1;
    const key = side ? "side" : "main";
    const index = counts[key];
    if (index >= each) continue;
    counts[key] += 1;
    const from = index % 2 === 0 ? "person" : "sylo";
    let text = from === "person" ? personText(random) : syloText(random);
    if (index === 300) text = `${side ? `${PLANTED} is what the florist said.` : `Remember the ${PLANTED} thing for the party.`} ${text}`;
    const line: Line = {
      seq: lines.length + 1,
      at: now - 120 * DAY + n * ((120 * DAY) / total),
      from,
      text,
      id: from === "person" ? `c-${n}` : `m-${n}`,
      ...(side ? { thread: SIDE } : {}),
    };
    if (from === "person" && random() < 0.1 && index > 4) {
      const back = lines.filter((l) => l.thread === line.thread && l.from === "sylo").at(-1 - Math.floor(random() * 3));
      if (back !== undefined) line.replyTo = back.id;
    }
    if (from === "person" && random() < 0.04) line.image = { w: 800 + Math.floor(random() * 800), h: 600 + Math.floor(random() * 1000) };
    if (from === "person" && random() < 0.08) line.reaction = random() < 0.5 ? "❤️" : "👍";
    lines.push(line);
  }
  return lines;
}

/** `?same=1`: `each` messages of the main thread only, the words a Remote thread asked `?same=1` holds too (./talk-text.ts), so the two screens' costs compare. */
function sameLines(each: number, now: number): Line[] {
  return Array.from({ length: each }, (_, index) => {
    const { from, text } = sameLine(index);
    return { seq: index + 1, at: now - 120 * DAY + index * ((120 * DAY) / each), from, text, id: from === "person" ? `c-${index}` : `m-${index}` };
  });
}

function frameOf(line: Line): ServerFrame {
  if (line.from === "sylo")
    return {
      type: "message",
      seq: line.seq,
      at: line.at,
      from: "sylo",
      text: line.text,
      messageId: line.id,
      ...(line.turn === undefined ? {} : { turn: line.turn }),
      ...(line.thread === undefined ? {} : { thread: line.thread }),
    };
  return {
    type: "message",
    seq: line.seq,
    at: line.at,
    from: "person",
    text: line.text,
    clientMessageId: line.id,
    ...(line.thread === undefined ? {} : { thread: line.thread }),
    ...(line.replyTo === undefined ? {} : { replyTo: { messageId: line.replyTo } }),
    ...(line.image === undefined
      ? {}
      : {
          attachments: [
            { id: `a-${line.seq}`, kind: "image" as const, name: `photo-${line.seq}.jpg`, mime: "image/jpeg", size: 120_000, w: line.image.w, h: line.image.h },
          ],
        }),
  };
}

const codePoints = (text: string) => Array.from(text).length;

/**
 * The window of rules 389 to 391: the thread's messages around `seq`, each side grown outward by whole messages while the words fit; without
 * `seq` (rule 1074), the thread's newest `before` messages.
 */
function around(lines: readonly Line[], seq: number | undefined, thread: string | undefined, before: number, after: number) {
  const mine = lines.filter((l) => l.thread === thread);
  const at = seq === undefined ? mine.length - 1 : mine.findIndex((l) => l.seq === seq);
  if (at < 0) return undefined;
  const earlier = mine.slice(Math.max(0, at - (seq === undefined ? before - 1 : before)), at).reverse();
  const later = mine.slice(at + 1, at + 1 + after);
  let room = MAX_AROUND_TEXT - codePoints(mine[at].text);
  let b = 0;
  let a = 0;
  let growB = true;
  let growA = true;
  const takes = (l: Line | undefined) => {
    if (l === undefined || codePoints(l.text) > room) return false;
    room -= codePoints(l.text);
    return true;
  };
  while (growB || growA) {
    growB = growB && takes(earlier[b]);
    b += growB ? 1 : 0;
    growA = growA && takes(later[a]);
    a += growA ? 1 : 0;
  }
  return { messages: [...earlier.slice(0, b).reverse(), mine[at], ...later.slice(0, a)], moreBefore: at - b > 0, moreAfter: at + 1 + a < mine.length };
}

export type LongRun = {
  /** Date.now() when the pretend Sylo stood up: `asked[].at` counts from it. */
  started: number;
  sylo: PretendSylo;
  /** Every frame the app sent, with when (ms since the page loaded) and, for a page or a search, how many bytes answered it. */
  asked: { at: number; frame: ClientFrame; bytes?: number; messages?: number }[];
  lines: Line[];
  /** Your Sylo writes `text` into the thread as a streamed reply, `words` at a time every `every` ms. */
  stream: (text: string, thread?: string) => void;
  /** A message of the person's, written elsewhere. */
  said: (text: string, thread?: string) => void;
  /** How many rows the chat on screen holds. */
  items: () => number;
  /** What a link or a fact's source does: opens the message at `seq` in context. */
  open: (seq: number, thread?: string, quote?: string) => void;
  /** Opens the search with `query` in its field. */
  search: (query: string) => void;
  /** Puts a chat on screen: a side chat by its id, the main chat with none. */
  show: (thread?: string) => void;
  /** `n` messages from your Sylo arrive, one every `every` ms (as they would live, each its own frame), in the main chat or `thread`; resolves after the last. */
  burst: (n: number, every: number, thread?: string) => Promise<void>;
  /** The connection drops now, `missed` messages are written meanwhile (the app is told of none), and it can reconnect only after `ms`: a sync then brings what it missed. */
  outage: (ms: number, missed: number, thread?: string) => Promise<void>;
};

let standing = false;

/** The frames of a long answer (a sync) go out `frames` at a time, `ms` apart, in order, and whatever is said meanwhile waits behind them. */
/** Bytes the stand-in has sent, for the launch measurements' "bytes before first paint" (the ND log). */
const sent = { bytes: 0 };

function paced(socket: PretendSocket, { frames, ms }: { frames: number; ms: number }): void {
  const raw = socket.say.bind(socket);
  const say = (...out: ServerFrame[]) => {
    for (const frame of out) sent.bytes += JSON.stringify(frame).length;
    raw(...out);
  };
  const queue: ServerFrame[] = [];
  let draining = false;
  const tick = () => {
    say(...queue.splice(0, frames));
    draining = queue.length > 0;
    if (draining) setTimeout(tick, ms);
  };
  socket.say = (...sent) => {
    if (queue.length === 0 && sent.length <= frames) return say(...sent);
    queue.push(...sent);
    if (draining) return;
    draining = true;
    setTimeout(tick, ms);
  };
}

/**
 * `long-history-probe` on a phone: the pretend Sylo's own script, which the device script (scripts/history-stress/android.py) follows by its `HP phase` lines:
 * `prep` (the device moves the list), then `start`, what happens, `end`. At each end it logs the rows against its own lines (`HP int`).
 */
function probeScript(run: LongRun): void {
  const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
  const phase = (name: string, what: string) => console.log(`HP phase ${name} ${what} ${Date.now()}`);
  const integrity = (name: string) => {
    const snap = probeOf()?.snapshot();
    if (!snap) return;
    const mine = run.lines.filter((l) => l.thread === undefined);
    const bare = (id: string) => id.replace(/^[ps]:/, "");
    const ids = new Set(snap.ids.map(bare));
    const seqs = snap.seqs.filter((q): q is number => q !== null);
    const [first, last] = [seqs[0] ?? 0, seqs.at(-1) ?? 0];
    const missing = mine.filter((l) => l.seq >= first && l.seq <= last && !ids.has(l.id)).length;
    const dup = snap.ids.length - new Set(snap.ids).size;
    const ooo = seqs.filter((q, i) => i > 0 && q < (seqs[i - 1] ?? 0)).length;
    const stale = last < (mine.at(-1)?.seq ?? 0) ? 1 : 0;
    console.log(
      `HP int ${name} rows ${snap.ids.length} first ${first} last ${last} dup ${dup} missing ${missing} ooo ${ooo} stale ${stale} scroll ${Math.round(snap.scroll)}`,
    );
  };
  const reply = `${Array.from({ length: 260 }, (_, i) => `word${i}`).join(" ")}.\n\n- one\n- two\n- three\n\n${Array.from({ length: 120 }, (_, i) => `more${i}`).join(" ")}.`;
  const timed = async (name: string, ms: number, act?: () => unknown) => {
    phase(name, "start");
    await act?.();
    await wait(ms);
    phase(name, "end");
    integrity(name);
  };
  void (async () => {
    await wait(9000);
    await timed("load", 4000);
    await timed("up", 45000);
    await timed("down", 45000);
    await timed("fling", 20000);
    phase("arrive", "prep");
    await wait(9000);
    await timed("arrive", 500, () => run.burst(50, 300));
    await timed("outage", 4000, () => run.outage(3000, 30));
    await timed("stream-up", 15000, () => run.stream(reply));
    phase("stream-end", "prep");
    await wait(9000);
    await timed("stream-end", 15000, () => run.stream(reply));
    phase("done", "start");
  })();
}

/** The relaunch state's one draw as a launch outside the sample data, before its chat stands up. */
const PRIME_MS = 50;
let primed = false;

/** Stands the pretend session up for `state`, once per load of the page. Nothing happens outside the sample-data build, or with a real chat. */
export function standInLong(state: string, params: { size?: string; delay?: string; keep?: string; pace?: string; tps?: string; same?: string } = {}): void {
  if (!__DEV__ || !MOCK || standing || useSession.getState().chat !== undefined) return;
  if (!LONG_DEV_STATES.some((each) => each === state)) return;
  // a launch outside the sample data starts not synced (bones, not the empty chat) until its chat links: the relaunch is filmed as one,
  // the screen drawn once that way before the chat stands up
  if (state === RELAUNCH && !primed) {
    primed = true;
    useChat.setState({ synced: false });
    setTimeout(() => standInLong(state, params), PRIME_MS);
    return;
  }
  standing = true;
  if (isProbe(state)) startProbe();
  const each = Math.max(50, Number(params.size) || 3200);
  const delay = Number(params.delay ?? 60);
  const started = Date.now();
  const stress = state === STRESS_STATE || state === LUMP_STATE;
  // the stress run's thread is all in the chat at once: the sync brings every message, not the latest 200
  const lines: Line[] = stress
    ? stressLines(Number(params.size) || (state === LUMP_STATE ? LUMP_SIZE : STRESS_SIZE), started)
    : params.same === "1"
      ? sameLines(each, started)
      : makeLines(each, started);
  if (state === TAIL_STATES[0]) {
    const last = lines.filter((l) => l.thread === undefined && l.from === "sylo").at(-1);
    if (last !== undefined) last.text = tallAnswer();
  } else if (state === TAIL_STATES[1]) {
    const last = lines.filter((l) => l.thread === undefined).at(-1);
    if (last !== undefined)
      lines.push({ seq: lines.length + 1, at: last.at + 1000, from: "person", text: "", id: "tail-picture", image: { w: 1200, h: 1600 } });
  }
  const sylo = new PretendSylo({ now: () => Date.now(), notes: [], minor: PROTOCOL_MINOR });
  sylo.latestSeq = lines.length;
  const later = (run: () => void) => (delay > 0 ? setTimeout(run, delay) : run());
  const run: LongRun = {
    started,
    sylo,
    asked: [],
    lines,
    stream: () => undefined,
    said: () => undefined,
    items: () => useChat.getState().items.length,
    open: (seq, thread, quote) => openMessage({ seq, ...(thread === undefined ? null : { thread }), ...(quote === undefined ? null : { quote }) }),
    search: (query) => useSearchOpen.getState().show(query),
    show: (thread) => void useSideChats.getState().open(thread ?? null),
    burst: () => Promise.resolve(),
    outage: () => Promise.resolve(),
  };
  const link = { down: false };
  const sizeOf = (frame: ServerFrame) => JSON.stringify(frame).length;
  const [paceFrames, paceMs] = params.pace?.split(",").map(Number) ?? [PACED.frames, PACED.ms];
  const pace =
    state === "long-history-paced" || state === RELAUNCH || params.pace !== undefined
      ? { frames: paceFrames || PACED.frames, ms: paceMs || PACED.ms }
      : undefined;
  if (pace !== undefined) {
    let rows = 0;
    useChat.subscribe((s) => {
      if (s.items.length === rows) return;
      rows = s.items.length;
      console.log(`ND n ${rows} t ${Date.now() - started} b ${sent.bytes}`);
    });
  }
  let turns = 0;

  sylo.replay = (afterSeq) => {
    const held = lines.filter((l) => l.seq > afterSeq).slice(stress ? 0 : -200);
    return [
      { type: "presence", state: "idle", since: Date.now() },
      ...held.map(frameOf),
      ...held.flatMap((l): ServerFrame[] => (l.reaction === undefined ? [] : [{ type: "reaction", seq: l.seq, at: l.at, emoji: l.reaction }])),
      { type: "thread", thread: SIDE, at: lines.at(-1)?.at ?? Date.now(), title: "Lisbon trip", pinned: false, archived: false },
    ];
  };

  const append = (from: "person" | "sylo", text: string, id: string, thread?: string): Line => {
    const line: Line = { seq: lines.length + 1, at: Date.now(), from, text, id, ...(thread === undefined ? {} : { thread }) };
    lines.push(line);
    sylo.latestSeq = line.seq;
    return line;
  };

  const arrival = (thread?: string) => {
    const seq = lines.length + 1;
    const line = append("sylo", arrivalText(seq), `arr-${seq}`, thread);
    return line;
  };
  run.burst = (n, every, thread) =>
    new Promise((resolve) => {
      let left = n;
      const next = () => {
        if (left <= 0) return resolve();
        left -= 1;
        sylo.say(frameOf(arrival(thread)));
        setTimeout(next, every);
      };
      next();
    });
  run.outage = (ms, missed, thread) =>
    new Promise((resolve) => {
      link.down = true;
      sylo.latest?.drop();
      for (let i = 0; i < missed; i++) arrival(thread);
      setTimeout(() => {
        link.down = false;
        resolve();
      }, ms);
    });

  run.said = (text, thread) => sylo.say(frameOf(append("person", text, `elsewhere-${lines.length + 1}`, thread)));

  run.stream = (text, thread) => {
    const messageId = `reply-${++turns}`;
    const turn = `turn-${turns}`;
    const where = thread === undefined ? {} : { thread };
    sylo.say({ type: "presence", state: "thinking", since: Date.now() });
    const parts = text.match(/\S+\s*/g) ?? [text];
    parts.forEach((part, i) => setTimeout(() => sylo.say({ type: "delta", messageId, text: part, turn, ...where }), lead.ms + i * 40));
    setTimeout(
      () => {
        const line = append("sylo", text, messageId, thread);
        sylo.say({ ...(frameOf(line) as Extract<ServerFrame, { type: "message" }>), turn } as ServerFrame, {
          type: "presence",
          state: "idle",
          since: Date.now(),
        });
      },
      lead.ms + parts.length * 40 + 60,
    );
  };

  sylo.heard = (socket: PretendSocket, frame: ClientFrame) => {
    const at = Date.now() - started;
    const note: LongRun["asked"][number] = { at, frame };
    run.asked.push(note);
    if (frame.type === "send") {
      const person = append("person", frame.text, frame.clientMessageId, frame.thread);
      socket.say({ type: "ack", clientMessageId: frame.clientMessageId, seq: person.seq, at: person.at });
      sylo.say(frameOf(person));
      run.stream(`${words(rng(person.seq), 120)}.`, frame.thread);
      return;
    }
    if (frame.type === "messages_around") {
      const read = around(lines, "newest" in frame ? undefined : frame.seq, frame.thread, frame.before, frame.after);
      later(() => {
        const page: ServerFrame =
          read === undefined
            ? { type: "messages_page", requestId: frame.requestId, messages: [], found: false, moreBefore: false, moreAfter: false, code: "gone" }
            : {
                type: "messages_page",
                requestId: frame.requestId,
                messages: read.messages.map((l) => {
                  const f = frameOf(l) as Extract<ServerFrame, { type: "message" }>;
                  const { type: _type, thread: _thread, ...rest } = f as Record<string, unknown>;
                  return rest as never;
                }),
                found: true,
                moreBefore: read.moreBefore,
                moreAfter: read.moreAfter,
              };
        note.bytes = sizeOf(page);
        note.messages = page.type === "messages_page" ? page.messages.length : 0;
        socket.say(page);
      });
      return;
    }
    if (frame.type === "messages_search") {
      const terms = searchTerms(frame.query);
      later(() => {
        const hits: Extract<ServerFrame, { type: "search_page" }>["hits"] = [];
        let looked = 0;
        let next: number | undefined;
        const pool = lines.filter((l) => frame.before === undefined || l.seq < frame.before).reverse();
        for (const l of pool) {
          if (looked >= MAX_LOOK) {
            next = l.seq + 1;
            break;
          }
          looked += 1;
          const found = findIn(searchWords(l.text), terms, { marks: 16 });
          if (found === undefined) continue;
          hits.push({
            seq: l.seq,
            at: l.at,
            from: l.from,
            ...(l.thread === undefined ? {} : { thread: l.thread }),
            excerpt: found.excerpt,
            marks: found.marks.map(([s, e]) => [s, e] as [number, number]),
          });
          if (hits.length === MAX_HITS) {
            next = l.seq;
            break;
          }
        }
        const page: ServerFrame = { type: "search_page", requestId: frame.requestId, hits, ...(next === undefined || next <= 1 ? {} : { next }) };
        note.bytes = sizeOf(page);
        note.messages = looked;
        socket.say(page);
      });
    }
  };

  let opens = 0;
  // `long-history-keep` is `long-history` with 200 kept drawn, for a phone, where the address carries no `?keep=`
  const keepRows = Number(params.keep) || (state === "long-history-keep" ? 200 : undefined);
  const sampleShelf = state === RELAUNCH ? shelfNamed("sylo-cache-sample") : undefined;
  const kept = sampleShelf !== undefined && openCache(sampleSealer, sampleShelf) ? readKeptChat() : undefined;
  console.info(`CO kept ${kept === undefined ? "none" : `${kept.frames.length} rows to seq ${kept.lastSeq}`}`);
  const chat = new ChatStore({
    ...(keepRows === undefined ? null : { keepRows }),
    ...(kept === undefined ? null : { kept }),
    url: "wss://stand-in.invalid/connect",
    token: () => Promise.resolve("stand-in"),
    socket: () => {
      const nth = opens++;
      const socket = sylo.socket();
      if (pace !== undefined) paced(socket, pace);
      const openWhenUp = () => (link.down ? setTimeout(openWhenUp, 50) : socket.open());
      setTimeout(openWhenUp, nth === 0 ? 30 : 300);
      return socket;
    },
  });
  (globalThis as { __syloLong?: unknown }).__syloLong = run;
  // a long history also has finished tasks: a device that signs in reads them back from the journal (the paced state only)
  if (pace !== undefined) {
    const keeper: RunKeeper | undefined =
      kept === undefined && state !== RELAUNCH
        ? undefined
        : { read: () => readCached(RUNS_SLOT, isKeptRuns)?.runs, write: (runs) => void writeCached(RUNS_SLOT, runs) };
    linkRuns(chat, Date.now, pretendJournal(state === RELAUNCH ? startOfToday() : Date.now()), keeper);
  }
  linkChat(chat, "stand-in");
  if (state === RELAUNCH) keepChat(chat);
  if (stress) linkAsTheAppDoes(chat);
  chat.start();
  if (state === "long-history-side") setTimeout(() => useSideChats.getState().open(SIDE), 1200);
  if (state === "long-history-open") setTimeout(() => run.open(OPEN_SEQ), 4000);
  if (isProbe(state)) probeScript(run);
  if (stress)
    void runStress(
      { say: (...frames) => sylo.say(...frames), append: (from, text, id) => append(from, text, id), frameOf },
      { ...params, ...(state === LUMP_STATE ? { script: "lump" } : null) },
    );
}
