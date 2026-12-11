// The keyed digest a mark of a removed value is made with (`@sylo/protocol/client/details`, `valueGone`). Marks live sealed in the profile and hold no value: each mark has a
// random key of its own, and the digest of the value is HMAC-SHA-256 of its form (`removedValueForm`) under that key, so two marks of one value look nothing alike and no
// value is read off a mark without trying it. It is bookkeeping of the edge's, like a call number's at the phone line: it opens nothing, so it is not the crypto core's.
// The same marks keep the value out of every read of the person's history (`RemovedValues`): a text is read for what could be a value and each is tried under
// each mark's key, so a value removed in the app or by `sylo details remove` never comes back from a search, the recall, Lately, the Journal or the sweep.
import { type Gone, parseValueGone, type ValueDigest, type ValueSpan, valueSpans } from "@sylo/protocol/client/details";

const encoder = new TextEncoder();

function base64url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
}

function unbase64url(text: string): Uint8Array {
  const padded = text.replaceAll("-", "+").replaceAll("_", "/");
  return Uint8Array.from(atob(padded.padEnd(Math.ceil(padded.length / 4) * 4, "=")), (char) => char.charCodeAt(0));
}

/** A fresh key for one mark: 16 random bytes. */
export function newMarkKey(): string {
  return base64url(crypto.getRandomValues(new Uint8Array(16)));
}

/** A mark's key, as the digests under it are made. */
function markKey(salt: string): Promise<CryptoKey> {
  return crypto.subtle.importKey("raw", unbase64url(salt), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
}

async function digestUnder(key: CryptoKey, form: string): Promise<string> {
  return base64url(new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(`sylo/removed-value/v1\n${form}`))));
}

/** The digest of a value's form under a mark's key. */
export const valueDigest: ValueDigest = async (salt, form) => digestUnder(await markKey(salt), form);

/** What a read shows in place of a value the person took out of Personal Info. */
export const TAKEN_OUT = "[taken out of Personal Info]";

/** The most hold forms whose answer a filter remembers: past it, the oldest are tried again. */
const KNOWN_FORMS = 20_000;

/**
 * The values the person took out of Personal Info (the marks `v:` of their profile's `gone`, made when they removed a detail in the app or asked their Sylo to
 * remove it), as every read of their history meets them: a chat hit, a note, a line of the Journal or a fact the sweep would keep that holds one of them shows it
 * as `TAKEN_OUT` or not at all. The marks hold no value, so a text is read for what could be one (`valueSpans`) and each is tried under each mark's own key. What
 * a stretch was found to be is remembered while the marks stand, so the same notes read again cost nothing; one filter is made per set of marks, held while the
 * keys are and dropped with them.
 */
export class RemovedValues {
  readonly #marks: readonly { readonly salt: string; readonly digest: string; key?: Promise<CryptoKey> }[];
  readonly #known = new Map<string, boolean>();

  constructor(gone: readonly Gone[]) {
    this.#marks = gone.flatMap((mark) => {
      const parts = parseValueGone(mark.key);
      return parts === undefined ? [] : [{ salt: parts.salt, digest: parts.digest }];
    });
  }

  /** Whether there is no value to keep out: every read is as it was. */
  get none(): boolean {
    return this.#marks.length === 0;
  }

  /** Whether `text` holds a value they took out (or is too long to tell, with marks to try). */
  async holds(text: string | undefined): Promise<boolean> {
    if (this.none || text === undefined) {
      return false;
    }
    const spans = valueSpans(text);
    return spans === undefined || (await this.#found(spans)).length > 0;
  }

  /** Whether any of `texts` holds one. */
  async holdsAny(texts: readonly (string | undefined)[]): Promise<boolean> {
    for (const text of texts) {
      if (await this.holds(text)) {
        return true;
      }
    }
    return false;
  }

  /** `text` with each value they took out shown as `TAKEN_OUT`; a text too long to tell is `TAKEN_OUT` whole. */
  async scrub(text: string): Promise<string> {
    if (this.none) {
      return text;
    }
    const spans = valueSpans(text);
    if (spans === undefined) {
      return TAKEN_OUT;
    }
    const found = (await this.#found(spans)).toSorted((a, b) => a.start - b.start || b.end - a.end);
    let out = "";
    let at = 0;
    for (const span of found) {
      if (span.end <= at) {
        continue;
      }
      out += span.start >= at ? `${text.slice(at, span.start)}${TAKEN_OUT}` : "";
      at = span.end;
    }
    return found.length === 0 ? text : `${out}${text.slice(at)}`;
  }

  /** The stretches whose form is a removed value's. */
  async #found(spans: readonly ValueSpan[]): Promise<ValueSpan[]> {
    const found: ValueSpan[] = [];
    for (const span of spans) {
      if (await this.#removed(span.form)) {
        found.push(span);
      }
    }
    return found;
  }

  async #removed(form: string): Promise<boolean> {
    const known = this.#known.get(form);
    if (known !== undefined) {
      return known;
    }
    let removed = false;
    for (const mark of this.#marks) {
      mark.key ??= markKey(mark.salt);
      if ((await digestUnder(await mark.key, form)) === mark.digest) {
        removed = true;
        break;
      }
    }
    if (this.#known.size >= KNOWN_FORMS) {
      this.#known.delete(this.#known.keys().next().value as string);
    }
    this.#known.set(form, removed);
    return removed;
  }
}

/** The notes that hold no value the person took out of Personal Info, in their words or the value they type: what a search, the recall and Lately draw on. */
export async function withoutRemoved<T extends { readonly text: string; readonly value?: string | undefined }>(
  notes: readonly T[],
  removed: RemovedValues,
): Promise<T[]> {
  if (removed.none) {
    return [...notes];
  }
  const kept: T[] = [];
  for (const note of notes) {
    if (!(await removed.holdsAny([note.text, note.value]))) {
      kept.push(note);
    }
  }
  return kept;
}

/** What tells one set of value marks from another, for a filter held while they stand and a cache made from what they keep out. Digests only, never a value. */
export function valueMarksKey(gone: readonly Gone[]): string {
  return gone.flatMap((mark) => (parseValueGone(mark.key) === undefined ? [] : [mark.key])).join(" ");
}
