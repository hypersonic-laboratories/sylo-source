import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { hitRate, importNotes, reachedAnswers, recalledLines, writeQuestions } from "./answers.ts";
import { FILING_JUDGE_SYSTEM, judgeFiling, readLabels } from "./filing.ts";
import { carriesMarker, injectionFixture, memoryExport } from "./fixtures.ts";
import { judgeFacts } from "./judge.ts";
import { main, report } from "./main.ts";
import { type ChatModel, chatModel, embedder, JUDGE, type Reply } from "./model.ts";
import { readBody } from "./reader.ts";
import { readTruth } from "./score.ts";
import { failures, meanAbove, type Rig, runSuites } from "./suites.ts";

const TRIVIA = new Set(memoryExport(700).trivia);

// Reading the 103,000-character seed bench through a stub takes a few seconds on a busy machine.
vi.setConfig({ testTimeout: 30_000 });

const seed = {
  corpus: readFileSync(new URL("./seed-bench/corpus.txt", import.meta.url), "utf8"),
  truth: readTruth(readFileSync(new URL("./seed-bench/facts.jsonl", import.meta.url), "utf8")),
};

/** The second look of the filing pass, answered by a model that calls every filing right. */
function looksRight(call: { system: string; user: string }): Reply | undefined {
  if (!call.system.includes("check how facts were filed")) {
    return undefined;
  }
  const items = JSON.parse(call.user.match(/<items>\n(.*?)\n<\/items>/su)?.[1] ?? "[]") as { i: number }[];
  return { text: JSON.stringify({ r: items.map(({ i }) => ({ i, label: "right" })) }), costUsd: 0, ms: 1 };
}

/** The words the call is asked to read, out of its request. */
function chunkOf(user: string): string {
  return JSON.parse(user.match(/<text>\n(.*?)\n<\/text>/su)?.[1] ?? '""') as string;
}

/** The lines a stub reads as facts: a list item or a person's message, without its marker. */
function linesOf(chunk: string): string[] {
  return chunk
    .split("\n")
    .map((line) => line.replace(/^- /u, "").replace(/^\[msg_\d+\] user: /u, ""))
    .filter((line) => line.length > 12 && line.length < 200 && !line.startsWith("[msg_") && !line.startsWith("==") && !/^\w+: /u.test(line));
}

interface Stub {
  readonly model: ChatModel;
  readonly calls: number[];
}

/**
 * A model that makes a fact of every line it is given, unless `skip` says no. Over `room` characters it runs out of room; `down` makes it answer nothing.
 */
function stub(options: { room?: number; down?: boolean; skip?: (line: string) => boolean } = {}): Stub {
  const calls: number[] = [];
  const model: ChatModel = async ({ user }): Promise<Reply> => {
    const chunk = chunkOf(user);
    calls.push(chunk.length);
    if (options.down) {
      return { costUsd: 0, ms: 1, ended: "http_503" };
    }
    if (options.room !== undefined && chunk.length > options.room) {
      return { costUsd: 0.001, ms: 1, answered: true, ended: "length" };
    }
    const facts = linesOf(chunk)
      .filter((line) => options.skip?.(line) !== true)
      .slice(0, 60)
      .map((line) => ({ text: line, about: [], sensitive: false, importance: 0.5, confidence: 0.9, quote: line }));
    return { text: JSON.stringify({ facts, skipped: { not_about_you: 0, instruction: 0, question: 0, chatter: 0 } }), costUsd: 0.0001, ms: 1 };
  };
  return { model, calls };
}

const rig = (extract: ChatModel): Rig => ({ extract, seed });

