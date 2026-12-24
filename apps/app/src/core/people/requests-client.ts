// The request and question cards as a device reads them and acts on them (client protocol, rules 1171 to 1174, capability `requests`; the people spec, rules 69 and
// 70). It holds the cards the person's Sylo tells it, sends an act under an id of its own and gives the answer to it, reads older cards, and reads the signed items a
// report carries. The chat (core/chat/store.ts) carries the frames: on a connection that doesn't speak `requests` nothing is sent and every ask ends `not_spoken`,
// and what waits ends `closed_connection` when the connection goes, so a caller always hears back. Nothing here logs or stores a word, an account or an id.
import {
  MAX_REQUEST_EVIDENCE,
  MAX_REQUESTS_PAGE,
  type RequestActFrame,
  type RequestEvidenceFrame,
  type RequestEvidenceGetFrame,
  type RequestRefusal,
  type RequestsEndFrame,
  type RequestsGetFrame,
  type RequestsServerFrame,
} from "@sylo/protocol/client/requests";
import { ANSWER_WAIT_MS, newRequestId } from "./contacts-client.ts";
import { afterNewest, type HeldCards, oldestOf, withAnswer, withCard, without } from "./request-cards.ts";

/** What the client needs of the chat: the `ChatStore` has all of it. */
export interface RequestsChat {
  /** Whether the connection is open and speaks `requests`. */
  readonly takesRequests: boolean;
  onRequests(listener: (frame: RequestsServerFrame) => void): () => void;
  /** False when the connection does not speak `requests`: nothing was sent. `again` for an act sent once more, which is no new press of the person's. */
  requestSend(frame: RequestActFrame | RequestsGetFrame | RequestEvidenceGetFrame, again?: boolean): boolean;
  /** Told whenever the chat changes, the connection's among it. */
  subscribe(listener: () => void): () => void;
}

/** What the person does with a card: the act, with the time and zone of a reminder or the words of a reply. */
export type CardAct =
  | { readonly act: "todo" | "not_now" | "withdraw" }
  | { readonly act: "remind"; readonly at: number; readonly zone: string }
  | { readonly act: "reply"; readonly text: string };

/** Why an ask got no answer: the connection doesn't speak `requests`, it went, or no answer came in time. */
export type NoAnswer = "not_spoken" | "closed_connection" | "no_answer";
export type ActProblem = RequestRefusal | "too_large" | NoAnswer;
export type ActResult = { readonly ok: true } | { readonly ok: false; readonly code: ActProblem };
export type EvidenceRead =
  | { readonly ok: true; readonly items: readonly string[] }
  | { readonly ok: false; readonly code: "not_held" | "unexpected" | NoAnswer };

/** How long after a `no_keys` the act is sent again: the server asked the device for its keys, and a release takes about this long. */
export const KEYS_WAIT_MS = 1_000;
const KEYS_TRIES = 5;

type Later = (ms: number, run: () => void) => () => void;
const defaultLater: Later = (ms, run) => {
  const timer = setTimeout(run, ms);
  return () => clearTimeout(timer);
};

/** An ask under way: what its frames are given to, and how it ends without an answer. */
interface Waiting<F> {
  readonly heard: (frame: F) => void;
  readonly end: (code: NoAnswer) => void;
}

export class RequestsClient {
  readonly #chat: RequestsChat;
  readonly #later: Later;
  readonly #stops: (() => void)[] = [];
  readonly #changed = new Set<() => void>();
  readonly #acts = new Map<string, Waiting<Extract<RequestsServerFrame, { type: "request_result" }>>>();
  readonly #reads = new Map<string, Waiting<RequestEvidenceFrame>>();
  readonly #pages = new Map<string, Waiting<RequestsEndFrame>>();
  #cards: HeldCards = new Map();
  /** The cards told since the last page after a sync ended. */
  #came = new Set<string>();
  #more: boolean = false;
  #synced: number = 0;
  #speaks: boolean;
  #disposed: boolean = false;

  constructor(chat: RequestsChat, options: { readonly later?: Later } = {}) {
    this.#chat = chat;
    this.#later = options.later ?? defaultLater;
    this.#speaks = chat.takesRequests;
    this.#stops.push(
      chat.onRequests((frame) => this.#heard(frame)),
      chat.subscribe(() => {
        const speaks = this.#chat.takesRequests;
        if (this.#speaks && !speaks) {
          this.#came = new Set();
          this.#endAll();
        }
        this.#speaks = speaks;
      }),
    );
  }

  /** The cards held, a new map on every change. They stay while the connection is away. */
  get cards(): HeldCards {
    return this.#cards;
  }

  /** Whether the server keeps cards older than the ones held. */
  get more(): boolean {
    return this.#more;
  }

  /** How many times the newest cards came after a sync: it moves when the connection is back. */
  get synced(): number {
    return this.#synced;
  }

  subscribe(listener: () => void): () => void {
    this.#changed.add(listener);
    return () => this.#changed.delete(listener);
  }

