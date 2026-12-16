// What the app's log keeps of the connection to your Sylo: each socket opened and closed, the minors each side named, the frames the app
// couldn't read, and the cards your Sylo sent and the answers that went back. Only what a frame was and how it went: the type, a code, an
// id or a state, never what it says. A frame the app couldn't read is also reported to our GlitchTip, as the same few codes.
import { decodeClientFrame, decodeServerFrame, type WireMessage } from "@sylo/protocol/client/codec";
import type { ChatEvent } from "@sylo/protocol/client/session";
import type { ConnectionObserver, NoCredentials } from "../chat/connection.ts";
import type { Stall } from "../chat/offline-watch.ts";
import type { ErrorSite } from "../errors/options.ts";
import type { ErrorDetails } from "../errors/reporting.ts";
import type { AppLog } from "./app-log.ts";
import type { LinkWatch } from "./link-facts.ts";
import { syloMinorOf } from "./sylo-side.ts";

export type Report = (error: unknown, site: ErrorSite, details?: ErrorDetails) => void;

/** A frame's size on the wire: a text frame's length in UTF-16 units stands in for its bytes (frames are mostly ASCII JSON). */
function sizeOf(message: WireMessage): number {
  return typeof message === "string" ? message.length : message.byteLength;
}

/** A frame from your Sylo the app refused, as GlitchTip gets it: the refusal's code, nothing of the frame. */
export class UnreadableFrame extends Error {
  override readonly name = "UnreadableFrame";
  readonly code: string;

  constructor(code: string) {
    super(code);
    this.code = code;
  }
}

/** The chat without your Sylo for minutes while the network was up, as GlitchTip gets it: what the connection was doing, nothing more. */
export class ChatStalled extends Error {
  override readonly name = "ChatStalled";
  readonly code: string;

  constructor(code: string) {
    super(code);
    this.code = code;
  }
}

type CardKind = "choice" | "approval" | "routine";