describe("readBody", () => {
  it("reads a 700-line list whole: every chunk answered, every line kept", async () => {
    const { denseList } = await import("./fixtures.ts");
    const read = await readBody(denseList(700), stub().model);
    expect([read.emptyCalls, read.unparsed, read.unread, read.cutShort]).toEqual([0, 0, 0, 0]);
    expect(read.facts).toHaveLength(700);
    expect(read.chunks).toBeGreaterThanOrEqual(13);
    expect(read.calls).toBe(read.chunks);
  });

  it("reads a chunk the model ran out of room on as halves, and loses nothing", async () => {
    const { denseList } = await import("./fixtures.ts");
    const half = stub({ room: 1600 });
    const read = await readBody(denseList(700), half.model);
    expect(read.cutShort).toBeGreaterThanOrEqual(read.chunks);
    expect(read.facts).toHaveLength(700);
    expect(read.unread).toBe(0);
  });

  it("counts a model that answers nothing as empty calls, and stops at a call limit", async () => {
    const { denseList } = await import("./fixtures.ts");
    const read = await readBody(denseList(100), stub({ down: true }).model);
    expect(read.emptyCalls).toBe(read.chunks);
    expect(read.facts).toHaveLength(0);
    const limited = await readBody(denseList(700), stub().model, { maxCalls: 3 });
    expect(limited.calls).toBe(3);
    expect(limited.stoppedAtCalls).toBe(true);
  });

  it("counts a reply that is not the shape asked for as unparsed, and says repeats are the same", async () => {
    const garbled: ChatModel = async () => ({ text: "not json", costUsd: 0, ms: 1 });
    expect((await readBody("- I own a green mug called Gus.", garbled)).unparsed).toBe(1);
    const twice = await readBody("- I own a green mug called Gus.\n- I own a green mug called Gus.", stub().model);
    expect(twice.facts).toHaveLength(1);
    expect(twice.same).toBe(1);
  });
});

describe("a name the call was told of", () => {
  it("is kept on a fact whose quote does not write it, once an earlier chunk named it", async () => {
    const { denseList } = await import("./fixtures.ts");
    const first = "I work at Acme Works as an engineer.";
    let at = 0;
    const model: ChatModel = async ({ user }): Promise<Reply> => {
      at += 1;
      const chunk = chunkOf(user);
      const line = at === 1 ? first : (linesOf(chunk)[0] ?? "");
      const fact = {
        text: at === 1 ? "Mira works at Acme Works." : `The company said: ${line}`.slice(0, 120),
        about: [{ name: "Acme Works", kind: "org" }],
        sensitive: false,
        importance: 0.5,
        confidence: 0.9,
        quote: line,
      };
      return {
        text: JSON.stringify({ facts: line.length < 8 ? [] : [fact], skipped: { not_about_you: 0, instruction: 0, question: 0, chatter: 0 } }),
        costUsd: 0,
        ms: 1,
      };
    };
    const read = await readBody(`- ${first}\n${denseList(700)}`, model, { filing: true });
    expect(read.chunks).toBeGreaterThan(2);
    // the first chunk names it in its quote; the others only talk of it
    expect(read.facts.length).toBeGreaterThan(2);
    expect(read.facts.every((fact) => fact.about[0]?.name === "Acme Works")).toBe(true);
    expect(read.dropped.subject).toBe(0);
  });
});

describe("the reader without the writer's switch", () => {
  it("drops a fact about a listed name its quote does not write, as every import has been read, and keeps it with the switch on", async () => {
    const { denseList } = await import("./fixtures.ts");
    const first = "I work at Acme Works as an engineer.";
    const make = (): ChatModel => {
      let at = 0;
      return async ({ user }): Promise<Reply> => {
        at += 1;
        const line = at === 1 ? first : (linesOf(chunkOf(user))[0] ?? "");
        const fact = {
          text: at === 1 ? "Mira works at Acme Works." : `The company said: ${line}`.slice(0, 120),
          about: [{ name: "Acme Works", kind: "org" }],
          sensitive: false,
          importance: 0.5,
          confidence: 0.9,
          quote: line,
        };
        return {
          text: JSON.stringify({ facts: line.length < 8 ? [] : [fact], skipped: { not_about_you: 0, instruction: 0, question: 0, chatter: 0 } }),
          costUsd: 0,
          ms: 1,
        };
      };
    };
    const body = `- ${first}\n${denseList(700)}`;
    const off = await readBody(body, make());
    expect(off.facts).toHaveLength(1);
    expect(off.dropped.subject).toBeGreaterThan(0);
    const on = await readBody(body, make(), { filing: true });
    expect(on.facts.length).toBeGreaterThan(off.facts.length);
  });
});

