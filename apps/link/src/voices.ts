// The call voices' samples at /voices/<voice>.mp3 (README.md, "Voice samples"): one short MP3 for each of your Sylo's twelve call voices, its
// call opening said in that voice, which Settings › Phone calls plays as you choose. They come from the same bucket as the downloads, which this
// Worker only reads, at keys of a fixed list: a request can name nothing else in it. A maintainer writes them with `pnpm voices:samples`.
import type { Answer } from "./answer.ts";
import type { ReleaseStore } from "./download.ts";
import { respond, TEXT } from "./http.ts";

/** Your Sylo's twelve call voices, as the call settings name them (client protocol, rule 714): the only samples there are. */
export const SAMPLE_VOICES = ["aster", "hazel", "linden", "rowan", "robin", "finch", "sage", "cedar", "moss", "wren", "alder", "heron"] as const;
export type SampleVoice = (typeof SAMPLE_VOICES)[number];

export const VOICES_PATH = "/voices";
/** Where a voice's sample is in the bucket. */
export function sampleKey(voice: SampleVoice): string {
  return `voices/${voice}.mp3`;
}

const SAMPLE_PATH = /^\/voices\/([a-z]{1,16})\.mp3$/;
// A sample is made again when its voice changes: an hour on a device, with the ETag to check it after.
const SAMPLE_CACHE = "public, max-age=3600";
// The web app plays them from its own origin, and they're public: any page may read them, with no credentials.
const OPEN = { "access-control-allow-origin": "*", "access-control-expose-headers": "etag, content-length" } as const;

export function isVoicesPath(pathname: string): boolean {
  return pathname === VOICES_PATH || pathname.startsWith(`${VOICES_PATH}/`);
}

function voiceOf(pathname: string): SampleVoice | undefined {
  const [, name] = pathname.match(SAMPLE_PATH) ?? [];
  return SAMPLE_VOICES.find((voice) => voice === name);
}

function hasBody(object: R2Object | R2ObjectBody): object is R2ObjectBody {
  return "body" in object;
}

function text(request: Request, status: number, body: string, headers: Readonly<Record<string, string>> = {}): Answer {
  return { route: "voice-sample", redirected: false, response: respond(request, status, { ...TEXT, ...OPEN, ...headers }, body) };
}

/** The answer to a request under /voices: a voice's sample, or 404 for any name off the list and any voice the bucket has none of yet. */
export async function answerVoices(request: Request, store: ReleaseStore | undefined): Promise<Answer> {
  const { pathname } = new URL(request.url);
  const voice = voiceOf(pathname);
  if (voice === undefined) {
    return text(request, 404, "Not found\n");
  }
  if (request.method !== "GET" && request.method !== "HEAD") {
    return text(request, 405, "Method not allowed\n", { allow: "GET, HEAD" });
  }
  if (store === undefined) {
    return text(request, 404, "Not found\n");
  }
  try {
    const object = request.method === "HEAD" ? await store.head(sampleKey(voice)) : await store.get(sampleKey(voice), { onlyIf: request.headers });
    if (object === null) {
      return text(request, 404, "Not found\n");
    }
    const headers = { ...OPEN, "cache-control": SAMPLE_CACHE, "content-type": "audio/mpeg", etag: object.httpEtag };
    if (request.method === "GET" && !hasBody(object)) {
      const unchanged = request.headers.has("if-none-match") || request.headers.has("if-modified-since");
      return { route: "voice-sample", redirected: false, response: respond(request, unchanged ? 304 : 412, headers, null) };
    }
    const body = hasBody(object) ? object.body : null;
    return { route: "voice-sample", redirected: false, response: respond(request, 200, { ...headers, "content-length": `${object.size}` }, body) };
  } catch {
    return { ...text(request, 503, "Unavailable right now. Try again in a minute.\n", { "retry-after": "60" }), failure: "store" };
  }
}
