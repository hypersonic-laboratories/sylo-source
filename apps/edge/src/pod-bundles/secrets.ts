// The keys a person types in for a pod app (spec A.2.5; apps spec rule 28): sealed to `core` in the Durable Object's own storage, one value for each app and key, with only the
// app, the name and the time in the clear. The writers are the device's `app_secret_set` and `app_secret_clear` frames (through `PodDesk`) and `keep` in `net.ts`, which stores what a
// declared origin's answer holds; the one reader is `net.ts` (and the guard that a key never reaches a model). Nothing here logs: callers log app, name and codes.
import { keyTail } from "@sylo/protocol/client/model";
import { type RecordContext, SealedStoreLocked, type Sealer, wantsKey } from "../sealed-store.ts";
import { type PodKv, PodLocked, PodUnreadable } from "./store.ts";

const PREFIX = "podb.sec.";
/** The most bytes of a key's value (the wire's limit). */
export const MAX_SECRET_BYTES = 8 * 1024;
/** A key shorter than this shows no tail: four characters of a short value would be most of it. */
const TAIL_MIN = 12;

export interface SecretsHost {
  readonly kv: PodKv;
  readonly sealer: Sealer | undefined;
  readonly now: () => number;
}

/** One key as the devices are told it: never the value, and the last four characters only of a plain value of some length. */
export interface SecretStatus {
  readonly name: string;
  readonly set: boolean;
  readonly at?: number;
  readonly tail?: string;
}

interface Kept {
  readonly at: number;
  readonly sealed: Uint8Array;
}

const contextOf = (app: string, name: string): RecordContext => ({ use: "record", scope: "core", kind: "pod-secret", id: `${app}:${name}`, version: 1 });
const keyOf = (app: string, name: string): string => `${PREFIX}${app}.${name}`;

/** A value at a path (`a.b.0.c`) of parsed JSON, own properties only; undefined where there is none. */
export function pathValue(root: unknown, path: string): unknown {
  let at: unknown = root;
  for (const part of path.split(".")) {
    if (at === null || typeof at !== "object" || !Object.hasOwn(at, part)) {
      return undefined;
    }
    at = (at as Record<string, unknown>)[part];
  }
  return at;
}

/** `root` with `value` put at `path`, objects along the way made when they are missing; undefined where the path runs through a value that is not an object. */
export function withPath(root: unknown, path: string, value: unknown): unknown {
  const parts = path.split(".");
  const copy: unknown = structuredClone(root);
  let at = copy;
  for (const [position, part] of parts.entries()) {
    if (at === null || typeof at !== "object" || part === "__proto__") {
      return undefined;
    }
    const holder = at as Record<string, unknown>;
    if (position === parts.length - 1) {
      holder[part] = value;
      return copy;
    }
    if (!Object.hasOwn(holder, part)) {
      holder[part] = {};
    }
    at = holder[part];
  }
  return copy;
}

export class AppSecrets {
  readonly #host: SecretsHost;

  constructor(host: SecretsHost) {
    this.#host = host;
  }

  /** The state of each of `names` for `app`. Needs no key to say whether one is set; the tail is told only while keys are held. */
  status(app: string, names: readonly { readonly name: string; readonly json?: boolean | undefined }[]): SecretStatus[] {
    return names.map(({ name, json }) => {
      const kept = this.#kept(app, name);
      const tail = kept === undefined || json === true ? undefined : this.#tail(app, name);
      return kept === undefined ? { name, set: false } : { name, set: true, at: kept.at, ...(tail === undefined ? {} : { tail }) };
    });
  }

