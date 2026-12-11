// The pairing code (docs/specs/pairing-code/v1.md): its alphabet, its check symbol, how a typed code is read back, and its two links. Keyless,
// for every part that shows, types, scans or looks up a code: the apps, the web page and the backend.

/** The 31 symbols, in value order: `2` is 0 and `Z` is 30 (rule 1). `0`, `1`, `I`, `L` and `O` are left out. */
// biome-ignore lint/security/noSecrets: the pairing code's alphabet, which only looks random.
export const PAIRING_ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
/** How many symbols each part holds: the backend's lookup, the initiator's secret, and the whole code with its check (rules 2 to 4). */
export const LOOKUP_LENGTH = 4;
export const SECRET_LENGTH = 5;
export const CODE_LENGTH = 10;
/** A lookup as the backend's routes carry it: 4 symbols (backend API spec, rule 128). */
export const LOOKUP = /^[2-9A-HJKMNP-Z]{4}$/;

const SYMBOLS = PAIRING_ALPHABET.length;
const VALUES = new Map([...PAIRING_ALPHABET].map((symbol, value) => [symbol, value]));
// The largest multiple of 31 a byte reaches: a byte below it, modulo 31, is uniform (rule 3).
const UNBIASED = 248;

export type PairingCodeError = "bad_character" | "wrong_length" | "bad_check";
export type PairingLinkError = PairingCodeError | "not_a_pairing_link";
type Refused<Code> = { readonly ok: false; readonly code: Code };

/** A code read back: its 10 symbols, and its lookup and secret. */
export interface PairingCode {
  readonly code: string;
  readonly lookup: string;
  readonly secret: string;
}

/** The two forms of link (rule 9): the pairing link a QR holds, and the web login link the desktop app opens. */
export type PairingLinkForm = "pairing" | "web";

const PATHS: Readonly<Record<PairingLinkForm, string>> = { pairing: "/p#", web: "/pair#" };

function isSymbols(text: string): boolean {
  return [...text].every((char) => VALUES.has(char));
}

/** Rule 4: the symbol whose value makes the sum of each value times its place (1 to 10) a multiple of 31, for the first 9 symbols. */
function checkSymbol(nine: string): string {
  const sum = [...nine].reduce((total, symbol, index) => total + (index + 1) * (VALUES.get(symbol) ?? 0), 0);
  return PAIRING_ALPHABET.charAt((3 * sum) % SYMBOLS);
}

/** How a code is shown (rule 5): two groups of five joined by a hyphen-minus. */
export function displayCode(code: string): string {
  return `${code.slice(0, 5)}-${code.slice(5)}`;
}

/** `write_code`: the code of a lookup and a secret, with its check, and how it is shown. A character before a count is refused. */
export function writeCode(lookup: string, secret: string): { readonly ok: true; readonly code: string; readonly display: string } | Refused<PairingCodeError> {
  if (!isSymbols(lookup) || !isSymbols(secret)) {
    return { ok: false, code: "bad_character" };
  }
  if (lookup.length !== LOOKUP_LENGTH || secret.length !== SECRET_LENGTH) {
    return { ok: false, code: "wrong_length" };
  }
  const code = `${lookup}${secret}${checkSymbol(lookup + secret)}`;
  return { ok: true, code, display: displayCode(code) };
}

// Rule 6's steps 2 to 4 over symbols already folded: a character, then the count, then the check.
function readSymbols(text: string): ({ readonly ok: true } & PairingCode) | Refused<PairingCodeError> {
  if (!isSymbols(text)) {
    return { ok: false, code: "bad_character" };
  }
  if (text.length !== CODE_LENGTH) {
    return { ok: false, code: "wrong_length" };
  }
  if (checkSymbol(text.slice(0, 9)) !== text.charAt(9)) {
    return { ok: false, code: "bad_check" };
  }
  return { ok: true, code: text, lookup: text.slice(0, LOOKUP_LENGTH), secret: text.slice(LOOKUP_LENGTH, LOOKUP_LENGTH + SECRET_LENGTH) };
}

/**
 * `read_code`: typed text, with ASCII lower case taken as upper case and every space and hyphen-minus dropped, and nothing else (rule 6).
 * A device reads it only once the person says they're done, or once 10 symbols are in.
 */
export function readCode(text: string): ({ readonly ok: true } & PairingCode) | Refused<PairingCodeError> {
  const folded = text.replace(/[a-z]/g, (char) => char.toUpperCase()).replace(/[ -]/g, "");
  return readSymbols(folded);
}

/** `write_link` (rule 9): the link of a code, read strictly as its 10 symbols, for a link host or a web app host. */
export function writeLink(form: PairingLinkForm, host: string, code: string): { readonly ok: true; readonly url: string } | Refused<PairingCodeError> {
  const read = readSymbols(code);
  return read.ok ? { ok: true, url: `https://${host}${PATHS[form]}${read.code}` } : read;
}

/**
 * `read_link` (rule 10): a link of exactly one of the two forms for this build's hosts, up to `#`, its fragment read as typed text is; anything
 * else, another environment's host included, is `not_a_pairing_link`.
 */
export function readLink(
  url: string,
  hosts: { readonly link: string; readonly web: string },
): ({ readonly ok: true; readonly form: PairingLinkForm } & PairingCode) | Refused<PairingLinkError> {
  const forms: readonly [PairingLinkForm, string][] = [
    ["pairing", `https://${hosts.link}${PATHS.pairing}`],
    ["web", `https://${hosts.web}${PATHS.web}`],
  ];
  const found = forms.find(([, prefix]) => url.startsWith(prefix));
  if (found === undefined) {
    return { ok: false, code: "not_a_pairing_link" };
  }
  const read = readCode(url.slice(found[1].length));
  return read.ok ? { ...read, form: found[0] } : read;
}

/**
 * A new secret (rule 3): each symbol uniform over the alphabet, from bytes of the system's random generator, a byte of 248 or more drawn again.
 * `random` gives that many bytes of it: the platform's `crypto.getRandomValues`, which this module leaves to its caller.
 */
export function newSecret(random: (count: number) => Uint8Array): string {
  let secret = "";
  while (secret.length < SECRET_LENGTH) {
    for (const byte of random(SECRET_LENGTH)) {
      if (byte < UNBIASED && secret.length < SECRET_LENGTH) {
        secret += PAIRING_ALPHABET.charAt(byte % SYMBOLS);
      }
    }
  }
  return secret;
}
