// The one line of words an entry may carry, and only while the person has turned on "Include error text" on this device: an error's message with
// everything shaped like a secret masked, no control character, at most 500 code points. Masking runs before the cut, so a token the cut would
// have halved is never left half-shown. Every pattern is bounded or anchored so a long message can't make it backtrack.
import { MAX_CLIENT_LOG_DETAIL } from "@sylo/protocol/client/client-log";

const MASK = "[masked]";
/** More than any message needs: bounds the work the patterns below do on a huge one. */
const READ_AT_MOST = 4000;

// biome-ignore lint/suspicious/noControlCharactersInRegex: matching control characters is the point
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g;
/** An address: its scheme and host stay, as they say where it went, and everything after is the person's (a path, a query, a fragment). */
const ADDRESS = /\b[a-z][a-z0-9+.-]{1,15}:\/\/[^\s"'<>)\]]+/gi;
/** A query string with no address before it (`/x?email=...`). */
const QUERY = /\?[^\s=&?]{0,200}[=&]\S*/g;
/** A long run of the characters a token is made of. */
const RUN = /(?<![A-Za-z0-9_+/=-])[A-Za-z0-9_+/=-]{24,}/g;
const ENCODED = /(?:%[0-9a-f]{2})+/gi;
/** A name, the `:` or `=` after it, and its value: a quoted one to its closing quote. */
const PAIR = /([A-Za-z0-9_-]{1,40})(["']?\s*[:=]\s*)("[^"]*"?|'[^']*'?|[^\s"'&,;]+)/g;
/** A header-form credential: the name, its separator, an optional scheme word, and the credential itself, masked together before the pair rule can mask the scheme alone. */
const AUTH_HEADER = /\b((?:proxy-)?authorization)(["']?\s*[:=]\s*["']?)(?:[A-Za-z][A-Za-z0-9_-]{0,20}\s+)?[^\s"',;&]+/gi;
/** The words of a name that says its value is a secret or the person's. */
const SECRET_NAMES: ReadonlySet<string> = new Set(
  "token secret password passwd passcode pass pwd passphrase apikey key auth authorization credential credentials signature sig session cookie otp code pin email mail phone".split(
    " ",
  ),
);

// Each shape a secret has, in the order they must run: a longer shape first, so a bearer value or a long token is masked whole, not in pieces by the digit rules.
const SHAPES: readonly RegExp[] = [
  // an authorization header's or a bearer's value
  /\b(?:bearer|basic|token)\s+[A-Za-z0-9._~+/=-]{6,}/gi,
  // a JSON web token: three dotted parts
  /\beyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.?[A-Za-z0-9_-]*/g,
  // Expo's push token
  /\bExponentPushToken\[[^\]]*\]/gi,
  // an email address, from where its local part starts
  /(?<![A-Za-z0-9._%+-])[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g,
  // a vendor-prefixed key: sk-..., pk_live_..., ghp_..., xoxb-..., AKIA...
  /\b(?:(?:sk|pk|rk|key|tok|api)[-_][A-Za-z0-9_-]{8,}|gh[pousr]_[A-Za-z0-9]{16,}|xox[abprs]-[A-Za-z0-9-]{8,}|AKIA[A-Z0-9]{12,})/gi,
  // a long hex string: a hash, a key
  /\b[0-9a-f]{16,}\b/gi,
  // a phone or card number however it is spaced or dotted: 7 or more digits with separators between them
  /\d(?:[ ./-]{0,3}\d){6,}/g,
  // any other run of 4 or more digits: a code, a number, an id
  /\d{4,}/g,
];

/** `message` as an entry's detail, or undefined when nothing is left of it. */
export function maskDetail(message: string): string | undefined {
  // cut on a code point: a cut between the halves of a surrogate pair would leave a lone half
  let head = message.slice(0, READ_AT_MOST);
  const last = head.charCodeAt(head.length - 1);
  if (last >= 0xd800 && last <= 0xdbff) {
    head = head.slice(0, -1);
  }
  let text = head.replace(CONTROL, " ");
  text = text.replace(ADDRESS, hidePath).replace(QUERY, `?${MASK}`);
  text = decoded(text).replace(CONTROL, " ");
  text = text.replace(AUTH_HEADER, `$1$2${MASK}`).replace(SHAPES[0] as RegExp, MASK);
  text = text.replace(PAIR, hideValue).replace(RUN, hideToken);
  for (const shape of SHAPES) {
    text = text.replace(shape, MASK);
  }
  text = text.replace(/\s+/g, " ").trim();
  const points = [...text];
  if (points.length > MAX_CLIENT_LOG_DETAIL) {
    text = points.slice(0, MAX_CLIENT_LOG_DETAIL).join("").trim();
  }
  return text === "" ? undefined : text;
}

/** `https://host/anything` as `https://host/[masked]`, and a login in front of the host gone. */
function hidePath(address: string): string {
  const [scheme = "", rest = ""] = address.split("://", 2);
  const end = rest.search(/[/?#]/);
  const authority = end === -1 ? rest : rest.slice(0, end);
  const host = authority.slice(authority.lastIndexOf("@") + 1);
  const tail = end === -1 ? "" : rest.slice(end);
  return tail.length > 1 || tail.startsWith("?") || tail.startsWith("#") ? `${scheme}://${host}/${MASK}` : `${scheme}://${host}${tail}`;
}

/** `%40` and the like as the characters they stand for, so a secret written percent-encoded is seen as the shape it has; a bad run stays as it was. */
function decoded(text: string): string {
  return text.replace(ENCODED, (run) => {
    try {
      return decodeURIComponent(run);
    } catch {
      return run;
    }
  });
}

/** A long run with a digit in it, or both cases at 32 characters or more, is a token; a long word alone is not. */
function hideToken(run: string): string {
  return /\d/.test(run) || (run.length >= 32 && /[a-z]/.test(run) && /[A-Z]/.test(run)) ? MASK : run;
}

/** A pair whose name says its value is a secret keeps the name and loses the value. */
function hideValue(pair: string, name: string, separator: string): string {
  const words = name
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[\s_-]+/);
  return words.some((word) => SECRET_NAMES.has(word)) ? `${name}${separator}${MASK}` : pair;
}

/** An error's own message, for a caller that may pass it to `maskDetail`: only an error's or a string's words, never an object's. */
export function messageOf(error: unknown): string | undefined {
  if (error instanceof Error) {
    return error.message;
  }
  return typeof error === "string" ? error : undefined;
}