  /** The last four characters of a plain key of some length; none while no key is held. */
  #tail(app: string, name: string): string | undefined {
    try {
      const value = this.value(app, name);
      return value !== undefined && value.length >= TAIL_MIN ? keyTail(value) : undefined;
    } catch (error) {
      if (error instanceof PodLocked || error instanceof PodUnreadable) {
        return undefined;
      }
      throw error;
    }
  }

  /** The value of a key, opened. Undefined when it is not set; throws `PodLocked` while no key is held. Called by `net.ts` alone, to put it in a request. */
  value(app: string, name: string): string | undefined {
    const kept = this.#kept(app, name);
    if (kept === undefined) {
      return undefined;
    }
    return new TextDecoder().decode(this.#open(contextOf(app, name), kept.sealed));
  }

  /** The values of every key set for `app`, for the check that none goes to a model. Keys that cannot be opened are skipped: with no key held nothing can be sent either. */
  values(app: string): string[] {
    const out: string[] = [];
    for (const [key] of [...this.#host.kv.list({ prefix: `${PREFIX}${app}.` })]) {
      try {
        const value = this.value(app, key.slice(`${PREFIX}${app}.`.length));
        if (value !== undefined) {
          out.push(value);
        }
      } catch (error) {
        if (!(error instanceof PodLocked || error instanceof PodUnreadable)) {
          throw error;
        }
      }
    }
    return out;
  }

  /** Keeps a value; false when it is empty, over 8 KiB, or no key is held (nothing is then kept). */
  set(app: string, name: string, value: string): boolean {
    const bytes = new TextEncoder().encode(value);
    if (bytes.length === 0 || bytes.length > MAX_SECRET_BYTES) {
      return false;
    }
    try {
      this.#host.kv.put(keyOf(app, name), { at: this.#host.now(), sealed: this.#seal(contextOf(app, name), bytes) } satisfies Kept);
      return true;
    } catch (error) {
      if (error instanceof PodLocked) {
        return false;
      }
      throw error;
    }
  }

  clear(app: string, name: string): void {
    this.#host.kv.delete(keyOf(app, name));
  }

  /** The app was removed or a new version no longer declares these: every key of it goes. */
  dropApp(app: string, keep: readonly string[] = []): void {
    for (const [key] of [...this.#host.kv.list({ prefix: `${PREFIX}${app}.` })]) {
      if (!keep.includes(key.slice(`${PREFIX}${app}.`.length))) {
        this.#host.kv.delete(key);
      }
    }
  }

  /** Every app that has any key kept, for sweeping those the registry no longer lists. */
  apps(): string[] {
    return [...new Set([...this.#host.kv.list({ prefix: PREFIX })].map(([key]) => key.slice(PREFIX.length).split(".")[0] ?? ""))];
  }

  #kept(app: string, name: string): Kept | undefined {
    const held = this.#host.kv.get(keyOf(app, name)) as Partial<Kept> | undefined;
    return held !== undefined && typeof held.at === "number" && held.sealed !== undefined ? (held as Kept) : undefined;
  }

  #seal(context: RecordContext, plaintext: Uint8Array): Uint8Array {
    const sealer = this.#host.sealer;
    if (sealer === undefined) {
      return plaintext;
    }
    try {
      return sealer.seal(context, plaintext) as Uint8Array;
    } catch (error) {
      if (error instanceof SealedStoreLocked || wantsKey(error)) {
        throw new PodLocked("app keys are sealed and no key is held", { cause: error });
      }
      throw error;
    }
  }

  #open(context: RecordContext, held: unknown): Uint8Array {
    if (!(held instanceof ArrayBuffer || ArrayBuffer.isView(held))) {
      throw new PodUnreadable();
    }
    const bytes = held instanceof ArrayBuffer ? new Uint8Array(held) : new Uint8Array(held.buffer, held.byteOffset, held.byteLength);
    const sealer = this.#host.sealer;
    if (sealer === undefined) {
      return bytes;
    }
    try {
      return sealer.open(context, bytes);
    } catch (error) {
      if (error instanceof SealedStoreLocked || wantsKey(error)) {
        throw new PodLocked("app keys are sealed and no key is held", { cause: error });
      }
      throw new PodUnreadable("an app key does not open", { cause: error });
    }
  }
}
