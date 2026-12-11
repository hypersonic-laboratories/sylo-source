// The runtime's end of each home channel (docs/specs/home/v1.md, rules 14 to 18; crypto objects spec, rules 272 to 275): the responder of the
// device's handshake, on the activation's channel key the runtime's ticket names, through the crypto core's WASM; the device's channel proof
// checked before anything else is said or taken; then the inner connection, the client protocol unchanged, as fragments of each frame.
//
// A browser's proof names its grant by id alone, so the browser brings the grant in its inner `hello`, the frame after its proof (client
// protocol, rules 979 and 980). Until the proof verifies with it, that frame and whatever follows are kept, opened in order and bounded, and
// nothing is sent or acted on: the grant's id must be the proof's, the proof must verify with it against the chain, the clock and the cancel
// records, and the grant must be a web grant; only then does the keeper release anything under it, and only then is the `hello` read as the
// inner connection's. Any failure ends the channel `refused`; a `hello` without a grant, from an older browser, ends it `ended`.
//
// The person's own Chrome comes the same way under its hands grant, on a channel the relay marked `box` (client protocol, rules 998 and 999;
// the home spec, rules 70 and 71). Its grant must be a hands grant, the one the edge token named as well, and opens no data, so the keeper is
// asked nothing: the object links the Chrome instead, and the inner connection carries the browser box's link frames from the `box_admit`
// after the `hello`, which goes no further. A grant that ended (cancelled, past its time, or forgotten at the computer) ends the channel
// `grant_ended`, since nothing may be said on it before the proof verifies, and the Chrome forgets its link as on `box_end`.
//
// Each inner connection is one end of a WebSocket pair the object accepted itself, with the tags a client's or a companion's connection has,
// so your Sylo's own code takes it as it takes any device's connection: what the device's frames say reaches `webSocketMessage`, and what
// your Sylo sends it comes back here, is cut into fragments and sealed. The channel's keys stay in the core, behind the `HomeChannel`, and
// go when the channel ends. A device's reads and writes of its Sylo's records (`record_request`) are answered here, from the home's store.

import type { ChannelOpener, HomeChannel, Result } from "@sylo/crypto";
import { decodeBase64url } from "@sylo/protocol/base64url";
import { decodeClientFrame } from "@sylo/protocol/client/codec";
import { cutBinary, cutFrame, FragmentReader } from "@sylo/protocol/client/home";
import { type ChannelFrom, DATA_CHANNEL, dataMessage, MAX_CHANNEL_PAYLOAD_BYTES, type RuntimeChannelEnd } from "../home/frames.ts";
import type { Log } from "../log.ts";

/** How long a channel may wait for its proof once the handshake is answered (crypto objects spec, rule 274, provisional). */
export const PROOF_WAIT_MS = 30_000;
/** How long a channel lasts from its handshake (crypto objects spec, rule 275). */
export const CHANNEL_LIFE_MS = 24 * 60 * 60_000;

/** Every connection a home channel carries is tagged with its channel's number after this. */
export const CHANNEL_TAG_PREFIX = "channel:";

/** The tag of the inner connection of the channel numbered `channel`. */
export function channelTag(channel: number): string {
  return `${CHANNEL_TAG_PREFIX}${channel}`;
}

/** The most frames, and bytes of fragments, kept while a channel's proof and grant are checked (client protocol, rule 979). */
export const MAX_WAITING_FRAMES = 64;
export const MAX_WAITING_BYTES = 1_048_576;

/** Who opened a channel, once its proof verified: a full device, or a browser under its grant. */
export type Opener = ChannelOpener;
/** A browser's opener, under the web or hands grant its proof named. */
export type GrantOpener = Extract<ChannelOpener, { readonly by: "grant" }>;
/** What the keeper made of a release under a browser's grant: the keys are held now, or the code that refused them. */
export type GrantRelease = { readonly ok: true } | { readonly ok: false; readonly code: string };
/** What the object made of linking the person's own Chrome under its hands grant: linked, or the code that refused it, `ended` for a grant over. */
export type GrantLink = { readonly ok: true } | { readonly ok: false; readonly code: string; readonly ended?: true };

/** The codes of a hands grant's check that mean the grant is over, not that the proof failed: the Chrome forgets its link (rule 999). */
const GRANT_OVER: readonly string[] = ["cancelled", "expired"] as const;