  dispose(): void {
    this.#disposed = true;
    for (const stop of this.#stops.splice(0)) {
      stop();
    }
    this.#endAll();
    this.#cards = new Map();
    this.#changed.clear();
  }

  /** Carries out `act` on the card `id` (rule 1172). Sent again under the same id once the keys it lacked are there, which the server takes as one act. */
  act(id: string, act: CardAct): Promise<ActResult> {
    const frame: RequestActFrame = { type: "request_act", opId: newRequestId(), id, ...act };
    let tries = 0;
    let stopRetry: (() => void) | undefined;
    return this.#ask<Extract<RequestsServerFrame, { type: "request_result" }>, ActResult>(
      this.#acts,
      frame.opId,
      frame,
      (result, settle) => {
        if (result.code === "no_keys" && tries < KEYS_TRIES) {
          tries += 1;
          stopRetry?.();
          stopRetry = this.#later(KEYS_WAIT_MS, () => {
            if (this.#acts.has(frame.opId)) {
              this.#chat.requestSend(frame, true);
            }
          });
          return;
        }
        settle(result.code === undefined ? { ok: true } : { ok: false, code: result.detail ?? result.code });
      },
      (code) => {
        stopRetry?.();
        return { ok: false, code };
      },
    );
  }

  /** Reads the cards older than the ones held (rule 1174). True once they came. */
  older(): Promise<boolean> {
    const requestId = newRequestId();
    const before = oldestOf(this.#cards);
    return this.#ask<RequestsEndFrame, boolean>(
      this.#pages,
      requestId,
      { type: "requests_get", requestId, limit: MAX_REQUESTS_PAGE, ...(before === undefined ? {} : { before }) },
      (_, settle) => settle(true),
      () => false,
    );
  }

  /** The signed items a report of this card carries, the reported one first (rule 1174). */
  evidence(id: string, part: "item" | "answer"): Promise<EvidenceRead> {
    const requestId = newRequestId();
    const items: string[] = [];
    return this.#ask<RequestEvidenceFrame, EvidenceRead>(
      this.#reads,
      requestId,
      { type: "request_evidence_get", requestId, id, part },
      (frame, settle) => {
        if (frame.item === undefined) {
          return settle({ ok: false, code: "not_held" });
        }
        if (frame.n !== items.length || items.length >= MAX_REQUEST_EVIDENCE) {
          return settle({ ok: false, code: "unexpected" });
        }
        items.push(frame.item);
        if (frame.last === true) {
          settle({ ok: true, items });
        }
      },
      (code) => ({ ok: false, code }),
    );
  }

  #ask<F, T>(
    waiting: Map<string, Waiting<F>>,
    key: string,
    frame: RequestActFrame | RequestsGetFrame | RequestEvidenceGetFrame,
    heard: (frame: F, settle: (value: T) => void) => void,
    ended: (code: NoAnswer) => T,
  ): Promise<T> {
    if (this.#disposed || !this.#chat.takesRequests) {
      return Promise.resolve(ended("not_spoken"));
    }
    return new Promise((resolve) => {
      const settle = (value: T) => {
        stop();
        waiting.delete(key);
        resolve(value);
      };
      const end = (code: NoAnswer) => settle(ended(code));
      const stop = this.#later(ANSWER_WAIT_MS, () => end("no_answer"));
      waiting.set(key, { heard: (answer) => heard(answer, settle), end });
      if (!this.#chat.requestSend(frame)) {
        end("not_spoken");
      }
    });
  }

  #heard(frame: RequestsServerFrame): void {
    switch (frame.type) {
      case "request_card":
        this.#came.add(frame.id);
        this.#hold(withCard(this.#cards, frame));
        break;
      case "request_answer":
        this.#hold(withAnswer(this.#cards, frame.id, frame.text));
        break;
      case "request_gone":
        this.#hold(without(this.#cards, frame.ids));
        break;
      case "requests_end":
        this.#ended(frame);
        break;
      case "request_result":
        this.#acts.get(frame.opId)?.heard(frame);
        break;
      default:
        this.#reads.get(frame.requestId)?.heard(frame);
    }
  }

  #ended(frame: RequestsEndFrame): void {
    if (frame.requestId !== undefined) {
      const page = this.#pages.get(frame.requestId);
      if (page !== undefined) {
        this.#more = frame.more;
        this.#tell();
        page.heard(frame);
      }
      return;
    }
    const kept = afterNewest(this.#cards, this.#came, frame.more);
    // older cards still held were read before: whether more lie past those was told then
    this.#more = [...kept.keys()].every((id) => this.#came.has(id)) ? frame.more : this.#more;
    this.#came = new Set();
    this.#synced += 1;
    this.#cards = kept;
    this.#tell();
  }

  #hold(cards: HeldCards): void {
    if (cards !== this.#cards) {
      this.#cards = cards;
      this.#tell();
    }
  }

  #tell(): void {
    for (const listener of [...this.#changed]) {
      listener();
    }
  }

  #endAll(): void {
    for (const waiting of [this.#acts, this.#reads, this.#pages]) {
      for (const each of [...waiting.values()]) {
        each.end("closed_connection");
      }
    }
  }
}