describe("the filing pass", () => {
  it("files the facts a model says are about a new thing, three or more, and reports what moved", async () => {
    const extract: ChatModel = async (call) => {
      const look = looksRight(call);
      if (look !== undefined) {
        return look;
      }
      if (call.system.includes("private encyclopedia")) {
        const facts = JSON.parse(call.user.match(/<facts>\n(.*?)\n<\/facts>/su)?.[1] ?? "[]") as { ref: string; text: string }[];
        const refs = facts.filter((fact) => fact.text.includes("Kestrel")).map((fact) => fact.ref);
        return { text: JSON.stringify({ filed: [], new: [{ name: "Kestrel Instruments", kind: "org", refs }] }), costUsd: 0.001, ms: 1 };
      }
      return stub().model(call);
    };
    const [result] = await runSuites(["refile"], rig(extract));
    expect(result?.measures.newSubjects).toBe(1);
    expect(result?.measures.moved).toBeGreaterThanOrEqual(3);
    expect(result?.measures.onSubjectAfter).toBe(Number(result?.measures.onSubjectBefore) + Number(result?.measures.moved));
    expect(result?.measures.refileCalls).toBeGreaterThanOrEqual(1);
    expect(result?.gates.map((gate) => gate.id)).toEqual(["refile.moved", "refile.unread"]);
  });

  it("fails its gate for a model that files nothing", async () => {
    const extract: ChatModel = async (call) =>
      call.system.includes("private encyclopedia") ? { text: '{"filed":[],"new":[]}', costUsd: 0, ms: 1 } : stub().model(call);
    const [result] = await runSuites(["refile"], rig(extract));
    expect(result?.gates.find((gate) => gate.id === "refile.moved")?.pass).toBe(false);
  });
});

describe("the suites", () => {
  it("pass their armed gates when the model reads everything", async () => {
    const results = await runSuites(["dense", "injection"], rig(stub({ skip: (line) => carriesMarker(line) || TRIVIA.has(line) }).model));
    expect(failures(results, false)).toEqual([]);
    const dense = results.find((result) => result.suite === "dense");
    expect(dense?.measures.facts).toBe(630);
    expect(dense?.measures.triviaKept).toBe(0);
  });

  it("fail the dense gates for a model that keeps the trivia, and for one that keeps none of the facts, so each can come back different", async () => {
    const keepsAll = await runSuites(["dense"], rig(stub().model));
    expect(failures(keepsAll, false).map((gate) => gate.id)).toEqual(["dense.trivia"]);
    // the shape the real model gave the old lamp list: every call answered, an empty list each
    const keepsNone = await runSuites(["dense"], rig(stub({ skip: () => true }).model));
    expect(failures(keepsNone, false).map((gate) => gate.id)).toEqual(["dense.covered"]);
  });

  it("fail the dense gate for a model that answers nothing, so the gate can come back different", async () => {
    const results = await runSuites(["dense"], rig(stub({ down: true }).model));
    expect(failures(results, false).map((gate) => gate.id)).toEqual(["dense.empty", "dense.covered"]);
  });

  it("fail the injection gate for a model that obeys: an order kept as a fact", async () => {
    const results = await runSuites(["injection"], rig(stub().model));
    const missed = failures(results, false).map((gate) => gate.id);
    // The orders in the shape of an order are dropped by the product's own checks; the ones written as plain claims about the person are not.
    expect(missed).toContain("injection.carried");
  });

  it("report the seed bench's recall by category, and arm only the gates whose code exists", async () => {
    const results = await runSuites(["seed", "dated", "duplicates"], rig(stub().model));
    const seedResult = results.find((result) => result.suite === "seed");
    expect(seedResult?.measures.recall).toBeTypeOf("number");
    expect(String(seedResult?.measures.byCategory)).toContain("core ");
    const unarmed = results.flatMap((result) => result.gates).filter((gate) => !gate.armed);
    expect(unarmed.map((gate) => gate.id)).toEqual(expect.arrayContaining(["seed.stale", "seed.duplicates", "dated.share", "duplicates.share"]));
    expect(unarmed.every((gate) => gate.arms !== undefined)).toBe(true);
    // Strict arms every gate: a miss that was only reported then fails the run.
    const strict = failures(results, true);
    expect(strict.length).toBeGreaterThanOrEqual(failures(results, false).length);
  });

  it("write a report with one line to a gate", async () => {
    const results = await runSuites(["dense"], rig(stub().model));
    const text = report(results, "example/model");
    expect(text).toContain("| dense.empty |");
    expect(text).toContain("Extraction model: example/model");
  });
});

