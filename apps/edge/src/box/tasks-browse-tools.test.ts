// The rest of a task's tools in tasks that browse whichever kind they began as, end to end in a sealed account's Sylo in workerd: a browser task
// writes to the main chat, finds a skill and reads every list a task reads; the line is one line, whichever kind a task began as; and a task that leased the browser
// gives its place back when it ends, so the next browser task gets it.
import { abortAllDurableObjects } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { SearchResult } from "@sylo/cli/context";
import { afterEach, describe, expect, it, vi } from "vitest";
import { connect, type Device } from "../test-device.ts";
import type { BoxReach } from "./reach.ts";
import { type Answerer, framesOf, missing, runJob, ScenarioBox, sealedWorld, TEST_MS, type Wire } from "./tasks-browse.fixture.ts";

const held = vi.hoisted(() => ({ reach: undefined as BoxReach | undefined, wire: { model: undefined } as Wire }));
vi.mock("../turn-host.ts", () => ({ turnModel: () => held.wire.model, labelModel: () => undefined }));
vi.mock("./reach.ts", () => ({ reachBox: () => held.reach }));
vi.mock("../model/fill-judge.ts", () => ({ fillJudgeFromEnv: () => async () => false }));
vi.mock("../model/web-search.ts", () => ({
  searchFromEnv: () => ({
    search: (): Promise<SearchResult[]> => Promise.resolve([{ title: "Lume, book a table", url: "https://lume.example.com/book", snippet: "Book." }]),
  }),
}));

// Work a test left going (a turn a note to the main chat started) must not take the next test's script.
afterEach(async () => {
  await abortAllDurableObjects();
  vi.restoreAllMocks();
  held.wire.model = undefined;
});

const modes = { ...env, SYLO: (env as unknown as { SYLO_MODES: typeof env.SYLO }).SYLO_MODES };

/** Connects to the account's Sylo in lab, or in the default mode. */
const into =
  (mode: "lab" | "default") =>
  (name: string): Promise<Device> => {
    return connect(name, mode === "lab" ? modes : env);
  };

/** Puts `answer` in front of the global fetch for this test: what it does not answer goes on. */
function intercept(answer: Answerer): void {
  const real = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const request = new Request(input, init);
    return (await answer(request, typeof init?.body === "string" ? init.body : undefined)) ?? real(input, init);
  });
}

function boxed(): ScenarioBox {
  const box = new ScenarioBox();
  held.reach = { platform: box };
  return box;
}

const LUME = "https://lume.example.com/book";

describe("lab: a browser task's other tools", () => {
  it("21. tells the main chat what it found, which a browser task's line had only in part", { timeout: TEST_MS }, async () => {
    boxed();
    const world = await sealedWorld(into("lab"), intercept);
    const done = await runJob(world.device, held.wire, {
      title: "Lume for the chat",
      brief: "Check Lume's page and tell the main chat the table times.",
      url: LUME,
      steps: [[`sylo browser open --url "${LUME}"`], ['sylo chat send --to main --text "Lume has tables at 8pm for two."']],
      reply: "Lume has tables at 8pm; I told the main chat.",
    });
    expect(done.outcome).toBe("done");
    expect(missing(done.results)).toEqual([]);
    expect(done.results[1]).not.toMatch(/^error /u);
    expect(framesOf(world.device).some((frame) => frame.type === "message" && frame.text.includes("Lume has tables at 8pm for two."))).toBe(true);
  });

  it("22. finds the skill for a booking it is part way through", { timeout: TEST_MS }, async () => {
    boxed();
    const world = await sealedWorld(into("lab"), intercept);
    const done = await runJob(world.device, held.wire, {
      title: "Lume booking skill",
      brief: "Book Lume for Friday, following the booking skill if there is one.",
      url: LUME,
      steps: [[`sylo browser open --url "${LUME}"`], ['sylo skill search --query "book a restaurant table"']],
      reply: "I found the booking steps and Lume's page.",
    });
    expect(done.outcome).toBe("done");
    expect(missing(done.results)).toEqual([]);
    expect(done.results[1]).not.toMatch(/^error /u);
  });

  it("23. reads their to-dos, reminders, routines, details and notes before it fills the form", { timeout: TEST_MS }, async () => {
    boxed();
    const world = await sealedWorld(into("lab"), intercept);
    await world.signConnectors();
    const reads = ["sylo todo list", "sylo remind list", "sylo schedule list", "sylo details list", 'sylo note search --query "Lume"'];
    const done = await runJob(world.device, held.wire, {
      title: "Lume form",
      brief: "Fill in Lume's booking form with what you know of me.",
      url: LUME,
      steps: [[`sylo browser open --url "${LUME}"`], reads],
      reply: "I filled what I know; your name was missing.",
    });
    expect(done.outcome).toBe("done");
    expect(missing(done.results)).toEqual([]);
    expect(done.results.slice(1)).toHaveLength(reads.length);
    expect(done.results.slice(1).filter((result) => /^error /u.test(result))).toEqual([]);
  });
});

describe("lab: one line for every task", () => {
  it("24. a task begun without a browser and a browser task have the same namespaces, sylo browser and sylo mail among them", {
    timeout: TEST_MS,
  }, async () => {
    boxed();
    const world = await sealedWorld(into("lab"), intercept);
    const plain = await runJob(world.device, held.wire, {
      title: "Plain help",
      brief: "List what you can do.",
      steps: [["sylo help"]],
      reply: "Listed.",
    });
    const browser = await runJob(world.device, held.wire, {
      title: "Browser help",
      brief: "On Lume's page, list what you can do.",
      url: LUME,
      steps: [["sylo help"]],
      reply: "Listed.",
    });
    // The namespaces each lists in `sylo help`: a browser task's `sylo task` is its own (read, ask, step, finish), under the same name.
    const names = (index: string | undefined): string[] => [...(index ?? "").matchAll(/^ {2}([a-z-]+): /gmu)].map((match) => match[1] ?? "");
    const listed = names(plain.results[0]);
    expect(listed).toContain("browser");
    expect(listed).toContain("mail");
    expect(names(browser.results[0])).toEqual(listed);
  });

  it("25. a task that leased the browser gives its place back when it ends: the next browser task gets the browser", { timeout: TEST_MS }, async () => {
    const box = boxed();
    const world = await sealedWorld(into("lab"), intercept);
    const first = await runJob(world.device, held.wire, {
      title: "First look",
      brief: "Find Lume and look at its page.",
      steps: [['sylo web search --query "Lume"'], [`sylo browser open --url "${LUME}"`]],
      reply: "Lume's page lists tables at 8.",
    });
    expect(first.outcome).toBe("done");
    // This box takes one task at once (it speaks no windows): a place the first kept would hold the next one queued until the test gave up.
    const next = await runJob(world.device, held.wire, {
      title: "Second look",
      brief: "Look at Lume's page again.",
      url: LUME,
      steps: [[`sylo browser open --url "${LUME}"`]],
      reply: "Still tables at 8.",
    });
    expect(next.outcome).toBe("done");
    expect(missing([...first.results, ...next.results])).toEqual([]);
    expect(box.ops().filter((op) => op === "open").length).toBeGreaterThanOrEqual(2);
  });
});
