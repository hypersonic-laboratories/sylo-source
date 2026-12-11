// Strict JSON for the wire protocols: what JSON.parse accepts, minus what two parsers could read differently. Text must be well-formed Unicode,
// no object may repeat a member name, and every number must be an integer literal within plus or minus 2^53 - 1 (no fraction, exponent or -0),
// unless the caller takes `fractions`, for a body whose numbers are a provider's (a model's temperature): then any finite number, or `fractionsIn`, for
// a frame whose own members are strict but whose named top-level members hold an app's data (an app's `args` and `result`).

export type JsonResult = { readonly ok: true; readonly value: unknown } | { readonly ok: false };

const REFUSED: JsonResult = { ok: false };
const NUMBER_CHARS = "+-.0123456789Ee";
const INTEGER = /^(?:0|-?[1-9][0-9]*)$/;

interface ScanState {
  // One entry per open object (its member names so far) or array (null), innermost last.
  readonly scopes: (Set<string> | null)[];
  expectName: boolean;
  readonly fractions: boolean;
  // The names of the top-level members whose numbers may have a fraction, and the one being read now.
  readonly fractionsIn: ReadonlySet<string>;
  top: string | undefined;
}

export function parseStrictJson(text: string, options: { readonly fractions?: boolean; readonly fractionsIn?: readonly string[] } = {}): JsonResult {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return REFUSED;
  }
  return text.isWellFormed() && isStrict(text, options.fractions === true, new Set(options.fractionsIn)) ? { ok: true, value } : REFUSED;
}

