import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { MAINTAINER_STATE_FOLDER } from "@sylo/protocol/box/sylo-config";
import { ATTACH_LIMITS } from "@sylo/protocol/client/attachments";
import { ID_PATTERN } from "@sylo/protocol/client/frames";
import { textProblem } from "@sylo/protocol/client/session";
import { MAX_VOICE_MS } from "@sylo/protocol/client/voice";
import { STAGING_EDGE_CONNECT } from "@sylo/protocol/deployments";
import { unfilledIn } from "./lab-templates.ts";

export const HELP = `Usage:
  pnpm chat [--env local|staging|dev] [--url <ws url>] [--api <url>] [--user <id>] [--after <seq>]
  pnpm chat ... --send <text> [--send <text> ...] [--thread <id>] [--wait-reply] [--timeout <seconds>]
  pnpm chat ... [--send <text>] --attach <file> [--attach <file> ...] [--thread <id>] [--wait-reply] [--timeout <seconds>]
  pnpm chat ... --voice <audio file> [--voice-ms <ms>] [--thread <id>] [--wait-reply] [--timeout <seconds>]
  pnpm chat ... --approve|--decline [--card <card id>] [--wait-reply] [--timeout <seconds>]
  pnpm chat ... --pick <n> [--pick <n> ...] [--card <card id>] [--wait-reply] [--timeout <seconds>]
  pnpm chat ... --import-history <file.json> [--wait-import] [--carry-on <n>] [--timeout <seconds>]
  pnpm chat ... --replay [--timeout <seconds>]
  pnpm chat ... --reset [--timeout <seconds>]
  pnpm chat ... --echo-host

Text your Sylo from a terminal.

  --env         where your Sylo runs: local (pnpm dev; the default) or staging
  --url         connect here instead (ws:// or wss://), still with the environment's token
  --api         sign in at this backend (http:// or https://); SYLO_API_URL sets one for any environment, and staging needs one of them
  --user        the dev user (default: SYLO_DEV_USER, else dev-me): signed in with its key in ~/.sylo/dev-sign-in-<env>.json where a backend signs people in,
                otherwise with its token in ~/.sylo/dev-tokens-<env>.json, which SYLO_DEV_TOKEN overrides
  --after       start after this seq (default: where you left off on this machine; 0 for the latest 200 messages)
  --send        send a message, wait for its acknowledgement, and exit; repeat it to send several in order
  --attach      send a picture or a file (up to 100 MiB) with the message of --send, or alone; repeat it for up to 6
  --voice       send an audio file (.webm, .m4a, .ogg, .wav or .mp3) as a voice message, which your Sylo writes down as your words
  --voice-ms    how long the --voice file runs, in milliseconds; read from a .wav's or an .m4a's header when left out
  --approve     approve an approval card, signed by the dev user's own dev device from the card's action: the oldest open card, or --card;
                then wait until its action is carried out. Only a dev user signed in at a backend has such a device
  --decline     decline an approval card, the oldest open one or --card, and wait until it is declined
  --sign-routine  sign a routine card as the person's phone does after their yes: the dev user's own dev device signs the routine intent the card
                shows with its presence key, puts its deposit and sends it: the oldest open routine card, or --card. Only a dev user signed in at
                a backend has such a device
  --cancel-routine  with --sign-routine, cancel the routine it signed when the run ends (normally, on an error, or on Ctrl-C or SIGTERM), with the cancel
                statement the app sends, so a bench run leaves none running. Only the routine this run signed is cancelled
  --pick        pick the option at place n (from 1) on a choice card, the oldest open one or --card, and wait until the card has
                the answer; repeat it on a card that takes several
  --card        the card --approve, --decline, --sign-routine or --pick answers
  --import-history  bring in a whole history from another assistant as the app's Import does (a deep import): a JSON file of conversations,
                each a list of messages {"role": "person"|"other", "text", "at" (ms) or "day" (YYYY-MM-DD)}; see the README. It prints one line of
                JSON at its end, {"history_import": {...}}: counts and days, never a word of the history
  --wait-import with --import-history, wait until your Sylo has read the history or stopped (exit 1 when it stopped or the time ran out)
  --carry-on    with --wait-import, carry the import on up to n times (0 to 5) when it stops for its allowance, as Carry on does in the app
  --thread      with --send, --attach or --voice, send into this side thread (an id of your own: 1 to 64 letters, digits, - and _), not
                the main one; --wait-reply then waits for a reply in that thread
  --wait-reply  with --send, --attach, --voice, --approve, --decline, --sign-routine or --pick, also wait for your Sylo's reply
  --replay      print the thread after --after, then exit
  --reset       clear the --user's Sylo there: the whole thread, notes and all; then exit
  --echo-host   connect as a device host that runs nothing: it offers every op, pretends to ask the person for a second before
                anything that changes something, and answers with made-up text; until Ctrl-C. Local and staging only
  --timeout     how long to wait before giving up, in seconds (default 20)

In the chat, type to send at any time, even while your Sylo replies:
  /stop [run]          stop the reply, or one run
  /steer [run] <text>  steer a run (the latest without a run id)
  /card [card] <n...>  answer a card with its option numbers (the latest card without a card id)
  /help, /quit         and //text sends text starting with /

Exit codes: 0 done; 1 not delivered, refused or timed out; 2 bad arguments or no usable token; 3 your Sylo speaks a newer protocol.`;

