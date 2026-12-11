// `pnpm call:smoke`: the first real calls on staging, one after another, each checked as it lands and timed from the Worker's own log.
// What it does and keeps is in call-smoke.ts; when to run it, in docs/ops/phone.md.
import { type ChildProcess, spawn } from "node:child_process";
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { MAINTAINER_STATE_FOLDER } from "@sylo/protocol/box/sylo-config";
import type { CallPart, RecordLine } from "@sylo/protocol/client/call";
import type { CallRecord } from "@sylo/protocol/client/call-kept";
import { STAGING_EDGE_ORIGIN } from "@sylo/protocol/deployments";
import {
  type EdgeEvent,
  edgeEventsOf,
  numberFor,
  readResultLine,
  resultLine,
  resultLines,
  SMOKE_ENVIRONMENT,
  SMOKE_HELP,
  type SmokeOptions,
  type SmokeResult,
  smokeBrief,
  smokeOptionsOf,
  smokeResult,
  summaryLines,
  TailSplitter,
} from "./call-smoke.ts";
import { watchCall } from "./call-smoke-watch.ts";
import { LabClient, LabFailure } from "./lab-client.ts";
import { openLab } from "./lab-device.ts";
import { readLab } from "./lab-store.ts";
import { address } from "./options.ts";
import { diskFiles, SignInError } from "./sign-in.ts";

const EDGE = STAGING_EDGE_ORIGIN;
const RECORD_MS = 60_000;
/** How long the log is read after a call ends, for its last lines to arrive. */
const LOG_TAIL_MS = 10_000;

function say(line: string): void {
  process.stdout.write(`${line}\n`);
}

function resultsFile(home: string): string {
  return join(home, MAINTAINER_STATE_FOLDER, `call-smoke-${SMOKE_ENVIRONMENT}.jsonl`);
}

function keptResults(home: string): SmokeResult[] {
  const path = resultsFile(home);
  return existsSync(path)
    ? readFileSync(path, "utf8")
        .split("\n")
        .flatMap((line) => readResultLine(line) ?? [])
    : [];
}

function keep(home: string, result: SmokeResult): void {
  mkdirSync(join(home, MAINTAINER_STATE_FOLDER), { recursive: true, mode: 0o700 });
  appendFileSync(resultsFile(home), `${resultLine(result)}\n`, { mode: 0o600 });
  chmodSync(resultsFile(home), 0o600);
}

/** The Cloudflare token and account wrangler reads the log with: this shell's, else ~/.config/sylo-app/cloudflare.env's. */
function cloudflare(home: string): Record<string, string> | undefined {
  const found: Record<string, string> = {};
  try {
    for (const line of readFileSync(join(home, ".config", "sylo-app", "cloudflare.env"), "utf8").split("\n")) {
      const [, name, value] = line.match(/^\s*(?:export\s+)?(CLOUDFLARE_API_TOKEN|CLOUDFLARE_ACCOUNT_ID)=["']?([^"'\s]+)["']?\s*$/u) ?? [];
      if (name !== undefined && value !== undefined) {
        found[name] = value;
      }
    }
  } catch {
    // No file: the shell's alone.
  }
  const token = process.env.CLOUDFLARE_API_TOKEN || found.CLOUDFLARE_API_TOKEN;
  const account = process.env.CLOUDFLARE_ACCOUNT_ID || found.CLOUDFLARE_ACCOUNT_ID;
  return token === undefined || account === undefined ? undefined : { CLOUDFLARE_API_TOKEN: token, CLOUDFLARE_ACCOUNT_ID: account };
}

/**
 * Reads staging's Worker log while the calls run, keeping only our content-free events. Its raw output (which names request addresses) is
 * never printed or kept; only `edgeEventsOf`'s pick of it.
 */
function readLog(home: string, events: EdgeEvent[]): ChildProcess | undefined {
  const credentials = cloudflare(home);
  if (credentials === undefined) {
    say("No Cloudflare token, so the Worker's log isn't read: the record checks alone (--no-logs says so on purpose).");
    return undefined;
  }
  const env: Record<string, string> = { WRANGLER_SEND_METRICS: "false", ...credentials };
  for (const [name, value] of Object.entries(process.env)) {
    if (value !== undefined && !/^(TELNYX_|CLOUDFLARE_)/u.test(name)) {
      env[name] = value;
    }
  }
  // The edge's own wrangler, run in its package by name: staging's Worker as its config names it.
  const child = spawn("pnpm", ["--filter", "@sylo/edge", "exec", "wrangler", "tail", "--env", SMOKE_ENVIRONMENT, "--format", "json"], {
    env,
    stdio: ["ignore", "pipe", "ignore"],
  });
  const splitter = new TailSplitter();
  child.stdout?.setEncoding("utf8");
  child.stdout?.on("data", (chunk: string) => {
    for (const value of splitter.push(chunk)) {
      events.push(...edgeEventsOf(value));
    }
  });
  child.on("exit", (code) => {
    if (code !== null && code !== 0) {
      say(`The Worker's log stopped (wrangler exit ${code}): timings after this are missing.`);
    }
  });
  return child;
}

