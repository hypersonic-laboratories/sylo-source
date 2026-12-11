/**
 * The site a source chip shows: the host of the post's stored `url`, as the URL standard (WHATWG) reads it, an international name in its
 * ASCII (punycode) form so that one letter standing in for another is seen. Never the source's `title` or `site`, which are labels the model
 * wrote. A post's words and its labels are never trusted (client protocol, rule 334); only this host is shown, and only this address opens.
 *
 *   siteOf("https://www.example.com/a?b=c")  // "example.com" (a leading "www." is not shown, as everywhere else a site is named)
 *   siteOf("https://аррӏе.com/")             // "xn--80ak6aa92e.com"
 *   siteOf("javascript:alert(1)")            // null
 *
 * The platform's URL reads the host where it can; a runtime whose URL leaves a name in Unicode (a minimal one) is finished here with
 * RFC 3492's encoding, after NFKC and lower-casing, which is what the standard's mapping comes to for the names a post can carry.
 */

const BASE = 36;
const T_MIN = 1;
const T_MAX = 26;
const SKEW = 38;
const DAMP = 700;
const INITIAL_BIAS = 72;
const INITIAL_N = 128;

function adapt(delta: number, points: number, first: boolean): number {
  let d = first ? Math.floor(delta / DAMP) : delta >> 1;
  d += Math.floor(d / points);
  let k = 0;
  while (d > ((BASE - T_MIN) * T_MAX) >> 1) {
    d = Math.floor(d / (BASE - T_MIN));
    k += BASE;
  }
  return k + Math.floor(((BASE - T_MIN + 1) * d) / (d + SKEW));
}

const digit = (d: number): string => String.fromCharCode(d < 26 ? d + 97 : d + 22);

/** RFC 3492 Punycode of one label's code points (no `xn--` prefix). */
export function punycode(label: string): string {
  const input = [...label].map((c) => c.codePointAt(0) as number);
  const output = input.filter((c) => c < 128).map((c) => String.fromCharCode(c));
  const basic = output.length;
  let handled = basic;
  if (basic > 0) output.push("-");
  let n = INITIAL_N;
  let delta = 0;
  let bias = INITIAL_BIAS;
  while (handled < input.length) {
    const m = Math.min(...input.filter((c) => c >= n));
    delta += (m - n) * (handled + 1);
    n = m;
    for (const c of input) {
      if (c < n) delta++;
      if (c === n) {
        let q = delta;
        for (let k = BASE; ; k += BASE) {
          const t = k <= bias ? T_MIN : k >= bias + T_MAX ? T_MAX : k - bias;
          if (q < t) break;
          output.push(digit(t + ((q - t) % (BASE - t))));
          q = Math.floor((q - t) / (BASE - t));
        }
        output.push(digit(q));
        bias = adapt(delta, handled + 1, handled === basic);
        delta = 0;
        handled++;
      }
    }
    delta++;
    n++;
  }
  return output.join("");
}

const ASCII = /^\p{ASCII}*$/u;

/** A host name with every non-ASCII label in its `xn--` form. */
function asciiHost(host: string): string {
  return host
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[。．｡]/g, ".")
    .split(".")
    .map((label) => (ASCII.test(label) ? label : `xn--${punycode(label)}`))
    .join(".");
}

/** What a runtime's URL says of an address's host, or undefined where it can't say. */
function hostByUrl(address: string): string | undefined {
  try {
    const host = new URL(address).hostname;
    return host === "" ? undefined : host;
  } catch {
    return undefined;
  }
}

/** The host of an `http` or `https` address, as punycode, or null for anything else (no chip is drawn and nothing opens). */
export function siteOf(address: string): string | null {
  if (!/^https?:\/\//i.test(address)) return null;
  const host = hostByUrl(address);
  if (host === undefined) return null;
  const site = asciiHost(host.replace(/^\[|\]$/g, ""));
  const named = site.replace(/^www\./, "");
  return named === "" ? (site === "" ? null : site) : named;
}
