const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const LOOKUP = new Map<string, number>(Array.from(ALPHABET, (c, i) => [c, i]));

/** The bytes of standard base64 text, or undefined when it is not canonical base64 (the only kind a bundle holds): padded, with zero bits in the last digit. */
export function decodeBase64(text: string): Uint8Array | undefined {
  if (text.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(text)) {
    return undefined;
  }
  const pad = text.endsWith("==") ? 2 : text.endsWith("=") ? 1 : 0;
  const last = LOOKUP.get(text[text.length - 1 - pad] ?? "") ?? 0;
  if ((pad === 1 && (last & 3) !== 0) || (pad === 2 && (last & 15) !== 0)) {
    return undefined;
  }
  const out = new Uint8Array((text.length / 4) * 3 - pad);
  let at = 0;
  for (let i = 0; i < text.length; i += 4) {
    const a = LOOKUP.get(text[i] ?? "") ?? 0;
    const b = LOOKUP.get(text[i + 1] ?? "") ?? 0;
    const c = LOOKUP.get(text[i + 2] ?? "") ?? 0;
    const d = LOOKUP.get(text[i + 3] ?? "") ?? 0;
    const word = (a << 18) | (b << 12) | (c << 6) | d;
    if (at < out.length) out[at++] = (word >> 16) & 255;
    if (at < out.length) out[at++] = (word >> 8) & 255;
    if (at < out.length) out[at++] = word & 255;
  }
  return out;
}
