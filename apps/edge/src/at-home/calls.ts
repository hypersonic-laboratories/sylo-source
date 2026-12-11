// The computer's side of its phone calls (the home spec, rules 55 to 64): the relay runs each call's line, and this is how the person's Sylo
// at home reaches it. It asks the relay for a call's policy and lookup and places the call there with the proof the gate checked here; it
// hands the relay's frames of each call to the calls desk (../calls.ts), which keeps the person's side of it and tells the devices; it passes the
// person's notes, Ends and answers on; and when a call ends it takes the call's record and its recording's parts from the relay a piece at a
// time, keeps them, and only then answers `call_ack`, so an ending the computer didn't keep waits at the relay for the next tunnel.
//
// Nothing here holds a key or opens anything: the record, the card's words and the parts come sealed, and the desk seals them again under the
// person's keys. Logs hold ids, codes, counts and sizes.

import type { CallRefusal } from "@sylo/cli/context";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import type { CallResultFrame } from "@sylo/protocol/client/call";
import type { CallsDesk, RemoteLine, RemotePlace, RemotePlaced, RemotePrepared } from "../calls.ts";
import type { ToHomeFrame, ToRelayFrame } from "../home/frames.ts";
import type { Log } from "../log.ts";
import { SPARKS_PER_USD } from "../sparks.ts";

/** How long the relay may take to answer a prepare (its lookup), a place (its checks and the dial) or an op. */
const ANSWER_WAIT_MS = 90_000;
/** How long a piece of a call's record or recording is waited for (rule 62), as a move's piece is. */
const PIECE_WAIT_MS = 120_000;

/** A recording part as the call's record names it, and as the recordings keep it here. */
export interface HandedPart {
  readonly id: string;
  readonly blob: string;
  readonly sequence: number;
  readonly offsetMs: number;
  readonly lengthMs: number;
}

export interface HomeCallsSides {
  readonly log: Log;
  /** Sends a frame on the open tunnel; false when none is open. */
  readonly send: (frame: ToRelayFrame) => boolean;
  /** Whether the tunnel is open now. */
  readonly online: () => boolean;
  /** The object's calls desk, once it exists. */
  readonly desk: () => CallsDesk | undefined;
  /** Keeps a recording's part the relay handed over in the recordings, under the blob id the record names: false when it can't be kept. */
  readonly adopt: (call: string, part: HandedPart, bytes: Uint8Array) => boolean;
}

type Answer = Extract<ToHomeFrame, { type: "call_prepared" | "call_placed" | "call_result" }>;

interface Waiting {
  readonly resolve: (answer: Answer | undefined) => void;
}

interface PieceWaiting {
  frame?: Extract<ToHomeFrame, { type: "call_piece" }>;
  readonly chunks: Uint8Array[];
  readonly resolve: (piece: { readonly frame: Extract<ToHomeFrame, { type: "call_piece" }>; readonly bytes: Uint8Array } | undefined) => void;
}

export class HomeCalls implements RemoteLine {
  readonly #sides: HomeCallsSides;
  /** Whether the open tunnel's relay said it places calls (rule 55). */
  #offered: boolean = false;
  /** Whether the relay said, at its last answer to a prepare, that a call placed now can be recorded there. */
  #records: boolean = false;
  readonly #waiting = new Map<number, Waiting>();
  readonly #pieces = new Map<number, PieceWaiting>();
  #next = 1;
  /** The ending being taken, so one sent again while it is waits for the next tunnel. */
  readonly #taking = new Set<string>();

  constructor(sides: HomeCallsSides) {
    this.#sides = sides;
  }

  /** The tunnel opened: whether its relay places calls (rule 55). */
  welcomed(calls: boolean | undefined): void {
    this.#offered = calls === true;
  }

