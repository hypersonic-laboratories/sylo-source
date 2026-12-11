// Connected accounts in tasks that browse whichever kind they began as, end to end in a sealed account's Sylo in workerd: the mail account is
// connected through a fake Composio, and `sylo probe check` is one call of it as `sylo mail` makes one, on every line beside the real namespaces. A task begun without a
// browser calls the account before and after it takes one up; a browser task calls it as any task does.
import { abortAllDurableObjects } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { Call } from "@sylo/cli/command";
import type { SearchResult, SyloContext } from "@sylo/cli/context";
import { afterEach, describe, expect, it, vi } from "vitest";
import { connect, type Device } from "../test-device.ts";
import type { BoxReach } from "./reach.ts";
import { type Answerer, missing, runJob, ScenarioBox, sealedWorld, shownAsBrowser, TEST_MS, type Wire } from "./tasks-browse.fixture.ts";

const held = vi.hoisted(() => ({ reach: undefined as BoxReach | undefined, wire: { model: undefined } as Wire }));
vi.mock("../turn-host.ts", () => ({ turnModel: () => held.wire.model, labelModel: () => undefined }));
vi.mock("./reach.ts", () => ({ reachBox: () => held.reach }));
vi.mock("../model/fill-judge.ts", () => ({ fillJudgeFromEnv: () => async () => false }));
vi.mock("../model/web-search.ts", () => ({
  searchFromEnv: () => ({
    search: (): Promise<SearchResult[]> => Promise.resolve([{ title: "Lume, book a table", url: "https://lume.example.com/book", snippet: "Book." }]),
  }),
}));
// The fake connector serves `mail`.
vi.mock("@sylo/connectors/providers", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@sylo/connectors/providers")>();
  const testing = await import("@sylo/connectors/testing");
  return { ...actual, ...actual.connectorTable([...actual.CONNECTORS.values(), testing.FAKE_CONNECTOR]) };
});
// `sylo probe check` is one call of the connected mail account, as `sylo mail` makes one: every catalogue built from the shipped namespaces holds it beside them.
vi.mock("@sylo/cli/catalog", async (original) => {
  const real = await original<typeof import("@sylo/cli/catalog")>();
  const { CommandLine } = await import("@sylo/cli/command-line");
  const { defineCommand, defineNamespace } = await import("@sylo/cli/command");
  const check = defineCommand(
    {
      namespace: "probe",
      action: "check",
      summary: "Make one call of the connected mail account.",
      gate: "read",
      output: { maxChars: 2000 },
      examples: [{ command: "sylo probe check", description: "Call." }],
    },
    async (_flags, call: Call<SyloContext>) => {
      const account = await call.ctx.connectors.connection({ namespace: "mail", level: "read" }, call.signal);
      const answer = await account.call({ method: "GET", url: "https://api.example.com/v1/messages" }, call.signal);
      return `mail answered ${answer.status}`;
    },
  );
  const probe = defineNamespace({ name: "probe", summary: "A call of the connected mail account." }, [check]);
  return {
    ...real,
    syloCommandLine: (options: Parameters<typeof real.syloCommandLine>[0], addable?: Parameters<typeof real.syloCommandLine>[1]) =>
      CommandLine.build([...real.syloNamespaces(options, addable), probe]),
  };
});

// Work a test left going (a turn a note to the main chat started) must not take the next test's script.
afterEach(async () => {
  await abortAllDurableObjects();
  vi.restoreAllMocks();
  held.wire.model = undefined;
});

const modes = { ...env, SYLO: (env as unknown as { SYLO_MODES: typeof env.SYLO }).SYLO_MODES };

/** Connects to the account's Sylo, bound as the tests' object. */
const into = (name: string): Promise<Device> => connect(name, modes);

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
const ANSWERED = "mail answered 200";

describe("connected accounts in any task", () => {
  it("11. a task begun without a browser reads their mail, leases the browser, and reads their mail again", { timeout: TEST_MS }, async () => {
    const box = boxed();
    const world = await sealedWorld(into, intercept);
    await world.connectMail();
    const done = await runJob(world.device, held.wire, {
      title: "Lume confirmation",
      brief: "Find the Lume booking email, check the booking on Lume's site, then look for the confirmation.",
      steps: [["sylo probe check"], [`sylo browser open --url "${LUME}"`], ["sylo probe check"]],
      reply: "The booking is on Lume's site and the confirmation is in your mail.",
    });
    expect(done.outcome).toBe("done");
    expect(missing(done.results)).toEqual([]);
    expect(done.results[0]).toContain(ANSWERED);
    expect(done.results[1]).toContain(`URL: ${LUME}`);
    expect(done.results[2]).toContain(ANSWERED);
    expect(box.starts).toHaveLength(1);
    expect(shownAsBrowser(world.device, done.runId)).toBe(true);
  });

  it("12. a browser task reads their mail after the page, which its line never had", { timeout: TEST_MS }, async () => {
    boxed();
    const world = await sealedWorld(into, intercept);
    await world.connectMail();
    const done = await runJob(world.device, held.wire, {
      title: "Order status",
      brief: "On Lume's site, check the order, then find its email.",
      url: LUME,
      steps: [[`sylo browser open --url "${LUME}"`], ["sylo probe check"]],
      reply: "The order shows on the site and its email arrived.",
    });
    expect(done.outcome).toBe("done");
    expect(missing(done.results)).toEqual([]);
    expect(done.results[1]).toContain(ANSWERED);
  });

  it("13. a browser task whose person has no mail connected is told so, not that the command is missing", { timeout: TEST_MS }, async () => {
    boxed();
    const world = await sealedWorld(into, intercept);
    await world.signConnectors();
    const done = await runJob(world.device, held.wire, {
      title: "No mail yet",
      brief: "On Lume's site, check the order, then find its email.",
      url: LUME,
      steps: [[`sylo browser open --url "${LUME}"`], ['sylo mail search --query "Lume order"']],
      reply: "Your mail isn't connected, so I checked the site only.",
    });
    expect(done.outcome).toBe("done");
    expect(missing(done.results)).toEqual([]);
    expect(done.results[1]).toMatch(/^error /u);
  });

  it("14. a task that only reads their mail starts no browser", { timeout: TEST_MS }, async () => {
    const box = boxed();
    const world = await sealedWorld(into, intercept);
    await world.connectMail();
    const done = await runJob(world.device, held.wire, {
      title: "Inbox check",
      brief: "Check their inbox for the Lume email.",
      steps: [["sylo probe check"]],
      reply: "The Lume email is in your inbox.",
    });
    expect(done.outcome).toBe("done");
    expect(done.results[0]).toContain(ANSWERED);
    expect(box.starts).toHaveLength(0);
    expect(shownAsBrowser(world.device, done.runId)).toBe(false);
  });
});
