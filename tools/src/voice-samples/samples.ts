// `pnpm voices:samples [<voice> …]`: one short MP3 for each of your Sylo's call voices, made by the same Telnyx voice a call speaks in
// (apps/edge/wrangler.jsonc, staging's CALL_VOICES), saying the call's opening, and put where the link Worker serves it on staging
// (apps/link, /voices/<voice>.mp3, from the bucket its staging-downloads environment binds). Settings › Phone calls plays them as you choose.
//
// Staging only. The Telnyx key is read from its file into the one request's header and nothing else; the Cloudflare credentials go only
// into wrangler's environment, and whatever a child prints is redacted before it's shown.

import { join } from "node:path";
import { parseArgs } from "node:util";
import { STAGING_VOICE_SAMPLES } from "@sylo/protocol/deployments";
import ts from "typescript";

/** What each sample says: the call's opening as a call for someone says it with recording on, and a reason for calling. */
export const SAMPLE_TEXT = "Hi, this is Sylo, an AI calling for someone. This call is recorded and transcribed. I’m calling to ask whether you’re open today.";
export const SPEECH_URL = "https://api.telnyx.com/v2/text-to-speech/speech";
/** A sample shorter or longer than this isn't the opening said once: a broken answer, never uploaded. */
export const SECONDS = { min: 3, max: 15 } as const;
const MAX_BYTES = 1024 * 1024;

export const HELP = `Usage:
  pnpm voices:samples                 every voice
  pnpm voices:samples hazel wren      only these
  pnpm voices:samples --no-upload     make them and keep them here, upload nothing

Makes each call voice's sample with Telnyx's text-to-speech, in the voice staging's calls use (apps/edge/wrangler.jsonc,
CALL_VOICES), and uploads it to staging's link bucket at voices/<voice>.mp3, which ${STAGING_VOICE_SAMPLES}/<voice>.mp3
serves. Staging only.

  --out         where to keep the MP3s (default: a new folder under the system's temp folder)
  --no-upload   make and check them, upload nothing

Telnyx: the API key from ~/.config/sylo-app/telnyx/api-key. Cloudflare: CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID from this
shell, else from ~/.config/sylo-app/cloudflare.env. Nothing either holds is ever printed. Exit codes: 0 done; 1 a voice failed; 2 bad
arguments.`;

export type Options =
  | { readonly voices: readonly string[]; readonly out: string | undefined; readonly upload: boolean }
  | { readonly exit: number; readonly text: string };

/** The run's options from its arguments, checked against the voices there are. */
export function optionsOf(argv: readonly string[], voices: readonly string[]): Options {
  let parsed: ReturnType<typeof parse>;
  try {
    parsed = parse(argv);
  } catch (error) {
    return { exit: 2, text: `${error instanceof Error ? error.message : String(error)}\n\n${HELP}` };
  }
  if (parsed.values.help === true) {
    return { exit: 0, text: HELP };
  }
  const unknown = parsed.positionals.filter((name) => !voices.includes(name));
  if (unknown.length > 0) {
    return { exit: 2, text: `No such voice: ${unknown.join(", ")}. The voices: ${voices.join(", ")}.` };
  }
  const picked = parsed.positionals.length === 0 ? voices : voices.filter((voice) => parsed.positionals.includes(voice));
  return { voices: picked, out: parsed.values.out, upload: parsed.values["no-upload"] !== true };
}

function parse(argv: readonly string[]) {
  return parseArgs({
    args: [...argv],
    options: { out: { type: "string" }, "no-upload": { type: "boolean" }, help: { type: "boolean", short: "h" } },
    strict: true,
    allowPositionals: true,
  });
}

type Jsonc = { readonly env?: Readonly<Record<string, { readonly vars?: Record<string, string>; readonly r2_buckets?: readonly { bucket_name: string }[] }>> };

function jsonc(path: string, text: string): Jsonc {
  const read = ts.parseConfigFileTextToJson(path, text);
  if (read.error !== undefined) {
    throw new Error(`${path} doesn't read: ${ts.flattenDiagnosticMessageText(read.error.messageText, "\n")}`);
  }
  return read.config as Jsonc;
}

/** Each voice's Telnyx voice as staging's calls speak in it, in the order CALL_VOICES lists them. */
export function stagingVoices(edgeWrangler: string): ReadonlyMap<string, string> {
  const held = jsonc("apps/edge/wrangler.jsonc", edgeWrangler).env?.staging?.vars?.CALL_VOICES ?? "";
  const voices = new Map<string, string>();
  for (const pair of held.split(",")) {
    const [id, voice] = pair.split("=").map((part) => part.trim());
    if (id && voice) {
      voices.set(id, voice);
    }
  }
  return voices;
}

/** The bucket staging's link Worker reads: its staging-downloads environment's. */
export function stagingBucket(linkWrangler: string): string | undefined {
  return jsonc("apps/link/wrangler.jsonc", linkWrangler).env?.["staging-downloads"]?.r2_buckets?.[0]?.bucket_name;
}

