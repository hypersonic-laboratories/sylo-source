// The filler (the browser-box spec, rules 74, 79, 80 and 82): each browser task's one-time fill key, which the crypto core makes and keeps
// the secret of, and the pending fill each offer makes. The core's two operations, making a key and opening a seal made to it, are reached
// through one seam (`FillerCore`), so the broker runs no keyed operation of its own. Everything here is the broker's memory alone.
import { encodeBase64url } from "@sylo/protocol/base64url";
import type { FillField } from "@sylo/protocol/box/ops";

/** What a seal held, once the core opened it (the crypto objects spec, rule 128): what the box types, held for the one call that types it. */
export type OpenedFill =
  | { readonly kind: "login"; readonly username?: string; readonly password?: string; readonly item?: string }
  | { readonly kind: "code"; readonly code: string };

/** What the filler hands the core to open a seal with: the fill it made, the field's kind, the origins as the box reads them now, its clock. */
export interface OpenRequest {
  readonly fill: Uint8Array;
  readonly field: FillField;
  readonly origin: string;
  readonly top: string;
  readonly now: number;
  readonly sealed: Uint8Array;
}

/** What the core signs a key under: the account, the hands grant's id, the grant's session key, and when the signed key ends (ms). */
export interface HostKeyInput {
  readonly account: Uint8Array;
  readonly grant: Uint8Array;
  readonly browser: Uint8Array;
  readonly exp: number;
}

export type SignedKey = { readonly ok: true; readonly signed: Uint8Array } | { readonly ok: false; readonly code: string };

export type Opening = { readonly ok: true; readonly fill: OpenedFill } | { readonly ok: false; readonly code: string };

/** One fill key the core made for one run in one start: the key object's bytes, and the way to open a seal made to it. */
export interface CoreFillKey {
  /** The `fill-key` object (the crypto objects spec, rule 125), which your Sylo relays to the person's devices. */
  readonly key: Uint8Array;
  /** Opens a seal made to this key, as rule 128 checks it: what it holds, or the code the core refused it with. */
  open(request: OpenRequest): Opening;
  /**
   * The key signed by a paired Chrome extension's session key, for the person's phone to check against its hands grant before it seals anything
   * to it (the crypto objects spec, rules 205 and 206): the core makes the bytes `sign` signs, and finishes the signed key. Absent where a key
   * is never signed, as in the cloud box.
   */
  signHost?(input: HostKeyInput, sign: (message: Uint8Array) => Promise<Uint8Array>): Promise<SignedKey>;
  /** Drops the key's secret in the core: no seal made to it opens after. */
  drop(): void;
}

/** The crypto core's filler operations: the seam the broker reaches the core through. */
export interface FillerCore {
  /** A new fill key for `run` in the box's `start`, its secret kept in the core alone. */
  makeKey(run: string, start: string): CoreFillKey;
}

/** A pending fill (rule 79): the fill's id and bytes, the run it is for, where it types and what kind of field that is, and when it was offered. */
export interface PendingFill<Place> {
  readonly id: string;
  readonly bytes: Uint8Array;
  readonly run: string;
  readonly place: Place;
  readonly kind: FillField;
  readonly at: number;
}

export interface FillerOptions {
  readonly core: FillerCore;
  /** The box's start: every key names it, so a seal for another start opens nothing. */
  readonly start: string;
  /** Random bytes and the clock; the runtime's when absent. */
  readonly random?: (count: number) => Uint8Array;
  readonly now?: () => number;
}

const FILL_ID_BYTES = 16;

export class Filler<Place> {
  readonly #core: FillerCore;
  readonly #start: string;
  readonly #random: (count: number) => Uint8Array;
  readonly #now: () => number;
  /** Each run's fill key, until its fills end or the box stops. */
  readonly #keys = new Map<string, CoreFillKey>();
  /** Each run's one pending fill. */
  readonly #pending = new Map<string, PendingFill<Place>>();

  constructor(options: FillerOptions) {
    this.#core = options.core;
    this.#start = options.start;
    this.#random = options.random ?? ((count) => crypto.getRandomValues(new Uint8Array(count)));
    this.#now = options.now ?? Date.now;
  }

  /** An offer of a field for `run`: the run's key, made now if it has none, and a new pending fill, which drops the one before. */
  offer(run: string, place: Place, kind: FillField): { readonly pending: PendingFill<Place>; readonly key: Uint8Array } {
    let key = this.#keys.get(run);
    if (key === undefined) {
      key = this.#core.makeKey(run, this.#start);
      this.#keys.set(run, key);
    }
    const bytes = this.#random(FILL_ID_BYTES);
    const pending: PendingFill<Place> = { id: encodeBase64url(bytes), bytes, run, place, kind, at: this.#now() };
    this.#pending.set(run, pending);
    return { pending, key: key.key };
  }

  /** Where the pending fill of that id is, left pending: what the person's hold is checked against before the fill is taken (rule 51). */
  placeOf(id: string): Place | undefined {
    return [...this.#pending.values()].find((each) => each.id === id)?.place;
  }

  /** Where each run's pending fill is, left pending: what a window's still checks (rule 158). */
  places(): Place[] {
    return [...this.#pending.values()].map((each) => each.place);
  }

  /**
   * The pending fill of that id, taken: from here it is used, whatever happens, so each seal is tried once. Undefined for none. A pending fill has no
   * clock of its own (rule 79): it waits as long as its request does, and ends with its field's document, Chrome's restart, `fill_end` or a newer offer.
   */
  take(id: string): PendingFill<Place> | undefined {
    const pending = [...this.#pending.values()].find((each) => each.id === id);
    if (pending === undefined) {
      return undefined;
    }
    this.#pending.delete(pending.run);
    return pending;
  }

  /** The run's key signed by a paired extension's session key; undefined where the run has no key or its core signs none. */
  signedKey(run: string, input: HostKeyInput, sign: (message: Uint8Array) => Promise<Uint8Array>): Promise<SignedKey> | undefined {
    return this.#keys.get(run)?.signHost?.(input, sign);
  }

  /** Opens a seal for a pending fill taken, with its run's key, on the filler's clock: what it holds, or the code the core refused it with. */
  open(pending: PendingFill<Place>, request: Pick<OpenRequest, "origin" | "top" | "sealed">): Opening {
    const key = this.#keys.get(pending.run);
    if (key === undefined) {
      return { ok: false, code: "wrong_recipient" };
    }
    return key.open({ ...request, fill: pending.bytes, field: pending.kind, now: this.#now() });
  }

  /** `fill_end` (rule 82): the run's key and pending fill go, if it holds either. */
  end(run: string): void {
    this.#pending.delete(run);
    this.#keys.get(run)?.drop();
    this.#keys.delete(run);
  }

  /** Chrome restarted, and every field went with its pages: each pending fill lapses, and the keys stay for the runs' next offers. */
  lapse(): void {
    this.#pending.clear();
  }

  /** The box stops: every key and pending fill goes. */
  stop(): void {
    for (const run of [...this.#keys.keys()]) {
      this.end(run);
    }
    this.#pending.clear();
  }
}
