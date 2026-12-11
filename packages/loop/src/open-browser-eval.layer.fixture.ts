// The model layer's own request building, imported by path from apps/edge/src/model/, for the open-browser eval and its offline test. Kept apart from the
// eval's cases (open-browser-eval.fixtures.ts) as a fixture, since it names the model layer's configuration, which no product source may (tools/src/paid-calls.test.ts).
import { SYLO_TOOL } from "@sylo/cli/tool";
import { type EvalCall, transcriptOf } from "./open-browser-eval.fixtures.ts";

/** The model layer's own request building, as far as the eval reads it (typed here, since the loop's build does not reach the edge's sources). */
export interface ModelLayer {
  readonly config: { readonly chatCompletionsUrl: string; credentials(): [string, string][] };
  build(transcript: unknown, options: { reasoning?: string; toolChoice?: string; maxTokens?: number }): Record<string, unknown>;
  /** The endpoints the model layer leaves out of a tool turn for this model, as OpenRouter slugs. */
  readonly skipped: readonly string[];
}

/** The model layer, imported from `dir` (`apps/edge/src/model/`, which a test finds from its own url), with a config read the way a deployment's is. The key is only held by the config: never printed or put in a row. */
export async function modelLayer(dir: string, model: string, key: string): Promise<ModelLayer> {
  const request = (await import(`${dir}request.ts`)) as {
    buildChatRequest(config: unknown, transcript: unknown, options: unknown): Record<string, unknown>;
    toolEndpointsToSkip(model: string): readonly string[];
  };
  const configs = (await import(`${dir}config.ts`)) as { readModelConfig(env: unknown, purpose: "turn"): ModelLayer["config"] };
  const config = configs.readModelConfig({ MODEL_ID: model, MODEL_BASE_URL: "https://openrouter.ai/api/v1", OPENROUTER_API_KEY: key }, "turn");
  return {
    config,
    build: (transcript, options) => request.buildChatRequest(config, transcript, options),
    skipped: request.toolEndpointsToSkip(model),
  };
}

/** The request body a call goes out with, built by the model layer from the call's own options: the one path the live eval and its offline test both take. */
export function requestOf(layer: ModelLayer, system: string, call: EvalCall): Record<string, unknown> {
  return layer.build(transcriptOf(system, call.messages, SYLO_TOOL), {
    ...(call.reasoning === undefined ? {} : { reasoning: call.reasoning }),
    ...(call.toolChoice === undefined ? {} : { toolChoice: call.toolChoice }),
    ...(call.maxTokens === undefined ? {} : { maxTokens: call.maxTokens }),
  });
}
