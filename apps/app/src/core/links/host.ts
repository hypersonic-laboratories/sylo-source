/**
 * The site an address is at, read the way a browser reads it and independent of the platform's `URL`: React Native replaces the global `URL` with a
 * regex parser that neither turns an international name into its ASCII form nor reads `\` as `/`, so a chip built on it could vouch for a look-alike
 * site or name a different one than the browser opens. Special-scheme rules (WHATWG): any run of `/` and `\` after the scheme opens the authority, which
 * ends at the first `/`, `\`, `?` or `#`; everything up to its last `@` is userinfo; a trailing `:port` is dropped; the name is percent-decoded,
 * lowercased and folded (NFKC, ideographic full stops, characters that draw nothing); a label with a non-ASCII letter becomes its `xn--` punycode form.
 */

const BASE = 36;
const T_MIN = 1;
const T_MAX = 26;
const SKEW = 38;
const DAMP = 700;
const INITIAL_BIAS = 72;
const INITIAL_N = 128;

function adapt(delta: number, count: number, first: boolean): number {
  let d = first ? Math.floor(delta / DAMP) : delta >> 1;
  d += Math.floor(d / count);
  let k = 0;
  while (d > ((BASE - T_MIN) * T_MAX) >> 1) {
    d = Math.floor(d / (BASE - T_MIN));
    k += BASE;
  }
  return k + Math.floor(((BASE - T_MIN + 1) * d) / (d + SKEW));
}

function digit(d: number): string {
  return String.fromCharCode(d < 26 ? d + 97 : d + 22);
}

function threshold(k: number, bias: number): number {
  if (k <= bias) {
    return T_MIN;
  }
  return Math.min(T_MAX, k - bias);
}

/** One delta as RFC 3492's variable-length integer, in base 36 digits. */
function integer(delta: number, bias: number): string {
  let out = "";
  let q = delta;
  for (let k = BASE; ; k += BASE) {
    const t = threshold(k, bias);
    if (q < t) {
      return out + digit(q);
    }
    out += digit(t + ((q - t) % (BASE - t)));
    q = Math.floor((q - t) / (BASE - t));
  }
}

/** RFC 3492 encoding of one label that holds a non-ASCII character. */
export function punycode(label: string): string {
  const input = Array.from(label, (c) => c.codePointAt(0) ?? 0);
  const basic = input.filter((c) => c < INITIAL_N);
  let out = basic.map((c) => String.fromCharCode(c)).join("");
  let handled = basic.length;
  if (basic.length > 0) {
    out += "-";
  }
  let n = INITIAL_N;
  let delta = 0;
  let bias = INITIAL_BIAS;
  while (handled < input.length) {
    const next = Math.min(...input.filter((c) => c >= n));
    delta += (next - n) * (handled + 1);
    n = next;
    for (const c of input) {
      delta += c < n ? 1 : 0;
      if (c === n) {
        out += integer(delta, bias);
        bias = adapt(delta, handled + 1, handled === basic.length);
        delta = 0;
        handled += 1;
      }
    }
    delta += 1;
    n += 1;
  }
  return out;
}

// Characters a host never holds: controls, space, and the WHATWG forbidden host code points (the percent sign is decoded first, so one left is a bad escape).
const FORBIDDEN_MARKS = "#/:<>?@[\\]^|%";
function forbidden(name: string): boolean {
  return Array.from(name).some((c) => (c.codePointAt(0) ?? 0) <= 0x20 || c === "\u007f" || FORBIDDEN_MARKS.includes(c));
}
const INVISIBLE = /[\p{Default_Ignorable_Code_Point}\p{Cf}]/gu;
const STOPS = /[。．｡]/gu;

function decoded(text: string): string | undefined {
  try {
    return decodeURIComponent(text);
  } catch {
    return undefined;
  }
}

// DNS limits, counted in code points before anything is encoded: a name is at most 253 characters (254 with the final dot) and a label at most 63. Every
// non-ASCII letter takes at least one character of its `xn--` form, so no real site is longer. Finding the host is linear however long the address is; only
// the punycode encoder is not, and these bounds are what keep it small, on every render and every streamed delta.
const MAX_NAME = 253;
const MAX_LABEL = 63;

function points(text: string): number {
  let n = 0;
  for (const _ of text) {
    n++;
  }
  return n;
}

const AUTHORITY = /^\s*https?:[/\\]*([^/\\?#]*)/iu;

/** The host of an http(s) address as a browser would use it (lowercase, ASCII, no `www.`), or undefined for an address with no readable host. */
export function hostOf(href: string): string | undefined {
  const authority = href.match(AUTHORITY)?.[1];
  if (authority === undefined) {
    return undefined;
  }
  let host = authority.slice(authority.lastIndexOf("@") + 1);
  if (host.startsWith("[")) {
    const end = host.indexOf("]");
    return end < 0 ? undefined : host.slice(0, end + 1).toLowerCase();
  }
  host = host.replace(/:\d*$/u, "");
  const plain = decoded(host);
  if (plain === undefined) {
    return undefined;
  }
  const folded = plain.toLowerCase().normalize("NFKC").replace(STOPS, ".").replace(INVISIBLE, "");
  // A code point is one or two UTF-16 units, so a name over twice the limit is over it; only a shorter one is counted.
  const limit = folded.endsWith(".") ? MAX_NAME + 1 : MAX_NAME;
  if (folded === "" || folded.length > limit * 2 || points(folded) > limit || forbidden(folded)) {
    return undefined;
  }
  const labels = folded.split(".");
  if (labels.some((label) => label.length > MAX_LABEL * 2 || points(label) > MAX_LABEL)) {
    return undefined;
  }
  const name = labels
    .map((label) => (/^[ -~]*$/u.test(label) ? label : `xn--${punycode(label)}`))
    .join(".")
    .replace(/^www\./u, "");
  return name === "" ? undefined : name;
}
