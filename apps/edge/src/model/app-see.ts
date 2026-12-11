// A pod app's look at a picture: one call to the turn's model with the picture and the app's question. It goes through the same zero-retention routing,
// spend guard and call log as every model call, and the model is the turn's (its image input), at the Worker's key or the person's own.
import { newModelEventStream } from "@sylo/loop/agent-run";
import { type ModelSource, readModelConfig } from "./config.ts";
import type { SpendGuard } from "./spend.ts";
import { createModelStreamFn } from "./stream-fn.ts";

/** The longest a look may take, and the most words of the answer. */
export const SEE_MS = 60_000;
export const SEE_ANSWER_TOKENS = 1024;

export type SeeCode = "unavailable" | "failed";

/** What a look came to: the words, or why not. The cost is booked by the guard. */
export type Seen = { readonly ok: true; readonly text: string } | { readonly ok: false; readonly code: SeeCode };

export type See = (picture: { readonly bytes: Uint8Array; readonly mimeType: string }, question: string, signal: AbortSignal) => Promise<Seen>;

/** The look, or undefined where no model is configured. */
export function seeFromEnv(env: ModelSource, guard: SpendGuard | undefined): See | undefined {
  let config: ReturnType<typeof readModelConfig>;
  try {
    config = readModelConfig(env, "turn");
  } catch {
    return undefined;
  }
  const stream = createModelStreamFn({ config, newStream: newModelEventStream, guard });
  return async (picture, question, signal) => {
    const timestamp = Date.now();
    try {
      const reply = await stream(
        undefined,
        {
          messages: [
            {
              role: "user",
              content: [
                { type: "text", text: question },
                { type: "image", data: base64(picture.bytes), mimeType: picture.mimeType },
              ],
              timestamp,
            },
          ],
        },
        { maxTokens: SEE_ANSWER_TOKENS, signal: AbortSignal.any([signal, AbortSignal.timeout(SEE_MS)]) },
      ).result();
      if (reply.stopReason !== "stop" && reply.stopReason !== "length") {
        return { ok: false, code: "failed" };
      }
      return { ok: true, text: reply.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("") };
    } catch {
      return { ok: false, code: "unavailable" };
    }
  };
}

function base64(bytes: Uint8Array): string {
  let binary = "";
  for (let at = 0; at < bytes.length; at += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  }
  return btoa(binary);
}
