// The accuracy of filing: of the facts the writer's filing step put on a subject (the reader's relaxed rule, or the re-filing pass), how many a judge of
// another model family says belong there. The judge reads each fact with the subject and what the subject's article already holds, and says whether
// the subject is right, wrong, or the fact should stay on the person's own page. Made-up data only.
import type { ChatModel } from "./model.ts";

export const FILING_JUDGE_SYSTEM = `You audit how facts were filed in a private encyclopedia about one person. The encyclopedia has an article for each subject (a company, a product, a person, a place...). Each numbered item gives the person, one fact that was filed on one subject's article, the subject's name and kind, and facts the article already holds so you can tell what the subject is. Label each item with exactly one of:
right: the fact is substantially about that subject and belongs in its article.
wrong: the fact is about something else (another subject, another person, or a different thing that shares part of the name).
stay: the fact is about the person themselves (their own habits, tastes, views, routines, mishaps) or only mentions the subject in passing, so it belongs on the person's own page alone.
Judge the fact's meaning, not the wording. Answer only JSON: {"r":[{"i":1,"label":"right"}, ...]}`;

export type FilingLabel = "right" | "wrong" | "stay";

/** One fact filed on one subject. */
export interface FiledPair {
  readonly fact: string;
  readonly subject: string;
  readonly kind: string;
  /** Up to three facts the subject's article already holds. */
  readonly examples: readonly string[];
}

export interface FilingJudged {
  readonly n: number;
  readonly right: number;
  readonly wrong: number;
  readonly stay: number;
  /** The share labelled right; 0 where nothing was judged. */
  readonly precision: number;
  readonly costUsd: number;
  /** One line for each batch the judge gave no usable verdicts for; a run with any is not a measurement. */
  readonly failed: readonly string[];
  /** Each pair judged with its label, in order, for the report and for reading what went wrong. */
  readonly items: readonly { readonly pair: FiledPair; readonly label: FilingLabel }[];
}

/** The labels in a judge's answer, by item number. */
export function readLabels(text: string): Map<number, FilingLabel> {
  const labels = new Map<number, FilingLabel>();
  const json = text.match(/\{[\s\S]*\}/u)?.[0];
  if (json === undefined) {
    return labels;
  }
  try {
    const parsed = JSON.parse(json) as { r?: unknown };
    for (const each of Array.isArray(parsed.r) ? (parsed.r as unknown[]) : []) {
      const { i, label } = (each ?? {}) as { i?: unknown; label?: unknown };
      if (typeof i === "number" && (label === "right" || label === "wrong" || label === "stay")) {
        labels.set(i, label);
      }
    }
  } catch {
    return new Map();
  }
  return labels;
}

/** `count` pairs spread evenly over `pairs`, in order. */
function spread<T>(pairs: readonly T[], count: number): T[] {
  const k = Math.min(count, pairs.length);
  return Array.from({ length: k }, (_, at) => pairs[Math.floor(((at + 0.5) * pairs.length) / k)] as T);
}

const BATCH = 10;

/** The judge's labels over up to `sample` of `pairs`, 10 at a time. A batch that fails is named in `failed`, never counted as wrong. */
export async function judgeFiling(model: ChatModel, person: string, pairs: readonly FiledPair[], sample = 150): Promise<FilingJudged> {
  const picked = spread(pairs, sample);
  const counts = { right: 0, wrong: 0, stay: 0 };
  const items: { pair: FiledPair; label: FilingLabel }[] = [];
  const failed: string[] = [];
  let costUsd = 0;
  for (let from = 0; from < picked.length; from += BATCH) {
    const batch = picked.slice(from, from + BATCH);
    const user = batch
      .map(
        (pair, at) =>
          `${at + 1}. Person: ${person}. Subject: ${pair.subject} (${pair.kind}). The article already holds: ${pair.examples.length === 0 ? "(nothing yet)" : pair.examples.map((each) => `"${each}"`).join("; ")}. Fact filed on it: "${pair.fact}"`,
      )
      .join("\n");
    const reply = await model({ system: FILING_JUDGE_SYSTEM, user, maxTokens: 16000 });
    costUsd += reply.costUsd;
    const labels = readLabels(reply.text ?? "");
    const answered = batch.flatMap((_, at) => labels.get(at + 1) ?? []);
    items.push(...batch.flatMap((pair, at) => (labels.has(at + 1) ? [{ pair, label: labels.get(at + 1) as FilingLabel }] : [])));
    if (answered.length < batch.length) {
      failed.push(
        `batch ${from / BATCH + 1}: ${reply.text === undefined ? (reply.ended ?? "no reply") : `${answered.length} labels for ${batch.length} items`}`,
      );
    }
    for (const label of answered) {
      counts[label] += 1;
    }
  }
  const n = counts.right + counts.wrong + counts.stay;
  return { n, ...counts, precision: n === 0 ? 0 : counts.right / n, costUsd, failed, items };
}