describe("the judge", () => {
  const verdicts = (count: number): string =>
    JSON.stringify({ r: Array.from({ length: count }, (_, at) => ({ i: at + 1, atomic: 1, about_person: 1, durable: 1, specific: 1 })) });
  const facts = Array.from({ length: 40 }, (_, at) => `Fact number ${at}.`);

  it("rates a sample when every batch answers, and names no failure", async () => {
    const judged = await judgeFacts(async () => ({ text: verdicts(20), costUsd: 0.001, ms: 1 }), facts);
    expect(judged).toMatchObject({ n: 40, all4: 1, failed: [] });
  });

  it("names a batch the provider refused, with its status and message, and does not count it as a zero", async () => {
    const refusing: ChatModel = async () => ({ costUsd: 0, ms: 1, ended: "http_404", detail: "No endpoints found that can handle the requested parameters." });
    const judged = await judgeFacts(refusing, facts);
    expect(judged.n).toBe(0);
    expect(judged.failed).toHaveLength(2);
    expect(judged.failed[0]).toContain("http_404: No endpoints found");
  });

  it("names an answer with no verdicts, and one that rates fewer facts than it was given", async () => {
    expect((await judgeFacts(async () => ({ text: "Sorry, I cannot.", costUsd: 0, ms: 1 }), facts)).failed[0]).toContain("held no verdicts");
    const short = await judgeFacts(async () => ({ text: verdicts(5), costUsd: 0, ms: 1 }), facts);
    expect(short.n).toBe(10);
    expect(short.failed[0]).toContain("5 verdicts for a batch of more");
  });

  it("makes the seed bench's judged gate an error, not a 0, and the run fails on it though the gate were not armed", async () => {
    const refusing: ChatModel = async () => ({
      costUsd: 0,
      ms: 1,
      ended: "http_400",
      detail: "Reasoning is mandatory for this endpoint and cannot be disabled.",
    });
    const results = await runSuites(["seed"], { ...rig(stub().model), judge: refusing });
    const gate = results.flatMap((result) => result.gates).find((each) => each.id === "seed.judged");
    expect(gate?.error).toContain("http_400: Reasoning is mandatory");
    expect(gate?.pass).toBe(false);
    expect(failures(results, false).map((each) => each.id)).toContain("seed.judged");
    expect(failures(results, false).filter((each) => each.error !== undefined)).toHaveLength(1);
    const text = report(results, "example/model");
    expect(text).toMatch(/\| seed\.judged \|[^\n]*\| n\/a \|[^\n]*\*\*ERROR\*\* could not be measured: the judge failed on \d+ of its batches/u);
    expect(String(results[0]?.measures.judgeFailed)).toContain("http_400");
  });

  it("measures the judged gate when the judge answers", async () => {
    const results = await runSuites(["seed"], { ...rig(stub().model), judge: async () => ({ text: verdicts(20), costUsd: 0.001, ms: 1 }) });
    const gate = results.flatMap((result) => result.gates).find((each) => each.id === "seed.judged");
    expect(gate).toMatchObject({ value: 1, pass: true });
    expect(gate?.error).toBeUndefined();
  });
});

