// The people the person has written to before, kept so that work which has read from outside can still send to them (the capability limits that replace
// the hold; docs/specs/commands/v1.md). A mail, a share or an invitation that went out adds its recipients; work limited by an outside read sends only to people
// the person named in their own words or who are in this set. Nothing is kept in the clear: the set is one record sealed to `core` and kept in a value of the
// object's storage that survives hibernation, and it is opened only under a key. At most `MOST_CORRESPONDENTS` are kept, the newest.
import type { RecordContext } from "./sealed-store.ts";

/** Where the sealed set sits in the object's storage. */
export const CORRESPONDENTS_KEY = "approval.correspondents";

/** The most people the set keeps: past it the ones written to longest ago are forgotten. */
export const MOST_CORRESPONDENTS = 2000;

const CONTEXT: RecordContext = Object.freeze({ use: "record", scope: "core", kind: "correspondents", id: "people", version: 1 });

/** What the set reads of the object's storage and keys. */
export interface CorrespondentsHost {
  readonly kv: { get(key: string): unknown; put(key: string, value: unknown): void };
  /** The keys, or nothing while the object holds none. */
  keys():
    | { readonly unlocked: boolean; seal(ctx: RecordContext, plaintext: Uint8Array): Uint8Array; open(ctx: RecordContext, sealed: Uint8Array): Uint8Array }
    | undefined;
}

/**
 * A recipient as it is compared: an address is its mailbox lower-cased (`Ana <Ana@Example.com>` is `ana@example.com`); anything else, a name a share
 * is made with, is its trimmed text lower-cased.
 */
export function handleOf(recipient: string): string {
  const text = recipient.trim();
  const angled = text.match(/<([^<>\s]+@[^<>\s]+)>\s*$/u);
  return (angled?.[1] ?? text).toLowerCase();
}

/** Whether a handle is an address, which the person's words name by it anywhere in them; a name is found as a whole word instead. */
function isAddress(handle: string): boolean {
  return /^[^\s@<>]+@[^\s@<>]+$/u.test(handle);
}

/** The addresses in some of the person's words, lower-cased. */
function addressesIn(words: string): Set<string> {
  const found = new Set<string>();
  for (const match of words.matchAll(/[^\s@<>()[\],;:"']+@[^\s@<>()[\],;:"']+/gu)) {
    found.add(match[0].replace(/[.!?]+$/u, "").toLowerCase());
  }
  return found;
}

/**
 * Which of `recipients` the person's own words name: an address that appears in them, or a name that appears in them as a whole word, compared
 * lower-cased. The rest are returned as given.
 */
export function unnamedIn(recipients: readonly string[], words: readonly string[]): string[] {
  const addresses = new Set(words.flatMap((each) => [...addressesIn(each)]));
  const lowered = words.map((each) => each.toLowerCase());
  return recipients.filter((recipient) => {
    const handle = handleOf(recipient);
    if (isAddress(handle)) {
      return !addresses.has(handle);
    }
    const escaped = handle.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
    return handle === "" || !lowered.some((each) => new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, "u").test(each));
  });
}

export class Correspondents {
  readonly #host: CorrespondentsHost;

  constructor(host: CorrespondentsHost) {
    this.#host = host;
  }

  /** The recipients not in the set, as given. With no key to open it, every one: nothing is known that cannot be read. */
  unknown(recipients: readonly string[]): string[] {
    const known = new Set(this.#read());
    return recipients.filter((recipient) => !known.has(handleOf(recipient)));
  }

  /** Adds recipients a send went out to, newest last; the oldest go past `MOST_CORRESPONDENTS`. Nothing happens with no key to seal it with. */
  remember(recipients: readonly string[]): void {
    const keys = this.#host.keys();
    if (keys === undefined || !keys.unlocked || recipients.length === 0) {
      return;
    }
    const added = recipients.map(handleOf).filter((handle) => handle !== "");
    const kept = this.#read().filter((handle) => !added.includes(handle));
    const next = [...kept, ...new Set(added)].slice(-MOST_CORRESPONDENTS);
    this.#host.kv.put(CORRESPONDENTS_KEY, keys.seal(CONTEXT, new TextEncoder().encode(JSON.stringify(next))));
  }

  #read(): string[] {
    const keys = this.#host.keys();
    const held = this.#host.kv.get(CORRESPONDENTS_KEY);
    if (keys === undefined || !keys.unlocked || !(held instanceof ArrayBuffer || ArrayBuffer.isView(held))) {
      return [];
    }
    try {
      const bytes = held instanceof ArrayBuffer ? new Uint8Array(held) : new Uint8Array(held.buffer, held.byteOffset, held.byteLength);
      const parsed: unknown = JSON.parse(new TextDecoder().decode(keys.open(CONTEXT, bytes)));
      return Array.isArray(parsed) ? parsed.filter((each): each is string => typeof each === "string") : [];
    } catch {
      return [];
    }
  }
}