export const ENVIRONMENTS = ["local", "staging", "dev"] as const;
export type Environment = (typeof ENVIRONMENTS)[number];

/** The deployment an environment runs as, which the crypto core binds its objects to: the dev environment is a copy of staging and runs as it. */
export function deploymentOf(env: Environment): "local" | "staging" {
  return env === "dev" ? "staging" : env;
}

/** The dev user when `--user` is left out, so each person can name their own. */
export const USER_ENV = "SYLO_DEV_USER";
export const DEFAULT_USER = "dev-me";
const DEFAULT_TIMEOUT_SECONDS = 20;
const MAX_TIMEOUT_SECONDS = 3600;
const LOCAL_URL = "ws://127.0.0.1:8787/connect";
/** The dev environment's edge (docs/ops/dev-environment.md), a copy of staging deployed from a maintainer's machine. */
/** Whose dev environment `--env dev` reaches when `~/.sylo/dev-env.json` names no owner. */
export const DEFAULT_DEV_OWNER = "dev";

/** The owner of the dev environment on this computer: `owner` in `~/.sylo/dev-env.json`, else the shared `dev`. Its edge is `edge.<owner>.sylo.im`. */
export function devOwner(home: string = homedir()): string {
  try {
    const record: unknown = JSON.parse(readFileSync(join(home, MAINTAINER_STATE_FOLDER, "dev-env.json"), "utf8"));
    const owner = typeof record === "object" && record !== null && "owner" in record ? record.owner : undefined;
    return typeof owner === "string" && /^[a-z][a-z0-9]{1,20}$/.test(owner) ? owner : DEFAULT_DEV_OWNER;
  } catch {
    return DEFAULT_DEV_OWNER;
  }
}

/** The dev edge's host for an owner. */
export const devEdgeHost = (home?: string): string => `edge.${devOwner(home)}.sylo.im`;
const USER_ID = /^[A-Za-z0-9_-]{1,64}$/;
/** The most options a choice card has (the client protocol). */
const MAX_CARD_PLACE = 12;
const SEQ = /^(?:0|[1-9][0-9]{0,15})$/;

export class UsageError extends Error {
  override readonly name = "UsageError";
}

