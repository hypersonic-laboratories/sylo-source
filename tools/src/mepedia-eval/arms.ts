// The two writers, each handed the same elected pages: today's (`articleRequest`, `checkArticle`, one try more, the grounding call) as the edge runs it,
// and the second (`writePage`). Each answers the article written, its cost and its calls.
import { applyGrounding, GROUNDING_MAX_TOKENS, groundingRequest, readGrounding } from "@sylo/loop/article-grounding";
import { type ArticleRetry, answerArticle, articleMaxTokens, articleRequest, checkArticle, type ElectedPage, nameOf } from "@sylo/loop/page-articles";
import { type WriterAnswer, type WriterAsk, type WrittenPage, writePage } from "@sylo/loop/page-writer";
import { type ChatModel, chatModel, type Reply } from "../ingest-eval/model.ts";
import { NOW } from "./bench.ts";

export const WRITER_MODEL = process.env.WRITER_MODEL ?? "deepseek/deepseek-v4.1-flash-1017";
const ENDPOINT = "https://openrouter.ai/api/v1";

/** A call retried on a failure that says nothing of the request (a network error, a rate limit, a provider error), twice. */
export function retrying(call: ChatModel): ChatModel {
  return async (chat) => {
    let spent = 0;
    for (let attempt = 0; ; attempt++) {
      const reply = await call(chat);
      spent += reply.costUsd;
      const transient = reply.text === undefined && reply.answered !== true && (reply.ended === "network" || /^http_(429|5\d\d)$/u.test(reply.ended ?? ""));
      if (!transient || attempt >= 2) {
        return { ...reply, costUsd: spent };
      }
      await new Promise((resolve) => setTimeout(resolve, 1500 * (attempt + 1)));
    }
  };
}

/** The support call's model: a model of another family than the writer (deepseek) and than the eval's judge (Claude Sonnet), so neither agrees with the other by habit. */
export const CHECK_MODEL = process.env.CHECK_MODEL ?? "openai/gpt-oss-120b";

export interface Models {
  readonly off: ChatModel;
  readonly low: ChatModel;
  /** The support call's model (`ask.check`). */
  readonly check: ChatModel;
}

/** The product's writer model with thinking off and low, temperature 0. */
export function writerModels(key: string): Models {
  const endpoint = { baseUrl: ENDPOINT, key };
  return {
    off: retrying(chatModel(endpoint, WRITER_MODEL, { effort: "none", temperature: 0 })),
    // The edge's model layer sets how hard the writer thinks and ignores a call's request (`ask.thinking`), so the revise pass runs as it does there:
    // with thinking off. With it on, a revise answer ran out of its output room in half the pages and was lost.
    low: retrying(chatModel(endpoint, WRITER_MODEL, { effort: "none", temperature: 0 })),
    // thinking low, as the edge's checker is asked: an entailment check reads better when the model reasons a little first
    check: retrying(chatModel(endpoint, CHECK_MODEL, { effort: "low" })),
  };
}

export interface Arm {
  readonly article: string | undefined;
  readonly costUsd: number;
  readonly calls: number;
  readonly ms: number;
  readonly detail?: unknown;
}

/** Today's writer on one page: the call, the checks, one try more with the problems named, the grounding call and the checks again. */
// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: today's writer as the edge runs it (the call, the checks, one try more, the grounding call), kept as one loop to match
export async function writeCurrent(page: ElectedPage, models: Models): Promise<Arm> {
  const started = Date.now();
  let costUsd = 0;
  let calls = 0;
  let retry: ArticleRetry | undefined;
  for (let attempt = 0; attempt < 2; attempt++) {
    calls += 1;
    const answer = await models.off({ ...articleRequest(page, retry), maxTokens: articleMaxTokens(page) });
    costUsd += answer.costUsd;
    if (answer.text === undefined) {
      retry = { draft: "", problems: [{ code: "empty" }] };
      continue;
    }
    const checked = checkArticle(answer.text, page, NOW);
    if (!checked.ok) {
      retry = { draft: answerArticle(answer.text), problems: checked.problems };
      continue;
    }
    let article = checked.article;
    const request = groundingRequest(article, page, nameOf(page));
    if (request !== null) {
      calls += 1;
      const grounded = await models.off({ ...request, maxTokens: GROUNDING_MAX_TOKENS });
      costUsd += grounded.costUsd;
      const judged = grounded.text === undefined ? undefined : readGrounding(grounded.text, article);
      if (judged !== undefined && judged.flagged.length > 0) {
        const again = checkArticle(applyGrounding(article, judged.flagged).article, page, NOW);
        article = again.ok ? again.article : article;
      }
    }
    return { article, costUsd, calls, ms: Date.now() - started };
  }
  return { article: undefined, costUsd, calls, ms: Date.now() - started };
}

function adapter(models: Models, ends: string[], checks: { costUsd: number; calls: number }): (ask: WriterAsk) => Promise<WriterAnswer> {
  return async (ask) => {
    const writer = ask.thinking === "low" ? models.low : models.off;
    const model = ask.check === true ? models.check : writer;
    const reply: Reply = await model({ system: ask.system, user: ask.user, maxTokens: ask.maxTokens });
    if (ask.check === true) {
      checks.costUsd += reply.costUsd;
      checks.calls += 1;
    }
    ends.push(`${ask.check === true ? "check" : ask.thinking}:${reply.ended ?? "ok"}:${(reply.text ?? "").length}`);
    return { text: reply.text, costUsd: reply.costUsd, answered: reply.answered === true || reply.text !== undefined };
  };
}

const wordsOf = (text: string | undefined): number => (text ?? "").split(/\s+/u).filter((word) => word !== "").length;

/** The second writer on one page. */
export async function writeSecond(page: ElectedPage, models: Models): Promise<Arm & { readonly written: WrittenPage }> {
  const started = Date.now();
  const ends: string[] = [];
  const checks = { costUsd: 0, calls: 0 };
  const written = await writePage(page, adapter(models, ends, checks), NOW);
  return {
    article: written.article,
    costUsd: written.costUsd,
    calls: written.calls,
    ms: Date.now() - started,
    written,
    detail: {
      ends,
      checkModel: CHECK_MODEL,
      checkCostUsd: checks.costUsd,
      checkCalls: checks.calls,
      outline: written.outline,
      draft: written.draft,
      revisedText: written.revisedText,
      faults: written.faults,
      failed: written.failed,
      why: written.why,
      revisedWords: wordsOf(written.revisedText),
      draftWords: wordsOf(written.draft),
      revised: written.revised,
      repairs: written.repairs,
      supportCalls: written.supportCalls,
      supportDropped: written.supportDropped,
      supportSoftened: written.supportSoftened,
      ...(written.identity === undefined ? {} : { identity: written.identity }),
    },
  };
}
