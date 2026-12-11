// The account's heads as a `pay_start` carries them for a box that checks the approval itself (the browser-box spec, rule 186).

/** The heads a `pay_start` carries, as one base64url text: each head after its length in 4 bytes. */
export function readHeads(bytes: Uint8Array): Uint8Array[] | undefined {
  const heads: Uint8Array[] = [];
  let at = 0;
  while (at < bytes.length) {
    if (at + 4 > bytes.length) {
      return undefined;
    }
    const length = new DataView(bytes.buffer, bytes.byteOffset + at, 4).getUint32(0);
    at += 4;
    if (length === 0 || at + length > bytes.length) {
      return undefined;
    }
    heads.push(bytes.slice(at, at + length));
    at += length;
  }
  return heads.length === 0 ? undefined : heads;
}

/** The inverse of `readHeads`: what the cloud sends. */
export function writeHeads(heads: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(heads.reduce((sum, head) => sum + 4 + head.length, 0));
  let at = 0;
  for (const head of heads) {
    new DataView(out.buffer, at, 4).setUint32(0, head.length);
    out.set(head, at + 4);
    at += 4 + head.length;
  }
  return out;
}
