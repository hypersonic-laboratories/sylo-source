/**
 * HMAC-SHA-256 (RFC 2104 over FIPS 180-4), small and synchronous, for one use: a page's id keyed with this device's own key
 * (./derive `keyedPageIds`). A page is worked out on every change to the notes, inside a render's reach, so the platform's digests,
 * which answer later (Web Crypto's `subtle`), can't be waited on there; and the crypto core's are for the person's keys and sealed data.
 *
 * Checked against the standards' own vectors (./hmac.test.ts). Nothing here is a secret's only guard: an id is a route, and the key
 * keeps a route that leaves the device from being matched against names.
 */

import { sha256 } from "../../../core/platform/sha256";

/** A string's UTF-8 bytes (a lone surrogate as U+FFFD, as the platform's encoder writes it). */
export function utf8(text: string): Uint8Array {
  const out: number[] = [];
  for (const char of text) {
    let code = char.codePointAt(0) ?? 0xfffd;
    if (code >= 0xd800 && code <= 0xdfff) code = 0xfffd;
    if (code < 0x80) out.push(code);
    else if (code < 0x800) out.push(0xc0 | (code >> 6), 0x80 | (code & 63));
    else if (code < 0x10000) out.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 63), 0x80 | (code & 63));
    else out.push(0xf0 | (code >> 18), 0x80 | ((code >> 12) & 63), 0x80 | ((code >> 6) & 63), 0x80 | (code & 63));
  }
  return Uint8Array.from(out);
}

export { sha256 };

/** HMAC-SHA-256 of `message` under `key` (RFC 2104). */
export function hmacSha256(key: Uint8Array, message: Uint8Array): Uint8Array {
  const block = new Uint8Array(64);
  block.set(key.length > 64 ? sha256(key) : key);
  const inner = new Uint8Array(64 + message.length);
  const outer = new Uint8Array(64 + 32);
  for (let i = 0; i < 64; i++) {
    inner[i] = (block[i] as number) ^ 0x36;
    outer[i] = (block[i] as number) ^ 0x5c;
  }
  inner.set(message, 64);
  outer.set(sha256(inner), 64);
  return sha256(outer);
}

export function hex(bytes: Uint8Array): string {
  let out = "";
  for (const byte of bytes) out += byte.toString(16).padStart(2, "0");
  return out;
}
