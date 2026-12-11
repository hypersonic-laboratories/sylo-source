// Whether a post's picture shows its story: one short call to a small model that can see, with the picture and the post's headline and words. A logo,
// a card of text or a stock picture the cheap checks let through is told apart here, so the post takes its site's card instead. The call goes through
// the same zero-retention routing, spend guard and call log as every model call; only the post's own public words and the picture are in it.
import { newModelEventStream } from "@sylo/loop/agent-run";
import { ModelConfig, type ModelEnv } from "./config.ts";
import type { SpendGuard } from "./spend.ts";
import { createModelStreamFn, type ModelCallReport } from "./stream-fn.ts";

export interface PictureJudgeEnv extends ModelEnv {
  /** The model that looks at a picture; `DEFAULT_PICTURE_JUDGE_MODEL` when absent. It must take images. */
  readonly PICTURE_JUDGE_MODEL_ID?: string;
}

/** Picked on a set of 42 real news pictures judged by hand: the most right of eight cheap models that see (37 of 42), at about $0.00004 a picture. */
export const DEFAULT_PICTURE_JUDGE_MODEL = "google/gemma-4-26b-a4b-it";
/** The most one judgement may take: past it the picture stays, as it would with no judge. */
export const PICTURE_JUDGE_MS = 8_000;

export const PICTURE_JUDGE_INSTRUCTION =
  "You check the picture of a news post. Answer with one word: yes or no. Say yes only for a photo or an illustration of the story's own people, place, product or event, or of the company it is about (its building, its store, its stage). Say no for: a logo, a wordmark or a company's name on a plain or coloured background; any picture that is mostly words (a title card, a blog banner, a docs page, a headline); a chart or a map; a generic stock or library picture of the topic rather than of this one story (hands on a laptop, money, a globe, code, a trading board, abstract shapes, a glass of whisky or a plate of fast food, pylons or a factory robot arm, a cartoon robot, a rendered chip or cell); a picture of something the story is not about.";

/** What the judge said: `shows` is undefined when it could not say (a failed or cut-off call, an answer that is neither word). */
export interface PictureVerdict {
  readonly shows: boolean | undefined;
  readonly costUsd: number;
}

export type PictureJudge = (
  picture: { readonly bytes: Uint8Array; readonly mimeType: string },
  story: { readonly title: string; readonly body: string },
  signal: AbortSignal,
) => Promise<PictureVerdict>;

/** The judge, or undefined where the key or the endpoint is not set (pictures then pass on the cheap checks alone). */
export function pictureJudgeFromEnv(
  env: PictureJudgeEnv,
  onCall: ((report: ModelCallReport) => void) | undefined,
  guard: SpendGuard | undefined,
): PictureJudge | undefined {
  if (!present(env.MODEL_BASE_URL) || !present(env.OPENROUTER_API_KEY)) {
    return undefined;
  }
  let config: ModelConfig;
  try {
    config = new ModelConfig({
      model: env.PICTURE_JUDGE_MODEL_ID || DEFAULT_PICTURE_JUDGE_MODEL,
      baseUrl: env.MODEL_BASE_URL,
      apiKey: env.OPENROUTER_API_KEY,
      purpose: "background",
    });
  } catch {
    return undefined;
  }
  const stream = createModelStreamFn({ config, newStream: newModelEventStream, guard, ...(onCall === undefined ? {} : { onCallEnd: onCall }) });
  return async (picture, story, signal) => {
    const timestamp = Date.now();
    const words = `Story: ${story.title}. ${story.body}`.slice(0, 600);
    const reply = await stream(
      undefined,
      {
        messages: [
          { role: "system", content: PICTURE_JUDGE_INSTRUCTION, timestamp },
          {
            role: "user",
            content: [
              { type: "text", text: words },
              { type: "image", data: base64(picture.bytes), mimeType: picture.mimeType },
            ],
            timestamp,
          },
        ],
      },
      { maxTokens: 5, temperature: 0, signal: AbortSignal.any([signal, AbortSignal.timeout(PICTURE_JUDGE_MS)]) },
    ).result();
    const costUsd = reply.usage.cost.total;
    if (reply.stopReason !== "stop" && reply.stopReason !== "length") {
      return { shows: undefined, costUsd };
    }
    return { shows: verdictOf(reply.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("")), costUsd };
  };
}

/** Yes, no, or undefined for anything else. */
export function verdictOf(text: string): boolean | undefined {
  return /^\W*(?:yes|no)\b/iu.test(text) ? /^\W*yes/iu.test(text) : undefined;
}

function base64(bytes: Uint8Array): string {
  let binary = "";
  for (let at = 0; at < bytes.length; at += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  }
  return btoa(binary);
}

function present(value: string | undefined): value is string {
  return value !== undefined && value !== "";
}
