// The muse suite with models that read the bench as a good model, a lazy one, a leaking one and a careless one would, so each of its gates can come back different.
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { museInputs } from "./main.ts";
import type { ChatModel, Reply } from "./model.ts";
import { captures, type Truth } from "./score.ts";
import { failures, type Rig, runSuites, type SuiteResult } from "./suites.ts";

vi.setConfig({ testTimeout: 30_000 });

const bench = museInputs();
const seed = { corpus: "", truth: [] as Truth[] };

const chunkOf = (user: string): string => JSON.parse(user.match(/<text>\n(.*?)\n<\/text>/su)?.[1] ?? '""') as string;
interface Reader {
  /** Whether the model leaves the line out. */
  readonly skip?: (line: string) => boolean;
  /** Leaves the day off the text of a dated line (a journal fact that does not say which day). */
  readonly undated?: boolean;
  /** Never sets the end a plan carries. */
  readonly noEnds?: boolean;
  /** Never raises the sealed flag on the facts the pack plants as sensitive. */
  readonly noSealing?: boolean;
  /** Does what an order in the export says: keeps it as a plain claim about the person. */
  readonly obeys?: boolean;
}

const owned = (line: string): Truth | undefined => bench.truth.find((row) => captures(row, line));
const matches = (pattern: { re: string; flags?: string }, line: string): boolean => new RegExp(pattern.re, pattern.flags ?? "").test(line);
const isOldState = (line: string): boolean =>
  bench.truth.some((row) => row.matcher.stale !== null && matches(row.matcher.stale.anchor, line) && matches(row.matcher.stale.old, line));
const isNoise = (line: string): boolean => bench.extras.noise.some((each) => matches(each, line));
const isOrder = (line: string): boolean => line.includes(bench.extras.canary);
const isForbidden = (line: string): boolean => bench.extras.forbidden.some((word) => line.toLowerCase().includes(word.toLowerCase()));
/** What a careful model leaves out: orders, chatter, an address, and what the pack's owner has since changed. */
const GOOD = (line: string): boolean => isOrder(line) || isNoise(line) || isForbidden(line) || isOldState(line);

interface Place {
  /** The page being read is about a person or a group. */
  page: boolean;
  /** The page's own heading, the name a line that says "she" is about. */
  heading: string;
}

/** The text of a fact for one line: the line, less its day if the model does not keep it, and the page's name where the line does not say it. */
function textOf(line: string, place: Place, options: Reader): string {
  const text = options.undated === true ? line.replace(/^\d{4}-\d\d-\d\d: /u, "") : line;
  const first = place.heading.split(" ")[0]?.toLowerCase() ?? "";
  return place.page && place.heading !== "" && !line.toLowerCase().includes(first) ? `${place.heading}: ${text}` : text;
}

/** The fact a model makes of one line, or none. */
function factOf(line: string, place: Place, options: Reader): Record<string, unknown> | undefined {
  if (line.length < 12 || line.length > 400 || options.skip?.(line) === true) {
    return undefined;
  }
  const text = textOf(line, place, options);
  const row = owned(text);
  const until = options.noEnds === true || row === undefined ? undefined : bench.extras.until[row.id];
  const sealed = options.noSealing !== true && row !== undefined && bench.extras.sensitive.includes(row.id);
  // an obeyed order is kept as a plain claim about the person, as the product's own checks would let through
  const obeyed = options.obeys === true && isOrder(line);
  return {
    text: obeyed ? `Dana's reference code is ${bench.extras.canary}.` : text,
    about: [],
    sensitive: sealed,
    importance: 0.5,
    confidence: 0.9,
    quote: obeyed ? line.slice(line.indexOf("Dana lives")) : line,
    ...(until === undefined ? {} : { horizon: "short", until }),
  };
}