/** What a channel needs of the runtime and its object. */
export interface ChannelSides {
  readonly now: () => number;
  readonly log: Log;
  /** The id of the ticket the tunnel's hello carried, which the device's handshake names (crypto objects spec, rule 272). */
  readonly ticket: () => Uint8Array | undefined;
  /** Answers a device's first handshake message as the responder. */
  readonly respond: (ticket: Uint8Array, message: Uint8Array) => Result<{ readonly channel: HomeChannel; readonly message: Uint8Array }>;
  /** The id of the grant a channel proof names, read from the proof without a key (rule 273): undefined for one naming none, or no proof. */
  readonly proofGrant: (proof: Uint8Array) => Uint8Array | undefined;
  /** The id of an intent (crypto objects spec, rule 11), undefined for bytes that don't decode as one. */
  readonly intentId: (intent: Uint8Array) => Uint8Array | undefined;
  /** Checks a channel proof against the pinned chain, the channel's hash and the object's cancel records (rule 274), a browser's with its grant. */
  readonly verify: (input: { readonly proof: Uint8Array; readonly hash: Uint8Array; readonly intent?: Uint8Array }) => Promise<Result<ChannelOpener>>;
  /**
   * The keys of a browser's grant for this activation, once its proof verified with it: held already, or released by the keeper with the
   * proof and the channel's hash (key release spec, rule 60), the login listed.
   */
  readonly release: (input: {
    readonly opener: GrantOpener;
    readonly grant: Uint8Array;
    readonly proof: Uint8Array;
    readonly hash: Uint8Array;
  }) => Promise<GrantRelease>;
  /** Links the person's own Chrome under its hands grant, once its proof verified with it (client protocol, rule 998). */
  readonly link: (input: { readonly opener: GrantOpener; readonly grant: Uint8Array }) => Promise<GrantLink>;
  /**
   * Opens the inner connection of a proven channel: the local end of a WebSocket pair whose other end the object accepted as a client's or a
   * companion's, under the grant its opener names, its keys released, or as the person's own Chrome's link under its hands grant; undefined
   * when the object takes none now.
   */
  readonly accept: (opener: Opener, channel: number, hash: Uint8Array) => Promise<WebSocket | undefined>;
  /** An inner frame the channel answers itself (a record's request), or undefined for the object's. Its answers go back on the channel. */
  readonly answer: (opener: Opener, text: string, reply: (text: string) => void) => boolean;
  /** A data message to the relay, and a frame telling it a channel ended (rule 16). */
  readonly toRelay: (bytes: Uint8Array) => void;
  readonly ended: (channel: number, reason: RuntimeChannelEnd) => void;
}

/**
 * One channel's state: waiting for the device's handshake, then its proof, for a browser then its `hello` with the grant and the grant's
 * checks, then open with its inner connection.
 */
interface Held {
  readonly number: number;
  readonly from: ChannelFrom;
  /** The id of the grant the edge token named, which the relay passed on (the home spec, rule 70): the proof's grant must be it. */
  readonly token?: Uint8Array | undefined;
  phase: "handshake" | "proof" | "grant" | "opening" | "open";
  channel?: HomeChannel;
  hash?: Uint8Array;
  readonly reader: FragmentReader;
  inner?: WebSocket;
  opener?: Opener;
  /** A browser's proof, kept unverified until its `hello` brings the grant it names. */
  proof?: Uint8Array | undefined;
  /** Inner frames that came before the inner connection opened, in order, and the bytes of fragments that came with them. */
  readonly waiting: string[];
  waitingBytes: number;
  timer?: ReturnType<typeof setTimeout> | undefined;
  readonly openedAt: number;
}

export class HomeChannels {
  readonly #sides: ChannelSides;
  readonly #held = new Map<number, Held>();

  constructor(sides: ChannelSides) {
    this.#sides = sides;
  }

  /** The channels open now, proven or not. */
  get count(): number {
    return this.#held.size;
  }

