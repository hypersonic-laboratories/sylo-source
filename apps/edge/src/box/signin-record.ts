// The one place a sign-in line of your Sylo's record is written (`box.signin`, client protocol rules 166 to 170): every line carries `run=<tag>`, the first 8 characters of the
// base64url SHA-256 of the run's id, so a run's lines read back together; and no value can be anything but a fixed word or a whole number. A run id names a run, not a person, and the
// tag cannot be turned back into it. Lines logged before a run is known carry `run=none`.
import type { Log } from "../log.ts";

/** What a sign-in line may say: a flag, a whole number, or a fixed word (lowercase letters, digits, underscores, hyphens and a colon between a stop's reason and its why). Anything else is a defect, written as `other`. */
export type SigninFieldValue = string | number | boolean | undefined;
export type SigninFields = { readonly step: string } & { readonly [name: string]: SigninFieldValue };

/** A fixed word: the only text a sign-in line holds. */
const FIXED_WORD = /^[a-z][a-z0-9_:-]{0,47}$/;
/** The one field whose word may hold a dot, and only as `focus_ready.<what held the focus>`: where a fill stopped, from a closed set the sign-in checks before it logs. */
const DOTTED_FIELD = "at";
const DOTTED_WORD = /^focus_ready\.[a-z][a-z0-9_]{0,31}$/;
/** The fields that name a thing by a short random tag, not a word: the attempt (8 characters of its id). */
const TAG_FIELD = "attempt";
const TAG_VALUE = /^[A-Za-z0-9_-]{1,16}$/;
/** The field that names a chat thread by a short salted hash, never its id: 6 lowercase hex characters (`signinThreadTag`). */
const THREAD_FIELD = "thread";
const THREAD_VALUE = /^[0-9a-f]{6}$/;
/** SHA-256 (FIPS 180-4), small and synchronous, so a line can be tagged where it is written (the same function the app carries, checked against the standard's vectors in the record's test). */
const K = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74,
  0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d,
  0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e,
  0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5,
  0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
] as const;

const START = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19] as const;