export type Mode =
  | { readonly kind: "chat" }
  | { readonly kind: "replay" }
  | { readonly kind: "reset" }
  | { readonly kind: "echo-host" }
  /** The messages in order; with `attach`, one message (its words may be empty) carrying those files; with `thread`, in that side thread. */
  | {
      readonly kind: "send";
      readonly texts: readonly string[];
      readonly attach?: readonly string[];
      readonly shouldWaitForReply: boolean;
      readonly thread?: string;
    }
  | { readonly kind: "voice"; readonly path: string; readonly ms: number | undefined; readonly shouldWaitForReply: boolean; readonly thread?: string }
  | { readonly kind: "answer"; readonly choice: "approve" | "decline"; readonly cardId: string | undefined; readonly shouldWaitForReply: boolean }
  /** The oldest open routine card (or `--card`) signed by the dev user's own dev device, as the person's phone signs one after their yes. */
  | {
      readonly kind: "sign-routine";
      readonly cardId: string | undefined;
      readonly shouldWaitForReply: boolean;
      /** `--cancel-routine`: cancel the routine this run signed when the run ends. */
      readonly shouldCancel: boolean;
    }
  /** The options picked on a choice card, by their places from 1. */
  | { readonly kind: "pick"; readonly places: readonly number[]; readonly cardId: string | undefined; readonly shouldWaitForReply: boolean }
  /** A whole history brought in as a deep import, from a history file; followed to its end with `shouldWait`, carried on up to `carryOn` times. */
  | { readonly kind: "import-history"; readonly path: string; readonly shouldWait: boolean; readonly carryOn: number };

export interface ChatOptions {
  readonly env: Environment;
  readonly url: string;
  /** `--api`: the backend to sign in at, when given. */
  readonly api: string | undefined;
  readonly user: string;
  /** Whether `--user` was given: a token from SYLO_DEV_TOKEN names its user only then. */
  readonly isUserGiven: boolean;
  readonly afterSeq: number | undefined;
  readonly timeoutMs: number;
  readonly mode: Mode;
}

export type ChatCommand = { readonly kind: "help" } | { readonly kind: "chat"; readonly options: ChatOptions };

export function parseChatArgs(argv: readonly string[], environ: Readonly<Record<string, string | undefined>> = process.env): ChatCommand {
  let parsed: ReturnType<typeof parseOptions>;
  try {
    parsed = parseOptions(argv);
  } catch (error) {
    throw new UsageError(error instanceof Error ? error.message : "couldn't read the arguments", { cause: error });
  }
  const { values, positionals } = parsed;
  if (values.help) {
    return { kind: "help" };
  }
  if (positionals.length > 0) {
    throw new UsageError("sylo-chat takes only options: put a message after --send");
  }
  if (values["cancel-routine"] && !values["sign-routine"]) {
    throw new UsageError("--cancel-routine goes with --sign-routine: it cancels the routine that run signs");
  }
  const env = environment(values.env);
  const user = values.user ?? defaultUser(environ);
  if (!USER_ID.test(user)) {
    throw new UsageError("--user takes a user id: 1 to 64 letters, digits, - and _");
  }
  return {
    kind: "chat",
    options: {
      env,
      url: address(env, values.url),
      api: values.api === undefined ? undefined : apiUrl(values.api),
      user,
      isUserGiven: values.user !== undefined,
      afterSeq: values.after === undefined ? undefined : seq(values.after),
      timeoutMs: timeout(values.timeout) * 1000,
      mode: values["echo-host"] ? echoHost(values) : inThread(importMode(values) ?? mode(values), values.thread),
    },
  };
}

function parseOptions(argv: readonly string[]) {
  return parseArgs({
    args: [...argv],
    allowPositionals: true,
    strict: true,
    options: {
      env: { type: "string" },
      url: { type: "string" },
      api: { type: "string" },
      user: { type: "string" },
      after: { type: "string" },
      send: { type: "string", multiple: true },
      attach: { type: "string", multiple: true },
      voice: { type: "string" },
      "voice-ms": { type: "string" },
      approve: { type: "boolean", default: false },
      decline: { type: "boolean", default: false },
      "sign-routine": { type: "boolean", default: false },
      "cancel-routine": { type: "boolean", default: false },
      pick: { type: "string", multiple: true },
      card: { type: "string" },
      "import-history": { type: "string" },
      "wait-import": { type: "boolean", default: false },
      "carry-on": { type: "string" },
      thread: { type: "string" },
      "wait-reply": { type: "boolean", default: false },
      replay: { type: "boolean", default: false },
      reset: { type: "boolean", default: false },
      "echo-host": { type: "boolean", default: false },
      timeout: { type: "string" },
      help: { type: "boolean", short: "h", default: false },
    },
  });
}

