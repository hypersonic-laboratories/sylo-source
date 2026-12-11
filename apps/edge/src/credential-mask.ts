import { scrubText } from "./debug-trace-text.ts";

// The same coverage as the device host's own mask (`redact::mask`): what a person's words may hold that Sylo's model must never read. The host no longer masks what
// only the person looks at (a folder's name, a path), so what reaches the model from such words is masked here, at the edge, with this and nothing weaker.
const SECRET_RUN = 32;
const PREFIXED_REST = 10;
const TOKEN_PREFIXES = [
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
] as const;

// Dotted tokens (base64url runs joined by single dots, as a JWT is): one that starts with a usual prefix, or follows `Bearer`, is masked whole; in any other, each
// run of 32 or more characters with a letter or digit in it is.
const dotted = (): RegExp => /[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*/g;
const privateKey = (): RegExp => /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g;

function maskRuns(text: string): string {
  return text.replace(dotted(), (token, offset: number) => {
    const prefixed = TOKEN_PREFIXES.some((prefix) => token.startsWith(prefix) && token.length >= prefix.length + PREFIXED_REST);
    const before = text.slice(0, offset).trimEnd();
    const bearer = before.length < offset && before.length >= 6 && before.slice(-6).toLowerCase() === "bearer";
    if (prefixed || (bearer && token.length >= PREFIXED_REST)) {
      return "[secret]";
    }
    return token
      .split(".")
      .map((run) => (run.length >= SECRET_RUN && /[A-Za-z0-9]/.test(run) ? "[secret]" : run))
      .join(".");
  });
}

/** Words of the person's own, as the model may read them: private keys, tokens, long random runs (hex and base64), card numbers and one-time codes masked. */
export function maskCredentials(text: string): string {
  return scrubText(maskRuns(text.replace(privateKey(), "[secret]")));
}
