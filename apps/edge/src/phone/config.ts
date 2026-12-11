// Real phone calls at the edge: the switch, the line's secrets and where the line reaches us. Everything about calls stays behind the edge var
// `CALLS`: unset (or anything but `on` or `testers`), every `/phone/` route answers as a path that was never there, no line is built, and `sylo call start`
// answers `unavailable`. With it on, the line still needs every secret below in a shape it can use, or calls stay off the same way. With it
// `testers`, the line is built only for the accounts `CALL_TEST_ACCOUNTS` lists on a local or staging Worker: everyone else's calls are coming soon.
//
// The line is Telnyx: its API key and webhook key, the Call Control app and the assistant our provisioning keeps (`pnpm call:provision`), the
// bearer secret Telnyx sends with each turn (an Integration Secret on its side), and the key the per-call tokens and routing tags are MACed with.
// None of them reaches the model, a log or a frame.

import { type Country, readNumber } from "@sylo/call/dial-policy";
import { readCallTokenKey } from "@sylo/call/token";
import { callVoiceFamilies, type SyloCallVoice } from "@sylo/protocol/client/call";

/** The edge's bindings for calls: the switch and the vars are in wrangler.jsonc, the secrets are set outside the repo (docs/ops/secrets.md). */
export interface PhoneEnv {
  /**
   * `on` lets calls be placed and the line reach us; `testers` the same, for the accounts `CALL_TEST_ACCOUNTS` lists alone (local and staging only), so
   * everyone else's calls are coming soon; anything else keeps every part of calls off.
   */
  readonly CALLS?: string;
  /**
   * The accounts that may place calls where `CALLS` is `testers`: account ids as `ADMIN_ACCOUNTS` takes them, at most 16, a Worker secret so a deploy
   * keeps it. Read only where `SYLO_ENV` is `local` or `staging`; anywhere else nobody is a tester. Unset, nobody is.
   */
  readonly CALL_TEST_ACCOUNTS?: string;
  /** Telnyx's API v2 key, a Worker secret. */
  readonly TELNYX_API_KEY?: string;
  /** Telnyx's webhook public key (Ed25519, base64 as its portal shows it), a Worker secret so it changes without a deploy. */
  readonly TELNYX_PUBLIC_KEY?: string;
  /** The Call Control app calls are placed from, a var. */
  readonly TELNYX_CONNECTION_ID?: string;
  /** The assistant `pnpm call:provision` made, a var. */
  readonly TELNYX_ASSISTANT_ID?: string;
  /** The bearer Telnyx sends with each turn: random, ours, held by Telnyx as the Integration Secret `sylo-call-llm`. A Worker secret. */
  readonly TELNYX_LLM_SECRET?: string;
  /** The MAC key of the per-call tokens, routing tags and stream secrets: base64url of at least 32 random bytes. A Worker secret. */
  readonly CALL_TOKEN_KEY?: string;
  /**
   * The bearer a deploy shows to ask how many calls are up (`GET /phone/live`): random, ours, at least 32 characters. A Worker secret, optional:
   * unset, the route isn't there.
   */
  readonly CALL_DRAIN_TOKEN?: string;
  /** This edge's https origin, which the line's assistant, webhooks and media stream reach (`https://edge.example.com`), a var. */
  readonly CALL_EDGE_ORIGIN?: string;
  /** The pool of numbers calls go out from, by country: `US=+14155550100,+14155550101;CA=+16045550100`, a var. At least one US number. */
  readonly CALL_NUMBERS?: string;
  /** Your Sylo's own twelve voices as the line names them, `aster=Telnyx.<model>.<voice>,hazel=...`, a var; a voice left out speaks in the assistant's own. */
  readonly CALL_VOICES?: string;
  /**
   * Up to three North American numbers the team tests calls on (`+16475550100,+14155550101`), a Worker secret so no one's own number is in
   * the repo. Read only where `SYLO_ENV` is `local` or `staging`: a listed number skips the line lookup and its verdict, so a tester's own
   * mobile can be called; every other check stays. Set anywhere else, it keeps calls off. Unset, nothing changes.
   */
  readonly CALL_TEST_LINES?: string;
  /** Where this Worker runs (`local`, `staging`, `production`), which `CALL_TEST_LINES` and the numbers a person allows are read against. */
  readonly SYLO_ENV?: string;
  /** What a call costs, in USD, vars that only override the defaults (@sylo/call/meter, `DEFAULT_RATES`). */
  readonly CALL_LINE_USD_PER_MIN?: string;
  readonly CALL_RING_USD_PER_MIN?: string;
  readonly CALL_LOOKUP_USD?: string;
  readonly CALL_AMD_USD?: string;
  readonly CALL_FULL_USD_PER_MIN?: string;
}

