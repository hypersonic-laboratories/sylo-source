// `pnpm debug:keygen` and `pnpm debug:trace <account>`: the owner's side of the diagnostic traces (client protocol, rules 649 to 653). keygen makes the
// trace key in the crypto core and writes its file, which only key holders keep; trace reads an account's sealed traces from the edge and
// opens them here, with that key, so nothing on Cloudflare or the backend ever can. Never prints the key or the read token.
import { createHash, randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { SyloCrypto, type TraceKey } from "@sylo/crypto";
import { loadModule } from "@sylo/crypto/node";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { MAINTAINER_STATE_FOLDER } from "@sylo/protocol/box/sylo-config";
import { PRODUCTION_EDGE_ORIGIN, STAGING_EDGE_ORIGIN } from "@sylo/protocol/deployments";
import { type Environment as ChatEnvironment, deploymentOf, devEdgeHost, ENVIRONMENTS, UsageError } from "./options.ts";

/**
 * The environments trace keys are made and read for: the chat's own, and production, which keeps traces for its internal accounts who agreed
 * (client protocol, rule 650) and which `pnpm chat` never talks to. Each has its own key file.
 */
export const TRACE_ENVIRONMENTS = [...ENVIRONMENTS, "production"] as const;
export type Environment = ChatEnvironment | "production";

export const HELP = `Usage:
  pnpm debug:keygen [--env local|staging|dev|production] [--key <file>] [--force]
  pnpm debug:trace <account> [--env local|staging|dev|production] [--key <file>] [--since <30m|6h|2d>] [--url <edge address>] [--full] [--json]

keygen makes the team trace key and writes it to --key (default ~/.sylo/debug-trace-<env>.key, mode 0600; it never writes over one that is
there without --force), then prints what goes in apps/edge/wrangler.jsonc for that environment: DEBUG_TEAM_RECIPIENT (the public key) and
DEBUG_READ_HASH (the read token's hash). On production the hash and DEBUG_ACCOUNTS are Worker secrets instead, never in the config, and its
key is its own, never staging's. Give the file only to people who may read the traces of every listed account.

trace reads the traces of <account> (the account id the deployment lists in DEBUG_ACCOUNTS) from the edge and opens them with the key:
each turn and background run, oldest first, with the person's words, every command your Sylo ran with its flags, what came back, how it
ended and how long it took, its replies, and errors.

  --since  only traces that ended this long ago or later (default: all, up to 14 days)
  --url    the edge's http address, such as a local edge on another port (default: the environment's, http://127.0.0.1:8787 locally)
  --full   print command results and long texts whole (default: the first 600 characters)
  --json   print the opened traces as JSON lines, for tools

Exit codes: 0 done; 1 the edge refused or a trace didn't open; 2 bad arguments or no key file.`;

const EDGE_HTTP = (): Record<Environment, string> => ({
  local: "http://127.0.0.1:8787",
  staging: STAGING_EDGE_ORIGIN,
  dev: `https://${devEdgeHost()}`,
  production: PRODUCTION_EDGE_ORIGIN,
});
const ACCOUNT = /^[A-Za-z0-9_-]{1,64}$/;
const SHOWN = 600;

/** The team key file: the core's key file, then the read token, each in base64url on a line of its own. */
interface TeamFile {
  readonly key: Uint8Array;
  readonly token: string;
}

/** The team key file: --key when given, else the environment's own under the maintainer's state folder. */
export function keyPath(env: Environment, given: string | undefined): string {
  return given ?? join(homedir(), MAINTAINER_STATE_FOLDER, `debug-trace-${env}.key`);
}

function readTeamFile(path: string): TeamFile {
  if (!existsSync(path)) {
    throw new UsageError(`no team key at ${path}: run pnpm debug:keygen, or ask a key holder for the file`);
  }
  const [key, token] = readFileSync(path, "utf8").trim().split("\n");
  const bytes = key === undefined ? undefined : decodeBase64url(key.trim());
  if (bytes === undefined || token === undefined || token.trim() === "") {
    throw new UsageError(`${path} isn't a team key file`);
  }
  return { key: bytes, token: token.trim() };
}

/** The read token's hash as the edge holds it: SHA-256 in base64url. */
export function tokenHash(token: string): string {
  return encodeBase64url(createHash("sha256").update(token).digest());
}

function parseSince(text: string | undefined, now: number): number {
  if (text === undefined) {
    return 0;
  }
  const [, count, letter] = text.match(/^(\d{1,4})([mhd])$/) ?? [];
  if (count === undefined || letter === undefined) {
    throw new UsageError("--since is a number and m, h or d: 30m, 6h, 2d");
  }
  const unit = { m: 60_000, h: 3_600_000, d: 86_400_000 }[letter as "m" | "h" | "d"];
  return now - Number(count) * unit;
}

/** The environment --env names, staging when left out. */
export function traceEnvironment(text: string | undefined): Environment {
  const env = text ?? "staging";
  if (!(TRACE_ENVIRONMENTS as readonly string[]).includes(env)) {
    throw new UsageError(`--env is ${TRACE_ENVIRONMENTS.join(" or ")}`);
  }
  return env as Environment;
}

/** The edge to read from: --url when given, an http or https address with nothing after its host and port, else the environment's own. */
export function edgeAddress(env: Environment, given: string | undefined): string {
  if (given === undefined) {
    return EDGE_HTTP()[env];
  }
  const url = URL.canParse(given) ? new URL(given) : undefined;
  if (url === undefined || (url.protocol !== "http:" && url.protocol !== "https:") || url.pathname !== "/" || url.search !== "" || url.hash !== "") {
    throw new UsageError("--url is the edge's http or https address, such as http://127.0.0.1:20310");
  }
  return url.origin;
}

async function keygen(argv: readonly string[]): Promise<void> {
  const { values } = parseArgs({ args: [...argv], options: { env: { type: "string" }, key: { type: "string" }, force: { type: "boolean" } } });
  const env = traceEnvironment(values.env);
  const path = keyPath(env, values.key);
  if (existsSync(path) && values.force !== true) {
    throw new UsageError(`${path} exists: a new key leaves every trace sealed to the old one unreadable without it. --force replaces it`);
  }
  const crypto = SyloCrypto.instantiate(await loadModule(), { environment: cryptoDeployment(env) });
  const key = crypto.createTraceKey();
  const token = encodeBase64url(randomBytes(32));
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writeFileSync(path, `${encodeBase64url(key.export())}\n${token}\n`, { mode: 0o600 });
  chmodSync(path, 0o600);
  process.stdout.write(keygenText(env, path, encodeBase64url(key.public), tokenHash(token)));
  key.drop();
}

/** The deployment the crypto core runs as for an environment: production as itself, the others as the chat runs them. */
function cryptoDeployment(env: Environment): "local" | "staging" | "production" {
  return env === "production" ? "production" : deploymentOf(env);
}

/**
 * What keygen prints once the key file is written: where the trace key's public half and the read token's hash go. On production the hash and
 * the account list are Worker secrets, never written in the config, where a repo test refuses them (tools/src/production-never.ts).
 */
export function keygenText(env: Environment, path: string, recipient: string, hash: string): string {
  if (env === "production") {
    return (
      `Wrote the team trace key to ${path}.\n\n` +
      `In apps/edge/wrangler.jsonc, env.production "vars":\n  "DEBUG_TEAM_RECIPIENT": "${recipient}"\n` +
      "DEBUG_TEAM_RECIPIENT is a var, never a Worker secret: only there do the repo test and the deploy's check see whose key it is.\n\n" +
      "DEBUG_READ_HASH and DEBUG_ACCOUNTS are Worker secrets on production, never written in the config. From apps/edge:\n" +
      `  wrangler secret put DEBUG_READ_HASH --env production    (give it ${hash})\n` +
      "  wrangler secret put DEBUG_ACCOUNTS --env production     (the internal accounts who agreed, comma-separated, at most 16)\n\n" +
      "The key file opens every listed person's traces. Keep it off any machine that runs coding agents: in a password manager, or on a\n" +
      "machine that runs no coding agents, where you read the traces too.\n"
    );
  }
  return (
    `Wrote the team trace key to ${path}.\nIn apps/edge/wrangler.jsonc, ${env === "local" ? "the top-level" : `env.${env}`} "vars":\n` +
    `  "DEBUG_TEAM_RECIPIENT": "${recipient}",\n  "DEBUG_READ_HASH": "${hash}"\n`
  );
}

interface Sealed {
  readonly id: string;
  readonly at: number;
  readonly kind: string;
  readonly sealed: string;
}

/** Every sealed trace of `account` that ended after `after`, page by page. */
async function fetchTraces(edge: string, account: string, token: string, after: number): Promise<Sealed[]> {
  const all: Sealed[] = [];
  let from = after;
  let fromId = "";
  for (;;) {
    const url = `${edge}/debug/traces/${account}?after=${from}${fromId === "" ? "" : `&afterId=${encodeURIComponent(fromId)}`}`;
    const response = await fetch(url, { headers: { authorization: `Bearer ${token}` } });
    if (!response.ok) {
      throw new Error(`the edge answered ${response.status} for ${account}'s traces`);
    }
    const page = (await response.json()) as { traces: Sealed[]; more: boolean };
    all.push(...page.traces);
    const last = page.traces.at(-1);
    if (!page.more || last === undefined) {
      return all;
    }
    from = last.at;
    fromId = last.id;
  }
}

type Json = Record<string, unknown>;

function cut(text: string, full: boolean): string {
  return full || text.length <= SHOWN ? text : `${text.slice(0, SHOWN)}… (${text.length - SHOWN} more)`;
}

function textOf(content: unknown): string {
  return (Array.isArray(content) ? content : [])
    .map((part: Json) => {
      if (typeof part.text === "string") {
        return part.text;
      }
      if (typeof part.thinking === "string") {
        return `(thinking) ${part.thinking}`;
      }
      if (part.image !== undefined) {
        const image = part.image as Json;
        return `[${String(image.mimeType)}, ${String(image.bytes)} bytes]`;
      }
      return "";
    })
    .filter((text) => text !== "")
    .join("\n");
}

function commandLine(call: Json): string {
  const args = (call.arguments ?? {}) as Json;
  const line = typeof args.command === "string" ? args.command : JSON.stringify(args);
  return line.startsWith("sylo ") ? line : `${String(call.name)} ${line}`;
}

const when = (at: unknown): string => (typeof at === "number" ? new Date(at).toISOString().slice(11, 19) : "--:--:--");
const indent = (text: string, by: string): string => text.split("\n").join(`\n${by}`);
const listOf = (value: unknown): Json[] => (Array.isArray(value) ? (value as Json[]) : []);

/** A trace's first line: what it was, when it ended, how, and what it took. */
function headOf(trace: Json, commands: number): string {
  const usage = (trace.usage ?? {}) as Json;
  return [
    `== ${String(trace.kind)} ${String(trace.id)}`,
    new Date(Number(trace.endedAt)).toISOString().replace("T", " ").slice(0, 19),
    String(trace.outcome),
    `${(Number(trace.durationMs) / 1000).toFixed(1)} s`,
    `${String(trace.steps)} steps`,
    `${commands} commands`,
    `${String(usage.input)} in / ${String(usage.output)} out`,
    `$${Number(usage.costUsd ?? 0).toFixed(4)}`,
    ...(trace.runOutcome === undefined ? [] : [`ended: ${String(trace.runOutcome)}`]),
    ...(trace.wrapUp === undefined ? [] : [`wrap-up: ${String(trace.wrapUp)}`]),
    ...(trace.stopReason === undefined ? [] : [`stop: ${String(trace.stopReason)}`]),
    ...(trace.notice === undefined ? [] : [`notice: ${String(trace.notice)}`]),
  ].join(" · ");
}

/** A reply's lines: its words, then each command it called, then the provider's error, if any. */
function replyLines(message: Json, full: boolean): string[] {
  const at = when(message.at);
  const parts = listOf(message.content);
  const words = textOf(parts.filter((part) => part.call === undefined));
  return [
    ...(words === "" ? [] : [`${at} sylo  ${indent(cut(words, full), "           ")}`]),
    ...parts.filter((part) => part.call !== undefined).map((part) => `${at} run → ${commandLine(part.call as Json)}`),
    ...(message.error === undefined ? [] : [`${at} model error: ${String(message.error)}`]),
  ];
}

/** A command's result, with how it ended and how long it took, from its report. */
function resultLine(message: Json, report: Json | undefined, full: boolean): string {
  const code = report?.code === undefined ? "" : ` ${String(report.code)}`;
  const fallback = message.isError === true ? "error" : "ok";
  const ended = report === undefined ? fallback : `${String(report.outcome)}${code} ${String(report.durationMs)} ms`;
  return `${when(message.at)}     ← [${ended}] ${indent(cut(textOf(message.content), full), "             ")}`;
}

/** Whether a code unit is a C0 or C1 control but a line break and a tab (so no terminal escape survives), or one that reorders or hides text. */
function unprintable(code: number): boolean {
  if (code === 0x09 || code === 0x0a) {
    return false;
  }
  return (
    code <= 0x1f ||
    (code >= 0x7f && code <= 0x9f) ||
    (code >= 0x200b && code <= 0x200f) ||
    (code >= 0x202a && code <= 0x202e) ||
    (code >= 0x2066 && code <= 0x2069)
  );
}

/** `text` for a terminal: what a person or a model wrote can hold an escape sequence, so no control character is printed. */
export function plain(text: string): string {
  let kept = "";
  for (let i = 0; i < text.length; i += 1) {
    if (!unprintable(text.charCodeAt(i))) {
      kept += text[i];
    }
  }
  return kept;
}

/** One event of the audit trail on one line: when, who, what, and the item, its site and how it ended. */
export function eventLine(event: Json): string {
  const parts = [event.kind, event.item, event.site, event.level, event.outcome, event.device === undefined ? undefined : `device ${String(event.device)}`];
  const at = new Date(Number(event.at)).toISOString().replace("T", " ").slice(0, 19);
  return `-- ${at} ${String(event.actor)} ${String(event.action)} ${parts
    .filter((part) => part !== undefined)
    .map(String)
    .join(" · ")}`;
}

/** Each model call: how it stopped, then each command as typed and, when it failed, what the model was told. */
function stepLines(trace: Json): string[] {
  return listOf(trace.stepLog).flatMap((step) => [
    `step ${String(step.step)}${step.stopReason === undefined ? "" : ` · ${String(step.stopReason)}`}`,
    ...listOf(step.calls).flatMap((call) => [`  $ ${String(call.line)}`, ...(call.failed === true ? [`  ✗ ${indent(String(call.seen ?? ""), "    ")}`] : [])]),
  ]);
}

/** One opened trace as a person reads it: its line, then the conversation and every command, in order. */
export function renderTrace(trace: Json, full: boolean): string {
  const commands = listOf(trace.commands);
  const lines = [headOf(trace, commands.length), ...stepLines(trace)];
  let ran = 0;
  for (const message of listOf(trace.messages)) {
    if (message.role === "assistant") {
      lines.push(...replyLines(message, full));
    } else if (message.role === "toolResult") {
      lines.push(resultLine(message, commands[ran], full));
      ran += 1;
    } else {
      const who = message.role === "user" ? "in   " : "sys  ";
      lines.push(`${when(message.at)} ${who} ${indent(cut(textOf(message.content), full), "           ")}`);
    }
  }
  for (const error of listOf(trace.errors)) {
    lines.push(`error in ${String(error.action)}: ${String(error.error)}`);
  }
  if (typeof trace.dropped === "number" && trace.dropped > 0) {
    lines.push(`(${trace.dropped} messages from the middle weren't kept: the trace was too long)`);
  }
  return lines.join("\n");
}

/** Opens one sealed trace and prints it as `how` says; false when it didn't open. */
function printed(key: TraceKey, account: string, each: Sealed, how: { readonly full: boolean; readonly json: boolean }): boolean {
  const envelope = decodeBase64url(each.sealed);
  const opened = envelope === undefined ? undefined : key.open({ account, id: each.id, envelope });
  if (opened === undefined || !opened.ok) {
    process.stderr.write(`trace ${each.id} didn't open: ${opened?.code ?? "not base64url"}\n`);
    return false;
  }
  const trace = JSON.parse(new TextDecoder().decode(opened.plaintext)) as Json;
  if (how.json) {
    process.stdout.write(`${JSON.stringify(trace)}\n`);
  } else if (trace.work === "page-you") {
    // the own page's write record has no steps or messages: its head and the record itself
    const at = typeof trace.endedAt === "number" ? new Date(trace.endedAt).toISOString().replace("T", " ").slice(0, 19) : "";
    process.stdout.write(
      plain(
        `== page-you ${String(trace.id)} ${at} ${String(trace.outcome)}${trace.why === undefined ? "" : ` (${String(trace.why)})`}\n${JSON.stringify(trace, null, 2)}\n\n`,
      ),
    );
  } else {
    process.stdout.write(plain(trace.kind === "event" ? `${eventLine(trace.event as Json)}\n` : `${renderTrace(trace, how.full)}\n\n`));
  }
  return true;
}

async function read(argv: readonly string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args: [...argv],
    allowPositionals: true,
    options: {
      env: { type: "string" },
      key: { type: "string" },
      since: { type: "string" },
      url: { type: "string" },
      full: { type: "boolean" },
      json: { type: "boolean" },
    },
  });
  const [account] = positionals;
  if (account === undefined || !ACCOUNT.test(account) || positionals.length > 1) {
    throw new UsageError("name one account: an id the deployment lists in DEBUG_ACCOUNTS");
  }
  const env = traceEnvironment(values.env);
  const team = readTeamFile(keyPath(env, values.key));
  const crypto = SyloCrypto.instantiate(await loadModule(), { environment: cryptoDeployment(env) });
  const imported = crypto.importTraceKey(team.key);
  if (!imported.ok) {
    throw new UsageError(`the key file didn't open: ${imported.code}`);
  }
  const key: TraceKey = imported.traceKey;
  const traces = await fetchTraces(edgeAddress(env, values.url), account, team.token, parseSince(values.since, Date.now()));
  const failed = traces.filter((each) => !printed(key, account, each, { full: values.full === true, json: values.json === true })).length;
  key.drop();
  if (traces.length === 0) {
    process.stderr.write(`No traces for ${account} on ${env}: the deployment does not list them, or nothing has run since.\n`);
  }
  return failed === 0 ? 0 : 1;
}

/** Runs `debug-trace <keygen|read> ...`; the exit code. */
export async function main(argv: readonly string[]): Promise<number> {
  const [command, ...rest] = argv;
  try {
    if (command === "keygen") {
      await keygen(rest);
      return 0;
    }
    if (command === "read") {
      return await read(rest);
    }
    throw new UsageError("debug-trace keygen or debug-trace read <account>");
  } catch (error) {
    if (error instanceof UsageError) {
      process.stderr.write(`${error.message}\n\n${HELP}\n`);
      return 2;
    }
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
}

if (import.meta.main) {
  process.exitCode = await main(process.argv.slice(2));
}
