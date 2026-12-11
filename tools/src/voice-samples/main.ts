// `pnpm voices:samples [<voice> …] [--no-upload] [--out <dir>]`: the call voices' samples, made and put on staging (samples.ts says how).
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { heldValue, SECRETS_DIR } from "../call-staging/secrets.ts";
import { cloudflareCredentials, redact } from "../call-staging/setup.ts";
import { type Command, mp3Seconds, optionsOf, SPEECH_URL, sampleProblem, speechRequest, stagingBucket, stagingVoices, uploadCommand } from "./samples.ts";

const REPO = fileURLToPath(new URL("../../../", import.meta.url));
const { SAMPLE_VOICES, sampleKey } = (await import(new URL("../../../apps/link/src/voices.ts", import.meta.url).href)) as {
  readonly SAMPLE_VOICES: readonly string[];
  readonly sampleKey: (voice: string) => string;
};

interface Run {
  readonly apiKey: string;
  readonly telnyx: ReadonlyMap<string, string>;
  readonly out: string;
  /** Where to upload, with what; undefined with --no-upload. */
  readonly upload: { readonly bucket: string; readonly credentials: { readonly token: string; readonly account: string } } | undefined;
  readonly secrets: readonly string[];
}

const fail = (line: string): number => {
  process.stderr.write(`${line}\n`);
  return 1;
};
/** One voice's failure said: false, so the run goes on to the next voice and exits 1 at the end. */
const failed = (line: string): false => {
  process.stderr.write(`${line}\n`);
  return false;
};

function runChild(command: Command): Promise<{ code: number; output: string }> {
  return new Promise((done) => {
    const child = spawn(command.program, [...command.args], { cwd: command.cwd, env: command.env, stdio: ["ignore", "pipe", "pipe"] });
    const out: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => out.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => out.push(chunk));
    child.on("error", (error) => done({ code: 127, output: error.message }));
    child.on("close", (code) => done({ code: code ?? 1, output: Buffer.concat(out).toString("utf8") }));
  });
}

function readKey(): string | undefined {
  try {
    return heldValue(readFileSync(join(homedir(), ...SECRETS_DIR, "api-key"), "utf8")) || undefined;
  } catch {
    return undefined;
  }
}

/** Makes one voice's sample, keeps it in the folder and uploads it; true when it all went. */
async function sample(run: Run, voice: string): Promise<boolean> {
  const answer = await fetch(SPEECH_URL, { ...speechRequest(run.apiKey, run.telnyx.get(voice) ?? ""), signal: AbortSignal.timeout(30_000) }).catch(
    () => undefined,
  );
  if (answer === undefined || !answer.ok) {
    await answer?.body?.cancel();
    return failed(`${voice}: Telnyx answered ${answer === undefined ? "nothing" : answer.status}`);
  }
  const bytes = new Uint8Array(await answer.arrayBuffer());
  const problem = sampleProblem(bytes);
  if (problem !== undefined) {
    return failed(`${voice}: the sample ${problem}`);
  }
  const file = join(run.out, `${voice}.mp3`);
  writeFileSync(file, bytes);
  const line = `${voice}: ${(mp3Seconds(bytes) ?? 0).toFixed(1)} s, ${bytes.length} bytes`;
  if (run.upload === undefined) {
    process.stdout.write(`${line}, kept at ${file}\n`);
    return true;
  }
  const { bucket, credentials } = run.upload;
  const uploaded = await runChild(uploadCommand(REPO, process.env, credentials, bucket, sampleKey(voice), file));
  if (uploaded.code !== 0) {
    const said = redact(uploaded.output.trim().split("\n").slice(-12).join("\n"), run.secrets);
    return failed(`${voice}: the upload failed (exit ${uploaded.code}):\n${said}`);
  }
  process.stdout.write(`${line}, uploaded to ${bucket}/${sampleKey(voice)}\n`);
  return true;
}

/** What the run needs, read and checked before anything is asked of Telnyx; an exit code when something's missing. */
function prepare(argv: readonly string[]): { readonly run: Run; readonly voices: readonly string[] } | number {
  const telnyx = stagingVoices(readFileSync(join(REPO, "apps/edge/wrangler.jsonc"), "utf8"));
  const missing = SAMPLE_VOICES.filter((voice) => !telnyx.has(voice));
  if (missing.length > 0) {
    return fail(`Staging's CALL_VOICES names no Telnyx voice for ${missing.join(", ")}.`);
  }
  const options = optionsOf(argv, SAMPLE_VOICES);
  if ("exit" in options) {
    (options.exit === 0 ? process.stdout : process.stderr).write(`${options.text}\n`);
    return options.exit;
  }
  let upload: Run["upload"];
  if (options.upload) {
    const bucket = stagingBucket(readFileSync(join(REPO, "apps/link/wrangler.jsonc"), "utf8"));
    const credentials = cloudflareCredentials({ environ: process.env, home: homedir() });
    if (bucket === undefined || credentials === undefined) {
      return fail(bucket === undefined ? "apps/link/wrangler.jsonc binds no bucket on staging." : "No Cloudflare credentials (see --help).");
    }
    upload = { bucket, credentials };
  }
  const apiKey = readKey();
  if (apiKey === undefined) {
    return fail("No Telnyx API key in its file (see --help).");
  }
  const out = options.out === undefined ? mkdtempSync(join(tmpdir(), "sylo-voice-samples-")) : resolve(options.out);
  mkdirSync(out, { recursive: true });
  return { run: { apiKey, telnyx, out, upload, secrets: [apiKey, upload?.credentials.token ?? ""] }, voices: options.voices };
}

async function main(): Promise<number> {
  const prepared = prepare(process.argv.slice(2));
  if (typeof prepared === "number") {
    return prepared;
  }
  let ok = true;
  for (const voice of prepared.voices) {
    ok = (await sample(prepared.run, voice)) && ok;
  }
  return ok ? 0 : 1;
}

process.exitCode = await main();