/** Where the line reaches us, under the edge's origin. */
export const PHONE_PATHS = Object.freeze({
  events: "/phone/events",
  llm: "/phone/llm/v1",
  fallback: "/phone/llm-fallback/v1",
  media: "/phone/media",
  listen: "/phone/listen",
  live: "/phone/live",
});

/** The identifier of the Integration Secret that holds `TELNYX_LLM_SECRET` at Telnyx, named in every assistant request. */
export const LLM_SECRET_REF = "sylo-call-llm";

/** The least length of the bearer secret: 32 random bytes as hex or base64url are 64 or 43 characters. */
const LLM_SECRET_MIN = 32;
const PRINTABLE = /^[\x21-\x7e]+$/u;
const TELNYX_ID = /^[A-Za-z0-9_-]{1,128}$/u;

/** What the routes need: the webhook key, the bearer secret and the MAC key. */
export interface PhoneRouteConfig {
  readonly publicKey: Uint8Array;
  readonly llmSecret: string;
  readonly tokenKey: Uint8Array;
}

/** The drain token from `CALL_DRAIN_TOKEN`, or undefined when it is unset or not one: printable, 32 to 512 characters. */
export function readDrainToken(text: string | undefined): string | undefined {
  return text !== undefined && text.length >= LLM_SECRET_MIN && text.length <= 512 && PRINTABLE.test(text) ? text : undefined;
}

/** Your Sylo's own twelve voices, in four families of three (`callVoiceFamilies`), which `CALL_VOICES` names at the line (client protocol, rule 714). */
export type SyloVoice = SyloCallVoice;

/** What placing and running a call needs besides: the API key, the app, the assistant, our origin, the pool of numbers and the voices. */
export interface PhoneLineConfig {
  readonly apiKey: string;
  readonly connectionId: string;
  readonly assistantId: string;
  readonly edgeOrigin: string;
  readonly tokenKey: Uint8Array;
  readonly numbers: Readonly<Record<Country, readonly string[]>>;
  /** The line's voice id for each of your Sylo's voices that `CALL_VOICES` names. */
  readonly voices: Readonly<Partial<Record<SyloVoice, string>>>;
  /** The numbers `CALL_TEST_LINES` lists here, empty unless this is a local or staging Worker that sets it. */
  readonly testLines: ReadonlySet<string>;
  /**
   * Whether this Worker honours the numbers a person allows in their call settings (client protocol, rules 919 to 921): a local or staging one
   * only. Anywhere else, or with no `SYLO_ENV`, the list is kept but never read for dialling.
   */
  readonly allowedLines: boolean;
}

export type PhoneConfig = PhoneRouteConfig & PhoneLineConfig;

/** Why calls are off here, as a content-free code naming the binding (never its value). */
export type PhoneOff = "calls_off" | `${keyof PhoneEnv}_invalid`;

export type PhoneConfigResult = { readonly ok: true; readonly config: PhoneConfig } | { readonly ok: false; readonly off: PhoneOff };

/** Standard base64 (padded or not) to bytes, or undefined. */
function decodeBase64(text: string): Uint8Array | undefined {
  if (!/^[A-Za-z0-9+/]+={0,2}$/u.test(text)) {
    return undefined;
  }
  try {
    return Uint8Array.from(atob(text), (char) => char.charCodeAt(0));
  } catch {
    return undefined;
  }
}

/** Telnyx's webhook key: 32 raw bytes, given as base64 (as its portal shows it). */
export function readTelnyxPublicKey(text: string | undefined): Uint8Array | undefined {
  const bytes = text === undefined ? undefined : decodeBase64(text.trim());
  return bytes?.length === 32 ? bytes : undefined;
}

