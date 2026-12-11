// What the documents' tables and the move of them into `core` blobs share (`docs-move.ts`): where the move stands, what the store gives the machine, and how a blob's
// plaintext is padded. A leaf of its own, so the store that keeps the documents can ask them without the machine that moves them importing the store.

/** Where the move of a person's documents into `core` blobs stands (`docs-move.ts`). */
export type DocsState = "none" | "dual" | "backfill" | "flipped";

/** The least a body is padded to, and the unit that doubles (Drive spec 3.3): the next 4 KiB times a power of two. */
const PAD_UNIT = 4096;

/** The length a payload of `length` bytes is padded to before it is sealed as a blob: the next 4 KiB times a power of two. */
export function paddedLength(length: number): number {
  let padded = PAD_UNIT;
  while (padded < length) {
    padded *= 2;
  }
  return padded;
}

/** A document's or thumbnail's plaintext as its blob carries it: its length in four bytes, the plaintext, then zeros up to `paddedLength`, so the blob's size shows less. */
export function padForBlob(payload: Uint8Array): Uint8Array {
  const padded = new Uint8Array(paddedLength(4 + payload.length));
  new DataView(padded.buffer).setUint32(0, payload.length);
  padded.set(payload, 4);
  return padded;
}

/** The plaintext inside a padded blob, or undefined when what it says of its own length does not fit it. */
export function unpadFromBlob(padded: Uint8Array): Uint8Array | undefined {
  if (padded.length < 4) {
    return undefined;
  }
  const length = new DataView(padded.buffer, padded.byteOffset, padded.byteLength).getUint32(0);
  return 4 + length <= padded.length && padded.length === paddedLength(4 + length) ? padded.slice(4, 4 + length) : undefined;
}

/** What the store gives this machine of the documents it keeps: the object copy opened, and the catalog record of a document queued for the backend. */
export interface DocsStoreAccess {
  /** A body's or thumbnail's object copy opened, as it was sealed (needs the `core` key). */
  openObject(record: string, rev: number, sealed: Uint8Array): Uint8Array;
  /** The object copy made again from the plaintext `openObject` gives, under the same record, version and context (needs the `core` key). */
  sealObject(record: string, rev: number, payload: Uint8Array): Uint8Array;
  /** The ids of up to `limit` documents whose words were never copied to the backend. */
  wordsToCopy(limit: number): string[];
  /** Queues a document's words as a `core` record of kind `artifact`. */
  copyWords(id: string): void;
}