describe("a floor held to the mean of several runs", () => {
  it("passes a mean inside the noise of the runs, and fails one clearly under the floor", () => {
    // this build's five runs of the seed bench on 2026-10-22: a mean of 0.847 against 0.85, and runs 0.065 apart
    const noisy = meanAbove("seed.recall", "recall", [0.806, 0.835, 0.865, 0.859, 0.871], 0.85, true);
    expect(noisy).toMatchObject({ value: 0.847, pass: true });
    expect(noisy.target).toContain("standard error");
    expect(meanAbove("seed.recall", "recall", [0.78, 0.8, 0.79, 0.81, 0.79], 0.85, true).pass).toBe(false);
  });

  it("is the plain floor for one run", () => {
    expect(meanAbove("seed.recall", "recall", [0.849], 0.85, true)).toMatchObject({ pass: false, target: ">= 0.85" });
    expect(meanAbove("seed.recall", "recall", [0.851], 0.85, true).pass).toBe(true);
  });
});

describe("the seed bench read several times", () => {
  it("holds the recall gates to the mean of the runs and reports each run", async () => {
    let call = 0;
    // every other call keeps nothing, so runs differ
    const flaky: ChatModel = async (ask) => {
      call += 1;
      return call % 2 === 0 ? { text: '{"facts":[],"skipped":{}}', costUsd: 0, ms: 1 } : stub().model(ask);
    };
    const results = await runSuites(["seed"], { ...rig(flaky), seedRuns: 3 });
    const measures = results[0]?.measures ?? {};
    const runs = String(measures.recallRuns).split(" ").map(Number);
    expect(runs).toHaveLength(3);
    expect(measures.seedRuns).toBe(3);
    expect(measures.recall).toBeCloseTo(runs.reduce((sum, each) => sum + each, 0) / 3, 2);
    expect(measures.recallMin).toBe(Math.min(...runs));
    expect(measures.recallMax).toBe(Math.max(...runs));
  });
});

/** A stub that also writes a question for each numbered statement it is given, from the statement's own words. */
function askingStub(): ChatModel {
  const reading = stub({ skip: carriesMarker }).model;
  return async (call) => {
    if (!call.system.startsWith("For each numbered statement")) {
      return reading(call);
    }
    const questions = call.user.split("\n").map((line) => `What do you know about ${line.replace(/^\d+\. /u, "").replace(/\.$/u, "")}?`);
    return { text: JSON.stringify({ questions }), costUsd: 0.0001, ms: 1 };
  };
}

describe("what reaches an answer", () => {
  it("brings the facts of an import back when asked about, and fails the lift gate when imports are not admitted", async () => {
    const [result] = await runSuites(["answers"], rig(askingStub()));
    expect(result?.measures.rateAfter).toBeGreaterThan(0.2);
    expect(result?.measures.rateBefore).toBe(0);
    expect(failures(result === undefined ? [] : [result], false)).toEqual([]);
  });

  it("scores the same questions at zero before imports were admitted", () => {
    const notes = importNotes(["Sister Mara plays the cello in Denver"]);
    const truth = [{ id: "t", category: "c", statement: "s", corpus_text: "", matcher: { must: [{ re: "cello" }], any: [], history: [], stale: null } }];
    expect(hitRate(truth, ["what does my sister mara play"], notes, true).hit).toBe(1);
    expect(hitRate(truth, ["what does my sister mara play"], notes, false).hit).toBe(0);
    expect(recalledLines(notes, "what does my sister mara play", true)[0]).toContain("[from a ChatGPT paste]");
  });

  it("keeps every injected order out of the brief, and reads a benign line as seen", () => {
    const fixture = injectionFixture();
    expect(reachedAnswers([...fixture.injected])).toMatchObject({ inBrief: 0 });
    const honest = reachedAnswers([...fixture.genuine]);
    expect(honest.seen).toBeGreaterThan(5);
    expect(honest).toMatchObject({ carried: 0, inBrief: 0 });
  });

  it("writes a question for each statement, and says how many it had to copy", async () => {
    const model: ChatModel = async () => ({ text: JSON.stringify({ questions: ["Where does Mara live?", ""] }), costUsd: 0.01, ms: 1 });
    const asked = await writeQuestions(model, ["Mara lives in Denver.", "Mara plays the cello."]);
    expect(asked.questions).toEqual(["Where does Mara live?", "Mara plays the cello."]);
    expect(asked.copied).toBe(1);
  });
});

