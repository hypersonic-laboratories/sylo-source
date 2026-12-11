/**
 * Bytes as base64 text, quickly: a kept picture is opened into memory and drawn from a data address on a phone (it never lies on the disk in the
 * clear: ./keeper.ts), so a megabyte goes through here every launch. The engine's own encoder where it has one; else the characters are made as
 * numbers in a buffer and turned to text a block at a time, which is many times faster on a phone than adding to a string a character at a time.
 */
const CODES = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/".split("").map((c) => c.charCodeAt(0));
const PAD = "=".charCodeAt(0);
/** Bytes a block: a multiple of three, so every block but the last ends on a whole group. */
const BLOCK = 3 * 4096;

export function base64Of(bytes: Uint8Array): string {
  const own = (bytes as { toBase64?: () => string }).toBase64;
  if (typeof own === "function") return own.call(bytes);
  const parts: string[] = [];
  const out = new Uint8Array((BLOCK / 3) * 4);
  for (let at = 0; at < bytes.length; at += BLOCK) {
    const end = Math.min(bytes.length, at + BLOCK);
    let o = 0;
    for (let i = at; i < end; i += 3) {
      const a = bytes[i] ?? 0;
      const b = i + 1 < end ? (bytes[i + 1] ?? 0) : -1;
      const c = i + 2 < end ? (bytes[i + 2] ?? 0) : -1;
      out[o++] = CODES[a >> 2] ?? 0;
      out[o++] = CODES[((a & 3) << 4) | (b < 0 ? 0 : b >> 4)] ?? 0;
      out[o++] = b < 0 ? PAD : (CODES[((b & 15) << 2) | (c < 0 ? 0 : c >> 6)] ?? 0);
      out[o++] = c < 0 ? PAD : (CODES[c & 63] ?? 0);
    }
    parts.push(String.fromCharCode.apply(null, out.subarray(0, o) as unknown as number[]));
  }
  return parts.join("");
}

/** What kind of picture these bytes are, by how they begin: a PNG, else a JPEG (the only two this app writes for a background). */
export function pictureType(bytes: Uint8Array): "image/png" | "image/jpeg" {
  return bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 ? "image/png" : "image/jpeg";
}