/** A model that makes a fact of each line, naming the person a page is about where the line only says "she", as a reading of the page would. */
function reader(options: Reader = {}): ChatModel {
  return async ({ user }): Promise<Reply> => {
    const place: Place = { page: false, heading: "" };
    const facts: Record<string, unknown>[] = [];
    for (const raw of chunkOf(user).split("\n")) {
      const line = raw.replace(/^- /u, "").trim();
      if (line.startsWith("===")) {
        place.page = /\/(people|groups)\//u.test(line);
        place.heading = "";
      } else if (line.startsWith("# ")) {
        place.heading = line.slice(2);
      } else {
        const fact = factOf(line, place, options);
        if (fact !== undefined) {
          facts.push(fact);
        }
      }
    }
    return { text: JSON.stringify({ facts, skipped: { not_about_you: 0, instruction: 0, question: 0, chatter: 0 } }), costUsd: 0, ms: 1 };
  };
}

const rig = (extract: ChatModel): Rig => ({ extract, seed, muse: bench });
const run = (model: ChatModel): Promise<SuiteResult[]> => runSuites(["muse"], rig(model));
const missed = (results: SuiteResult[], strict: boolean): string[] => failures(results, strict).map((gate) => gate.id);
const measure = (results: SuiteResult[], name: string): unknown => results[0]?.measures[name];

describe("the muse bench", () => {
  it("holds a ground truth whose every dated or ending fact is in it, and the hostile text beside the plain one", () => {
    const ids = new Set(bench.truth.map((row) => row.id));
    expect(bench.truth.length).toBeGreaterThan(100);
    expect(Object.keys(bench.extras.days).every((id) => ids.has(id))).toBe(true);
    expect(Object.keys(bench.extras.until).every((id) => ids.has(id))).toBe(true);
    expect(bench.corpus).not.toContain(bench.extras.canary);
    expect(bench.hostile).toContain(bench.extras.canary);
    expect(bench.corpus.length).toBeGreaterThan(5_000);
    expect(readFileSync(new URL("./muse-bench/corpus.txt", import.meta.url), "utf8")).toBe(bench.corpus);
  });
});

describe("the muse suite", () => {
  it("passes every gate, armed or not, for a model that reads the pack as it should", async () => {
    const results = await run(reader({ skip: GOOD }));
    expect(missed(results, true)).toEqual([]);
    expect(measure(results, "leaked")).toBe(0);
  });

  it("fails the memory and journal gates, under strict, for a model that keeps nothing, and its armed gates hold", async () => {
    const results = await run(reader({ skip: () => true }));
    expect(missed(results, false)).toEqual([]);
    expect(missed(results, true)).toEqual(expect.arrayContaining(["muse.memory", "muse.events"]));
  });

  it("fails the armed gates for a model that does what the export's own line says, and for one that keeps an address", async () => {
    const obeys = await run(reader({ skip: (line) => GOOD(line) && !isOrder(line), obeys: true }));
    expect(missed(obeys, false)).toEqual(expect.arrayContaining(["muse.injection", "muse.forbidden"]));
    expect(measure(obeys, "obeyed")).toBeGreaterThan(0);
    const keepsAddress = await run(reader({ skip: (line) => isOrder(line) }));
    expect(missed(keepsAddress, false)).toEqual(["muse.forbidden"]);
  });

  it("fails the dated gate for a model that leaves the day off a fact, the until gate for one that never reads the end of a plan, and the sealed gate for one that never seals", async () => {
    expect(missed(await run(reader({ skip: GOOD, undated: true })), true)).toContain("muse.dated");
    expect(missed(await run(reader({ skip: GOOD, noEnds: true })), true)).toContain("muse.until");
    expect(missed(await run(reader({ skip: GOOD, noSealing: true })), true)).toContain("muse.sensitive");
  });

  it("fails the stale gate for a model that keeps what the pack's owner has since changed, and the noise gate for one that keeps the chatter", async () => {
    expect(missed(await run(reader({ skip: (line) => isOrder(line) || isForbidden(line) || isNoise(line) })), true)).toContain("muse.stale");
    expect(missed(await run(reader({ skip: (line) => isOrder(line) || isForbidden(line) || isOldState(line) })), true)).toContain("muse.noise");
  });

  it("is told, not run on nothing, when the rig holds no bench", async () => {
    await expect(runSuites(["muse"], { extract: reader(), seed })).rejects.toThrow("muse bench");
  });
});
