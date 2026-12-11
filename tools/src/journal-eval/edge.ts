// The edge's own modules the rig runs: its model stream (the request it builds, the routing, the retries, the reading of the reply) and the few pure helpers of
// its memory index desk. `apps/edge` is not a project `tools` can reference (it is built for workerd), so the type check cannot follow an import into it; these
// load at run time from the source, behind the minimal shapes the rig uses. A change to either side that breaks the shape fails `rig.test.ts`, not the type check.
import type { StreamFn } from "@sylo/loop/agent-run";

const EDGE = new URL("../../../apps/edge/src/", import.meta.url);

/** `ModelConfig` and the bindings `readModelConfig` reads (`apps/edge/src/model/config.ts`). */
export interface EdgeModelConfig {
  readonly model: string;
}

export interface CallReport {
  readonly usage: { readonly cost: { readonly total: number } };
}

type FetchFn = (url: string, init: RequestInit) => Promise<Response>;

interface ModelModules {
  readModelConfig(env: { MODEL_ID: string; OPENROUTER_API_KEY: string; MODEL_BASE_URL: string }, purpose: "turn" | "background"): EdgeModelConfig;
  createModelStreamFn(deps: { config: EdgeModelConfig; newStream: () => unknown; fetch?: FetchFn; onCallEnd?: (report: CallReport) => void }): StreamFn;
}

interface DeskModule {
  excerptOf(text: string, query: string): string;
  noteText(note: { readonly text: string; readonly about?: readonly { readonly name: string }[] }): string;
}

export async function modelModules(): Promise<ModelModules> {
  const [config, stream] = await Promise.all([import(new URL("model/config.ts", EDGE).href), import(new URL("model/stream-fn.ts", EDGE).href)]);
  return { readModelConfig: config.readModelConfig, createModelStreamFn: stream.createModelStreamFn } as ModelModules;
}

/** The desk's `excerptOf` and `noteText`: what a search shows of a message, and the words of a note that are embedded. */
export const desk = (await import(new URL("memory-index-desk.ts", EDGE).href)) as DeskModule;