/** A frame type as the protocol spells them; anything else a frame named stays out of the log. */
const FRAME_TYPE = /^[a-z][a-z_]{0,31}$/;
/** A client frame's type, which the codec writes second, after `v`: read without parsing what follows. */
const SENT_TYPE = /^\{"v":1,"type":"([a-z_]{1,32})"/;
const ANSWERS: ReadonlySet<string> = new Set(["hello", "card_answer", "approve", "decline", "routine_intent"]);
/** The cards whose state the log follows: as many as a session keeps open, so a long session can't grow it. */
const MAX_CARDS = 200;
/**
 * ms: a reply's words that come this long after its words before them are a gap worth a line, so a reply seen to stop part way can be told
 * apart afterwards: a gap here with the socket open is your Sylo's side (the model, the edge); a `stream.cut` is the connection's.
 */
const STREAM_GAP_MS = 1_500;
/** The replies being written whose words the log times: a few at once at most. */
const MAX_STREAMS = 8;

export class ChatObserver implements ConnectionObserver {
  readonly #log: AppLog;
  readonly #link: LinkWatch;
  readonly #report: Report;
  readonly #now: () => number;
  /** Each card's kind and the state it was last logged in, oldest first. */
  readonly #cards = new Map<string, { readonly kind: CardKind; readonly state: string }>();
  /** The sync under way since the latest `welcome`, counted until its end. */
  #sync: { readonly since: number; frames: number; bytes: number } | undefined;
  /** When each reply being written on this socket last had words, by message id. */
  readonly #streams = new Map<string, number>();

  constructor(log: AppLog, link: LinkWatch, report: Report, now: () => number = Date.now) {
    this.#log = log;
    this.#link = link;
    this.#report = report;
    this.#now = now;
  }

  opened(): void {
    this.#log.record("connection.open");
  }

  closed(code: number, how: { readonly wasOpened: boolean; readonly byApp: boolean }): void {
    this.#log.record("connection.close", { code, opened: how.wasOpened, by_app: how.byApp });
    // a reply was being written when the socket went: its words stop here until the next socket's sync carries it on
    const last = Math.max(Number.NEGATIVE_INFINITY, ...this.#streams.values());
    if (this.#streams.size > 0) {
      this.#log.record("stream.cut", { streams: this.#streams.size, silent_ms: Math.max(0, this.#now() - last) });
    }
    this.#streams.clear();
    this.#link.update({ state: "closed", since: this.#now(), closeCode: code, closedByApp: how.byApp });
  }

  wrongProtocol(): void {
    this.#log.record("connection.wrong_protocol");
  }

  noCredentials(reason: NoCredentials["reason"]): void {
    this.#log.record("connection.no_credentials", { reason });
  }

  timedOut(stage: "token" | "open" | "pong" | "barrier"): void {
    this.#log.record("connection.timed_out", { stage });
  }

  /** The chat has been without your Sylo this long with the network up (../chat/offline-watch.ts): said once per stall. */
  stalled(stall: Stall): void {
    this.#log.record("connection.stalled", { offline_ms: stall.offlineMs, attempts: stall.attempts, status: stall.status });
    this.#report(new ChatStalled(stall.status), "chat.stalled");
  }

  /** The chat is back after a stall that was said. */
  recovered(offlineMs: number): void {
    this.#log.record("connection.recovered", { offline_ms: offlineMs });
  }

  received(message: WireMessage, events: readonly ChatEvent[]): void {
    if (this.#sync !== undefined) {
      this.#sync.frames += 1;
      this.#sync.bytes += sizeOf(message);
    }
    for (const event of events) {
      this.#heard(message, event);
    }
  }

  /** A reply's words came: a gap since its words before them is logged, as how long, never what they say. */
  #words(messageId: string): void {
    const now = this.#now();
    const before = this.#streams.get(messageId);
    if (before !== undefined && now - before >= STREAM_GAP_MS) {
      this.#log.record("stream.gap", { ms: now - before });
    }
    this.#streams.delete(messageId);
    this.#streams.set(messageId, now);
    if (this.#streams.size > MAX_STREAMS) {
      for (const oldest of this.#streams.keys()) {
        this.#streams.delete(oldest);
        break;
      }
    }
  }

  sent(frame: string): void {
    const type = frame.match(SENT_TYPE)?.at(1);
    if (type === undefined || !ANSWERS.has(type)) {
      return;
    }
    const decoded = decodeClientFrame(frame);
    if (!decoded.ok) {
      return;
    }
    const sent = decoded.frame;
    switch (sent.type) {
      case "hello":
        this.#log.record("hello", { minor: sent.minor });
        this.#link.update({ helloMinor: sent.minor });
        break;
      case "card_answer":
        this.#log.record("card.answer_sent", { kind: "choice", card: sent.cardId, answer: "chosen", count: sent.chosen.length });
        break;
      case "approve":
        this.#log.record("card.answer_sent", { kind: "approval", card: sent.cardId, answer: "approve" });
        break;
      case "decline":
        this.#log.record("card.answer_sent", { kind: this.#cards.get(sent.cardId)?.kind ?? "approval", card: sent.cardId, answer: "decline" });
        break;
      case "routine_intent":
        this.#log.record("card.answer_sent", { kind: "routine", card: sent.cardId, answer: sent.cardId === undefined ? "renewal" : "sign" });
        break;
      default:
        break;
    }
  }

  #heard(message: WireMessage, event: ChatEvent): void {
    switch (event.kind) {
      case "delta":
        this.#words(event.messageId);
        break;
      case "message":
        // written whole: no longer a reply being written
        if (event.message.from === "sylo") {
          this.#streams.delete(event.message.messageId);
        }
        break;
      case "welcome":
        this.#welcome(message);
        break;
      case "unreadable": {
        const frameType = frameTypeOf(message, event.code);
        this.#log.record("frame.refused", { code: event.code, type: frameType });
        this.#report(new UnreadableFrame(event.code), "chat.frame", frameType === undefined ? {} : { frameType });
        break;
      }
      case "synced":
        this.#synced();
        break;
      case "outdated":
        this.#log.record("outdated");
        this.#link.update({ isOutdated: true });
        break;
      // a pinned server's frame its proof didn't prove (client protocol, rule 1169): which frame and the core's code, nothing of the frame
      case "server_unproven":
        this.#log.record("connection.unproven", { type: event.frame, code: event.code });
        break;
      case "card":
        this.#card("choice", event.card.cardId, event.card.state);
        break;
      case "approval":
        this.#card("approval", event.card.cardId, event.card.state, event.card.outcome);
        break;
      case "routine_card":
        this.#card("routine", event.card.cardId, event.card.state);
        break;
      case "approval_refused":
        this.#log.record("card.refused", { kind: "approval", card: event.cardId, code: event.code });
        break;
      case "routine_refused":
        this.#log.record("card.refused", { kind: "routine", card: event.cardId, routine: event.routine, code: event.code });
        break;
      default:
        break;
    }
  }

  #welcome(message: WireMessage): void {
    const decoded = decodeServerFrame(message);
    if (!decoded.ok || decoded.frame.type !== "welcome") {
      return;
    }
    const welcome = decoded.frame;
    const syloMinor = syloMinorOf(welcome);
    this.#log.record("welcome", { minor: welcome.minor, sylo_minor: syloMinor, sealed: welcome.activationKey !== undefined });
    this.#sync = { since: this.#now(), frames: 0, bytes: 0 };
    this.#link.update({ state: "open", since: this.#now(), welcomeMinor: welcome.minor, syloMinor, isOutdated: false });
  }

  /** What a connection's sync brought, from its `welcome` to its end: how long it took, and how many frames and bytes it was (no content). */
  #synced(): void {
    const sync = this.#sync;
    this.#sync = undefined;
    if (sync !== undefined) {
      this.#log.record("sync.done", { ms: this.#now() - sync.since, frames: sync.frames, bytes: sync.bytes });
    }
  }

  /** A card the log hasn't seen is received; one it has, in another state, settled. The sync repeats open cards, which say nothing new. */
  #card(kind: CardKind, card: string, state: string, outcome?: string): void {
    const seen = this.#cards.get(card);
    const shown = outcome === undefined ? state : `${state}:${outcome}`;
    if (seen?.state === shown) {
      return;
    }
    this.#cards.delete(card);
    this.#cards.set(card, { kind, state: shown });
    if (this.#cards.size > MAX_CARDS) {
      const oldest = this.#cards.keys().next().value;
      if (oldest !== undefined) {
        this.#cards.delete(oldest);
      }
    }
    if (seen === undefined && state === "open") {
      this.#log.record("card.received", { kind, card });
    } else {
      this.#log.record("card.settled", { kind, card, state, outcome });
    }
  }
}

/**
 * The type a refused frame named, when it named one the way the protocol spells types: read only for a frame refused after its JSON was read
 * (`unknown_frame`, `invalid_frame`), and never more of it.
 */
export function frameTypeOf(message: WireMessage, code: string): string | undefined {
  if (typeof message !== "string" || (code !== "unknown_frame" && code !== "invalid_frame")) {
    return undefined;
  }
  try {
    const value: unknown = JSON.parse(message);
    const type: unknown = typeof value === "object" && value !== null ? Reflect.get(value, "type") : undefined;
    return typeof type === "string" && FRAME_TYPE.test(type) ? type : undefined;
  } catch {
    return undefined;
  }
}
