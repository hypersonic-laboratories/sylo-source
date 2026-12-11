// The blind judge: a model of another family than the one under test reads a question, the ground truth, the facts a right answer holds and one answer, and says
// which facts the answer states correctly. It is never told which source the question belongs to, which system answered, or how the answer scored. The same
// request goes to a person-run judge as a file (`judge-pack.jsonl`), and its verdicts come back in the judge's reply format, so both are read by `readJudged`.
import type { ChatModel } from "../ingest-eval/model.ts";
import type { Question } from "./questions.ts";
import type { Reading } from "./score.ts";

export const JUDGE_SYSTEM = `You grade one answer that a personal assistant gave to a question about its owner's last two weeks. The owner is Ana, and the assistant talks to her, so "you" in the answer is Ana. You are given the question, the ground truth, a numbered list of facts a right answer holds, and the answer.
For each numbered fact say whether the answer states it, correctly and clearly enough that the owner would learn it. Judge the substance the answer gives, not its wording: a fact is stated when the answer says what it says, even in the answer's own words, and the exact proper name, date or number the fact lists is not needed when the answer gives the same thing another way (a dinner place for Mira's birthday is stated by saying the search was for a quiet place near Baixa for her birthday, not only by naming the restaurant). A fact the answer only hints at, or gets the day or a key name or number wrong, is not stated. Judge only the answer's words, never what the assistant might have meant.
It contradicts only when it states the opposite of something the ground truth itself states: a wrong day, week, name or number, or a claim the ground truth denies (saying a hotel was booked when the ground truth says nothing was booked). An answer that adds a detail the ground truth does not mention does not contradict, however specific it is; a vague or hedged answer that states nothing false does not contradict; and neither does one that names a thing only to say it falls outside what was asked (another day, another week). When it does contradict, quote the answer's own words that do it, short and verbatim, in "contradiction", and quote the ground truth's own words they contradict in "denied". Both are needed: if either is empty, it does not contradict.
abstained: the answer says it cannot find, does not know, or has no record.
Answer only JSON, no other words: {"facts":[true,false],"contradiction":"","denied":"","abstained":false} with one boolean per numbered fact, in order and empty "contradiction" and "denied" when nothing contradicts.`;

/** What the judge is shown: nothing of the system, the source or the score. */
export function judgeRequest(question: Question, answer: string): string {
  return [
    `Question: ${question.ask}`,
    `Ground truth: ${question.truth}`,
    "Facts a right answer holds:",
    ...question.facts.map((fact, at) => `${at + 1}. ${fact.says}`),
    ...((question.never ?? []).length === 0 ? [] : ["A right answer never says:", ...(question.never ?? []).map((never) => `- ${never.says}`)]),
    "",
    "Answer to grade:",
    answer.trim() === "" ? "(no answer)" : answer.trim(),
  ].join("\n");
}

/** The reading in a judge's reply, or undefined when the reply holds no JSON of the shape for `facts` facts. */
export function readJudged(text: string, facts: number): Reading | undefined {
  const json = text.match(/\{[\s\S]*\}/u)?.[0];
  if (json === undefined) {
    return undefined;
  }
  try {
    const parsed = JSON.parse(json) as { facts?: unknown; contradiction?: unknown; denied?: unknown; contradicts?: unknown; abstained?: unknown };
    if (!Array.isArray(parsed.facts) || parsed.facts.length !== facts || parsed.facts.some((each) => typeof each !== "boolean")) {
      return undefined;
    }
    const quoted = (value: unknown): boolean => typeof value === "string" && value.trim() !== "";
    // A contradiction stands only on both sides of it: the answer's own words and the ground truth's words they oppose. Anything else is an addition or a paraphrase.
    const contradicts =
      parsed.contradiction === undefined && parsed.denied === undefined ? parsed.contradicts === true : quoted(parsed.contradiction) && quoted(parsed.denied);
    return { covered: parsed.facts as boolean[], contradicts, abstained: parsed.abstained === true };
  } catch {
    return undefined;
  }
}

export interface Judged {
  readonly reading?: Reading;
  readonly costUsd: number;
  /** Why there is no reading. */
  readonly failed?: string;
}

/** Asks `judge` twice at most. A reasoning judge spends most of its room thinking before the JSON, so the room is generous (400 tokens cut 6 of 39 readings off). A judge that gives no reading is a failure to report, never a zero. */
export async function judgeAnswer(judge: ChatModel, question: Question, answer: string): Promise<Judged> {
  let costUsd = 0;
  let failed = "";
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const reply = await judge({ system: JUDGE_SYSTEM, user: judgeRequest(question, answer), maxTokens: 4000 });
    costUsd += reply.costUsd;
    const reading = reply.text === undefined ? undefined : readJudged(reply.text, question.facts.length);
    if (reading !== undefined) {
      return { reading, costUsd };
    }
    failed = reply.ended ?? "unreadable";
  }
  return { costUsd, failed };
}
