// One turn of a call as the line hears it: the model's words streamed back as OpenAI events, a fixed filler when the first word is slow, one
// retry when the model fails before a word, the apology and a hang-up when the retry fails too, the line's tools passed back under its own
// names and ours kept, and what was said told as it goes. The clock is real and the waits are the pace's own, so each case takes a second or so.

import { describe, expect, it } from "vitest";
import { type CallReply, readAnswer, scriptedCall } from "./call-testing.ts";
import { answerTurn, type Spoken } from "./call-turn.ts";

const CONTEXT = { id: "chatcmpl-test", created: 1, model: "sylo-call" } as const;

function turn(
  replies: readonly CallReply[],
  options: { readonly stream?: boolean; readonly offered?: readonly string[]; readonly signal?: AbortSignal; readonly lead?: string } = {},
) {
  const model = scriptedCall(replies);
  const spoken: Spoken[] = [];
  const answered = answerTurn({
    model: model.fn,
    messages: [{ role: "system", content: "test", timestamp: 0 }],
    offered: options.offered ?? [],
    stream: options.stream ?? true,
    context: CONTEXT,
    signal: options.signal ?? new AbortController().signal,
    now: () => Date.now(),
    spoken: (each) => spoken.push(each),
    ...(options.lead === undefined ? {} : { lead: options.lead }),
  });
  return { ...answered, model, spoken };
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

describe("a call's turn", { timeout: 15_000 }, () => {
  it("says it will check when the model asks the person and says nothing, and hands the ask on", async () => {
    const { response, outcome, spoken } = turn([{ tools: [{ name: "ask_person", arguments: { question: "Which day?", options: ["Thu", "Fri"] } }] }]);
    const answer = await readAnswer(response);
    expect(answer).toEqual({ text: "One moment, let me check.", tools: [], done: true });
    expect(spoken).toContainEqual({ kind: "said", text: "One moment, let me check.", final: true });
    expect((await outcome)?.own).toEqual([{ tool: "ask_person", question: "Which day?", options: ["Thu", "Fri"] }]);
  });

  it("leads with a fixed line, which stands in for the filler, then the model's words", async () => {
    const { response, spoken } = turn([{ hold: delay(1500), text: ["Anything else?"] }], { lead: "I can't reach Carla right now." });
    const answer = await readAnswer(response);
    expect(answer.text).toBe("I can't reach Carla right now. Anything else?");
    expect(spoken[0]).toEqual({ kind: "said", text: "I can't reach Carla right now.", final: true });
    expect(spoken.some((each) => each.kind === "filler")).toBe(false);
  });

  it("streams the model's words, and tells each clause as it ends", async () => {
    const { response, outcome, spoken } = turn([{ text: ["Hi there. ", "Friday at 7", " works?"] }]);
    expect(response.headers.get("content-type")).toBe("text/event-stream");
    const answer = await readAnswer(response);
    expect(answer).toEqual({ text: "Hi there. Friday at 7 works?", tools: [], done: true });
    expect((await outcome)?.tries).toBe(1);
    const finals = spoken.flatMap((each) => (each.kind === "said" && each.final ? [each.text] : []));
    expect(finals).toEqual(["Hi there.", "Friday at 7 works?"]);
    expect(spoken.some((each) => each.kind === "said" && !each.final && each.text === "Friday at 7")).toBe(true);
  });

  it("says the filler first when the first word is slow, then the model's words in the same answer", async () => {
    const { response, outcome, spoken } = turn([{ hold: delay(1500), text: ["Sure, one table."] }]);
    const answer = await readAnswer(response);
    expect(answer.text).toBe("Mm-hm, one moment. Sure, one table.");
    expect(spoken[0]).toEqual({ kind: "filler", text: "Mm-hm, one moment." });
    expect((await outcome)?.firstWordMs).toBeGreaterThanOrEqual(1100);
  });

  it("tries once more while the second filler plays when the model fails before a word", async () => {
    const { response, model, outcome } = turn([{ fail: true }, { text: ["Yes, that works."] }]);
    const answer = await readAnswer(response);
    expect(answer.text).toBe("Sorry, one moment. Yes, that works.");
    expect(model.calls).toHaveLength(2);
    expect(await outcome).toMatchObject({ failed: false, tries: 2 });
  });

  it("says the apology and tells the line to hang up when the retry fails too", async () => {
    const { response, outcome } = turn([{ fail: true }, { fail: true }], { offered: ["hangup", "send_dtmf", "skip_turn"] });
    const answer = await readAnswer(response);
    expect(answer.text).toBe("Sorry, one moment. I'm sorry, I have to end this call because of a technical problem. Goodbye.");
    expect(answer.tools).toEqual(["hangup"]);
    expect(await outcome).toMatchObject({ failed: true });
  });

  it("passes the line's tools back by the names it offered, presses only real keys, and keeps ours", async () => {
    const { response, outcome, spoken } = turn(
      [
        {
          text: ["Pressing two."],
          tools: [
            { name: "send_dtmf", arguments: { digits: "2#" } },
            { name: "send_dtmf", arguments: { digits: "call 911" } },
            { name: "hold", arguments: { on: true } },
            { name: "transfer", arguments: {} },
          ],
        },
      ],
      { offered: ["hang_up_call", "send_dtmf_tones", "skip"] },
    );
    const answer = await readAnswer(response);
    expect(answer.tools).toEqual(["send_dtmf_tones"]);
    expect((await outcome)?.own).toEqual([{ tool: "hold", on: true }]);
    expect(spoken).toContainEqual({ kind: "press", digits: "2#" });
  });

  it("says the goodbye when the model ends the call without words, then hangs up; says nothing with no words and no tools", async () => {
    const ending = turn([{ tools: [{ name: "end_call", arguments: { outcome: "done", summary: "Asked and answered.", goodbye: "Thanks, bye!" } }] }]);
    expect(await readAnswer(ending.response)).toEqual({ text: "Thanks, bye!", tools: ["hangup"], done: true });
    expect((await ending.outcome)?.own).toEqual([{ tool: "end_call", outcome: "done", summary: "Asked and answered.", facts: [], goodbye: "Thanks, bye!" }]);
    const quiet = turn([{}]);
    expect(await readAnswer(quiet.response)).toEqual({ text: "", tools: ["skip_turn"], done: true });
  });

  it("answers a request that doesn't stream with one completion, and no filler", async () => {
    const { response } = turn([{ hold: delay(1500), text: ["One table, yes."] }], { stream: false });
    const body = (await response.json()) as { object: string; choices: { message: { content: string } }[] };
    expect(body.object).toBe("chat.completion");
    expect(body.choices[0]?.message.content).toBe("One table, yes.");
  });

  it("is cut where it was when the callee speaks again: the stream closes and the turn has no end of its own", async () => {
    const abort = new AbortController();
    const { response, outcome } = turn([{ text: ["Let me "], stall: true }], { signal: abort.signal });
    setTimeout(() => abort.abort(), 200);
    const answer = await readAnswer(response);
    expect(answer.done).toBe(true);
    expect(await outcome).toBeUndefined();
  });
});
