// Whether a tool of an app's own catalogue may spend money or start billed use (the connectors spec, rule 117): one short call to the background
// model per new page of tools, apart from any turn, with no tools of its own. It reads each tool's slug, name, description and tags as data. The
// answer is kept per toolkit and version in this object's storage, so each tool is checked once. Only a plain no clears a tool: yes, an unclear
// answer, a failure or no model leaves it spending, and a spending tool is never run (it is not kept, so it is asked again).

import { newModelEventStream } from "@sylo/loop/agent-run";
import { type ModelEnv, readModelConfig } from "./config.ts";
import { COST_INSTRUCTION, type CostedTool, changeVerdicts, costText, costVerdicts, MAX_COSTED } from "./cost-words.ts";
import type { SpendGuard } from "./spend.ts";
import { createModelStreamFn, type ModelCallReport } from "./stream-fn.ts";

/** The most one check may take: past it the tools it asked about stay spending, and are asked about again next time. */
export const COSTED_MS = 12_000;
const PREFIX = "composio.tool-costs:";
const CHANGES = "composio.tool-changes:";

/** Where the answers are kept: this object's storage. */
export interface CostStore {
  get(key: string): unknown;
  put(key: string, value: unknown): void;
}

/** The check, as the Composio adapter asks it: whether each tool may spend money, by slug; a tool it couldn't tell is absent, and so spends. */
export interface ToolCosts {
  /** With `withChanges` (a generic connection's toolkit, rule 136), a tool is asked about again until its second answer is kept too. */
  spends(toolkit: string, version: string, tools: readonly CostedTool[], signal: AbortSignal, withChanges?: boolean): Promise<ReadonlyMap<string, boolean>>;
  /** The kept second answers, by slug, true when running the tool changes something; a tool with none is absent, and so changes. */
  changes?(toolkit: string, version: string): ReadonlyMap<string, boolean>;
}

/** The model's part: its answer to the text of `costText`, or undefined when it gave none. */
export type CostAsk = (text: string, signal: AbortSignal) => Promise<string | undefined>;

/** The answers kept for a toolkit at a version: each slug's, true when it may spend money. */
function kept(store: CostStore, key: string): Readonly<Record<string, boolean>> {
  const held: unknown = store.get(key);
  if (typeof held !== "object" || held === null || Array.isArray(held)) {
    return {};
  }
  return Object.fromEntries(Object.entries(held).filter((entry): entry is [string, boolean] => typeof entry[1] === "boolean"));
}

/** The model asked about `unknown` a page at a time: what it said of each tool's cost (also put in `answers`) and, where asked, of whether it changes anything. */
async function askPages(
  ask: CostAsk,
  unknown: readonly CostedTool[],
  withChanges: boolean,
  signal: AbortSignal,
  answers: Map<string, boolean>,
): Promise<{ readonly learned: Record<string, boolean>; readonly learnedChanges: Record<string, boolean> }> {
  const learned: Record<string, boolean> = {};
  const learnedChanges: Record<string, boolean> = {};
  for (let at = 0; at < unknown.length; at += MAX_COSTED) {
    const page = unknown.slice(at, at + MAX_COSTED);
    const reply = await ask(costText(page, withChanges), signal).catch(() => undefined);
    if (reply === undefined) {
      continue;
    }
    const slugs = page.map((tool) => tool.slug);
    for (const [slug, verdict] of costVerdicts(reply, slugs)) {
      answers.set(slug, verdict);
      learned[slug] = verdict;
    }
    for (const [slug, verdict] of withChanges ? changeVerdicts(reply, slugs) : []) {
      learnedChanges[slug] = verdict;
    }
  }
  return { learned, learnedChanges };
}

/** The check over `ask`, keeping what it learns in `store`: the tools already known are not asked about again. */
export function toolCosts(store: CostStore, ask: CostAsk | undefined): ToolCosts {
  return {
    changes(toolkit, version) {
      return new Map(Object.entries(kept(store, `${CHANGES}${toolkit}@${version}`)));
    },
    async spends(toolkit, version, tools, signal, withChanges = false) {
      const key = `${PREFIX}${toolkit}@${version}`;
      const changesKey = `${CHANGES}${toolkit}@${version}`;
      const known = kept(store, key);
      const knownChanges = kept(store, changesKey);
      const answers = new Map<string, boolean>();
      const unknown: CostedTool[] = [];
      for (const tool of tools) {
        const verdict = known[tool.slug];
        if (verdict === undefined || (withChanges && knownChanges[tool.slug] === undefined)) {
          unknown.push(tool);
        } else {
          answers.set(tool.slug, verdict);
        }
      }
      if (unknown.length === 0 || ask === undefined) {
        return answers;
      }
      const { learned, learnedChanges } = await askPages(ask, unknown, withChanges, signal, answers);
      if (Object.keys(learnedChanges).length > 0) {
        store.put(changesKey, { ...kept(store, changesKey), ...learnedChanges });
      }
      if (Object.keys(learned).length > 0) {
        // Read again before the write: another call may have kept answers of its own meanwhile.
        store.put(key, { ...kept(store, key), ...learned });
      }
      return answers;
    },
  };
}

/**
 * The model's part of the check, or undefined where the background model isn't configured: then every catalogue tool stays spending and none
 * is run. The background model by itself, at low thinking, with no fallback behind it.
 */
export function costAskFromEnv(
  env: ModelEnv,
  onCall: ((report: ModelCallReport) => void) | undefined,
  guard: SpendGuard | undefined,
  now: () => number = Date.now,
): CostAsk | undefined {
  let config: ReturnType<typeof readModelConfig>;
  try {
    config = readModelConfig(env, "background", true);
  } catch {
    return undefined;
  }
  // The judges' feature: the same budget and routing as the check of who asked.
  const stream = createModelStreamFn({
    config,
    newStream: newModelEventStream,
    guard,
    feature: "assent-judge",
    ...(onCall === undefined ? {} : { onCallEnd: onCall }),
  });
  return async (text, signal) => {
    const timestamp = now();
    const reply = await stream(
      undefined,
      {
        messages: [
          { role: "system", content: COST_INSTRUCTION, timestamp },
          { role: "user", content: [{ type: "text", text }], timestamp },
        ],
      },
      { maxTokens: 3_000, temperature: 0, reasoning: "low", signal: AbortSignal.any([signal, AbortSignal.timeout(COSTED_MS)]) },
    ).result();
    if (reply.stopReason !== "stop" && reply.stopReason !== "length") {
      return undefined;
    }
    return reply.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("");
  };
}
