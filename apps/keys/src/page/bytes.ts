// Bytes as base64url without padding, the form the specs write them in, and a comparison and wipe.

export function toBase64url(bytes: Uint8Array): string {
  let text = "";
  for (const byte of bytes) {
    text += String.fromCharCode(byte);
  }
  return btoa(text).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

/** Whether two byte strings are equal, in time that depends on their length alone. */
export function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) {
    return false;
  }
  let difference = 0;
  for (let i = 0; i < a.length; i += 1) {
    difference |= (a[i] ?? 0) ^ (b[i] ?? 0);
  }
  return difference === 0;
}

/** Zeroes `bytes` in place: a secret this page no longer needs. */
export function wipe(bytes: Uint8Array | undefined): void {
  bytes?.fill(0);
}

/** `bytes` joined end to end. */
export function concat(...parts: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

/** Bytes over an ArrayBuffer of their own, which WebAuthn and WebCrypto take. */
export type OwnBytes = Uint8Array<ArrayBuffer>;

export function own(bytes: Uint8Array): OwnBytes {
  return new Uint8Array(bytes);
}