export function sha256(message: Uint8Array): Uint8Array {
  const length = message.length;
  // the message, a 1 bit, zeros, and its length in bits: a whole number of 64-byte blocks
  const blocks = Math.ceil((length + 9) / 64);
  const padded = new Uint8Array(blocks * 64);
  padded.set(message);
  padded[length] = 0x80;
  const bits = length * 8;
  const view = new DataView(padded.buffer);
  view.setUint32(padded.length - 8, Math.floor(bits / 0x100000000));
  view.setUint32(padded.length - 4, bits >>> 0);
  const h: number[] = [...START];
  const w = new Uint32Array(64);
  for (let block = 0; block < blocks; block++) {
    for (let i = 0; i < 16; i++) {
      w[i] = view.getUint32(block * 64 + i * 4);
    }
    for (let i = 16; i < 64; i++) {
      const a = w[i - 15] as number;
      const b = w[i - 2] as number;
      const s0 = ((a >>> 7) | (a << 25)) ^ ((a >>> 18) | (a << 14)) ^ (a >>> 3);
      const s1 = ((b >>> 17) | (b << 15)) ^ ((b >>> 19) | (b << 13)) ^ (b >>> 10);
      w[i] = ((w[i - 16] as number) + s0 + (w[i - 7] as number) + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, k] = h as [number, number, number, number, number, number, number, number];
    for (let i = 0; i < 64; i++) {
      const s1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const t1 = (k + s1 + ch + (K[i] as number) + (w[i] as number)) >>> 0;
      const s0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (s0 + maj) >>> 0;
      k = g;
      g = f;
      f = e;
      e = (d + t1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (t1 + t2) >>> 0;
    }
    const next = [a, b, c, d, e, f, g, k];
    for (let i = 0; i < 8; i++) {
      h[i] = ((h[i] as number) + (next[i] as number)) >>> 0;
    }
  }
  const out = new Uint8Array(32);
  const outView = new DataView(out.buffer);
  for (let i = 0; i < 8; i++) {
    outView.setUint32(i * 4, h[i] as number);
  }
  return out;
}

/** The base64url of `bytes`, without padding. */
function base64url(bytes: Uint8Array): string {
  let text = "";
  for (const byte of bytes) {
    text += String.fromCharCode(byte);
  }
  return btoa(text).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

/** The tag of a run: 8 characters of its id's SHA-256, or `none` where no run is known. */
export function signinRunTag(runId: string | undefined): string {
  if (runId === undefined || runId === "") {
    return "none";
  }
  return base64url(sha256(new TextEncoder().encode(runId))).slice(0, 8);
}

/** The salt of a thread's tag: a constant of the record, so the tag is stable for one chat across a pass and reads back the same, and no thread id can be recovered from it by a guess at the id alone. */
const THREAD_SALT = "sylo-signin-record-thread-v1";

/** The tag of a chat thread: 6 hex characters of the SHA-256 of its id with the record's salt (the `thread=` of the run's lines, read back with `lab record --thread <id>`); undefined when there is no thread. */
export function signinThreadTag(threadId: string | undefined): string | undefined {
  if (threadId === undefined || threadId === "") {
    return undefined;
  }
  return [...sha256(new TextEncoder().encode(`${THREAD_SALT}:${threadId}`)).slice(0, 3)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** The shape of the text a field may hold: a short tag for the attempt, 6 hex characters for the thread, a fixed word for every other. */
function shapeOf(name: string): RegExp {
  if (name === TAG_FIELD) {
    return TAG_VALUE;
  }
  return name === THREAD_FIELD ? THREAD_VALUE : FIXED_WORD;
}

/** What one field of a line is written as: a number that is whole, a flag or a fixed word is itself; any other text, or a fraction, is `other`. */
function kept(value: Exclude<SigninFieldValue, undefined>, name = ""): string | number | boolean {
  if (typeof value === "string") {
    const shape = shapeOf(name);
    if (name === DOTTED_FIELD && DOTTED_WORD.test(value)) {
      return value;
    }
    return shape.test(value) ? value : "other";
  }
  if (typeof value === "number") {
    return Number.isSafeInteger(value) ? value : 0;
  }
  return value;
}

/** The providers a way in can name, one fixed word each (`unknown` only where a line is written before the person's words were read). */
const PROVIDER_WORDS = ["none", "unknown", "google", "apple", "microsoft", "facebook", "github", "discord", "linkedin", "x"] as const;

/**
 * The lines that say where a sign-in ran, what kind of page it read, which way in it took and what the site showed after it, each field a member of a closed
 * set. A word outside its set, or a number outside its set, is written `other`, so no page, mail or person can put a word of their own into one of these lines; the sets are what the
 * record's checker (`pnpm chat lab record --check`) reads.
 */
export const LINE_SETS = {
  errand: {
    where: ["cloud", "chrome"],
    via: PROVIDER_WORDS,
    // (`none` and `no` are the words of older records, which the replay bar still reads; the errand no longer writes them in lab)
    site_bound: ["typed", "brand", "hint", "none", "no"],
    door: ["signin_site", "signin_bare", "fill", "fill_link", "typed"],
    own_brief: ["yes", "no"],
    where_from: ["words", "default", "no_box", "move"],
    stage: ["attempt", "verify_start", "entry", "way", "provider", "site_steps", "verify_end"],
  },
  page: {
    // (a page whose fields the box gave no place for: read as the site's entry, not as a form)
    usable: ["no"],
    kind: [
      "site_signed_in_cues",
      "site_entry",
      "site_fields",
      "site_link_sent",
      "site_other",
      "chooser",
      "consent",
      "identifier",
      "password",
      "loading",
      "check",
      "other",
    ],
  },
  way: { pick: ["named", "before", "vault", "own_email", "asked"], after: ["vault_not_offered"] },
  move: { why: ["no_provider_session"], went: ["yes", "no"], why_no: ["outside", "no_chrome", "chrome_refused"] },
  verify: {
    at: ["start", "end"],
    result: ["signed_in", "signed_out", "unknown"],
    basis: ["cue", "absence", "none"],
    out_cue: ["entry", "field", "link_sent", "none"],
  },
  mail_links: { over_cap: [0, 1], html_only: [0, 1] },
  // a retry that waited on the mail already sent instead of sending another
  link_sent: { again: ["no"] },
} as const;

/** `LINE_SETS` as a table read by a step's name. */
type SetsOf = { readonly [name: string]: { readonly [field: string]: readonly (string | number)[] } | undefined };

/** `value` as the closed set of its field allows it: itself when a member, `other` when not. */
function inSet(value: string | number | boolean, allowed: readonly (string | number)[]): string | number | boolean {
  return (typeof value === "string" || typeof value === "number") && allowed.includes(value) ? value : "other";
}

/** The fields of a line as written: `step` first, then the run's tag, then the rest in the order given. */
export function signinFields(runId: string | undefined, fields: SigninFields): Record<string, string | number | boolean> {
  const { step, ...rest } = fields;
  const written: Record<string, string | number | boolean> = { step: kept(step, "step"), run: signinRunTag(runId) };
  const sets = (LINE_SETS as SetsOf)[typeof written.step === "string" ? written.step : ""];
  for (const [name, value] of Object.entries(rest)) {
    if (value !== undefined && name !== "run") {
      const one = kept(value, name);
      const allowed = sets?.[name];
      written[name] = allowed === undefined ? one : inSet(one, allowed);
    }
  }
  return written;
}

/** Writes one `box.signin` line for `runId`: the only call that does. */
export function logSignin(log: Log, runId: string | undefined, fields: SigninFields): void {
  log("box.signin", signinFields(runId, fields));
}