/** The one request that makes a sample: the key only in its header. */
export function speechRequest(apiKey: string, voice: string): RequestInit {
  return {
    method: "POST",
    headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json", accept: "audio/mpeg" },
    body: JSON.stringify({ voice, text: SAMPLE_TEXT, output_type: "binary_output" }),
  };
}

// MPEG audio's bitrates (kbit/s) by index, and sample rates (Hz), for Layer III: MPEG-1's, then MPEG-2 and 2.5's.
const BITRATES = {
  1: [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320],
  2: [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
} as const;
const RATES = { 3: [44100, 48000, 32000], 2: [22050, 24000, 16000], 0: [11025, 12000, 8000] } as const;

/** Where an MP3's frames start: past an ID3v2 tag, when it has one. */
function framesStart(bytes: Uint8Array): number {
  if (bytes.length < 10 || bytes[0] !== 0x49 || bytes[1] !== 0x44 || bytes[2] !== 0x33) {
    return 0;
  }
  return 10 + (((bytes[6] ?? 0) << 21) | ((bytes[7] ?? 0) << 14) | ((bytes[8] ?? 0) << 7) | (bytes[9] ?? 0));
}

/** The Layer III frame whose header is at `at`: its length in bytes and how long it plays; undefined when none is there. */
function frameAt(bytes: Uint8Array, at: number): { readonly length: number; readonly seconds: number } | undefined {
  const [b0, b1, b2] = [bytes[at] ?? 0, bytes[at + 1] ?? 0, bytes[at + 2] ?? 0];
  if (b0 !== 0xff || (b1 & 0xe0) !== 0xe0 || ((b1 >> 1) & 0b11) !== 1) {
    return undefined;
  }
  const version = (b1 >> 3) & 0b11;
  const bitrate = (version === 3 ? BITRATES[1] : BITRATES[2])[(b2 >> 4) & 0b1111];
  const rate = version === 1 ? undefined : RATES[version as 0 | 2 | 3][(b2 >> 2) & 0b11];
  if (bitrate === undefined || bitrate === 0 || rate === undefined) {
    return undefined;
  }
  const samples = version === 3 ? 1152 : 576;
  return { length: Math.floor(((samples / 8) * bitrate * 1000) / rate) + ((b2 >> 1) & 1), seconds: samples / rate };
}

/** Whether the bytes from `at` are an ID3v1 tag, which closes a file. */
const isId3v1 = (bytes: Uint8Array, at: number) => bytes.length - at === 128 && bytes[at] === 0x54 && bytes[at + 1] === 0x41 && bytes[at + 2] === 0x47;

/**
 * How long an MP3 plays, in seconds, by walking its Layer III frames from the start (past an ID3v2 tag, up to an ID3v1 one); undefined when
 * the bytes aren't one, or a frame breaks off before the end.
 */
export function mp3Seconds(bytes: Uint8Array): number | undefined {
  let at = framesStart(bytes);
  let seconds = 0;
  while (at < bytes.length && !isId3v1(bytes, at)) {
    const frame = frameAt(bytes, at);
    if (frame === undefined || at + frame.length > bytes.length) {
      return undefined;
    }
    seconds += frame.seconds;
    at += frame.length;
  }
  return seconds > 0 ? seconds : undefined;
}

/** Why an answer isn't a sample to upload, or undefined when it is one. */
export function sampleProblem(bytes: Uint8Array): string | undefined {
  if (bytes.length === 0 || bytes.length > MAX_BYTES) {
    return `came back ${bytes.length} bytes`;
  }
  const seconds = mp3Seconds(bytes);
  if (seconds === undefined) {
    return "isn't an MP3";
  }
  return seconds < SECONDS.min || seconds > SECONDS.max ? `plays ${seconds.toFixed(1)} s, not the opening once` : undefined;
}

export interface Command {
  readonly program: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly env: Readonly<Record<string, string>>;
}

/** The upload of one sample: wrangler, against the remote bucket, with the Cloudflare credentials in its environment alone. */
export function uploadCommand(
  repo: string,
  environ: Readonly<Record<string, string | undefined>>,
  credentials: { readonly token: string; readonly account: string },
  bucket: string,
  key: string,
  file: string,
): Command {
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(environ)) {
    if (value !== undefined && !/^(TELNYX_|CLOUDFLARE_)/u.test(name)) {
      env[name] = value;
    }
  }
  return {
    program: "pnpm",
    args: ["exec", "wrangler", "r2", "object", "put", `${bucket}/${key}`, "--file", file, "--content-type", "audio/mpeg", "--remote"],
    cwd: join(repo, "apps", "link"),
    env: { ...env, CLOUDFLARE_API_TOKEN: credentials.token, CLOUDFLARE_ACCOUNT_ID: credentials.account, WRANGLER_SEND_METRICS: "false" },
  };
}
