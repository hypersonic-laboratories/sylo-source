// The blind judge of the extracted facts: a model of another family than the extractor reads each fact on its own and says whether it is one claim,
// about the person, worth remembering for a month and concrete enough to answer with. It never sees the text the fact came from.
import type { ChatModel, Reply } from "./model.ts";

export const JUDGE_SYSTEM = `You audit facts a personal-memory system extracted about one person (written as "you"/"your" or third person). For each numbered fact answer with 0 or 1:
atomic: states exactly one claim (not a list of several claims joined by and/commas).
about_person: true of this person's own life (identity, people, work, projects, places, plans, habits, tastes, decisions). 0 for general knowledge, advice, or what an AI assistant did or said.
durable: worth remembering for more than a month (0 for one-off trivia such as asking a single question, a passing curiosity, or a momentary state).
specific: concrete enough to act on or answer a question with (0 for vague filler such as "you value creativity" or "you have explored X" with no detail).
Answer only JSON: {"r":[{"i":1,"atomic":1,"about_person":1,"durable":1,"specific":1}, ...]}`;

export interface Verdict {
  readonly i: number;
  readonly atomic: number;
  readonly about_person: number;
  readonly durable: number;
  readonly specific: number;
}

export interface Judged {
  readonly n: number;
  readonly atomic: number;
  readonly about_person: number;
  readonly durable: number;
  readonly specific: number;
  /** The share that pass all four. */
  readonly all4: number;
  readonly costUsd: number;
  /**
   * One line for each batch the judge gave no verdicts for: why (an HTTP status and the provider's message, a finish reason, or an answer that held no
   * verdicts). Empty when every batch was judged. A rate over fewer facts than were asked about is a sample of a different size, so a run with any
   * failure is not a measurement.
   */
  readonly failed: readonly string[];
}

/** The verdicts in a judge's answer, or none when it holds no JSON of the shape. */
export function readVerdicts(text: string): Verdict[] {
  const json = text.match(/\{[\s\S]*\}/u)?.[0];
  if (json === undefined) {
    return [];
  }
  try {
    const parsed = JSON.parse(json) as { r?: unknown };
    return Array.isArray(parsed.r) ? (parsed.r as Verdict[]).filter((verdict) => typeof verdict === "object" && verdict !== null) : [];
  } catch {
    return [];
  }
}

/** `count` facts spread evenly over `facts`, in order. */
export function evenSample<T>(facts: readonly T[], count: number): T[] {
  const k = Math.min(count, facts.length);
  return Array.from({ length: k }, (_, at) => facts[Math.floor(((at + 0.5) * facts.length) / k)] as T);
}

function rate(verdicts: readonly Verdict[], field: "atomic" | "about_person" | "durable" | "specific"): number {
  return verdicts.length === 0 ? 0 : verdicts.filter((verdict) => verdict[field] === 1).length / verdicts.length;
}

/** Why a batch got no verdicts, in a line. */
function why(reply: Reply, verdicts: number): string {
  if (reply.text === undefined) {
    return `${reply.ended ?? "no reply"}${reply.detail === undefined ? "" : `: ${reply.detail}`}`;
  }
  return verdicts === 0 ? "the answer held no verdicts" : `${verdicts} verdicts for a batch of more`;
}

/** The judge's rates over an even sample of `sample` facts, asked 20 at a time. A batch that fails is named in `failed`, never counted as zero. */
export async function judgeFacts(model: ChatModel, facts: readonly string[], sample = 40): Promise<Judged> {
  const picked = evenSample(facts, sample);
  const verdicts: Verdict[] = [];
  const failed: string[] = [];
  let costUsd = 0;
  for (let from = 0; from < picked.length; from += 20) {
    const batch = picked.slice(from, from + 20);
    const reply = await model({ system: JUDGE_SYSTEM, user: batch.map((text, at) => `${at + 1}. ${text}`).join("\n"), maxTokens: 8000 });
    costUsd += reply.costUsd;
    const read = readVerdicts(reply.text ?? "");
    verdicts.push(...read);
    if (read.length < batch.length) {
      failed.push(`batch ${from / 20 + 1}: ${why(reply, read.length)}`);
    }
  }
  return {
    n: verdicts.length,
    atomic: rate(verdicts, "atomic"),
    about_person: rate(verdicts, "about_person"),
    durable: rate(verdicts, "durable"),
    specific: rate(verdicts, "specific"),
    all4:
      verdicts.length === 0
        ? 0
        : verdicts.filter((v) => v.atomic === 1 && v.about_person === 1 && v.durable === 1 && v.specific === 1).length / verdicts.length,
    costUsd,
    failed,
  };
}