/** An https origin with nothing after it, as the line is told to reach us at. */
function readOrigin(text: string | undefined): string | undefined {
  try {
    const url = new URL(text ?? "");
    return url.protocol === "https:" && url.origin === text ? url.origin : undefined;
  } catch {
    return undefined;
  }
}

/** A number the pool may dial from: North American, in E.164. */
const POOL_NUMBER = /^\+1[2-9]\d{2}[2-9]\d{6}$/u;
const POOL_MAX = 16;

/** The pool from `CALL_NUMBERS`, or undefined when it isn't one: each country once, each number once, at least one US number. */
export function readCallNumbers(text: string | undefined): Readonly<Record<Country, readonly string[]>> | undefined {
  const pool: Record<Country, string[]> = { US: [], CA: [] };
  const seen = new Set<string>();
  for (const part of (text ?? "").split(";").map((each) => each.trim())) {
    const [, country, list = ""] = part.match(/^(US|CA)=(.+)$/u) ?? [];
    if ((country !== "US" && country !== "CA") || pool[country].length > 0) {
      return undefined;
    }
    const numbers = list.split(",").map((each) => each.trim());
    if (numbers.some((number) => !POOL_NUMBER.test(number) || seen.has(number)) || new Set(numbers).size !== numbers.length) {
      return undefined;
    }
    for (const number of numbers) {
      seen.add(number);
    }
    pool[country] = numbers;
  }
  return pool.US.length > 0 && seen.size <= POOL_MAX ? pool : undefined;
}

/**
 * The `CALL_NUMBERS` value for the numbers on our Call Control app, each put under its country by its area code, or why there can't be one:
 * a number outside the US and Canada or toll-free, no US number, or more than the pool takes. What the setup writes, read back as the edge would.
 */
export function callNumbersValue(numbers: readonly string[]): { readonly ok: true; readonly value: string } | { readonly ok: false; readonly problem: string } {
  const pool: Record<Country, string[]> = { US: [], CA: [] };
  for (const number of [...new Set(numbers)].sort()) {
    const read = readNumber(number);
    if (!read.ok || read.number.country === undefined || read.number.e164 !== number) {
      return { ok: false, problem: "a number on the app is neither a US nor a Canadian local number" };
    }
    pool[read.number.country].push(number);
  }
  const value = (["US", "CA"] as const)
    .filter((country) => pool[country].length > 0)
    .map((country) => `${country}=${pool[country].join(",")}`)
    .join(";");
  return readCallNumbers(value) === undefined
    ? { ok: false, problem: `the app's numbers make no pool: at least one US number and at most ${POOL_MAX} in all` }
    : { ok: true, value };
}

/** A voice id as the line takes it: `Telnyx.<model>.<voice>`, or another provider's in the same dotted shape. */
const VOICE_ID = /^[A-Za-z][A-Za-z0-9]*(?:\.[A-Za-z0-9_-]{1,64}){1,3}$/u;

/** One `<voice>=<id>` of `CALL_VOICES`: the voice, ours, and the line's id for it; undefined for anything else. */
function readVoice(part: string): { readonly voice: SyloVoice; readonly id: string } | undefined {
  const [, name = "", id = ""] = part.match(/^([a-z]+)=(.+)$/u) ?? [];
  const voice = callVoiceFamilies.flat().find((each) => each === name);
  return voice === undefined || !VOICE_ID.test(id) ? undefined : { voice, id };
}

/** The voices from `CALL_VOICES` (unset: none), or undefined when it names a voice twice, one that isn't ours, or an id of the wrong shape. */
export function readCallVoices(text: string | undefined): Readonly<Partial<Record<SyloVoice, string>>> | undefined {
  const voices: Partial<Record<SyloVoice, string>> = {};
  if (text === undefined || text.trim() === "") {
    return voices;
  }
  for (const part of text.split(",").map((each) => each.trim())) {
    const read = readVoice(part);
    if (read === undefined || voices[read.voice] !== undefined) {
      return undefined;
    }
    voices[read.voice] = read.id;
  }
  return voices;
}

const TEST_LINES_MAX = 3;

/**
 * The numbers `CALL_TEST_LINES` lists, or undefined when they can't be taken: a list in a Worker that isn't local or staging (production, or
 * no `SYLO_ENV` at all), more than three numbers, or one that isn't a North American number in E.164. Unset or empty, none.
 */
