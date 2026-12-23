// Checks the people spec's vectors (docs/specs/people/v1.md, rules 21 to 29, 33, 54 to 56, 61, 62 and 64) against a reference written here from the spec's
// text, with Node's own HKDF, HMAC, SHA-256 and ChaCha20-Poly1305: crypto/vectorgen/people.py writes the file (CI runs its `--check`), and this
// holds the bytes right apart from it. It is no runner of the spec and claims nothing: the crypto core runs the derivations, the join proofs,
// the contact card's and photo's boxes, the bodies of the items with words and the safety code (crypto/vectors/coverage.json), and the link form's cases run against the shared link reader
// (invite-link.test.ts).
// From 1.4 the file also holds `peer_store`, the store-time checks of the route between two Sylos (rules 39 to 41): no keyed derivation, and an envelope's
// header only the crypto core reads, so those cases are checked where they run, against the code a person's Sylo runs (apps/edge/src/peer-store.test.ts).
import { createCipheriv, createDecipheriv, createHash, createHmac, hkdfSync, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { parseVectorFile, type VectorCase, VectorFields, type VectorValue, vectorFilePath } from "./vectors.ts";

const repoRoot = new URL("../../../", import.meta.url);
const file = parseVectorFile(readFileSync(new URL(vectorFilePath("people", 1), repoRoot), "utf8"), "people", 1);

/** The two claims files (specs README, Running the vectors): the entries this spec's cases may sit in. */
interface CoverageEntries {
  readonly claims: readonly { readonly spec: string; readonly operations: readonly string[] }[];
  readonly pending: readonly { readonly spec: string; readonly operation: string; readonly package: string }[];
}
const claimsFiles = ["crypto/vectors/coverage.json", "packages/vectors/coverage.json"].map(
  (path) => JSON.parse(readFileSync(new URL(path, repoRoot), "utf8")) as CoverageEntries,
);

const ID_BYTES = 16;
const SECRET_BYTES = 32;
const ACCOUNT_BYTES = 32;
const MAC_BYTES = 32;
const FIRST_BYTES = 32;
const KEY_BYTES = 32;
const N_BYTES = 32;
const BOX_LIMIT = 1024;
const MAX_REV = 2 ** 32 - 1;

class Refused extends Error {
  readonly code: string;

  constructor(code: string, options?: ErrorOptions) {
    super(code, options);
    this.code = code;
  }
}

function require(condition: boolean, code: string): void {
  if (!condition) {
    throw new Refused(code);
  }
}

/** A value of the CBOR profile (the crypto objects spec, rules 1 to 9), as the cards and tagged inputs here hold them. */
type Cbor = boolean | number | string | Uint8Array | readonly Cbor[] | { readonly [key: string]: Cbor };

/** How many bytes follow a head's first for its argument, and the additional information that says so (rule 4). */
function headSize(argument: number): readonly [number, number] {
  if (argument < 24) {
    return [0, argument];
  }
  if (argument < 2 ** 8) {
    return [1, 24];
  }
  if (argument < 2 ** 16) {
    return [2, 25];
  }
  return argument < 2 ** 32 ? [4, 26] : [8, 27];
}

/** A CBOR head (the crypto objects spec's rule 4): the shortest for its argument, which stays below 2^53. */
function head(major: number, argument: number): Uint8Array {
  const [size, info] = headSize(argument);
  const out = new Uint8Array(1 + size);
  out[0] = (major << 5) | info;
  const view = new DataView(out.buffer);
  if (size === 1) {
    view.setUint8(1, argument);
  } else if (size === 2) {
    view.setUint16(1, argument);
  } else if (size === 4) {
    view.setUint32(1, argument);
  } else if (size === 8) {
    view.setUint32(1, Math.floor(argument / 2 ** 32));
    view.setUint32(5, argument % 2 ** 32);
  }
  return out;
}

function compare(a: Uint8Array, b: Uint8Array): number {
  return a.length === b.length ? Buffer.compare(a, b) : a.length - b.length;
}

const join = (parts: readonly Uint8Array[]): Uint8Array => new Uint8Array(Buffer.concat(parts));

/** The one encoding of a value (the crypto objects spec's rule 8): a map's keys in the order of their encodings, shorter first. */
function cbor(value: Cbor): Uint8Array {
  if (typeof value === "boolean") {
    return Uint8Array.of(value ? 0xf5 : 0xf4);
  }
  if (typeof value === "number") {
    return value >= 0 ? head(0, value) : head(1, -1 - value);
  }
  if (typeof value === "string") {
    const text = new TextEncoder().encode(value);
    return join([head(3, text.length), text]);
  }
  if (value instanceof Uint8Array) {
    return join([head(2, value.length), value]);
  }
  if (Array.isArray(value)) {
    return join([head(4, value.length), ...value.map(cbor)]);
  }
  const pairs = Object.entries(value as { readonly [key: string]: Cbor })
    .map(([key, item]) => [cbor(key), cbor(item)] as const)
    .sort(([a], [b]) => compare(a, b));
  return join([head(5, pairs.length), ...pairs.flat()]);
}

/** T(tag, ...items): CBOR of the array of the tag and the items (the crypto objects spec's rule 10). */
function tagged(tag: string, ...items: readonly Cbor[]): Uint8Array {
  return cbor([tag, ...items]);
}

class NotCbor extends Error {}

/** A head's argument and where what follows it starts, at most 2^53 - 1. */
function argumentAt(data: Uint8Array, at: number): readonly [number, number] {
  const info = (data[at] ?? 0) & 0x1f;
  if (info < 24) {
    return [info, at + 1];
  }
  const size = ({ 24: 1, 25: 2, 26: 4, 27: 8 } as Readonly<Record<number, number>>)[info];
  if (size === undefined || at + 1 + size > data.length) {
    throw new NotCbor("no such head");
  }
  const view = new DataView(data.buffer, data.byteOffset + at + 1, size);
  const sized: Readonly<Record<number, () => number>> = {
    1: () => view.getUint8(0),
    2: () => view.getUint16(0),
    4: () => view.getUint32(0),
    8: () => view.getUint32(0) * 2 ** 32 + view.getUint32(4),
  };
  const value = sized[size]?.() ?? 0;
  if (size === 8 && view.getUint32(0) >= 2 ** 21) {
    throw new NotCbor("past 2^53 - 1");
  }
  return [value, at + 1 + size];
}

/** Reads canonical CBOR of the profile back; anything else, or any other encoding of the same value, is refused. */
function decodeCbor(data: Uint8Array): Cbor {
  const strings = (major: number, length: number, at: number): [Cbor, number] => {
    if (at + length > data.length) {
      throw new NotCbor("cut short");
    }
    const chunk = data.slice(at, at + length);
    return [major === 2 ? chunk : new TextDecoder("utf-8", { fatal: true }).decode(chunk), at + length];
  };
  const array = (count: number, at: number, depth: number): [Cbor, number] => {
    const items: Cbor[] = [];
    let next = at;
    for (let index = 0; index < count; index += 1) {
      const [one, after] = item(next, depth + 1);
      items.push(one);
      next = after;
    }
    return [items, next];
  };
  const members = (count: number, at: number, depth: number): [Cbor, number] => {
    const out: { [key: string]: Cbor } = {};
    let next = at;
    for (let index = 0; index < count; index += 1) {
      const [key, afterKey] = item(next, depth + 1);
      if (typeof key !== "string" || Object.hasOwn(out, key)) {
        throw new NotCbor("a map's key is text, once");
      }
      const [one, after] = item(afterKey, depth + 1);
      out[key] = one;
      next = after;
    }
    return [out, next];
  };
  const item = (at: number, depth: number): [Cbor, number] => {
    const first = data[at];
    if (depth > 16 || first === undefined) {
      throw new NotCbor("too deep or cut short");
    }
    if (first === 0xf4 || first === 0xf5) {
      return [first === 0xf5, at + 1];
    }
    const major = first >> 5;
    if (major > 5) {
      throw new NotCbor("no tags, floats or other simple values");
    }
    const [value, next] = argumentAt(data, at);
    const read: Readonly<Record<number, () => [Cbor, number]>> = {
      0: () => [value, next],
      1: () => [-1 - value, next],
      2: () => strings(2, value, next),
      3: () => strings(3, value, next),
      4: () => array(value, next, depth),
      5: () => members(value, next, depth),
    };
    return (read[major] ?? (() => [0, next]))();
  };
  let value: Cbor;
  let end: number;
  try {
    [value, end] = item(0, 1);
  } catch (error) {
    throw error instanceof NotCbor ? error : new NotCbor(String(error), { cause: error });
  }
  if (end !== data.length || Buffer.compare(cbor(value), data) !== 0) {
    throw new NotCbor("not the one encoding of its value");
  }
  return value;
}

const hkdf = (ikm: Uint8Array, info: Uint8Array): Uint8Array => new Uint8Array(hkdfSync("sha256", ikm, new Uint8Array(0), info, 32));
const sha256 = (data: Uint8Array): Uint8Array => new Uint8Array(createHash("sha256").update(data).digest());
const b64u = (data: Uint8Array): string => Buffer.from(data).toString("base64url");

function fromB64u(text: string, size: number): Uint8Array {
  require(/^[A-Za-z0-9_-]*$/u.test(text) && text.length === Math.ceil((size * 8) / 6), "malformed_invite");
  const bytes = new Uint8Array(Buffer.from(text, "base64url"));
  require(bytes.length === size && b64u(bytes) === text, "malformed_invite");
  return bytes;
}

function sizes(secret: Uint8Array, inviter: Uint8Array, invite: Uint8Array, redeemer?: Uint8Array): void {
  require(secret.length === SECRET_BYTES && inviter.length === ACCOUNT_BYTES && invite.length === ID_BYTES, "malformed_invite");
  require(redeemer === undefined || redeemer.length === ACCOUNT_BYTES, "malformed_invite");
}

/** Rule 25 and 26: the lookup key, the lookup the backend keeps, and the MAC key, each bound to the inviter and the id. */
function inviteKeys(secret: Uint8Array, inviter: Uint8Array, invite: Uint8Array): Record<string, Uint8Array> {
  sizes(secret, inviter, invite);
  const lookupKey = hkdf(secret, tagged("sylo/v1/invite-lookup", inviter, invite));
  return {
    lookup_key: lookupKey,
    lookup: sha256(tagged("sylo/v1/invite-lookup-hash", lookupKey)),
    mac_key: hkdf(secret, tagged("sylo/v1/invite-mac", inviter, invite)),
  };
}

/** Rule 28: HMAC-SHA-256 under the MAC key over T("sylo/v1/invite-join", inviter, id, redeemer). */
function joinProof(secret: Uint8Array, inviter: Uint8Array, invite: Uint8Array, redeemer: Uint8Array): Uint8Array {
  sizes(secret, inviter, invite, redeemer);
  const macKey = inviteKeys(secret, inviter, invite).mac_key ?? new Uint8Array(0);
  return new Uint8Array(
    createHmac("sha256", macKey)
      .update(tagged("sylo/v1/invite-join", inviter, invite, redeemer))
      .digest(),
  );
}

/** Rule 28 from 1.6: HMAC-SHA-256 under the MAC key over T("sylo/v1/invite-accept", inviter, id, redeemer, first). */
function acceptProof(secret: Uint8Array, inviter: Uint8Array, invite: Uint8Array, redeemer: Uint8Array, first: Uint8Array): Uint8Array {
  sizes(secret, inviter, invite, redeemer);
  require(first.length === FIRST_BYTES, "malformed_invite");
  const macKey = inviteKeys(secret, inviter, invite).mac_key ?? new Uint8Array(0);
  return new Uint8Array(
    createHmac("sha256", macKey)
      .update(tagged("sylo/v1/invite-accept", inviter, invite, redeemer, first))
      .digest(),
  );
}

/** Rule 54: the contact key. */
function contactKey(secret: Uint8Array, inviter: Uint8Array, invite: Uint8Array): Uint8Array {
  sizes(secret, inviter, invite);
  return hkdf(secret, tagged("sylo/v1/contact-key", inviter, invite));
}

/** Rule 22 from 1.6: the link form `2`, with the inviter's first id. */
function writeLink(host: string, invite: Uint8Array, secret: Uint8Array, inviter: Uint8Array, first: Uint8Array): string {
  sizes(secret, inviter, invite);
  require(first.length === FIRST_BYTES, "malformed_invite");
  return `https://${host}/i#2.${b64u(invite)}.${b64u(secret)}.${b64u(inviter)}.${b64u(first)}`;
}

/** Rule 23: reading a link, given the build's link host. */
function readLink(url: string, host: string): Record<string, string | Uint8Array> {
  if (url.startsWith(`https://${host}/g#`)) {
    throw new Refused("groups_not_yet");
  }
  const form = `https://${host}/i#`;
  require(url.startsWith(form), "not_an_invite_link");
  const parts = url.slice(form.length).split(".");
  const version = parts[0] ?? "";
  if (version === "1") {
    throw new Refused("invite_too_old");
  }
  if (/^[1-9][0-9]{0,8}$/u.test(version) && version !== "2") {
    throw new Refused("unknown_invite_version");
  }
  require(version === "2" && parts.length === 5, "malformed_invite");
  return {
    kind: "person",
    invite: fromB64u(parts[1] ?? "", ID_BYTES),
    secret: fromB64u(parts[2] ?? "", SECRET_BYTES),
    inviter: fromB64u(parts[3] ?? "", ACCOUNT_BYTES),
    first: fromB64u(parts[4] ?? "", FIRST_BYTES),
  };
}

/** Rule 55: a name's refused characters, and White_Space, which a name neither starts nor ends with, as inclusive ranges of code points. */
const REFUSED_IN_NAMES: readonly (readonly [number, number])[] = [
  [0x00, 0x1f],
  [0x7f, 0x9f],
  [0x61c, 0x61c],
  [0x200b, 0x200f],
  [0x202a, 0x202e],
  [0x2060, 0x2060],
  [0x2066, 0x2069],
  [0xfeff, 0xfeff],
  [0x2028, 0x2029],
];
const WHITE_SPACE: readonly (readonly [number, number])[] = [
  [0x09, 0x0d],
  [0x20, 0x20],
  [0x85, 0x85],
  [0xa0, 0xa0],
  [0x1680, 0x1680],
  [0x2000, 0x200a],
  [0x2028, 0x2029],
  [0x202f, 0x202f],
  [0x205f, 0x205f],
  [0x3000, 0x3000],
];
const within = (ranges: readonly (readonly [number, number])[], point: string | undefined): boolean => {
  const code = point?.codePointAt(0);
  return code !== undefined && ranges.some(([low, high]) => code >= low && code <= high);
};
const CREATURE = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/u;
const BIRTHDAY = /^(?:([0-9]{4})-)?([0-9]{2})-([0-9]{2})$/u;
const NO_READER = new Uint8Array(32);

function isCardName(name: Cbor | undefined): boolean {
  if (typeof name !== "string") {
    return false;
  }
  const points = [...name];
  return (
    points.length >= 1 &&
    points.length <= 64 &&
    !points.some((point) => within(REFUSED_IN_NAMES, point)) &&
    !within(WHITE_SPACE, points[0]) &&
    !within(WHITE_SPACE, points.at(-1)) &&
    name.normalize("NFC") === name
  );
}

function isBirthday(text: Cbor | undefined): boolean {
  const match = typeof text === "string" ? BIRTHDAY.exec(text) : null;
  if (match === null) {
    return false;
  }
  const year = match[1] === undefined ? undefined : Number(match[1]);
  const [month, day] = [Number(match[2]), Number(match[3])];
  if (year === 0 || month < 1 || month > 12) {
    return false;
  }
  // MM-DD is read as in a leap year, so 02-29 is one.
  const leap = year === undefined || (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return day >= 1 && day <= (days[month - 1] ?? 0);
}

const isInt = (value: Cbor | undefined, low: number, high: number): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= low && value <= high;
const isAccount = (value: Cbor | undefined): value is Uint8Array => value instanceof Uint8Array && value.length === ACCOUNT_BYTES;

/** Rule 55: exactly its members, each of its shape; an invite card is the one of rev 0, and only it has no reader. */
function checkCard(card: Cbor): asserts card is { readonly [key: string]: Cbor } {
  const members = typeof card === "object" && !(card instanceof Uint8Array) && !Array.isArray(card) ? (card as { readonly [key: string]: Cbor }) : undefined;
  const required = ["v", "from", "to", "rev", "name", "creature", "at"];
  const shaped =
    members !== undefined &&
    required.every((name) => Object.hasOwn(members, name)) &&
    Object.keys(members).every((name) => required.includes(name) || name === "birthday") &&
    isInt(members.v, 1, 1) &&
    isAccount(members.from) &&
    isAccount(members.to) &&
    isInt(members.rev, 0, MAX_REV) &&
    (members.rev === 0) === (Buffer.compare(members.to, NO_READER) === 0) &&
    isCardName(members.name) &&
    typeof members.creature === "string" &&
    members.creature.length <= 32 &&
    CREATURE.test(members.creature) &&
    (!Object.hasOwn(members, "birthday") || isBirthday(members.birthday)) &&
    isInt(members.at, 0, Number.MAX_SAFE_INTEGER);
  require(shaped, "malformed_card");
}

/** Rule 56: the box's key from its n, and its associated data. */
function boxKeyAndAd(key: Uint8Array, n: Uint8Array, from: Uint8Array, to: Uint8Array, invite: Uint8Array, rev: number): [Uint8Array, Uint8Array] {
  return [hkdf(key, tagged("sylo/v1/contact-card", n)), tagged("sylo/v1/contact-card-ad", from, to, invite, rev)];
}

const ZERO_NONCE = new Uint8Array(12);

function sealCard(key: Uint8Array, invite: Uint8Array, n: Uint8Array, card: Cbor): Uint8Array {
  require(key.length === KEY_BYTES && invite.length === ID_BYTES && n.length === N_BYTES, "malformed_card");
  checkCard(card);
  const [cardKey, ad] = boxKeyAndAd(key, n, card.from as Uint8Array, card.to as Uint8Array, invite, card.rev as number);
  const cipher = createCipheriv("chacha20-poly1305", cardKey, ZERO_NONCE, { authTagLength: 16 });
  const plaintext = cbor(card);
  cipher.setAAD(ad, { plaintextLength: plaintext.length });
  const sealed = Buffer.concat([cipher.update(plaintext), cipher.final(), cipher.getAuthTag()]);
  const box = cbor({ v: 1, n, sealed: new Uint8Array(sealed) });
  require(box.length <= BOX_LIMIT, "malformed_card");
  return box;
}

function openCard(key: Uint8Array, box: Uint8Array, from: Uint8Array, to: Uint8Array, invite: Uint8Array, rev: number): Cbor {
  const sized = key.length === KEY_BYTES && isAccount(from) && isAccount(to) && invite.length === ID_BYTES && isInt(rev, 0, MAX_REV);
  require(sized && box.length <= BOX_LIMIT, "malformed_card");
  let members: Cbor;
  try {
    members = decodeCbor(box);
  } catch (error) {
    throw new Refused("malformed_card", { cause: error });
  }
  const shaped =
    typeof members === "object" &&
    !(members instanceof Uint8Array) &&
    !Array.isArray(members) &&
    Object.keys(members).sort().join() === "n,sealed,v" &&
    isInt((members as { readonly v: Cbor }).v, 1, 1);
  const { n, sealed } = members as { readonly n?: Cbor; readonly sealed?: Cbor };
  require(shaped && n instanceof Uint8Array && n.length === N_BYTES && sealed instanceof Uint8Array, "malformed_card");
  const [cardKey, ad] = boxKeyAndAd(key, n as Uint8Array, from, to, invite, rev);
  const bytes = sealed as Uint8Array;
  require(bytes.length >= 16, "bad_contact_card");
  let plaintext: Uint8Array;
  try {
    const decipher = createDecipheriv("chacha20-poly1305", cardKey, ZERO_NONCE, { authTagLength: 16 });
    decipher.setAAD(ad, { plaintextLength: bytes.length - 16 });
    decipher.setAuthTag(bytes.slice(bytes.length - 16));
    plaintext = new Uint8Array(Buffer.concat([decipher.update(bytes.slice(0, bytes.length - 16)), decipher.final()]));
  } catch (error) {
    throw new Refused("bad_contact_card", { cause: error });
  }
  let card: Cbor;
  try {
    card = decodeCbor(plaintext);
  } catch (error) {
    throw new Refused("malformed_card", { cause: error });
  }
  checkCard(card);
  const same = (a: Cbor | undefined, b: Uint8Array) => a instanceof Uint8Array && Buffer.compare(a, b) === 0;
  require(same(card.from, from) && same(card.to, to) && card.rev === rev, "bad_contact_card");
  return card;
}

const JPEG_LIMIT = 16384;
const PICTURE_LIMIT = 1048576;
const PHOTO_BOX_LIMIT = 16896;

/** Rule 61's reading of a picture, segment by segment; anything that breaks the form is `malformed_photo`. */
class Picture {
  readonly #bytes: Uint8Array;
  at = 0;

  constructor(bytes: Uint8Array) {
    this.#bytes = bytes;
  }

  take(count: number): Uint8Array {
    require(this.at + count <= this.#bytes.length, "malformed_photo");
    this.at += count;
    return this.#bytes.slice(this.at - count, this.at);
  }

  byte(): number {
    return this.take(1)[0] ?? 0;
  }

  get done(): boolean {
    return this.at === this.#bytes.length;
  }

  marker(): number {
    require(this.byte() === 0xff, "malformed_photo");
    let code = this.byte();
    while (code === 0xff) {
      code = this.byte();
    }
    return code;
  }

  payload(): Uint8Array {
    const length = this.byte() * 256 + this.byte();
    require(length >= 2, "malformed_photo");
    return this.take(length - 2);
  }

  /** The scan's data: stuffed bytes and, under an interval, restart markers in turn, up to any other marker. */
  scan(interval: number): Uint8Array {
    const start = this.at;
    let turn = 0;
    for (;;) {
      if (this.byte() !== 0xff) {
        continue;
      }
      const next = this.byte();
      if (next === 0) {
        continue;
      }
      if (interval !== 0 && next === 0xd0 + (turn % 8)) {
        turn += 1;
        continue;
      }
      this.at -= 2;
      require(this.at > start, "malformed_photo");
      return this.#bytes.slice(start, this.at);
    }
  }
}

function quantizationTables(payload: Uint8Array): number[] {
  const tables = Array.from({ length: Math.ceil(payload.length / 65) }, (_, index) => payload.slice(65 * index, 65 * index + 65));
  const whole = tables.length > 0 && tables.every((table) => table.length === 65 && (table[0] ?? 4) <= 3 && !table.slice(1).includes(0));
  require(whole, "malformed_photo");
  return tables.map((table) => table[0] ?? 0);
}

function huffmanTables(payload: Uint8Array): number[] {
  const reader = new Picture(payload);
  const given: number[] = [];
  do {
    const named = reader.byte();
    const counts = [...reader.take(16)];
    // Kraft's sum in units of 2^-16: at most the whole code
    const used = counts.reduce((sum, count, index) => sum + count * 2 ** (15 - index), 0);
    const symbols = counts.reduce((sum, count) => sum + count, 0);
    require([0x00, 0x01, 0x10, 0x11].includes(named) && used <= 65536 && symbols >= 1 && symbols <= 256, "malformed_photo");
    reader.take(symbols);
    given.push(named);
  } while (!reader.done);
  return given;
}

interface FrameComponent {
  readonly id: number;
  readonly blocks: number;
  readonly table: number;
}

function frameComponents(payload: Uint8Array): FrameComponent[] {
  const reader = new Picture(payload);
  const [precision, height, width, count] = [reader.byte(), reader.byte() * 256 + reader.byte(), reader.byte() * 256 + reader.byte(), reader.byte()];
  require(precision === 8 && [height, width].every((side) => side >= 1 && side <= 512) && (count === 1 || count === 3), "malformed_photo");
  const components = Array.from({ length: count }, () => {
    const [id, factors, table] = [reader.byte(), reader.byte(), reader.byte()];
    const [across, down] = [Math.floor(factors / 16), factors % 16];
    require(across >= 1 && across <= 4 && down >= 1 && down <= 4 && table <= 3, "malformed_photo");
    return { id, blocks: across * down, table };
  });
  const blocks = components.reduce((sum, component) => sum + component.blocks, 0);
  require(reader.done && new Set(components.map((component) => component.id)).size === count && (count === 1 || blocks <= 10), "malformed_photo");
  return components;
}

/** The frame and the tables given so far, as a scan header names them. */
class Given {
  readonly #quantization = new Set<number>();
  readonly #huffman = new Set<number>();
  #frame: readonly FrameComponent[] | undefined;
  interval = 0;

  /** Takes a segment that stands before the scan. */
  take(code: number, payload: Uint8Array): void {
    if (code === 0xdb) {
      for (const table of quantizationTables(payload)) {
        this.#quantization.add(table);
      }
    } else if (code === 0xc4) {
      for (const table of huffmanTables(payload)) {
        this.#huffman.add(table);
      }
    } else if (code === 0xdd) {
      require(payload.length === 2, "malformed_photo");
      this.interval = (payload[0] ?? 0) * 256 + (payload[1] ?? 0);
    } else {
      require(code === 0xc0 && this.#frame === undefined, "malformed_photo");
      this.#frame = frameComponents(payload);
    }
  }

  /** Checks the scan header against the whole frame and the tables it names. */
  checkScan(header: Uint8Array): void {
    const components = this.#frame ?? [];
    const wanted = [components.length, ...components.flatMap(({ id }, index) => [id, header[2 + 2 * index] ?? -1]), 0, 63, 0];
    require(components.length > 0 && wanted.length === header.length && wanted.every((byte, index) => byte === header[index]), "malformed_photo");
    const named = components.every(({ table }, index) => {
      const tables = header[2 + 2 * index] ?? 0;
      const isGiven = this.#huffman.has(Math.floor(tables / 16)) && this.#huffman.has(0x10 + (tables % 16));
      return [0x00, 0x01, 0x10, 0x11].includes(tables) && this.#quantization.has(table) && isGiven;
    });
    require(named, "malformed_photo");
  }
}

/** Rule 61, `clean_photo`. */
function cleanPhoto(picture: Uint8Array): Uint8Array {
  require(picture.length <= PICTURE_LIMIT, "malformed_photo");
  const reader = new Picture(picture);
  const start = reader.take(2);
  require(start[0] === 0xff && start[1] === 0xd8, "malformed_photo");
  const out: Uint8Array[] = [start];
  const given = new Given();
  for (;;) {
    const code = reader.marker();
    const isDropped = (code >= 0xe0 && code <= 0xef) || code === 0xfe;
    require(isDropped || [0xc0, 0xc4, 0xda, 0xdb, 0xdd].includes(code), "malformed_photo");
    const payload = reader.payload();
    if (isDropped) {
      continue;
    }
    out.push(Uint8Array.of(0xff, code, Math.floor((payload.length + 2) / 256), (payload.length + 2) % 256), payload);
    if (code !== 0xda) {
      given.take(code, payload);
      continue;
    }
    given.checkScan(payload);
    out.push(reader.scan(given.interval));
    require(reader.marker() === 0xd9, "malformed_photo");
    out.push(Uint8Array.of(0xff, 0xd9));
    return new Uint8Array(Buffer.concat(out));
  }
}

function checkPhoto(photo: Cbor): asserts photo is { readonly [name: string]: Cbor } {
  const isMap = typeof photo === "object" && !(photo instanceof Uint8Array) && !Array.isArray(photo);
  require(isMap, "malformed_photo");
  const members = photo as { readonly [name: string]: Cbor };
  const names = Object.keys(members).filter((name) => name !== "jpeg");
  const shaped =
    names.sort().join() === "at,from,rev,to,v" &&
    isInt(members.v, 1, 1) &&
    isAccount(members.from) &&
    isAccount(members.to) &&
    Buffer.compare(members.to, NO_READER) !== 0 &&
    isInt(members.rev, 1, MAX_REV) &&
    isInt(members.at, 0, Number.MAX_SAFE_INTEGER);
  require(shaped, "malformed_photo");
  if (Object.hasOwn(members, "jpeg")) {
    const jpeg = members.jpeg;
    require(jpeg instanceof Uint8Array && jpeg.length <= JPEG_LIMIT && Buffer.compare(cleanPhoto(jpeg), jpeg) === 0, "malformed_photo");
  }
}

/** Rule 62: the photo box's key from its n, and its associated data. */
function photoKeyAndAd(key: Uint8Array, n: Uint8Array, from: Uint8Array, to: Uint8Array, invite: Uint8Array, rev: number): [Uint8Array, Uint8Array] {
  return [hkdf(key, tagged("sylo/v1/contact-photo", n)), tagged("sylo/v1/contact-photo-ad", from, to, invite, rev)];
}

function sealPhoto(key: Uint8Array, invite: Uint8Array, n: Uint8Array, photo: Cbor): Uint8Array {
  require(key.length === KEY_BYTES && invite.length === ID_BYTES && n.length === N_BYTES, "malformed_photo");
  checkPhoto(photo);
  const [photoKey, ad] = photoKeyAndAd(key, n, photo.from as Uint8Array, photo.to as Uint8Array, invite, photo.rev as number);
  const plaintext = cbor(photo);
  const cipher = createCipheriv("chacha20-poly1305", photoKey, ZERO_NONCE, { authTagLength: 16 });
  cipher.setAAD(ad, { plaintextLength: plaintext.length });
  const sealed = Buffer.concat([cipher.update(plaintext), cipher.final(), cipher.getAuthTag()]);
  const box = cbor({ v: 1, n, sealed: new Uint8Array(sealed) });
  require(box.length <= PHOTO_BOX_LIMIT, "malformed_photo");
  return box;
}

/** What `read` gives, or the refusal `code` where it throws. */
function orRefused<T>(code: string, read: () => T): T {
  try {
    return read();
  } catch (error) {
    throw new Refused(code, { cause: error });
  }
}

function openPhoto(key: Uint8Array, box: Uint8Array, from: Uint8Array, to: Uint8Array, invite: Uint8Array, rev: number): Cbor {
  const sized = key.length === KEY_BYTES && isAccount(from) && isAccount(to) && invite.length === ID_BYTES && isInt(rev, 1, MAX_REV);
  require(sized && box.length <= PHOTO_BOX_LIMIT, "malformed_photo");
  const members = orRefused("malformed_photo", () => decodeCbor(box)) as { readonly v?: Cbor; readonly n?: Cbor; readonly sealed?: Cbor };
  const { v, n, sealed } = members;
  const shaped = Object.keys(members).sort().join() === "n,sealed,v" && isInt(v, 1, 1);
  require(shaped && n instanceof Uint8Array && n.length === N_BYTES && sealed instanceof Uint8Array, "malformed_photo");
  const [photoKey, ad] = photoKeyAndAd(key, n as Uint8Array, from, to, invite, rev);
  const bytes = sealed as Uint8Array;
  require(bytes.length >= 16, "bad_contact_photo");
  const plaintext = orRefused("bad_contact_photo", () => {
    const decipher = createDecipheriv("chacha20-poly1305", photoKey, ZERO_NONCE, { authTagLength: 16 });
    decipher.setAAD(ad, { plaintextLength: bytes.length - 16 });
    decipher.setAuthTag(bytes.slice(bytes.length - 16));
    return new Uint8Array(Buffer.concat([decipher.update(bytes.slice(0, bytes.length - 16)), decipher.final()]));
  });
  const photo = orRefused("malformed_photo", () => decodeCbor(plaintext));
  checkPhoto(photo);
  const same = (a: Cbor | undefined, b: Uint8Array) => a instanceof Uint8Array && Buffer.compare(a, b) === 0;
  require(same(photo.from, from) && same(photo.to, to) && photo.rev === rev, "bad_contact_photo");
  return photo;
}

const BODY_LIMIT = 60000;
/** Rule 64: the members of each item with words, sorted; an answer has one of two sets. */
const ITEM_MEMBERS: ReadonlyMap<string, readonly string[]> = new Map([
  ["request", ["text"]],
  ["ask", ["text"]],
  ["answer", ["did,re", "re,text"]],
  ["withdraw", ["re"]],
]);
const REFUSED_IN_ITEMS: readonly (readonly [number, number])[] = [
  [0x00, 0x09],
  [0x0b, 0x1f],
  [0x7f, 0x9f],
  [0x202a, 0x202e],
  [0x2066, 0x2069],
  [0x2028, 0x2029],
];

function isItemText(text: Cbor | undefined): boolean {
  if (typeof text !== "string") {
    return false;
  }
  const points = [...text];
  return (
    !points.some((point) => within(REFUSED_IN_ITEMS, point)) &&
    points.some((point) => !(within(WHITE_SPACE, point) || /^\p{Cf}$/u.test(point))) &&
    text.normalize("NFC") === text
  );
}

function checkItemMembers(kind: string, members: Cbor): void {
  const given = typeof members === "object" && !(members instanceof Uint8Array) && !Array.isArray(members) ? (members as { readonly [key: string]: Cbor }) : {};
  const { text, re, did } = given;
  const shaped =
    (ITEM_MEMBERS.get(kind) ?? []).includes(Object.keys(given).sort().join()) &&
    (text === undefined || isItemText(text)) &&
    (re === undefined || (re instanceof Uint8Array && re.length === ID_BYTES)) &&
    (did === undefined || did === "on_it" || did === "seen");
  require(shaped, "malformed_item_body");
}

function writeItemBody(kind: string, members: Cbor): Uint8Array {
  require(ITEM_MEMBERS.has(kind), "unknown_item_kind");
  const body = cbor(members);
  require(body.length <= BODY_LIMIT, "too_large");
  checkItemMembers(kind, members);
  return body;
}

function readItemBody(kind: string, body: Uint8Array): Cbor {
  require(ITEM_MEMBERS.has(kind), "unknown_item_kind");
  require(body.length <= BODY_LIMIT, "malformed_item_body");
  const members = orRefused("malformed_item_body", () => decodeCbor(body));
  checkItemMembers(kind, members);
  return members;
}

/** Rule 33: the safety code and its six groups of five digits. */
function safetyCode(account: Uint8Array, identity: Uint8Array): Record<string, string | Uint8Array> {
  require(account.length === ACCOUNT_BYTES && identity.length === 32, "malformed_input");
  const code = sha256(tagged("sylo/v1/safety-code", account, identity));
  const groups = [0, 1, 2, 3, 4, 5].map((index) => {
    // Five bytes are at most 2^40, which a number holds exactly.
    const value = code.slice(5 * index, 5 * index + 5).reduce((sum, byte) => sum * 256 + byte, 0);
    return String(value % 100000).padStart(5, "0");
  });
  return { code, text: groups.join(" ") };
}

/** A vector's value as plain data: its objects as records, so a card compares member by member. */
function plain(value: VectorValue): Cbor {
  if (value instanceof VectorFields) {
    return Object.fromEntries(value.names().map((name) => [name, plain(value.get(name))]));
  }
  if (Array.isArray(value)) {
    return value.map(plain);
  }
  if (value === null) {
    throw new Error("no null in a card");
  }
  return value as Cbor;
}

function run(vector: VectorCase): Record<string, Cbor> {
  const inputs: VectorFields = vector.inputs;
  switch (vector.operation) {
    case "write_invite_link":
      return { url: writeLink(inputs.text("host"), inputs.bytes("invite"), inputs.bytes("secret"), inputs.bytes("inviter"), inputs.bytes("first")) };
    case "read_invite_link":
      return readLink(inputs.text("url"), inputs.text("link_host"));
    case "invite_keys":
      return inviteKeys(inputs.bytes("secret"), inputs.bytes("inviter"), inputs.bytes("invite"));
    case "join_proof":
      return { mac: joinProof(inputs.bytes("secret"), inputs.bytes("inviter"), inputs.bytes("invite"), inputs.bytes("redeemer")) };
    case "check_join_proof": {
      const expected = joinProof(inputs.bytes("secret"), inputs.bytes("inviter"), inputs.bytes("invite"), inputs.bytes("redeemer"));
      const mac = inputs.bytes("mac");
      require(mac.length === MAC_BYTES && timingSafeEqual(expected, mac), "bad_join_proof");
      return { valid: true };
    }
    case "accept_proof":
      return { mac: acceptProof(inputs.bytes("secret"), inputs.bytes("inviter"), inputs.bytes("invite"), inputs.bytes("redeemer"), inputs.bytes("first")) };
    case "check_accept_proof": {
      const expected = acceptProof(inputs.bytes("secret"), inputs.bytes("inviter"), inputs.bytes("invite"), inputs.bytes("redeemer"), inputs.bytes("first"));
      const mac = inputs.bytes("mac");
      require(mac.length === MAC_BYTES && timingSafeEqual(expected, mac), "bad_join_proof");
      return { valid: true };
    }
    case "contact_key":
      return { key: contactKey(inputs.bytes("secret"), inputs.bytes("inviter"), inputs.bytes("invite")) };
    case "seal_contact_card":
      return { box: sealCard(inputs.bytes("key"), inputs.bytes("invite"), inputs.bytes("n"), plain(inputs.object("card"))) };
    case "open_contact_card":
      return {
        card: openCard(inputs.bytes("key"), inputs.bytes("box"), inputs.bytes("from"), inputs.bytes("to"), inputs.bytes("invite"), inputs.integer("rev")),
      };
    case "clean_photo":
      return { jpeg: cleanPhoto(inputs.bytes("picture")) };
    case "seal_contact_photo":
      return { box: sealPhoto(inputs.bytes("key"), inputs.bytes("invite"), inputs.bytes("n"), plain(inputs.object("photo"))) };
    case "open_contact_photo":
      return {
        photo: openPhoto(inputs.bytes("key"), inputs.bytes("box"), inputs.bytes("from"), inputs.bytes("to"), inputs.bytes("invite"), inputs.integer("rev")),
      };
    case "write_item_body":
      return { body: writeItemBody(inputs.text("kind"), plain(inputs.object("members"))) };
    case "read_item_body":
      return { members: readItemBody(inputs.text("kind"), inputs.bytes("body")) };
    case "safety_code":
      return safetyCode(inputs.bytes("account"), inputs.bytes("identity"));
    default:
      throw new Error(`no check for \`${vector.operation}\``);
  }
}

/** The cases this reference checks: every operation but `peer_store`, which the edge's runner holds to the code that runs it. */
const checked = file.cases.filter((vector) => vector.operation !== "peer_store");

describe(`people ${file.version.major}.${file.version.minor}`, () => {
  test.for(checked)("$id", (vector) => {
    if ("error" in vector) {
      expect(() => run(vector)).toThrow(new Refused(vector.error));
      return;
    }
    const result = run(vector);
    expect(Object.keys(result).sort()).toEqual(vector.expected.names());
    for (const name of vector.expected.names()) {
      expect(result[name], name).toEqual(plain(vector.expected.get(name)));
    }
  });

  test("the reference's HKDF is RFC 5869's with no salt (its test case 3)", () => {
    const okm = Buffer.from(hkdfSync("sha256", new Uint8Array(22).fill(0x0b), new Uint8Array(0), new Uint8Array(0), 42)).toString("hex");
    // biome-ignore lint/security/noSecrets: RFC 5869's published output, which only looks random.
    expect(okm).toBe("8da4e775a563c18f715f802a063c5a31b8a11f5c5ee1879ec3454e5f3c738d2d9d201395faa4b61a96c8");
  });

  test("an edited inviter derives another lookup, so the backend finds no invite for it", () => {
    const keys = file.cases.filter((vector) => vector.operation === "invite_keys" && "expected" in vector);
    const lookups = keys.map((vector) => ("expected" in vector ? b64u(vector.expected.bytes("lookup")) : ""));
    expect(new Set(lookups).size).toBe(lookups.length);
  });

  test("each operation is claimed by a runner or waits for a named package, so none is left out of the coverage files", () => {
    const named = new Set(
      claimsFiles.flatMap((claims) => [
        ...claims.claims.filter((claim) => claim.spec === "people").flatMap((claim) => claim.operations),
        ...claims.pending.filter((entry) => entry.spec === "people" && entry.package !== "").map((entry) => entry.operation),
      ]),
    );
    expect([...new Set(file.cases.map((vector) => vector.operation))].filter((operation) => !named.has(operation))).toEqual([]);
  });
});
