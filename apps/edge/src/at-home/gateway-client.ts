// The runtime's side of the gateway (docs/specs/home/v1.md, rules 25 to 30): at home, every paid call of your Sylo leaves through its relay,
// since our keys and our money are never on the person's computer. A call goes as `gateway_request` on the tunnel, by role and with what the
// role's row lists (the messages, the query, the tool), never a model, an address, a key or a privacy field, which the gateway sets itself;
// its body follows as data messages of kind 2, and the answer comes back the same way, as a `Response` the metered layer reads as if the
// provider had answered it. Each call carries the authority that pays for it, chosen as it leaves (rule 26): a channel of a person connected,
// the receipt of a routine's or task's run, or a held message's one-turn intent.
//
// Nothing here is logged but roles, codes and sizes. A call the tunnel can't carry now fails as a provider out of reach does, and the layer
// above handles it as it would for a Sylo in the cloud.

import { DATA_GATEWAY, DATA_HEADER_BYTES, dataMessage, MAX_DATA_MESSAGE_BYTES, MAX_NUMBER, type ToHomeFrame, type ToRelayFrame } from "../home/frames.ts";
import type { GatewayRole } from "../home/gateway-body.ts";
import type { Log } from "../log.ts";
import { HomeGatewayRefused } from "../model/home-gateway.ts";

type Request = Extract<ToRelayFrame, { type: "gateway_request" }>;
export type Authority = Request["authority"];
export type GatewayCategory = Request["category"];

/** The most requests in flight at once (rule 30): one more is refused by the gateway, so the runtime waits for room instead. */
export const IN_FLIGHT = 16;
/** A body part's largest payload. */
const PART_BYTES = MAX_DATA_MESSAGE_BYTES - DATA_HEADER_BYTES;

/** What the gateway client needs of the runtime. */
export interface GatewaySides {
  readonly log: Log;
  /** Sends a relay frame, or a data message, on the open tunnel; false when none is open. */
  readonly send: (frame: ToRelayFrame) => boolean;
  readonly sendData: (bytes: Uint8Array) => boolean;
  /** The authority that pays for `role` now (rule 26), or undefined when nothing does: the call then isn't asked for. */
  readonly authority: (role: GatewayRole) => Authority | undefined;
}

/** One call to make through the gateway. */
export interface GatewayCall {
  readonly role: GatewayRole;
  readonly category: GatewayCategory;
  /** What the call is for, for booking and counts alone (rule 25): a value token. */
  readonly feature: string;
  readonly params?: Readonly<Record<string, unknown>>;
  /** The body: JSON for every role but `transcription`, whose body is the audio's bytes. */
  readonly body: Uint8Array;
  readonly signal?: AbortSignal;
}

/** A request in flight: its answer's stream once headed, and how it ends. */
interface Flight {
  readonly role: GatewayRole;
  readonly settle: (head: Response | HomeGatewayRefused) => void;
  /** Takes the call's abort listener off its signal, once the flight ends however it ends. */
  readonly detach: () => void;
  /** The answer's body once headed, until it is closed whole. */
  controller?: ReadableStreamDefaultController<Uint8Array> | undefined;
  ended: boolean;
}

export class GatewayClient {
  readonly #sides: GatewaySides;
  readonly #flights = new Map<number, Flight>();
  #next = 1;
  /** The places taken (rule 30): by calls in flight, and by calls given one that haven't asked yet. */
  #taken = 0;
  readonly #waiting: (() => void)[] = [];

  constructor(sides: GatewaySides) {
    this.#sides = sides;
  }

  /**
   * Makes one call: resolves with the answer as a `Response` once `gateway_head` comes, its body streaming the data messages that follow
   * until `gateway_end`. Rejects with `HomeGatewayRefused` for a `gateway_error`, no authority, no tunnel, or a tunnel that closed first.
   * Aborted, it stops the call at the relay; once headed, its body then errors with the signal's reason, as an aborted fetch's does.
   */
  async call(call: GatewayCall): Promise<Response> {
    const { signal } = call;
    signal?.throwIfAborted();
    await this.#room(signal);
    // A place is held from here, and each way out gives it back once: `#release` before the flight is made, `#finish` after.
    if (signal?.aborted === true) {
      this.#release();
      signal.throwIfAborted();
    }
    const authority = this.#sides.authority(call.role);
    if (authority === undefined) {
      this.#release();
      throw new HomeGatewayRefused("authority_refused", "no_channel");
    }
    const id = this.#id();
    const onAbort = () => {
      this.#sides.send({ type: "gateway_cancel", id });
      this.#finish(id, new HomeGatewayRefused("provider_failed", "cancelled"), signal?.reason);
    };
    const answered = new Promise<Response | HomeGatewayRefused>((settle) => {
      this.#flights.set(id, { role: call.role, settle, detach: () => signal?.removeEventListener("abort", onAbort), ended: false });
    });
    // Before anything is sent, so a flight that ends while it sends takes the listener off with it.
    signal?.addEventListener("abort", onAbort, { once: true });
    const request: Request = {
      type: "gateway_request",
      id,
      role: call.role,
      category: call.category,
      feature: call.feature,
      authority,
      params: call.params ?? {},
      size: call.body.length,
    };
    try {
      if (!this.#send(id, request, call.body)) {
        this.#finish(id, new HomeGatewayRefused("provider_failed", "no_tunnel"));
      }
    } catch (error) {
      // A request the tunnel can't encode at its minor ends here: left in flight, it would hold its place for good.
      this.#sides.log("home.gateway", { step: "unsent", role: call.role });
      this.#finish(id, new HomeGatewayRefused("provider_failed", "unsent"));
      throw error;
    }
    const settled = await answered;
    if (settled instanceof HomeGatewayRefused) {
      throw settled;
    }
    return settled;
  }

