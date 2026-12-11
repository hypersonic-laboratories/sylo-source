// The public half of the GPG key that signs the Linux downloads and their SHA256SUMS: served at /download/keys/sylo-release.asc and named
// by its fingerprint on the page, so a person can check a download without trusting the bucket it came from. The key lives here, in the
// repository, for that reason: whoever can write to the bucket still can't swap the key. Empty until the key is made (README.md says how);
// until then the key isn't served and the page names none.

/** The key exactly as `gpg --armor --export <fingerprint>` prints it. */
export const RELEASE_KEY_ARMORED = "";

export interface ReleaseKey {
  readonly armored: string;
  /** The primary key's v4 fingerprint: 40 upper-case hex digits. */
  readonly fingerprint: string;
}

const BEGIN = "-----BEGIN PGP PUBLIC KEY BLOCK-----";
const END = "-----END PGP PUBLIC KEY BLOCK-----";
const PUBLIC_KEY_TAG = 6;

/** RFC 4880 section 6.1's CRC-24 over the decoded bytes, which the armor's `=` line carries: a key pasted with a line missing fails it. */
function crc24(bytes: Uint8Array): number {
  let crc = 0xb704ce;
  for (const byte of bytes) {
    crc ^= byte << 16;
    for (let bit = 0; bit < 8; bit += 1) {
      crc <<= 1;
      if (crc & 0x1000000) {
        crc ^= 0x1864cfb;
      }
    }
  }
  return crc & 0xffffff;
}

function base64Bytes(text: string): Uint8Array | undefined {
  try {
    return Uint8Array.from(atob(text), (character) => character.charCodeAt(0));
  } catch {
    return undefined;
  }
}

/** The armor's bytes, or undefined unless it's one public key block whose checksum, when it has one, holds. */
function dearmor(armored: string): Uint8Array | undefined {
  const lines = armored.trim().split(/\r?\n/);
  if (lines[0] !== BEGIN || lines.at(-1) !== END) {
    return undefined;
  }
  const inside = lines.slice(1, -1);
  // Armor headers ("Comment: …") end at the first empty line; a block without headers starts with it.
  const blank = inside.findIndex((line) => line.trim() === "");
  const body = blank === -1 ? inside : inside.slice(blank + 1);
  const checksum = body.at(-1)?.startsWith("=") === true ? body.pop() : undefined;
  const bytes = base64Bytes(body.join("").replace(/\s/g, ""));
  if (bytes === undefined || bytes.length === 0) {
    return undefined;
  }
  if (checksum !== undefined) {
    const sum = base64Bytes(checksum.slice(1));
    if (sum === undefined || sum.length !== 3 || ((sum[0] ?? 0) << 16) + ((sum[1] ?? 0) << 8) + (sum[2] ?? 0) !== crc24(bytes)) {
      return undefined;
    }
  }
  return bytes;
}

/** Where a packet's body starts and how long it is, from the bytes after a new-format header (RFC 4880 section 4.2.2). */
function newFormatLength(bytes: Uint8Array): { readonly start: number; readonly length: number } | undefined {
  const first = bytes[1] ?? 0;
  if (first < 192) {
    return { start: 2, length: first };
  }
  if (first < 224) {
    return { start: 3, length: ((first - 192) << 8) + (bytes[2] ?? 0) + 192 };
  }
  // 224 to 254 are partial lengths, which a key packet never has.
  return first === 255 && bytes.length >= 6 ? { start: 6, length: new DataView(bytes.buffer, bytes.byteOffset + 2, 4).getUint32(0) } : undefined;
}

/** The same for an old-format header (section 4.2.1), as `gpg --export` writes a v4 key: its low two bits say how many length bytes follow. */
function oldFormatLength(bytes: Uint8Array): { readonly start: number; readonly length: number } | undefined {
  const lengthBytes = [1, 2, 4][(bytes[0] ?? 0) & 0x03];
  if (lengthBytes === undefined || bytes.length < 1 + lengthBytes) {
    return undefined;
  }
  let length = 0;
  for (let index = 1; index <= lengthBytes; index += 1) {
    length = length * 256 + (bytes[index] ?? 0);
  }
  return { start: 1 + lengthBytes, length };
}

/** The first packet's tag and body, when the bytes hold all of it. */
function firstPacket(bytes: Uint8Array): { readonly tag: number; readonly body: Uint8Array } | undefined {
  const header = bytes[0] ?? 0;
  if ((header & 0x80) === 0) {
    return undefined;
  }
  const isNew = (header & 0x40) !== 0;
  const tag = isNew ? header & 0x3f : (header >> 2) & 0x0f;
  const span = isNew ? newFormatLength(bytes) : oldFormatLength(bytes);
  if (span === undefined || span.start + span.length > bytes.length) {
    return undefined;
  }
  return { tag, body: bytes.subarray(span.start, span.start + span.length) };
}

/**
 * The fingerprint of the primary key an armored public key block starts with (RFC 4880 section 12.2: SHA-1 over 0x99, the two-byte length
 * and the v4 key packet), or undefined for anything else, a v6 key included, which `gpg` 2.4 doesn't make by default.
 */
export async function fingerprintOf(armored: string): Promise<string | undefined> {
  const bytes = dearmor(armored);
  const packet = bytes === undefined ? undefined : firstPacket(bytes);
  if (packet === undefined || packet.tag !== PUBLIC_KEY_TAG || packet.body[0] !== 4 || packet.body.length > 0xffff) {
    return undefined;
  }
  const hashed = new Uint8Array(3 + packet.body.length);
  hashed.set([0x99, packet.body.length >> 8, packet.body.length & 0xff]);
  hashed.set(packet.body, 3);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-1", hashed));
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, "0"))
    .join("")
    .toUpperCase();
}

/** The release key, when one is set and reads as a public key block. */
export async function releaseKey(armored: string = RELEASE_KEY_ARMORED): Promise<ReleaseKey | undefined> {
  if (armored.trim() === "") {
    return undefined;
  }
  const fingerprint = await fingerprintOf(armored);
  return fingerprint === undefined ? undefined : { armored: `${armored.trim()}\n`, fingerprint };
}