/** The dev user `--user` defaults to: `SYLO_DEV_USER` when set, else dev-me. */
export function defaultUser(environ: Readonly<Record<string, string | undefined>>): string {
  const fromEnv = environ[USER_ENV];
  if (fromEnv === undefined || fromEnv === "") {
    return DEFAULT_USER;
  }
  if (!USER_ID.test(fromEnv)) {
    throw new UsageError(`${USER_ENV} takes a user id: 1 to 64 letters, digits, - and _`);
  }
  return fromEnv;
}

function environment(value: string | undefined): Environment {
  const env = ENVIRONMENTS.find((name) => name === (value ?? "local"));
  if (env === undefined) {
    throw new UsageError(`--env is one of ${ENVIRONMENTS.join(", ")}`);
  }
  return env;
}

/** Where `/connect` is for the environment, or `--url`. */
export function address(env: Environment, url: string | undefined, home?: string): string {
  if (url !== undefined) {
    return customUrl(url, env);
  }
  switch (env) {
    case "local":
      return LOCAL_URL;
    case "staging":
      return STAGING_EDGE_CONNECT;
    case "dev":
      return `wss://${devEdgeHost(home)}/connect`;
  }
}

function customUrl(text: string, env: Environment): string {
  const url = URL.parse(text);
  if (url === null || (url.protocol !== "ws:" && url.protocol !== "wss:") || url.username !== "" || url.password !== "") {
    throw new UsageError("--url takes a ws:// or wss:// address");
  }
  if (env !== "local" && url.protocol === "ws:" && !LOOPBACK.has(url.hostname)) {
    throw new UsageError(`--env ${env} takes a wss:// address (ws:// only on this machine)`);
  }
  if (url.pathname === "/") {
    url.pathname = "/connect";
  }
  return url.href;
}

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * A backend's origin, from `--api` or `SYLO_API_URL`: https, or http on this machine only (a sign-in and a session's secret cross it), with
 * nothing after the host.
 */
export function apiUrl(text: string, from = "--api"): string {
  const url = URL.parse(text);
  const secure = url !== null && (url.protocol === "https:" || (url.protocol === "http:" && LOOPBACK.has(url.hostname)));
  if (!secure || url.username !== "" || url.password !== "" || url.pathname !== "/" || url.search !== "" || url.hash !== "") {
    throw new UsageError(`${from} takes a backend's address: https:// and a host (http:// only on this machine), with no path`);
  }
  return url.origin;
}

function seq(text: string): number {
  const value = Number(text);
  if (!SEQ.test(text) || !Number.isSafeInteger(value)) {
    throw new UsageError("--after takes a seq: a whole number, 0 or more");
  }
  return value;
}

function timeout(text: string | undefined): number {
  const value = text === undefined ? DEFAULT_TIMEOUT_SECONDS : Number(text);
  if (!(Number.isFinite(value) && value > 0 && value <= MAX_TIMEOUT_SECONDS)) {
    throw new UsageError(`--timeout takes seconds, more than 0 and at most ${MAX_TIMEOUT_SECONDS}`);
  }
  return value;
}

type Values = ReturnType<typeof parseOptions>["values"];

/** Whether any option of a script mode was given: an echo host takes none of them. */
function scripted(values: Values): boolean {
  return (
    values.send !== undefined ||
    values.attach !== undefined ||
    values.voice !== undefined ||
    values.approve ||
    values.decline ||
    values["sign-routine"] ||
    values.pick !== undefined ||
    values.replay ||
    values.reset ||
    values["wait-reply"] ||
    values["import-history"] !== undefined ||
    values.thread !== undefined
  );
}

function echoHost(values: Values): Mode {
  if (scripted(values)) {
    throw new UsageError("--echo-host goes alone: it connects as a host, not a client");
  }
  return { kind: "echo-host" };
}

/** A message's mode with the side thread `--thread` names, which goes only with what sends a message. */
function inThread(chosen: Mode, thread: string | undefined): Mode {
  if (thread === undefined) {
    return chosen;
  }
  if (chosen.kind !== "send" && chosen.kind !== "voice") {
    throw new UsageError("--thread goes with --send, --attach or --voice");
  }
  if (!ID_PATTERN.test(thread)) {
    throw new UsageError("--thread takes a thread's id: 1 to 64 letters, digits, - and _");
  }
  return { ...chosen, thread };
}

