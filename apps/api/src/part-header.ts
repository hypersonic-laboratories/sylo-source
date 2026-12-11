// A package part's header as the backend reads one with no key (backend API spec, rule 162; crypto objects spec, rules 231, 236 and 282): the
// first CBOR value of the part's first 4096 bytes, decoded by the crypto core as canonical CBOR, then rule 48's member checks for an object
// of the type `backup`. The core has no key-less call that reads a backup's header, so the one step the core doesn't take here is finding
// where that first value ends, from the CBOR heads alone (RFC 8949, section 3); everything a value holds is decoded and judged canonical in
// the core. The part's own reader, holding `core`'s secret, opens it with the core's `open_backup` and checks it against the signed manifest.

import type { TapeValue } from "@sylo/crypto";

/** A backup's header is at most this many bytes (crypto objects spec, rules 49 and 231), read from a backup's first bytes. */
export const PART_HEADER_MAX = 4096;
/** The one KEM a backup's content key is wrapped with in this version (rule 231), and its encapsulated key's and wrap's lengths. */
const KEM = 32;
const ENC_LENGTH = 32;
const WRAP_LENGTH = 48;
const MEMBERS = new Set(["v", "type", "backup", "kem", "kid", "enc", "wrap", "ctx", "ext"]);

/** One CBOR head (RFC 8949, section 3.1): its major type, its argument, and where what follows it begins. */
type Head = { readonly major: number; readonly argument: number; readonly next: number } | "short" | "bad";

function headAt(bytes: Uint8Array, at: number): Head {
  if (at >= bytes.length) {
    return "short";
  }
  const initial = bytes[at] as number;
  const info = initial & 0x1f;
  if (info < 24) {
    return { major: initial >> 5, argument: info, next: at + 1 };
  }
  if (info > 27) {
    return "bad";
  }
  const size = 1 << (info - 24);
  if (at + 1 + size > bytes.length) {
    return "short";
  }
  let argument = 0;
  for (let index = 1; index <= size; index += 1) {
    argument = argument * 256 + (bytes[at + index] as number);
  }
  return { major: initial >> 5, argument, next: at + 1 + size };
}

// How many more values a head announces: an array's items, a map's keys and values, a tag's one value; and how many bytes a string's takes.
function announced(major: number, argument: number): { readonly values: number; readonly bytes: number } {
  if (major === 2 || major === 3) {
    return { values: 0, bytes: argument };
  }
  if (major === 4 || major === 5) {
    return { values: major === 4 ? argument : 2 * argument, bytes: 0 };
  }
  return { values: major === 6 ? 1 : 0, bytes: 0 };
}

/** Where the first CBOR value of `bytes` ends: `short` when the bytes end inside it, `bad` for an indefinite length or a reserved head. */
export function firstValueEnd(bytes: Uint8Array): number | "short" | "bad" {
  let at = 0;
  // How many values are still to be read: the first, then each array's items and each map's keys and values as their heads announce them.
  let pending = 1;
  while (pending > 0) {
    const head = headAt(bytes, at);
    if (typeof head === "string") {
      return head;
    }
    const more = announced(head.major, head.argument);
    at = head.next + more.bytes;
    pending += more.values - 1;
    // No value takes less than a byte, so a string or a count past the bytes left ends them first.
    if (at > bytes.length || pending > bytes.length - at) {
      return "short";
    }
  }
  return at;
}

/** What `readPartHeader` gives: the header's members as decoded and how long it is, or the code of rule 48 (or rule 236's step 1) it fails. */
export type ReadPartHeader =
  | { readonly ok: true; readonly ctx: Readonly<Record<string, TapeValue | undefined>>; readonly kid: Uint8Array; readonly headerLength: number }
  | { readonly ok: false; readonly code: string };

/**
 * A part's header from its first bytes and its whole length, as rule 236's step 1 reads a backup's own header: past 4096 bytes `too_large`,
 * cut short `malformed`, then the core's codes for canonical CBOR, then rule 48's steps 4 to 8 for the type `backup`.
 */
export function readPartHeader(
  prefix: Uint8Array,
  length: number,
  decodeCbor: (bytes: Uint8Array, limit: number) => { readonly ok: true; readonly value: TapeValue } | { readonly ok: false; readonly code: string },
): ReadPartHeader {
  const window = prefix.subarray(0, Math.min(prefix.length, length, PART_HEADER_MAX));
  const end = firstValueEnd(window);
  if (end === "short") {
    return { ok: false, code: window.length === PART_HEADER_MAX && length > PART_HEADER_MAX ? "too_large" : "malformed" };
  }
  if (end === "bad") {
    return { ok: false, code: "malformed" };
  }
  const decoded = decodeCbor(window.subarray(0, end), PART_HEADER_MAX);
  if (!decoded.ok) {
    return decoded;
  }
  const header = decoded.value;
  if (!isMap(header)) {
    return { ok: false, code: "malformed" };
  }
  return checkMembers(header, end);
}

function isMap(value: TapeValue | undefined): value is Readonly<Record<string, TapeValue | undefined>> {
  return typeof value === "object" && value !== null && !(value instanceof Uint8Array) && !Array.isArray(value);
}

function bytesOf(value: TapeValue | undefined, length: number): value is Uint8Array {
  return value instanceof Uint8Array && value.length === length;
}

// Rule 48's steps 4 to 8 over rule 231's table.
function checkMembers(header: Readonly<Record<string, TapeValue | undefined>>, headerLength: number): ReadPartHeader {
  if (header.v !== 1) {
    return { ok: false, code: "unsupported_version" };
  }
  if (header.type !== "backup") {
    return { ok: false, code: "wrong_type" };
  }
  const { kem, kid, ctx, ext } = header;
  if (typeof kem === "number" && Number.isInteger(kem) && kem >= 1 && kem <= 65_535 && kem !== KEM) {
    return { ok: false, code: "unknown_kem" };
  }
  const known = Object.keys(header).every((name) => MEMBERS.has(name));
  const formed =
    kem === KEM &&
    bytesOf(header.backup, 16) &&
    bytesOf(kid, 32) &&
    bytesOf(header.enc, ENC_LENGTH) &&
    bytesOf(header.wrap, WRAP_LENGTH) &&
    isMap(ctx) &&
    (ext === undefined || isMap(ext));
  if (!known || !formed || !bytesOf(kid, 32) || !isMap(ctx)) {
    return { ok: false, code: "invalid_object" };
  }
  if (isMap(ext) && Object.keys(ext).some((name) => name.startsWith("!"))) {
    return { ok: false, code: "unknown_critical_extension" };
  }
  return { ok: true, ctx, kid, headerLength };
}