/** The length of `text` in UTF-8, counting an unpaired surrogate as the three bytes of U+FFFD that replaces it. */
export function utf8Length(text: string): number {
  let bytes = 0;
  for (let index = 0; index < text.length; index++) {
    const unit = text.charCodeAt(index);
    if (unit < 0x80) {
      bytes += 1;
    } else if (unit < 0x800) {
      bytes += 2;
    } else if (unit >= 0xd800 && unit <= 0xdbff && isLowSurrogate(text.charCodeAt(index + 1))) {
      bytes += 4;
      index++;
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

/** `text` in UTF-8, an unpaired surrogate as U+FFFD's three bytes, as the WHATWG encoder writes it; this package runs where no TextEncoder is typed. */
export function encodeUtf8(text: string): Uint8Array {
  const out = new Uint8Array(utf8Length(text));
  let at = 0;
  for (let index = 0; index < text.length; index++) {
    let point = text.charCodeAt(index);
    if (point >= 0xd800 && point <= 0xdbff && isLowSurrogate(text.charCodeAt(index + 1))) {
      point = 0x10000 + ((point - 0xd800) << 10) + (text.charCodeAt(index + 1) - 0xdc00);
      index++;
    } else if (point >= 0xd800 && point <= 0xdfff) {
      point = 0xfffd;
    }
    if (point < 0x80) {
      out[at++] = point;
    } else if (point < 0x800) {
      out[at++] = 0xc0 | (point >> 6);
      out[at++] = 0x80 | (point & 0x3f);
    } else if (point < 0x10000) {
      out[at++] = 0xe0 | (point >> 12);
      out[at++] = 0x80 | ((point >> 6) & 0x3f);
      out[at++] = 0x80 | (point & 0x3f);
    } else {
      out[at++] = 0xf0 | (point >> 18);
      out[at++] = 0x80 | ((point >> 12) & 0x3f);
      out[at++] = 0x80 | ((point >> 6) & 0x3f);
      out[at++] = 0x80 | (point & 0x3f);
    }
  }
  return out;
}

/**
 * The text UTF-8 `bytes` encode, or undefined unless they are well-formed UTF-8 (RFC 3629): no overlong form, no surrogate code point, nothing
 * above U+10FFFF, no sequence cut short. A byte order mark is kept as U+FEFF, which JSON refuses.
 */
export function decodeUtf8(bytes: Uint8Array): string | undefined {
  const units: number[] = [];
  let index = 0;
  while (index < bytes.length) {
    const read = readCodePoint(bytes, index);
    if (read === undefined) {
      return undefined;
    }
    const [point, length] = read;
    if (point > 0xffff) {
      units.push(0xd800 + ((point - 0x10000) >> 10), 0xdc00 + ((point - 0x10000) & 0x3ff));
    } else {
      units.push(point);
    }
    index += length;
  }
  let text = "";
  for (let start = 0; start < units.length; start += 8192) {
    text += String.fromCharCode(...units.slice(start, start + 8192));
  }
  return text;
}

// A sequence's length and the smallest code point it may hold, by its lead byte; C0, C1 and F5 to FF never lead one.
function sequenceOf(lead: number): readonly [number, number] | undefined {
  if (lead < 0x80) {
    return [1, 0];
  }
  if (lead >= 0xc2 && lead <= 0xdf) {
    return [2, 0x80];
  }
  if (lead >= 0xe0 && lead <= 0xef) {
    return [3, 0x800];
  }
  return lead >= 0xf0 && lead <= 0xf4 ? [4, 0x10000] : undefined;
}

// The code point at `index` and the bytes it took, or undefined for an ill-formed sequence.
function readCodePoint(bytes: Uint8Array, index: number): readonly [number, number] | undefined {
  const lead = bytes[index] ?? 0;
  const sequence = sequenceOf(lead);
  if (sequence === undefined || index + sequence[0] > bytes.length) {
    return undefined;
  }
  const [length, min] = sequence;
  let point = length === 1 ? lead : lead & (0xff >> (length + 1));
  for (let next = index + 1; next < index + length; next++) {
    const byte = bytes[next] ?? 0;
    if ((byte & 0xc0) !== 0x80) {
      return undefined;
    }
    point = (point << 6) | (byte & 0x3f);
  }
  const valid = point >= min && point <= 0x10ffff && (point < 0xd800 || point > 0xdfff);
  return valid ? [point, length] : undefined;
}

function isLowSurrogate(unit: number): boolean {
  return unit >= 0xdc00 && unit <= 0xdfff;
}

// Walks text JSON.parse already accepted, so every string is terminated and tokens sit where the grammar puts them.
function isStrict(text: string, fractions: boolean, fractionsIn: ReadonlySet<string>): boolean {
  const state: ScanState = { scopes: [], expectName: false, fractions, fractionsIn, top: undefined };
  let index = 0;
  while (index < text.length) {
    const next = step(text, index, state);
    if (next === undefined) {
      return false;
    }
    index = next;
  }
  return true;
}

function step(text: string, index: number, state: ScanState): number | undefined {
  const char = text.charAt(index);
  if (char === '"') {
    return readString(text, index, state);
  }
  if (char === "-" || (char >= "0" && char <= "9")) {
    return readNumber(text, index, state.fractions || (state.top !== undefined && state.fractionsIn.has(state.top)));
  }
  if (char === "{") {
    state.scopes.push(new Set());
    state.expectName = true;
  } else if (char === "[") {
    state.scopes.push(null);
  } else if (char === "}" || char === "]") {
    state.scopes.pop();
    state.expectName = false;
  } else if (char === ",") {
    state.expectName = state.scopes.at(-1) instanceof Set;
  }
  return index + 1;
}

function readString(text: string, start: number, state: ScanState): number | undefined {
  let end = start + 1;
  while (end < text.length && text.charAt(end) !== '"') {
    end += text.charAt(end) === "\\" ? 2 : 1;
  }
  end += 1;
  const decoded: unknown = JSON.parse(text.slice(start, end));
  if (typeof decoded !== "string" || !decoded.isWellFormed()) {
    return undefined;
  }
  if (state.expectName) {
    const names = state.scopes.at(-1);
    if (!(names instanceof Set) || names.has(decoded)) {
      return undefined;
    }
    names.add(decoded);
    state.expectName = false;
    if (state.scopes.length === 1) {
      state.top = decoded;
    }
  }
  return end;
}

function readNumber(text: string, start: number, fractions: boolean): number | undefined {
  let end = start;
  while (end < text.length && NUMBER_CHARS.includes(text.charAt(end))) {
    end += 1;
  }
  const token = text.slice(start, end);
  if (fractions) {
    // JSON.parse took the literal already; only one too large for a double, which reads as Infinity, is refused.
    return Number.isFinite(Number(token)) ? end : undefined;
  }
  return INTEGER.test(token) && Number.isSafeInteger(Number(token)) ? end : undefined;
}