export function readTestLines(env: Pick<PhoneEnv, "CALL_TEST_LINES" | "SYLO_ENV">): ReadonlySet<string> | undefined {
  const text = (env.CALL_TEST_LINES ?? "").trim();
  if (text === "") {
    return new Set();
  }
  if (env.SYLO_ENV !== "local" && env.SYLO_ENV !== "staging") {
    return undefined;
  }
  const numbers = text.split(",").map((each) => each.trim());
  if (numbers.length > TEST_LINES_MAX || numbers.some((number) => !POOL_NUMBER.test(number))) {
    return undefined;
  }
  return new Set(numbers);
}

/** Whether a person's own list of numbers is honoured here (client protocol, rule 921): only where `SYLO_ENV` is `local` or `staging`. */
export function honoursAllowedLines(env: Pick<PhoneEnv, "SYLO_ENV">): boolean {
  return env.SYLO_ENV === "local" || env.SYLO_ENV === "staging";
}

/** Whether the switch is on, for everyone or for the testers. Every other check comes after it, so with it off nothing about calls is even read. */
export function callsOn(env: PhoneEnv): boolean {
  return env.CALLS === "on" || env.CALLS === "testers";
}

/** The pool of numbers, the voices and the test lines, or which of the three can't be read; and whether a person's own list is honoured. */
function readPool(env: PhoneEnv): Pick<PhoneLineConfig, "numbers" | "voices" | "testLines" | "allowedLines"> | { readonly off: PhoneOff } {
  const numbers = readCallNumbers(env.CALL_NUMBERS);
  if (numbers === undefined) {
    return { off: "CALL_NUMBERS_invalid" };
  }
  const voices = readCallVoices(env.CALL_VOICES);
  if (voices === undefined) {
    return { off: "CALL_VOICES_invalid" };
  }
  const testLines = readTestLines(env);
  return testLines === undefined ? { off: "CALL_TEST_LINES_invalid" } : { numbers, voices, testLines, allowedLines: honoursAllowedLines(env) };
}

/** The configuration calls run with, or the first reason they can't; checked in a fixed order so the code it answers is stable. */
export function readPhoneConfig(env: PhoneEnv): PhoneConfigResult {
  if (!callsOn(env)) {
    return { ok: false, off: "calls_off" };
  }
  const apiKey = env.TELNYX_API_KEY ?? "";
  if (apiKey.length < 16 || !PRINTABLE.test(apiKey)) {
    return { ok: false, off: "TELNYX_API_KEY_invalid" };
  }
  const publicKey = readTelnyxPublicKey(env.TELNYX_PUBLIC_KEY);
  if (publicKey === undefined) {
    return { ok: false, off: "TELNYX_PUBLIC_KEY_invalid" };
  }
  const connectionId = env.TELNYX_CONNECTION_ID ?? "";
  if (!TELNYX_ID.test(connectionId)) {
    return { ok: false, off: "TELNYX_CONNECTION_ID_invalid" };
  }
  const assistantId = env.TELNYX_ASSISTANT_ID ?? "";
  if (!TELNYX_ID.test(assistantId)) {
    return { ok: false, off: "TELNYX_ASSISTANT_ID_invalid" };
  }
  const llmSecret = env.TELNYX_LLM_SECRET ?? "";
  if (llmSecret.length < LLM_SECRET_MIN || llmSecret.length > 512 || !PRINTABLE.test(llmSecret)) {
    return { ok: false, off: "TELNYX_LLM_SECRET_invalid" };
  }
  const tokenKey = readCallTokenKey(env.CALL_TOKEN_KEY);
  if (tokenKey === undefined) {
    return { ok: false, off: "CALL_TOKEN_KEY_invalid" };
  }
  const edgeOrigin = readOrigin(env.CALL_EDGE_ORIGIN);
  if (edgeOrigin === undefined) {
    return { ok: false, off: "CALL_EDGE_ORIGIN_invalid" };
  }
  const pool = readPool(env);
  return "off" in pool
    ? { ok: false, off: pool.off }
    : { ok: true, config: { apiKey, publicKey, connectionId, assistantId, llmSecret, tokenKey, edgeOrigin, ...pool } };
}