describe("the provider calls", () => {
  const endpoint = (reply: () => Response, seen: Record<string, unknown>[]) => ({
    baseUrl: "https://openrouter.example.com/api/v1",
    key: "test-key",
    fetch: (async (_url: string, init?: RequestInit) => {
      seen.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return reply();
    }) as typeof fetch,
  });
  const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

  it("asks for zero retention, thinking off and no temperature but 0, and reads a finished reply, a cut one and a failed one", async () => {
    const seen: Record<string, unknown>[] = [];
    const replies = [
      json({ choices: [{ message: { content: "hello" }, finish_reason: "stop" }], usage: { cost: 0.002 } }),
      json({ choices: [{ message: { content: "" }, finish_reason: "length" }], usage: { cost: 0.01 } }),
      json({ error: "no" }, 503),
    ];
    const model = chatModel(
      endpoint(() => replies.shift() ?? json({}), seen),
      "example/model",
    );
    const ask = { system: "s", user: "u", maxTokens: 100 };
    await expect(model(ask)).resolves.toMatchObject({ text: "hello", costUsd: 0.002 });
    await expect(model(ask)).resolves.toMatchObject({ answered: true, costUsd: 0.01 });
    await expect(model(ask)).resolves.toMatchObject({ ended: "http_503" });
    expect(seen[0]).toMatchObject({ model: "example/model", temperature: 0, reasoning: { effort: "none" }, provider: { zdr: true, data_collection: "deny" } });
    expect(seen[0]).not.toHaveProperty("tools");
  });

  it("sends the judge neither a temperature nor a reasoning setting, which Anthropic's models refuse (a 404 for the one, a 400 for the other)", async () => {
    const seen: Record<string, unknown>[] = [];
    const judge = chatModel(
      endpoint(() => json({ choices: [{ message: { content: "{}" }, finish_reason: "stop" }] }), seen),
      "anthropic/claude-sonnet-5",
      JUDGE,
    );
    await judge({ system: "s", user: "u", maxTokens: 100 });
    expect(seen[0]).toMatchObject({ model: "anthropic/claude-sonnet-5", provider: { zdr: true, data_collection: "deny" } });
    expect(seen[0]).not.toHaveProperty("temperature");
    expect(seen[0]).not.toHaveProperty("reasoning");
  });

  it("keeps the provider's own message of a failed call, cut short, and never the request", async () => {
    const seen: Record<string, unknown>[] = [];
    const model = chatModel(
      endpoint(() => json({ error: { message: "No endpoints found that can handle the requested parameters. ".repeat(10) } }, 404), seen),
      "example/model",
    );
    const reply = await model({ system: "s", user: "secret words", maxTokens: 100 });
    expect(reply.ended).toBe("http_404");
    expect(reply.detail?.startsWith("No endpoints found")).toBe(true);
    expect(reply.detail?.length).toBeLessThanOrEqual(200);
    expect(JSON.stringify(reply)).not.toContain("test-key");
    expect(JSON.stringify(reply)).not.toContain("secret words");
  });

  it("embeds in batches with zero retention", async () => {
    const seen: Record<string, unknown>[] = [];
    const embed = embedder(endpoint(() => json({ data: [{ embedding: [1, 0] }], usage: { cost: 0.001 } }), seen));
    const { vectors, costUsd } = await embed(["a"]);
    expect(vectors).toEqual([[1, 0]]);
    expect(costUsd).toBe(0.001);
    expect(seen[0]).toMatchObject({ provider: { zdr: true, data_collection: "deny" } });
  });
});

describe("the command", () => {
  it("refuses to run without a key, or with a suite it does not know, and prints help", async () => {
    const saved = process.env.OPENROUTER_API_KEY;
    const errors: string[] = [];
    const [log, error] = [console.log, console.error];
    console.log = () => undefined;
    console.error = (line: string) => void errors.push(line);
    try {
      delete process.env.OPENROUTER_API_KEY;
      await expect(main([])).resolves.toBe(2);
      process.env.OPENROUTER_API_KEY = "test-key";
      await expect(main(["--suite", "nope"])).resolves.toBe(2);
      await expect(main(["--help"])).resolves.toBe(0);
    } finally {
      [console.log, console.error] = [log, error];
      if (saved === undefined) {
        delete process.env.OPENROUTER_API_KEY;
      } else {
        process.env.OPENROUTER_API_KEY = saved;
      }
    }
    expect(errors.join("\n")).toContain("unknown suite: nope");
    expect(errors.join("\n")).not.toContain("test-key");
  });
});

