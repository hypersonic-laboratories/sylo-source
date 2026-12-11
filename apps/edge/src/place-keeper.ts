// Where the person is, kept so a routine's run at 07:30, long after the device that connected went away, can be told. Two sources: the place the network puts
// a connection in (`networkPlace`, Cloudflare's lookup of the connecting address: a guess, never an address) and the place the person told their Sylo
// themselves (client protocol, rule 994), which wins. Nothing about either is kept in the clear: a connection's place is held in this object's memory, and both are
// sealed with the person's other words (`core`, kind `place`) once their session is open, in a value of the object's storage that survives hibernation and
// is opened only under a key.
import { cleanPlace } from "./connect.ts";
import type { RecordContext } from "./sealed-store.ts";

/** Where the sealed place sits in the object's storage. */
export const PLACE_KEY = "place.city";

const PLACE_CONTEXT: RecordContext = Object.freeze({ use: "record", scope: "core", kind: "place", id: "city", version: 1 });

/** Where the person is as their Sylo holds it: the words, and whether the network guessed it or the person said it. */
export interface PlaceView {
  readonly text: string;
  readonly by: "network" | "you";
}

/** What the keeper reads of the object's storage and keys. */
export interface PlaceHost {
  readonly kv: { get(key: string): unknown; put(key: string, value: unknown): void; delete(key: string): void };
  /** The keys, or nothing while the object holds none (a Sylo without a sealed store). */
  keys():
    | { readonly unlocked: boolean; seal(ctx: RecordContext, plaintext: Uint8Array): Uint8Array; open(ctx: RecordContext, sealed: Uint8Array): Uint8Array }
    | undefined;
}

/** What the sealed value holds: the network's guess and the person's own words, either or both. */
interface Held {
  readonly network?: string;
  readonly own?: string;
}

export class PlaceKeeper {
  readonly #host: PlaceHost;
  /** The newest place a connection named, in memory only. */
  #heard: string | undefined;
  /** What the sealed value holds, as last sealed or opened. */
  #sealed: Held | undefined;

  constructor(host: PlaceHost) {
    this.#host = host;
  }

  /** A connection names its place (or none); held in memory until the session is open. */
  hear(place: string | undefined): void {
    const clean = cleanPlace(place);
    if (clean !== undefined) {
      this.#heard = clean;
    }
  }

  /** The person's session is open: what a connection named is sealed, unless the sealed value already says it. */
  keep(): void {
    const keys = this.#host.keys();
    if (this.#heard === undefined || keys === undefined || !keys.unlocked) {
      return;
    }
    const held = this.#held();
    if (held?.network !== this.#heard) {
      this.#write({ ...held, network: this.#heard });
    }
  }

  /**
   * The person says where they are (`own`), or takes it back (none): sealed at once, as it is the person's own word and no connection will say it again. False
   * where no key opens the sealed value or the words are no place, with nothing changed.
   */
  tell(own: string | undefined): boolean {
    const keys = this.#host.keys();
    const clean = own === undefined ? undefined : cleanPlace(own);
    if (keys === undefined || !keys.unlocked || (own !== undefined && clean === undefined)) {
      return false;
    }
    const held = this.#held();
    const next: Held = { ...(held?.network === undefined ? {} : { network: held.network }), ...(clean === undefined ? {} : { own: clean }) };
    // A place heard in memory but not yet sealed is sealed with it, so taking the person's words back leaves the guess to fall to.
    this.#write(this.#heard === undefined ? next : { ...next, network: this.#heard });
    return true;
  }

  /** Where the person is: their own words, else the newest connection's place, else the sealed guess while a key opens it; nothing when none is held. */
  read(): PlaceView | undefined {
    const own = this.#held()?.own;
    if (own !== undefined) {
      return { text: own, by: "you" };
    }
    const network = this.#heard ?? this.#held()?.network;
    return network === undefined ? undefined : { text: network, by: "network" };
  }

  /** The keys went: what was heard is forgotten with them, as a zone read back from the book is; the sealed value stays. */
  forget(): void {
    this.#heard = undefined;
    this.#sealed = undefined;
  }

  #write(held: Held): void {
    const keys = this.#host.keys();
    if (keys === undefined) {
      return;
    }
    if (held.network === undefined && held.own === undefined) {
      this.#host.kv.delete(PLACE_KEY);
    } else {
      this.#host.kv.put(PLACE_KEY, keys.seal(PLACE_CONTEXT, new TextEncoder().encode(JSON.stringify(held))));
    }
    this.#sealed = held;
  }

  /** The sealed value, opened: a value sealed before the person could say it is the guess alone, as plain text. */
  #held(): Held | undefined {
    const keys = this.#host.keys();
    const held = this.#host.kv.get(PLACE_KEY);
    if (keys === undefined || !keys.unlocked || !(held instanceof ArrayBuffer || ArrayBuffer.isView(held))) {
      return this.#sealed;
    }
    try {
      const bytes = held instanceof ArrayBuffer ? new Uint8Array(held) : new Uint8Array(held.buffer, held.byteOffset, held.byteLength);
      this.#sealed = parsed(new TextDecoder().decode(keys.open(PLACE_CONTEXT, bytes)));
      return this.#sealed;
    } catch {
      return this.#sealed;
    }
  }
}

function parsed(text: string): Held {
  try {
    const json: unknown = JSON.parse(text);
    if (typeof json === "object" && json !== null && !Array.isArray(json)) {
      const network = cleanPlace(Reflect.get(json, "network") as string | undefined);
      const own = cleanPlace(Reflect.get(json, "own") as string | undefined);
      return { ...(network === undefined ? {} : { network }), ...(own === undefined ? {} : { own }) };
    }
  } catch {
    // plain text: a city sealed before the person could say where they are
  }
  const network = cleanPlace(text);
  return network === undefined ? {} : { network };
}
