// What a secret looks like, once, for text a model or a person wrote (not for text a host read: that is the host's mask).
//
// Source of truth for the token prefixes: the device host's `TOKEN_PREFIXES` in apps/desktop/src-tauri/host-core/src/redact.rs (the browser box's
// apps/browser/src/broker/mask.ts is its TypeScript port). `MIRRORED_PREFIXES` is that list, and secret-shapes.test.ts fails when either copy drifts
// from it; `EXTRA_PREFIXES` are the makers' prefixes only this module adds (they are a superset, so the host can adopt them). The gitleaks rules CI
// runs (.gitleaks.toml: gitleaks' defaults plus ghs_ app tokens) are a TOML table for a scanner and cannot be imported at run time.
//
// Each rule errs towards cutting, except where a plain name is the likelier reading: a kebab name of short words ("hub-audit-edit-buttons-v2-layout",
// "sk-ii-skincare-products-review") is never a key, whatever prefix or digit it holds.

/** The device host's token prefixes, in its order. */
export const MIRRORED_PREFIXES: readonly string[] = [
  "sk-",
  "sk_live_",
  "sk_test_",
  "rk_live_",
  "rk_test_",
  "ghp_",
  "gho_",
  "ghu_",
  "ghs_",
  "ghr_",
  "github_pat_",
  "glpat-",
  "xoxa-",
  "xoxb-",
  "xoxp-",
  "xoxr-",
  "xoxs-",
  "xapp-",
  "AKIA",
  "ASIA",
  "AIza",
  "ya29.",
  "eyJ",
  "npm_",
  "pypi-",
  "shpat_",
  "hf_",
];
/** Prefixes of makers' keys the host's list does not hold yet. */
export const EXTRA_PREFIXES: readonly string[] = ["pk-", "rk-", "pk_live_", "pk_test_", "xoxe-", "dop_v1_", "SG."];
/** A token that starts with a prefix is a secret when at least this many characters follow it (the host's `PREFIXED_REST`). */
export const PREFIXED_REST = 10;

const PREFIXES = [...MIRRORED_PREFIXES, ...EXTRA_PREFIXES].toSorted((a, b) => b.length - a.length);

// A run of the characters keys are made of, joined by single dots as a JWT's parts are.
const TOKEN = /[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*/gu;
const RUN = /[A-Za-z0-9_-]+/gu;

/** A word of a kebab name: one lowercase word (the first letter may be a capital), a short mix like `v2` or `3d`, or a short number. */
function nameWord(part: string): boolean {
  return /^[A-Za-z][a-z]{0,13}$/u.test(part) || /^(?:[a-z]\d{1,2}|\d[a-z]{1,2}|\d{1,4})$/u.test(part);
}

/** Whether `token` reads as a plain name: two or more short words joined by `-`, `_` or `.`. A key has a long or mixed part; a name has none. */
export function nameLike(token: string): boolean {
  const parts = token.split(/[-_.]/u).filter((part) => part !== "");
  return parts.length >= 2 && parts.every(nameWord);
}

function hasDigitAndLetter(token: string): boolean {
  return /\d/u.test(token) && /[A-Za-z]/u.test(token);
}

/** Whether `token` starts with a maker's prefix and runs on like a key does. */
function prefixed(token: string): boolean {
  const prefix = PREFIXES.find((each) => token.startsWith(each));
  return prefix !== undefined && token.length >= prefix.length + PREFIXED_REST && !nameLike(token.slice(prefix.length));
}

// A private key's PEM block, header to footer. One with no footer is cut with the body lines after its header (base64 lines, then a last short one).
const PEM_WHOLE = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----/gu;
const PEM_OPEN = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----(?:\s*[A-Za-z0-9+/]{16,}={0,2})*(?:\s*[A-Za-z0-9+/]*[0-9+/=][A-Za-z0-9+/=]*)?/gu;
// `scheme://user:password@host`: the password goes, the scheme, user and host stay.
const URL_PASSWORD = /(\b[a-z][a-z0-9+.-]*:\/\/[^\s:/@]+):[^\s@/]+(?=@)/giu;
// Webhook urls are secrets in their path.
const WEBHOOK =
  /\bhttps?:\/\/(?:hooks\.slack\.com\/(?:services|triggers|workflows)\/[A-Za-z0-9/_-]+|(?:discord|discordapp)\.com\/api\/webhooks\/\d+\/[A-Za-z0-9_-]+|[a-z0-9-]+\.webhook\.office\.com\/webhookb2\/[A-Za-z0-9@/_-]+)/giu;
// AWS: access key ids (AKIA long-term, ASIA temporary, and the other documented kinds), gitleaks' shape.
const AWS_ID = /\b(?:A3T[A-Z0-9]|AKIA|ASIA|ABIA|ACCA)[A-Z0-9]{16}\b/gu;
// AWS secret access keys: 40 base64 characters (so `/` and `+` inside), with both cases and a digit, `/` or `+`, standing alone.
const AWS_SECRET = /(?<![A-Za-z0-9/+=])[A-Za-z0-9/+]{40}(?![A-Za-z0-9/+=])/gu;
// "Bearer abc123..." and the like: the credential after a scheme word.
const SCHEME = /\b(?:bearer|basic)\s+[A-Za-z0-9._~+/=-]{12,}/giu;
// A run of hex digits long enough to be a hash, a key or an id.
const HEX = /\b[0-9a-f]{20,}\b/giu;
// A long run of letters and digits (and the url-safe marks) that holds both a digit and a letter and is no name: a key, not a word.
const LONG_RUN = 24;

/** `text` with every key-shaped piece cut out (not what is said around a key: see journal-keys.ts for that). */
export function cutSecretShapes(text: string): string {
  return text
    .replace(PEM_WHOLE, "")
    .replace(PEM_OPEN, "")
    .replace(URL_PASSWORD, "$1")
    .replace(WEBHOOK, "")
    .replace(AWS_ID, "")
    .replace(AWS_SECRET, (run) => (/[a-z]/u.test(run) && /[A-Z]/u.test(run) && /[\d/+]/u.test(run) ? "" : run))
    .replace(SCHEME, "")
    .replace(TOKEN, (token) => (prefixed(token) ? "" : token))
    .replace(HEX, "")
    .replace(RUN, (run) => (run.length >= LONG_RUN && hasDigitAndLetter(run) && !nameLike(run) ? "" : run));
}