function mode(values: Values): Mode {
  if (values["voice-ms"] !== undefined && values.voice === undefined) {
    throw new UsageError("--voice-ms goes with --voice");
  }
  if (values.card !== undefined && !values.approve && !values.decline && !values["sign-routine"] && values.pick === undefined) {
    throw new UsageError("--card goes with --approve, --decline, --sign-routine or --pick");
  }
  if (values.pick !== undefined) {
    return pick(values, values.pick);
  }
  if (values["sign-routine"]) {
    return signRoutine(values);
  }
  if (values.approve || values.decline) {
    return answer(values);
  }
  if (values.voice !== undefined) {
    return voice(values);
  }
  if (values.send !== undefined && values.replay) {
    throw new UsageError("--send and --replay don't go together");
  }
  if (values.reset && (values.send !== undefined || values.replay || values.attach !== undefined)) {
    throw new UsageError("--reset goes alone: it clears the thread and exits");
  }
  return values.attach === undefined ? plain(values) : attached(values.send, values.attach, values.replay, values["wait-reply"]);
}

/** What is wrong with the words of `--send`, as a usage error: the protocol's own limits, and a lab prompt's `{tag}` left unfilled, which would be sent as written. */
function sendProblem(text: string): string | undefined {
  const problem = textProblem(text);
  if (problem !== undefined) {
    return problem === "too_long" ? "--send takes up to 16000 characters" : "--send takes some text";
  }
  const unfilled = unfilledIn([text]);
  return unfilled.length === 0
    ? undefined
    : `--send holds an unfilled lab template (${unfilled.join(", ")}): the lab fills these before it sends, so nothing was sent`;
}

/** Words alone, the thread replayed, a reset, or the chat. */
function plain(values: Values): Mode {
  const { send: texts, replay: isReplay, reset: isReset } = values;
  const shouldWaitForReply = values["wait-reply"];
  if (shouldWaitForReply && texts === undefined) {
    throw new UsageError("--wait-reply goes with --send, --attach, --voice, --approve, --decline, --sign-routine or --pick");
  }
  if (texts !== undefined) {
    const problem = texts.map(sendProblem).find((found) => found !== undefined);
    if (problem !== undefined) {
      throw new UsageError(problem);
    }
    return { kind: "send", texts, shouldWaitForReply };
  }
  if (isReset) {
    return { kind: "reset" };
  }
  return isReplay ? { kind: "replay" } : { kind: "chat" };
}

/** Files go in one message, with the words of --send when it gives some (rule 548): one --send at most, and up to 6 files. */
function attached(texts: readonly string[] | undefined, files: readonly string[], isReplay: boolean, shouldWaitForReply: boolean): Mode {
  if (isReplay) {
    throw new UsageError("--attach and --replay don't go together");
  }
  if ((texts?.length ?? 0) > 1) {
    throw new UsageError("--attach goes with one --send at most: the files go in that one message");
  }
  if (files.length > ATTACH_LIMITS.perMessage || files.some((file) => file === "")) {
    throw new UsageError(`--attach takes a file's path, up to ${ATTACH_LIMITS.perMessage} of them`);
  }
  const text = texts?.[0] ?? "";
  const problem = text === "" ? undefined : sendProblem(text);
  if (problem !== undefined) {
    throw new UsageError(problem);
  }
  return { kind: "send", texts: [text], attach: files, shouldWaitForReply };
}

function voice(values: Values): Mode {
  if (values.send !== undefined || values.attach !== undefined || values.replay || values.reset) {
    throw new UsageError("--voice goes alone: the voice note is the message");
  }
  const path = values.voice ?? "";
  if (path === "") {
    throw new UsageError("--voice takes an audio file's path");
  }
  const ms = values["voice-ms"] === undefined ? undefined : Number(values["voice-ms"]);
  if (ms !== undefined && !(Number.isSafeInteger(ms) && ms >= 1 && ms <= MAX_VOICE_MS)) {
    throw new UsageError(`--voice-ms takes whole milliseconds, 1 to ${MAX_VOICE_MS}`);
  }
  return { kind: "voice", path, ms, shouldWaitForReply: values["wait-reply"] };
}