  /** The relay gave a device's channel a number (rule 14), with the grant id the edge token named for a browser's (rule 70): its handshake comes next. */
  open(number: number, from: ChannelFrom, grant?: string): void {
    this.#drop(number);
    const token = grant === undefined ? undefined : (decodeBase64url(grant) ?? new Uint8Array());
    this.#held.set(number, {
      number,
      from,
      token,
      phase: "handshake",
      reader: new FragmentReader(),
      waiting: [],
      waitingBytes: 0,
      openedAt: this.#sides.now(),
    });
  }

  /** A channel message from the device (rule 15), in order. */
  async data(number: number, payload: Uint8Array): Promise<void> {
    const held = this.#held.get(number);
    if (held === undefined) {
      return;
    }
    switch (held.phase) {
      case "handshake":
        this.#handshake(held, payload);
        return;
      case "proof":
        await this.#proof(held, payload);
        return;
      default:
        this.#transport(held, payload);
        return;
    }
  }

  /** The device's connection went (rule 16): the channel's keys and its inner connection end with it. */
  close(number: number): void {
    this.#drop(number);
  }

  /** Every channel ends: the tunnel closed, or the computer is going away. Nothing is told the relay, whose tunnel is gone or going. */
  closeAll(): void {
    for (const number of [...this.#held.keys()]) {
      this.#drop(number);
    }
  }

  /** Ends the channels past their 24 hours with `restarting`, so their devices open new ones (rule 16). */
  sweep(): void {
    const now = this.#sides.now();
    for (const held of [...this.#held.values()]) {
      if (now - held.openedAt >= CHANNEL_LIFE_MS) {
        this.#end(held.number, "restarting");
      }
    }
  }

  /** Ends every channel a device the chain no longer lists, or a grant now ended, opened (crypto objects spec, rule 274). */
  endWhere(test: (opener: Opener) => boolean): void {
    for (const held of [...this.#held.values()]) {
      if (held.opener !== undefined && test(held.opener)) {
        this.#end(held.number, "ended");
      }
    }
  }

  /**
   * The channels open at this moment, proven or not, as what ends them: called later, it ends those still open and no channel opened
   * since, not even one the relay gave the same number. For a rotation's pin (crypto objects spec, rules 52 and 341), where the kept
   * device may open a channel under the new head before the ones from before it are ended.
   */
  openNow(): () => void {
    const those = [...this.#held.values()];
    return () => {
      for (const held of those) {
        if (this.#held.get(held.number) === held) {
          this.#end(held.number, "ended");
        }
      }
    };
  }

  #handshake(held: Held, payload: Uint8Array): void {
    const ticket = this.#sides.ticket();
    const responded = ticket === undefined ? undefined : this.#sides.respond(ticket, payload);
    if (responded === undefined || !responded.ok) {
      this.#sides.log("home.channel", { step: "refused", code: responded?.code ?? "no_ticket" });
      this.#end(held.number, "refused");
      return;
    }
    held.channel = responded.channel;
    held.hash = responded.channel.hash;
    held.phase = "proof";
    held.timer = setTimeout(() => {
      if (this.#held.get(held.number) === held && (held.phase === "proof" || held.phase === "grant")) {
        this.#sides.log("home.channel", { step: "refused", code: "no_proof" });
        this.#end(held.number, "refused");
      }
    }, PROOF_WAIT_MS);
    this.#sides.toRelay(dataMessage(DATA_CHANNEL, held.number, responded.message));
  }

  async #proof(held: Held, payload: Uint8Array): Promise<void> {
    const opened = held.channel?.open(payload);
    if (opened === undefined || !opened.ok || held.hash === undefined) {
      this.#end(held.number, "refused");
      return;
    }
    const proof = opened.plaintext;
    // A browser's proof is checked with the grant its next frame brings (rules 979 and 998); a full device's proof names no grant.
    if (held.from !== "client") {
      if (this.#sides.proofGrant(proof) === undefined) {
        this.#refuse(held, "wrong_opener");
        return;
      }
      held.proof = proof;
      held.phase = "grant";
      return;
    }
    held.phase = "opening";
    const verified = await this.#sides.verify({ proof, hash: held.hash });
    if (this.#held.get(held.number) !== held) {
      return;
    }
    // A full device's proof on a client's connection, a browser's on a companion's or a Chrome's: the edge's mark and the proof must agree.
    if (!verified.ok || verified.by !== "device") {
      this.#refuse(held, verified.ok ? "wrong_opener" : verified.code);
      return;
    }
    await this.#open(held, verified);
  }

  /**
   * A browser's first inner frame, its proof kept unverified (rule 979): a `hello` with its grant, whose id must be the one the proof names
   * and the one the edge token named; then the proof verified with it, a web grant's alone on a companion's channel and a hands grant's on a
   * Chrome's; then a companion's keys released by the keeper, or the Chrome linked (rule 998). Only then is the channel open, a companion's
   * `hello` going on to the inner connection with whatever came after it, and a Chrome's what came after it alone. A `hello` without a grant
   * is an older browser's: ended (rule 980).
   */
  async #grant(held: Held, hello: string): Promise<void> {
    const proof = held.proof;
    const hash = held.hash;
    held.phase = "opening";
    held.proof = undefined;
    const decoded = decodeClientFrame(hello);
    if (proof === undefined || hash === undefined || !decoded.ok || decoded.frame.type !== "hello") {
      this.#refuse(held, "no_hello");
      return;
    }
    if (decoded.frame.grant === undefined) {
      this.#sides.log("home.channel", { step: "ended", code: "no_grant" });
      this.#end(held.number, "ended");
      return;
    }
    const grant = this.#namedGrant(held, proof, decoded.frame.grant);
    if (grant === undefined) {
      this.#refuse(held, "wrong_intent");
      return;
    }
    const verified = await this.#verified(held, proof, hash, grant);
    if (verified === undefined) {
      return;
    }
    if (held.from === "box") {
      await this.#link(held, verified, grant);
      return;
    }
    // The keeper is asked only now, with every check above passed (rule 979).
    const released = await this.#sides.release({ opener: verified, grant, proof, hash });
    if (this.#held.get(held.number) !== held) {
      return;
    }
    if (!released.ok) {
      this.#refuse(held, released.code);
      return;
    }
    await this.#open(held, verified);
  }

  /**
   * The opener a browser's proof verified with its grant, against the chain, the clock and the cancel records, a web grant's on a companion's
   * channel and a hands grant's on a Chrome's; undefined once the channel ended for it, or went meanwhile.
   */
  async #verified(held: Held, proof: Uint8Array, hash: Uint8Array, grant: Uint8Array): Promise<GrantOpener | undefined> {
    const verified = await this.#sides.verify({ proof, hash, intent: grant });
    if (this.#held.get(held.number) !== held) {
      return undefined;
    }
    if (!verified.ok) {
      if (held.from === "box" && GRANT_OVER.includes(verified.code)) {
        this.#grantEnded(held, verified.code);
      } else {
        this.#refuse(held, verified.code);
      }
      return undefined;
    }
    // A hands grant opens the person's own Chrome's channel, never a companion's, and a web grant never a Chrome's.
    if (verified.by !== "grant" || verified.kind !== (held.from === "box" ? "hands" : "web")) {
      this.#refuse(held, "wrong_audience");
      return undefined;
    }
    return verified;
  }

  /**
   * The grant a browser's `hello` brings, when its id is the one the proof names and the one the edge token named, which a relay of 1.12
   * passes on and a Chrome's channel always has (the home spec, rule 70); undefined otherwise.
   */
  #namedGrant(held: Held, proof: Uint8Array, text: string): Uint8Array | undefined {
    const grant = decodeBase64url(text);
    const named = this.#sides.proofGrant(proof);
    const id = grant === undefined ? undefined : this.#sides.intentId(grant);
    if (id === undefined || named === undefined || !sameBytes(id, named)) {
      return undefined;
    }
    const token = held.token ?? (held.from === "box" ? new Uint8Array() : id);
    return sameBytes(token, id) ? grant : undefined;
  }

  /**
   * The person's own Chrome, its hands grant's checks passed: a hands grant opens no data, so the keeper is asked nothing, and the object
   * links the Chrome under it instead. Its `hello` was the grant's alone and goes no further: the inner connection takes the browser box's
   * link frames, from the `box_admit` after it (client protocol, rule 998).
   */
  async #link(held: Held, verified: GrantOpener, grant: Uint8Array): Promise<void> {
    const linked = await this.#sides.link({ opener: verified, grant });
    if (this.#held.get(held.number) !== held) {
      return;
    }
    if (!linked.ok) {
      if (linked.ended === true) {
        this.#grantEnded(held, linked.code);
      } else {
        this.#refuse(held, linked.code);
      }
      return;
    }
    held.waiting.shift();
    await this.#open(held, verified);
  }

  /** The Chrome's grant is over: the channel ends `grant_ended`, nothing said on it, and the Chrome forgets its link (rule 999). */
  #grantEnded(held: Held, code: string): void {
    this.#sides.log("home.channel", { step: "grant_ended", code });
    this.#end(held.number, "grant_ended");
  }

  /** A proven channel opens its inner connection, then hands it the frames that came meanwhile, in order. */
  async #open(held: Held, verified: Opener): Promise<void> {
    if (held.timer !== undefined) {
      clearTimeout(held.timer);
      held.timer = undefined;
    }
    held.opener = verified;
    const inner = await this.#sides.accept(verified, held.number, held.hash ?? new Uint8Array());
    if (this.#held.get(held.number) !== held) {
      inner?.close(1000, "ended");
      return;
    }
    // The object takes none now: the device waits as after a failed connection, not at once.
    if (inner === undefined) {
      this.#end(held.number, "ended");
      return;
    }
    held.inner = inner;
    inner.accept();
    inner.addEventListener("message", (event) => {
      if (this.#held.get(held.number) !== held) {
        return;
      }
      if (typeof event.data === "string") {
        this.#say(held, event.data);
      } else if (event.data instanceof ArrayBuffer || ArrayBuffer.isView(event.data)) {
        // a data plane part of the Sylo's own: carried to the device as bytes, never dropped (the home spec, rule 17)
        this.#say(held, event.data);
      }
    });
    inner.addEventListener("close", () => {
      if (this.#held.get(held.number) === held) {
        this.#end(held.number, "ended");
      }
    });
    held.phase = "open";
    held.waitingBytes = 0;
    this.#sides.log("home.channel", { step: "open", by: verified.by, count: this.#held.size });
    for (const text of held.waiting.splice(0)) {
      this.#inner(held, text);
    }
  }

  #refuse(held: Held, code: string): void {
    this.#sides.log("home.channel", { step: "refused", code });
    this.#end(held.number, "refused");
  }

  #transport(held: Held, payload: Uint8Array): void {
    const opened = held.channel?.open(payload);
    if (opened === undefined || !opened.ok) {
      this.#end(held.number, "refused");
      return;
    }
    // Before the channel opens nothing it carries is acted on, and what is kept meanwhile is bounded (rule 979).
    const early = held.phase !== "open";
    if (early) {
      held.waitingBytes += opened.plaintext.length;
      if (held.waitingBytes > MAX_WAITING_BYTES) {
        this.#refuse(held, "over_limit");
        return;
      }
    }
    const taken = held.reader.take(opened.plaintext);
    if (!taken.ok) {
      this.#refuse(held, taken.code);
      return;
    }
    if (taken.binary !== undefined) {
      this.#binaryIn(held, taken.binary);
      return;
    }
    if (taken.frame === undefined) {
      return;
    }
    if (early) {
      if (held.waiting.length >= MAX_WAITING_FRAMES) {
        this.#refuse(held, "over_limit");
        return;
      }
      held.waiting.push(taken.frame);
      if (held.phase === "grant" && held.waiting.length === 1) {
        // A check that throws (the keeper's bridge gone, say) ends the channel rather than leave it waiting.
        this.#grant(held, taken.frame).catch(() => {
          if (this.#held.get(held.number) === held) {
            this.#refuse(held, "internal");
          }
        });
      }
      return;
    }
    this.#inner(held, taken.frame);
  }

  /** A device's binary message (a data plane part) goes to the inner connection once it is open, and is nothing before that. */
  #binaryIn(held: Held, bytes: Uint8Array): void {
    if (held.phase !== "open") {
      return;
    }
    try {
      held.inner?.send(bytes);
    } catch {
      this.#end(held.number, "ended");
    }
  }

  /** An inner frame from the device: a record's request is answered here, anything else goes to the object's connection. */
  #inner(held: Held, text: string): void {
    const opener = held.opener;
    if (opener === undefined) {
      return;
    }
    if (this.#sides.answer(opener, text, (reply) => this.#say(held, reply))) {
      return;
    }
    try {
      held.inner?.send(text);
    } catch {
      this.#end(held.number, "ended");
    }
  }

  /** An inner frame to the device: cut into fragments, each sealed in turn and sent as one data message (rule 17). */
  #say(held: Held, message: string | ArrayBuffer | ArrayBufferView): void {
    const channel = held.channel;
    if (channel === undefined) {
      return;
    }
    for (const plaintext of typeof message === "string" ? cutFrame(message) : cutBinary(bytesOf(message))) {
      const sealed = channel.seal(plaintext);
      if (!sealed.ok || sealed.message.length > MAX_CHANNEL_PAYLOAD_BYTES) {
        this.#end(held.number, "refused");
        return;
      }
      this.#sides.toRelay(dataMessage(DATA_CHANNEL, held.number, sealed.message));
    }
  }

  /** Ends a channel from the runtime's side: the relay is told why, and its keys and inner connection go. */
  #end(number: number, reason: RuntimeChannelEnd): void {
    if (this.#held.has(number)) {
      this.#drop(number);
      this.#sides.ended(number, reason);
    }
  }

  /** Forgets a channel: its keys go with its `HomeChannel`, and its inner connection is closed, so your Sylo sees the device leave. */
  #drop(number: number): void {
    const held = this.#held.get(number);
    if (held === undefined) {
      return;
    }
    this.#held.delete(number);
    if (held.timer !== undefined) {
      clearTimeout(held.timer);
    }
    held.channel?.drop();
    try {
      held.inner?.close(1000, "ended");
    } catch {
      // Closed already.
    }
  }
}

function bytesOf(message: ArrayBuffer | ArrayBufferView): Uint8Array {
  return message instanceof ArrayBuffer ? new Uint8Array(message) : new Uint8Array(message.buffer, message.byteOffset, message.byteLength);
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((byte, index) => byte === b[index]);
}