function pause(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** The kept record, every page of its lines read; undefined when it never came. */
async function kept(
  client: LabClient,
  callId: string,
): Promise<{ readonly record: CallRecord; readonly lines: RecordLine[]; readonly parts: readonly CallPart[] } | undefined> {
  const lines: RecordLine[] = [];
  let from: number | undefined;
  for (let page = 0; page < 50; page += 1) {
    const before = client.events.length;
    client.apply(client.session.getCall(callId, from));
    const record = await client
      .until(
        "the call's record",
        () => {
          const later = client.events.slice(before);
          const got = later.find((event) => event.kind === "call_record" && event.record.callId === callId);
          if (got?.kind === "call_record") {
            return got.record;
          }
          const failed = later.some(
            (event) => event.kind === "call_kept_op" && event.callId === callId && event.outcome !== "sent" && event.outcome !== "done",
          );
          return failed ? null : undefined;
        },
        RECORD_MS,
      )
      .catch(() => null);
    if (record === null) {
      return undefined;
    }
    lines.push(...record.lines);
    if (!record.more || record.lines.length === 0) {
      return { record, lines, parts: record.parts };
    }
    from = (record.lines.at(-1)?.id ?? 0) + 1;
  }
  return undefined;
}

/** One smoke call, from the brief to its checked record. `logs` says whether the Worker's log is being read. */
async function smokeCall(client: LabClient, options: SmokeOptions, index: number, events: EdgeEvent[], logs: boolean): Promise<SmokeResult> {
  const to = numberFor(options, index);
  const at = Date.now();
  client.apply(client.session.send(smokeBrief(options.name, to)));
  say(`call ${index + 1}: asked your Sylo to call ${options.name}.`);
  const { call, stopped } = await watchCall(client, { to, since: at, say });
  const record = call?.state === "ended" && call.answered !== undefined ? await kept(client, call.callId) : undefined;
  if (logs) {
    await pause(LOG_TAIL_MS);
  }
  return smokeResult({
    at,
    ...(call === undefined ? {} : { call }),
    ...(stopped === undefined ? {} : { stopped }),
    ...(record === undefined
      ? {}
      : {
          record: {
            lines: record.lines,
            parts: record.parts,
            seconds: record.record.seconds,
            ...(record.record.answered === undefined ? {} : { answered: record.record.answered }),
          },
        }),
    events: events.filter((event) => event.at >= at - 1000),
    logs,
  });
}

async function placeCalls(options: SmokeOptions, home: string): Promise<number> {
  const events: EdgeEvent[] = [];
  const log = options.logs ? readLog(home, events) : undefined;
  const device = await openLab({ home, env: SMOKE_ENVIRONMENT, edge: EDGE });
  const url = readLab(diskFiles, home, SMOKE_ENVIRONMENT)?.url ?? address(SMOKE_ENVIRONMENT, undefined);
  const client = await LabClient.open({ url, credentials: device.credentials, timeoutMs: 60_000 });
  const results: SmokeResult[] = [];
  try {
    for (let index = 0; index < options.calls; index += 1) {
      if (index > 0) {
        await pause(options.gapSeconds * 1000);
      }
      const result = await smokeCall(client, options, index, events, log !== undefined);
      keep(home, result);
      results.push(result);
      for (const line of resultLines(index, result)) {
        say(line);
      }
      if (result.stopped !== undefined && index + 1 < options.calls) {
        // Calls go one at a time: another brief while this one may still be approved or live would be refused, or worse, overlap it.
        say(`The smoke stops here: call ${index + 1} wasn't followed to its end, so no further call is asked for.`);
        break;
      }
    }
  } finally {
    client.close();
    device.close();
    log?.kill();
  }
  for (const line of summaryLines(results)) {
    say(line);
  }
  say("Every call kept so far: pnpm call:smoke --report");
  return results.every((result) => result.problems.length === 0) ? 0 : 1;
}

async function main(argv: readonly string[]): Promise<number> {
  let values: ReturnType<typeof parse>["values"];
  try {
    values = parse(argv).values;
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : "couldn't read the arguments"}\n\n${SMOKE_HELP}\n`);
    return 2;
  }
  if (values.help === true) {
    say(SMOKE_HELP);
    return 0;
  }
  const options = smokeOptionsOf(values);
  if ("exit" in options) {
    process.stderr.write(`${options.text}\n`);
    return options.exit;
  }
  const home = homedir();
  if (options.mode === "report") {
    for (const line of summaryLines(keptResults(home))) {
      say(line);
    }
    return 0;
  }
  try {
    return await placeCalls(options, home);
  } catch (error) {
    if (error instanceof SignInError || error instanceof LabFailure) {
      process.stderr.write(`call-smoke: ${error.message}\n`);
      return 2;
    }
    throw error;
  }
}

function parse(argv: readonly string[]) {
  return parseArgs({
    args: [...argv],
    options: {
      env: { type: "string" },
      to: { type: "string", multiple: true },
      name: { type: "string" },
      calls: { type: "string" },
      gap: { type: "string" },
      "no-logs": { type: "boolean" },
      report: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
    strict: true,
    allowPositionals: false,
  });
}

process.exitCode = await main(process.argv.slice(2));
// Everything is closed by now; this only stops a server that never finishes the close handshake from holding the terminal.
setTimeout(() => process.exit(), 2000).unref();