  /** The request, then its body in parts (rule 25): false once the tunnel takes one no more. */
  #send(id: number, request: Request, body: Uint8Array): boolean {
    if (!this.#sides.send(request)) {
      return false;
    }
    for (let at = 0; at < body.length; at += PART_BYTES) {
      if (!this.#sides.sendData(dataMessage(DATA_GATEWAY, id, body.subarray(at, at + PART_BYTES)))) {
        return false;
      }
    }
    return true;
  }

  /** A gateway frame from the relay (rule 29). */
  frame(frame: Extract<ToHomeFrame, { type: "gateway_head" | "gateway_end" | "gateway_error" }>): void {
    const flight = this.#flights.get(frame.id);
    if (flight === undefined) {
      return;
    }
    switch (frame.type) {
      case "gateway_head": {
        const body = new ReadableStream<Uint8Array>({
          start: (controller) => {
            flight.controller = controller;
          },
          cancel: () => {
            // A reader that stops before the end stops the call, and its place is free at once: the relay's end may never come.
            // One that read it all has nothing left to stop.
            if (this.#flights.get(frame.id) === flight) {
              this.#sides.send({ type: "gateway_cancel", id: frame.id });
              this.#finish(frame.id, new HomeGatewayRefused("provider_failed", "cancelled"));
            }
          },
        });
        const headers = frame.media === undefined ? {} : { "content-type": frame.media };
        flight.settle(new Response(body, { status: frame.status, headers }));
        return;
      }
      case "gateway_end":
        this.#sides.log("home.gateway", { step: "end", role: flight.role, ok: frame.ok, sparks: frame.sparks });
        if (frame.ok) {
          try {
            flight.controller?.close();
          } catch {
            // The reader cancelled the stream already.
          }
          // Closed with parts still queued, the stream is readable until they are read: erroring it now would drop them.
          flight.controller = undefined;
        }
        this.#finish(frame.id, new HomeGatewayRefused("provider_failed", "ended"), new HomeGatewayRefused("provider_failed", "cut"));
        return;
      case "gateway_error":
        this.#sides.log("home.gateway", { step: "refused", role: flight.role, code: frame.code });
        this.#finish(frame.id, new HomeGatewayRefused(frame.code, frame.detail));
        return;
    }
  }

  /** A part of an answer's body (rule 29), in order. */
  data(id: number, payload: Uint8Array): void {
    const flight = this.#flights.get(id);
    try {
      flight?.controller?.enqueue(payload.slice());
    } catch {
      // The reader went: the call is cancelled with its stream.
    }
  }

  /** The tunnel closed (rule 10): every call on it ends, its answer cut if it had begun. */
  closed(): void {
    for (const id of [...this.#flights.keys()]) {
      this.#finish(id, new HomeGatewayRefused("provider_failed", "tunnel_closed"));
    }
  }

  /**
   * Ends a flight once, however it ended: a call not yet headed rejects with `refused`, a body begun and not closed whole errors with `cut`, so no
   * reader waits on a flight that is gone, the call's listener comes off and its place goes back.
   */
  #finish(id: number, refused: HomeGatewayRefused, cut: unknown = refused): void {
    const flight = this.#flights.get(id);
    if (flight === undefined || flight.ended) {
      return;
    }
    flight.ended = true;
    this.#flights.delete(id);
    flight.detach();
    try {
      flight.controller?.error(cut);
    } catch {
      // The reader cancelled the stream already.
    }
    flight.settle(refused);
    this.#release();
  }

  /**
   * A number no request in flight has (rule 25). Counting up, an id comes back only after 2^32 - 2 others, long after the relay's end for one this
   * side ended first (a cancel), which then finds nothing here.
   */
  #id(): number {
    while (this.#flights.has(this.#next)) {
      this.#next = this.#next >= MAX_NUMBER ? 1 : this.#next + 1;
    }
    const id = this.#next;
    this.#next = this.#next >= MAX_NUMBER ? 1 : this.#next + 1;
    return id;
  }

  /** Takes one of the 16 places in flight (rule 30), waiting in turn for one; aborted while it waits, the call leaves the line and takes none. */
  async #room(signal: AbortSignal | undefined): Promise<void> {
    if (this.#taken < IN_FLIGHT && this.#waiting.length === 0) {
      this.#taken += 1;
      return;
    }
    await new Promise<void>((resolve, reject) => {
      const onAbort = () => {
        this.#waiting.splice(this.#waiting.indexOf(take), 1);
        reject(signal?.reason);
      };
      const take = () => {
        signal?.removeEventListener("abort", onAbort);
        resolve();
      };
      signal?.addEventListener("abort", onAbort, { once: true });
      this.#waiting.push(take);
    });
  }

  /** A place given back: straight to the call waiting longest, so none arriving meanwhile takes it out of turn, or free. */
  #release(): void {
    const next = this.#waiting.shift();
    if (next === undefined) {
      this.#taken -= 1;
    } else {
      next();
    }
  }
}