/** The most times `--carry-on` carries an import on. */
export const MAX_CARRY_ON = 5;

/** The mode of `--import-history`, or none when it is not given; its own options without it are refused. */
function importMode(values: Values): Mode | undefined {
  if (values["import-history"] !== undefined) {
    return importHistory(values, values["import-history"]);
  }
  if (values["wait-import"] || values["carry-on"] !== undefined) {
    throw new UsageError("--wait-import and --carry-on go with --import-history");
  }
  return undefined;
}

/** A history brought in: alone, as it is no message of the person's. */
function importHistory(values: Values, path: string): Mode {
  if (
    values.send !== undefined ||
    values.attach !== undefined ||
    values.voice !== undefined ||
    values.approve ||
    values.decline ||
    values["sign-routine"] ||
    values.pick !== undefined ||
    values.replay ||
    values.reset ||
    values["wait-reply"]
  ) {
    throw new UsageError("--import-history goes alone: it brings in a history, and --wait-import waits for it");
  }
  if (path === "") {
    throw new UsageError("--import-history takes a history file's path");
  }
  const carryOn = values["carry-on"] === undefined ? 0 : Number(values["carry-on"]);
  if (!(Number.isSafeInteger(carryOn) && carryOn >= 0 && carryOn <= MAX_CARRY_ON)) {
    throw new UsageError(`--carry-on takes a whole number, 0 to ${MAX_CARRY_ON}`);
  }
  if (carryOn > 0 && !values["wait-import"]) {
    throw new UsageError("--carry-on goes with --wait-import: an import is carried on only while it is waited for");
  }
  return { kind: "import-history", path, shouldWait: values["wait-import"], carryOn };
}

/** A choice card's answer: the options at these places, which a card's own ids never need to be known for. */
function pick(values: Values, given: readonly string[]): Mode {
  if (
    values.approve ||
    values.decline ||
    values["sign-routine"] ||
    values.send !== undefined ||
    values.attach !== undefined ||
    values.voice !== undefined ||
    values.replay ||
    values.reset
  ) {
    throw new UsageError("--pick goes alone: send first, then pick on the card your Sylo shows");
  }
  const places = given.map(Number);
  if (places.some((place) => !(Number.isSafeInteger(place) && place >= 1 && place <= MAX_CARD_PLACE)) || new Set(places).size !== places.length) {
    throw new UsageError(`--pick takes an option's place on the card, 1 to ${MAX_CARD_PLACE}, each once`);
  }
  if (values.card !== undefined && !ID_PATTERN.test(values.card)) {
    throw new UsageError("--card takes a card's id: 1 to 64 letters, digits, - and _");
  }
  return { kind: "pick", places, cardId: values.card, shouldWaitForReply: values["wait-reply"] };
}

/** A routine card's signing: alone, as an approval's answer is. */
function signRoutine(values: Values): Mode {
  if (values.approve || values.decline || values.pick !== undefined) {
    throw new UsageError("--sign-routine goes alone: not with --approve, --decline or --pick");
  }
  if (values.send !== undefined || values.attach !== undefined || values.voice !== undefined || values.replay || values.reset) {
    throw new UsageError("--sign-routine goes alone: send first, then sign the card your Sylo opens");
  }
  if (values.card !== undefined && !ID_PATTERN.test(values.card)) {
    throw new UsageError("--card takes a card's id: 1 to 64 letters, digits, - and _");
  }
  return { kind: "sign-routine", cardId: values.card, shouldWaitForReply: values["wait-reply"], shouldCancel: values["cancel-routine"] };
}

function answer(values: Values): Mode {
  if (values.approve && values.decline) {
    throw new UsageError("--approve and --decline don't go together");
  }
  if (values.send !== undefined || values.attach !== undefined || values.voice !== undefined || values.replay || values.reset) {
    throw new UsageError("--approve and --decline go alone: send first, then answer the card your Sylo opens");
  }
  if (values.card !== undefined && !ID_PATTERN.test(values.card)) {
    throw new UsageError("--card takes a card's id: 1 to 64 letters, digits, - and _");
  }
  return { kind: "answer", choice: values.approve ? "approve" : "decline", cardId: values.card, shouldWaitForReply: values["wait-reply"] };
}