  /** The tunnel closed: no call is placed until it opens again, and what waited on it is answered with nothing. */
  closed(): void {
    this.#offered = false;
    for (const [id, waiting] of [...this.#waiting]) {
      this.#waiting.delete(id);
      waiting.resolve(undefined);
    }
    for (const [id, piece] of [...this.#pieces]) {
      this.#pieces.delete(id);
      piece.resolve(undefined);
    }
  }

  offered(): boolean {
    return this.#offered && this.#sides.online();
  }

  records(): boolean {
    return this.#records;
  }

  async prepare(request: { readonly to: string; readonly name: string; readonly key?: string; readonly allowed: boolean }): Promise<RemotePrepared> {
    const answer = await this.#ask((id) => ({ type: "call_prepare", id, ...request }));
    if (answer?.type !== "call_prepared") {
      return { ok: false, error: "unavailable" };
    }
    if (answer.call !== undefined && answer.to !== undefined && answer.line !== undefined) {
      this.#records = answer.records === true;
      return { ok: true, call: answer.call, to: answer.to, line: answer.line };
    }
    return answer.refused === undefined ? { ok: false, error: answer.error ?? "unavailable" } : { ok: false, refusal: answer.refused as CallRefusal };
  }

  async place(request: RemotePlace): Promise<RemotePlaced> {
    const answer = await this.#ask((id) => ({
      type: "call_place",
      id,
      call: request.call,
      origin: request.origin,
      action: encode(request.action),
      askWait: request.askWait,
      ...(request.thread === undefined ? {} : { thread: request.thread }),
      ...(request.approval === undefined ? {} : { approval: encode(request.approval) }),
      ...(request.envelope === undefined ? {} : { envelope: encode(request.envelope) }),
    }));
    if (answer?.type !== "call_placed") {
      // The tunnel went before the relay answered: the dial may or may not have gone out, and is never asked for again.
      return { outcome: "interrupted" };
    }
    switch (answer.outcome) {
      case "dialled":
        return answer.run === undefined ? { outcome: "interrupted" } : { outcome: "dialled", run: answer.run };
      case "refused":
        return { outcome: "refused", refusal: (answer.refusal ?? "unavailable") as CallRefusal };
      case "interrupted":
        return { outcome: "interrupted" };
      default:
        return { outcome: answer.outcome, ...(answer.code === undefined ? {} : { code: answer.code }) };
    }
  }

  async op(callId: string, op: "note" | "end", text?: string): Promise<CallResultFrame["code"] | undefined> {
    const answer = await this.#ask((id) => ({ type: "call_op", id, call: callId, op, ...(text === undefined ? {} : { text }) }));
    if (answer?.type !== "call_result") {
      return "unavailable";
    }
    return answer.outcome === "done" ? undefined : ((answer.code ?? "refused") as CallResultFrame["code"]);
  }

  answer(callId: string, askId: number, text: string, chosen?: readonly string[]): void {
    if (this.offered()) {
      this.#sides.send({
        type: "call_answer",
        call: callId,
        ask: askId,
        text,
        ...(chosen === undefined || chosen.length === 0 ? {} : { chosen: chosen.join(",") }),
      });
    }
  }

  /** A frame of the relay's about a call (rules 56 to 62). */
  async frame(frame: Extract<ToHomeFrame, { type: `call_${string}` }>): Promise<void> {
    switch (frame.type) {
      case "call_prepared":
      case "call_placed":
      case "call_result": {
        const waiting = this.#waiting.get(frame.id);
        this.#waiting.delete(frame.id);
        waiting?.resolve(frame);
        return;
      }
      case "call_frame":
        await this.#sides.desk()?.remoteFrame(frame.frame);
        return;
      case "call_piece":
        this.#pieceAnswered(frame);
        return;
      case "call_ended":
        // Taken beside the tunnel's other frames, whose `call_piece` answers it waits for (rule 62).
        void this.#take(frame);
        return;
    }
  }

  /** A data message of kind 4: a piece of a call's record or part, for the request it names (rule 62). */
  data(number: number, payload: Uint8Array): void {
    const piece = this.#pieces.get(number);
    if (piece?.frame?.size === undefined) {
      return;
    }
    piece.chunks.push(payload.slice());
    this.#pieces.delete(number);
    piece.resolve({ frame: piece.frame, bytes: joined(piece.chunks) });
  }

  // Inside.

  #ask(make: (id: number) => ToRelayFrame): Promise<Answer | undefined> {
    if (!this.offered()) {
      return Promise.resolve(undefined);
    }
    const id = this.#nextId();
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.#waiting.delete(id);
        resolve(undefined);
      }, ANSWER_WAIT_MS);
      this.#waiting.set(id, {
        resolve: (answer) => {
          clearTimeout(timer);
          resolve(answer);
        },
      });
      if (!this.#sides.send(make(id))) {
        this.#waiting.delete(id);
        clearTimeout(timer);
        resolve(undefined);
      }
    });
  }

  /**
   * An ended call (rule 61): its recording's parts kept first, then its record and card handed to the desk, then `call_ack`. A tunnel that goes
   * on the way leaves it at the relay, which sends it again; what was kept of it is kept once.
   */
  async #take(frame: Extract<ToHomeFrame, { type: "call_ended" }>): Promise<void> {
    const desk = this.#sides.desk();
    const words = decodeBase64url(frame.words);
    if (desk === undefined || words === undefined || this.#taking.has(frame.call)) {
      return;
    }
    this.#taking.add(frame.call);
    try {
      if (!(await this.#takeParts(frame.call, frame.parts))) {
        return;
      }
      let record: Uint8Array | undefined;
      if (frame.record > 0) {
        record = (await this.#whole(frame.call, 0))?.bytes;
        if (record === undefined || record.length !== frame.record) {
          return;
        }
      }
      const kept = await desk.remoteEnded({
        callId: frame.call,
        outcome: frame.outcome as Parameters<CallsDesk["remoteEnded"]>[0]["outcome"],
        seconds: frame.seconds,
        endedAt: frame.ended,
        leftVoicemail: frame.voicemail === true,
        usd: (frame.sparks ?? 0) / SPARKS_PER_USD,
        version: frame.version,
        words,
        record,
        audio: frame.parts > 0,
        ...(frame.answered === undefined ? {} : { answeredAt: frame.answered }),
        ...(frame.placed === undefined ? {} : { placed: frame.placed }),
      });
      this.#sides.send({ type: "call_ack", call: frame.call, ...(kept === "kept" ? {} : { refused: "unknown_call" }) });
      this.#sides.log("home.call", { step: "ended_taken", parts: frame.parts, outcome: kept });
    } finally {
      this.#taking.delete(frame.call);
    }
  }

  /** An ended call's recording's parts, each kept as it comes: false when the tunnel went before the last. */
  async #takeParts(callId: string, parts: number): Promise<boolean> {
    for (let index = 1; index <= parts; index++) {
      const piece = await this.#whole(callId, index);
      if (piece === undefined) {
        return false;
      }
      const part = partOf(piece.frame);
      if (part === undefined || !this.#sides.adopt(callId, part, piece.bytes)) {
        this.#sides.log("home.call", { step: "part_refused", sequence: index - 1 });
      }
    }
    return true;
  }

  /** One piece of a call whole, asked for from each offset in turn until its size is reached: undefined when it couldn't be had. */
  async #whole(
    callId: string,
    index: number,
  ): Promise<{ readonly frame: Extract<ToHomeFrame, { type: "call_piece" }>; readonly bytes: Uint8Array } | undefined> {
    const chunks: Uint8Array[] = [];
    let first: Extract<ToHomeFrame, { type: "call_piece" }> | undefined;
    let offset = 0;
    let size = 0;
    do {
      const piece = await this.#pull(callId, index, offset);
      if (piece === undefined) {
        return undefined;
      }
      first ??= piece.frame;
      size = piece.frame.size ?? 0;
      chunks.push(piece.bytes);
      offset += piece.bytes.length;
    } while (offset < size);
    return first === undefined ? undefined : { frame: first, bytes: joined(chunks) };
  }

  #pull(
    callId: string,
    index: number,
    offset: number,
  ): Promise<{ readonly frame: Extract<ToHomeFrame, { type: "call_piece" }>; readonly bytes: Uint8Array } | undefined> {
    const id = this.#nextId();
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.#pieces.delete(id);
        resolve(undefined);
      }, PIECE_WAIT_MS);
      this.#pieces.set(id, {
        chunks: [],
        resolve: (piece) => {
          clearTimeout(timer);
          resolve(piece);
        },
      });
      if (!this.#sides.send({ type: "call_get", id, call: callId, piece: index, offset })) {
        this.#pieces.delete(id);
        clearTimeout(timer);
        resolve(undefined);
      }
    });
  }

  #pieceAnswered(frame: Extract<ToHomeFrame, { type: "call_piece" }>): void {
    const piece = this.#pieces.get(frame.id);
    if (piece === undefined) {
      return;
    }
    if (frame.refused !== undefined) {
      this.#pieces.delete(frame.id);
      this.#sides.log("home.call", { step: "piece_refused", code: frame.refused });
      piece.resolve(undefined);
      return;
    }
    piece.frame = frame;
  }

  #nextId(): number {
    const id = this.#next;
    this.#next = this.#next >= 4_294_967_295 ? 1 : this.#next + 1;
    return id;
  }
}

function partOf(frame: Extract<ToHomeFrame, { type: "call_piece" }>): HandedPart | undefined {
  const { part, blob, sequence, offsetMs, lengthMs } = frame;
  return part === undefined || blob === undefined || sequence === undefined || offsetMs === undefined || lengthMs === undefined
    ? undefined
    : { id: part, blob, sequence, offsetMs, lengthMs };
}

function encode(bytes: Uint8Array): string {
  return encodeBase64url(bytes);
}

function joined(chunks: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(chunks.reduce((sum, chunk) => sum + chunk.length, 0));
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.length;
  }
  return out;
}
