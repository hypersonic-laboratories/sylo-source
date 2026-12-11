// The URL Standard's `application/x-www-form-urlencoded` serializer and parser, written out so a consent URL, a token request and a device's
// check read the same on every runtime: the apps run on engines whose URLSearchParams differ, and the consent URL must be byte for byte the
// spec's (connectors spec, rules 15 and 16).

const encoder = new TextEncoder();
// biome-ignore lint/security/noSecrets: the hex digits, which only look random.
const HEX = "0123456789ABCDEF";

/** Name and value pairs, in order. */
export type FormPairs = readonly (readonly [string, string])[];

/** Serializes `pairs` as `URLSearchParams` does: `&` between pairs, `+` for a space, and each other byte outside `*-._` and ASCII alphanumerics percent-encoded. */
export function serializeForm(pairs: FormPairs): string {
  return pairs.map(([name, value]) => `${encodeComponent(name)}=${encodeComponent(value)}`).join("&");
}

/** Parses a query or a body as the URL Standard does: `+` is a space, each `%XX` a byte, and the bytes read as UTF-8 with replacement. */
export function parseForm(text: string): [string, string][] {
  const pairs: [string, string][] = [];
  for (const sequence of text.split("&")) {
    if (sequence === "") {
      continue;
    }
    const equals = sequence.indexOf("=");
    const name = equals === -1 ? sequence : sequence.slice(0, equals);
    const value = equals === -1 ? "" : sequence.slice(equals + 1);
    pairs.push([decodeComponent(name), decodeComponent(value)]);
  }
  return pairs;
}

function encodeComponent(text: string): string {
  let encoded = "";
  for (const byte of encoder.encode(text)) {
    if (byte === 0x20) {
      encoded += "+";
    } else if (isUnreserved(byte)) {
      encoded += String.fromCharCode(byte);
    } else {
      encoded += `%${HEX[byte >> 4]}${HEX[byte & 15]}`;
    }
  }
  return encoded;
}

function isUnreserved(byte: number): boolean {
  return (
    (byte >= 0x30 && byte <= 0x39) ||
    (byte >= 0x41 && byte <= 0x5a) ||
    (byte >= 0x61 && byte <= 0x7a) ||
    byte === 0x2a ||
    byte === 0x2d ||
    byte === 0x2e ||
    byte === 0x5f
  );
}

function decodeComponent(text: string): string {
  const input = encoder.encode(text.replaceAll("+", " "));
  const bytes: number[] = [];
  for (let index = 0; index < input.length; index++) {
    const byte = input[index] ?? 0;
    const high = hexValue(input[index + 1]);
    const low = hexValue(input[index + 2]);
    if (byte === 0x25 && high !== undefined && low !== undefined) {
      bytes.push(high * 16 + low);
      index += 2;
    } else {
      bytes.push(byte);
    }
  }
  return new TextDecoder().decode(Uint8Array.from(bytes));
}

function hexValue(byte: number | undefined): number | undefined {
  if (byte === undefined) {
    return undefined;
  }
  if (byte >= 0x30 && byte <= 0x39) {
    return byte - 0x30;
  }
  if (byte >= 0x41 && byte <= 0x46) {
    return byte - 0x37;
  }
  return byte >= 0x61 && byte <= 0x66 ? byte - 0x57 : undefined;
}
