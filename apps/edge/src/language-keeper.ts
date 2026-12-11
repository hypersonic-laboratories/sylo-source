// The language the person set their app to (client protocol, capability `reply_language`), kept so a routine's run at 07:30 or a greeting, long after the device
// that told it went away, is written in it. A language is a fact about the person, so it is sealed with their other words (`core`, kind `language`) once their
// session is open, in a value of the object's storage that survives hibernation and is opened only under a key; the clear text is held in memory alone.
import type { RecordContext } from "./sealed-store.ts";

/** Where the sealed language sits in the object's storage. */
export const LANGUAGE_KEY = "language.tag";

const LANGUAGE_CONTEXT: RecordContext = Object.freeze({ use: "record", scope: "core", kind: "language", id: "tag", version: 1 });

/** What the keeper reads of the object's storage and keys. */
export interface LanguageHost {
  readonly kv: { get(key: string): unknown; put(key: string, value: unknown): void; delete(key: string): void };
  /** The keys, or nothing while the object holds none (a Sylo without a sealed store). */
  keys():
    | { readonly unlocked: boolean; seal(ctx: RecordContext, plaintext: Uint8Array): Uint8Array; open(ctx: RecordContext, sealed: Uint8Array): Uint8Array }
    | undefined;
}

/** The primary language of a BCP 47 tag, lower-case (`ko`, `es`), or none for a tag that does not start with a two or three letter language. */
export function primaryLanguage(tag: string): string | undefined {
  const primary = tag.split(/[-_]/u)[0] ?? "";
  return /^[A-Za-z]{2,3}$/u.test(primary) ? primary.toLowerCase() : undefined;
}

export class LanguageKeeper {
  readonly #host: LanguageHost;
  /** The language last told or opened, in memory only; forgotten with the keys. */
  #language: string | undefined;
  /** Whether `#language` was told and is not yet sealed. */
  #waiting: boolean;

  constructor(host: LanguageHost) {
    this.#host = host;
    this.#waiting = false;
  }

  /**
   * The person's app says its language: sealed at once when a key opens the object's storage; else held in memory and sealed by `keep` once the session is open
   * (a device's frame may be read before its keys are). False for a tag that names no language.
   */
  tell(tag: string): boolean {
    const language = primaryLanguage(tag);
    if (language === undefined) {
      return false;
    }
    this.#language = language;
    this.#waiting = true;
    this.keep();
    return true;
  }

  /** The session is open: a language told before it was is sealed now, unless the sealed value already says it. */
  keep(): void {
    const keys = this.#host.keys();
    if (!this.#waiting || this.#language === undefined || keys === undefined || !keys.unlocked) {
      return;
    }
    if (this.#opened() !== this.#language) {
      this.#host.kv.put(LANGUAGE_KEY, keys.seal(LANGUAGE_CONTEXT, new TextEncoder().encode(this.#language)));
    }
    this.#waiting = false;
  }

  /** The language the person's app is set to (`ko`): what was told this wake, else the sealed value while a key opens it; none before an app has told it. */
  read(): string | undefined {
    return this.#waiting ? this.#language : (this.#opened() ?? this.#language);
  }

  /** The keys went: the clear text goes with them; the sealed value stays. */
  forget(): void {
    this.#language = undefined;
    this.#waiting = false;
  }

  /** The sealed value, opened: none while no key opens it or nothing is sealed. */
  #opened(): string | undefined {
    const keys = this.#host.keys();
    const held = this.#host.kv.get(LANGUAGE_KEY);
    if (keys === undefined || !keys.unlocked || !(held instanceof ArrayBuffer || ArrayBuffer.isView(held))) {
      return undefined;
    }
    try {
      const bytes = held instanceof ArrayBuffer ? new Uint8Array(held) : new Uint8Array(held.buffer, held.byteOffset, held.byteLength);
      return primaryLanguage(new TextDecoder().decode(keys.open(LANGUAGE_CONTEXT, bytes)));
    } catch {
      return undefined;
    }
  }
}
