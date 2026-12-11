/**
 * The bytes of a locked file on the device (spec 2.3.2 step 2 and 2.3.3 steps 3 and 4): sealing a file's pieces under its item key before an upload into Locked, and
 * opening the pieces `file_get` streams (the object opened only the outer layer). Every seal and open is the core's (`lockSeal`, `lockOpen`); this cuts, pads and splits.
 * Plaintext lives only in the buffers returned, which the caller zeroes; nothing is written anywhere.
 */
import type { SyloCrypto } from "@sylo/crypto";
import { FILE_PIECE_BYTES } from "@sylo/protocol/client/files";

export type BytesCrypto = Pick<SyloCrypto, "lockSeal" | "lockOpen">;

/** The ids a piece's seal is bound to: the object's own blob context, with the id the device chose (it cannot know the blob ids the object draws). */
export const blobContext = (id: string) => ({ use: "blob", scope: "files", id }) as const;

/** The next 4 KiB times a power of two (Drive spec 3.3): what the object checks a last piece against. */
export function paddedLength(length: number): number {
  let padded = 4096;
  while (padded < length) padded *= 2;
  return padded;
}

type Who = { readonly ik: Uint8Array; readonly lock: Uint8Array; readonly kid: Uint8Array; readonly item: string };

const sealedLength = (crypto: BytesCrypto, who: Who, id: string, plain: number): number | undefined => {
  const made = crypto.lockSeal({ ...who, ctx: blobContext(id), plaintext: new Uint8Array(plain) });
  return made.ok ? made.sealed.length : undefined;
};

/**
 * The plaintext bytes each sealed piece but the last holds, so that a sealed piece is exactly one stored piece long (the object cuts the stream at `FILE_PIECE_BYTES`).
 * The envelope is linear in what it holds (a header, the bytes, a tag for each 64 KiB chunk), so one probe near the top gives the rest.
 */
export function wholePieceBytes(crypto: BytesCrypto, who: Who): number | undefined {
  const probe = FILE_PIECE_BYTES - 1024;
  const got = sealedLength(crypto, who, `${who.item}:0`, probe);
  if (got === undefined) return undefined;
  const fit = probe + (FILE_PIECE_BYTES - got);
  return sealedLength(crypto, who, `${who.item}:0`, fit) === FILE_PIECE_BYTES ? fit : undefined;
}

/** A file's pieces sealed for an upload into Locked: `pieceIds` (the ctx ids), `pieceBytes`, and the one stream the object cuts into pieces. */
export function sealPieces(crypto: BytesCrypto, who: Who, bytes: Uint8Array): { stream: Uint8Array; pieceIds: string[]; pieceBytes: number } | undefined {
  const pieceBytes = wholePieceBytes(crypto, who);
  if (pieceBytes === undefined) return undefined;
  const count = Math.max(1, Math.ceil(bytes.length / pieceBytes));
  const sealed: Uint8Array[] = [];
  const pieceIds: string[] = [];
  for (let index = 0; index < count; index += 1) {
    const slice = bytes.subarray(index * pieceBytes, (index + 1) * pieceBytes);
    const last = index === count - 1;
    const plaintext = last ? new Uint8Array(paddedLength(slice.length)) : slice;
    if (last) plaintext.set(slice);
    const id = `${who.item}:${index}`;
    const made = crypto.lockSeal({ ...who, ctx: blobContext(id), plaintext });
    if (last) plaintext.fill(0);
    if (!made.ok) return undefined;
    sealed.push(made.sealed);
    pieceIds.push(id);
  }
  const stream = new Uint8Array(sealed.reduce((all, piece) => all + piece.length, 0));
  let at = 0;
  for (const piece of sealed) {
    stream.set(piece, at);
    at += piece.length;
  }
  return { stream, pieceIds, pieceBytes };
}

/** What the inner record says of the pieces. */
export type PieceFacts = { readonly ids: readonly string[]; readonly plainSize: number; readonly pieceBytes?: number };

/** The plaintext length each piece holds (every one but the last is `pieceBytes`; the last is padded to a step). */
function plainLengths(facts: PieceFacts): number[] | undefined {
  const piece = facts.pieceBytes ?? FILE_PIECE_BYTES;
  const count = facts.ids.length;
  if (count === 0) return facts.plainSize === 0 ? [] : undefined;
  const keep = facts.plainSize - (count - 1) * piece;
  if (keep < 0 || keep > piece || !Number.isInteger(piece) || piece <= 0) return undefined;
  return facts.ids.map((_, index) => (index === count - 1 ? paddedLength(keep) : piece));
}

/**
 * Opens the stream `file_get` gave: splits it at the lengths each piece's seal takes, opens each under the item key and its own id, cuts the last back to the file's size and
 * joins them. Undefined for a stream that is not these pieces, a piece that does not open, or bytes that are not the size the record names; every opened piece is zeroed on the way.
 */
export function openStream(crypto: BytesCrypto, who: Who, facts: PieceFacts, stream: Uint8Array): Uint8Array | undefined {
  const plain = plainLengths(facts);
  if (plain === undefined) return undefined;
  const out = new Uint8Array(facts.plainSize);
  const piece = facts.pieceBytes ?? FILE_PIECE_BYTES;
  let from = 0;
  for (const [index, id] of facts.ids.entries()) {
    const length = sealedLength(crypto, who, id, plain[index] as number);
    if (length === undefined || from + length > stream.length) return wiped(out);
    const opened = crypto.lockOpen({ ...who, ctx: blobContext(id), sealed: stream.subarray(from, from + length) });
    from += length;
    if (!opened.ok) return wiped(out);
    const keep = Math.min(opened.plaintext.length, facts.plainSize - index * piece);
    out.set(opened.plaintext.subarray(0, keep), index * piece);
    opened.plaintext.fill(0);
  }
  return from === stream.length ? out : wiped(out);
}

function wiped(bytes: Uint8Array): undefined {
  bytes.fill(0);
  return undefined;
}
