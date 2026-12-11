// The Remote grant the person's devices sign (client protocol, rule 1095; device-host spec, rule 122): the object is kept whole and only relayed. The server reads it
// through the Rust core (no check of who signed it: each computer verifies it itself), refuses another account's and any `seq` not above the one it holds, and keeps
// the signed bytes in the person's own object, where they say an account's id, on or off, a number and a device's id, and nothing else.
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";

const KEY = "remote.grant";

/** What the core reads of a grant with no check (crypto objects spec, rule 309). */
export interface ReadGrant {
  readonly account: Uint8Array;
  readonly on: boolean;
  readonly seq: number;
  readonly signer: Uint8Array;
}

/** The core's reading of a grant, or undefined when it is not one. Absent where the build of the core has no such export, so every grant is refused. */
export type GrantReader = (grant: Uint8Array) => ReadGrant | undefined;

/** What stands, as the `apps` frame tells it: never the signed object. */
export interface GrantInfo {
  readonly on: boolean;
  readonly seq: number;
  readonly signer: string;
}

/** What became of a device's `remote_grant_set`: kept, or refused (not a grant, another account's, or no newer than the one that stands). */
export type GrantOutcome = "kept" | "refused";

interface Kept {
  readonly grant: string;
  readonly on: boolean;
  readonly seq: number;
  readonly signer: string;
  readonly account: string;
}

interface Store {
  get(key: string): unknown;
  put(key: string, value: unknown): void;
}

const isKept = (value: unknown): value is Kept => {
  const kept = value as Partial<Kept> | null;
  return (
    typeof kept === "object" &&
    kept !== null &&
    typeof kept.grant === "string" &&
    typeof kept.on === "boolean" &&
    Number.isSafeInteger(kept.seq) &&
    typeof kept.signer === "string" &&
    typeof kept.account === "string"
  );
};

export class RemoteGrants {
  readonly #kv: Store;
  readonly #read: () => { readonly account: Uint8Array; readonly read: GrantReader } | undefined;
  readonly #changed: () => void;

  /** `core` is what reads a grant and names the account, undefined while the object holds no keys: a grant is then refused, as the device sends it again after its sync. */
  constructor(kv: Store, core: () => { readonly account: Uint8Array; readonly read: GrantReader } | undefined, changed: () => void) {
    this.#kv = kv;
    this.#read = core;
    this.#changed = changed;
  }

  #kept(): Kept | undefined {
    const value = this.#kv.get(KEY);
    return isKept(value) ? value : undefined;
  }

  /** The signed grant that stands, as the device made it (base64url), for a host; undefined when none was set. */
  get blob(): string | undefined {
    return this.#kept()?.grant;
  }

  /** What stands, for the `apps` frame's Remote entry; undefined when none was set. */
  get info(): GrantInfo | undefined {
    const kept = this.#kept();
    return kept === undefined ? undefined : { on: kept.on, seq: kept.seq, signer: kept.signer };
  }

  /** A device's `remote_grant_set`. A kept grant is told to every device and computer through `changed`; a refused one changes nothing. */
  set(text: string): GrantOutcome {
    const core = this.#read();
    const bytes = decodeBase64url(text);
    const read = core === undefined || bytes === undefined ? undefined : core.read(bytes);
    if (core === undefined || read === undefined || !same(read.account, core.account) || read.seq < 1) {
      return "refused";
    }
    const standing = this.#kept();
    if (standing !== undefined && read.seq <= standing.seq) {
      return "refused";
    }
    this.#kv.put(KEY, {
      grant: encodeBase64url(bytes as Uint8Array),
      on: read.on,
      seq: read.seq,
      signer: encodeBase64url(read.signer),
      account: encodeBase64url(read.account),
    } satisfies Kept);
    this.#changed();
    return "kept";
  }
}

function same(one: Uint8Array, other: Uint8Array): boolean {
  return one.length === other.length && one.every((byte, index) => byte === other[index]);
}