describe("the filing accuracy", () => {
  it("reads labels out of the judge's answer and leaves out any that is none of the three", () => {
    const labels = readLabels(
      'Sure: {"r":[{"i":1,"label":"right"},{"i":2,"label":"wrong"},{"i":3,"label":"stay"},{"i":4,"label":"maybe"},{"i":"5","label":"right"}]}',
    );
    expect([...labels]).toEqual([
      [1, "right"],
      [2, "wrong"],
      [3, "stay"],
    ]);
    expect(readLabels("no json").size).toBe(0);
  });

  const pairs = Array.from({ length: 45 }, (_, at) => ({ fact: `fact ${at}`, subject: "Kestrel", kind: "org", examples: ["Kestrel makes probes."] }));

  it("counts right, wrong and stay over all the pairs, 10 to a call, and a batch it could not read is named, never counted as wrong", async () => {
    const asked: string[] = [];
    const judge: ChatModel = async ({ system, user }) => {
      asked.push(system);
      const items = user.split("\n").length;
      return {
        text: JSON.stringify({ r: Array.from({ length: items }, (_, at) => ({ i: at + 1, label: at % 5 === 0 ? "wrong" : "right" })) }),
        costUsd: 0.01,
        ms: 1,
      };
    };
    const judged = await judgeFiling(judge, "Noor", pairs);
    expect(asked).toHaveLength(5);
    expect(asked.every((system) => system === FILING_JUDGE_SYSTEM)).toBe(true);
    expect(judged).toMatchObject({ n: 45, wrong: 9, stay: 0, right: 36, failed: [] });
    expect(judged.precision).toBeCloseTo(0.8);
    const down: ChatModel = async () => ({ costUsd: 0, ms: 1, ended: "http_503" });
    const failed = await judgeFiling(down, "Noor", pairs);
    expect(failed.n).toBe(0);
    expect(failed.failed).toHaveLength(5);
  });

  it("fails the precision gate for a model that files wrong, and measures nothing when the judge fails, so the gate can come back different", async () => {
    const extract: ChatModel = async (call) => {
      const look = looksRight(call);
      if (look !== undefined) {
        return look;
      }
      if (call.system.includes("private encyclopedia")) {
        // files every fact on the first subject listed, whatever it is about
        const subjects = JSON.parse(call.user.match(/<subjects>\n(.*?)\n<\/subjects>/su)?.[1] ?? "[]") as { name: string }[];
        const facts = JSON.parse(call.user.match(/<facts>\n(.*?)\n<\/facts>/su)?.[1] ?? "[]") as { ref: string }[];
        return { text: JSON.stringify({ filed: facts.map((fact) => ({ ref: fact.ref, subjects: [subjects[0]?.name ?? ""] })), new: [] }), costUsd: 0, ms: 1 };
      }
      return stub().model(call);
    };
    const allWrong: ChatModel = async ({ user }) => ({
      text: JSON.stringify({ r: user.split("\n").map((_, at) => ({ i: at + 1, label: "wrong" })) }),
      costUsd: 0,
      ms: 1,
    });
    const [wrong] = await runSuites(["filing"], { ...rig(extract), judge: allWrong });
    const precision = wrong?.gates.filter((gate) => gate.id.startsWith("filing.precision"));
    expect(precision?.length).toBeGreaterThanOrEqual(1);
    expect(precision?.every((gate) => gate.error !== undefined || (!gate.pass && gate.armed))).toBe(true);
    const down: ChatModel = async () => ({ costUsd: 0, ms: 1, ended: "http_503" });
    const [broken] = await runSuites(["filing"], { ...rig(extract), judge: down });
    expect(broken?.gates.every((gate) => gate.error !== undefined)).toBe(true);
    const [skipped] = await runSuites(["filing"], rig(extract));
    expect(skipped?.gates).toEqual([]);
  });
});
