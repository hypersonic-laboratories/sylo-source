// Pages `sylo web read` reads in the box, in workerd. A person's Sylo reads a page whose text its scripts draw: the plain fetch finds a shell,
// the box comes up for the read on a fake platform, with no logins asked for or saved, and a fake broker behind the real connection answers
// the read. Then the reads' own rules against a fake box life: a box that can't come up, one still starting, and a read that never waits
// behind a task's call longer than its budget.
import { env } from "cloudflare:workers";
import { NEEDS_BROWSER } from "@sylo/cli/context";
import type { StreamFn } from "@sylo/loop/agent-run";
import type { Work } from "@sylo/loop/hosts";
import { scriptedModel, textOf } from "@sylo/loop/testing";
import { BOX_PORT } from "@sylo/protocol/box/ops";
import type { ClientFrame, ServerFrame } from "@sylo/protocol/client/frames";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BoxBridge, type BoxPort } from "../box-host.ts";
import { syloStub } from "../sylo.ts";
import { TEST_BACKEND_URL, TestBackend, TestPerson } from "../test-backend.ts";
import { connect } from "../test-device.ts";
import { BOARD_READ, BOARD_SHELL, BOARD_URL, FakeBox, FakeBroker } from "./fake-box.fixture.ts";
import type { BoxStatus } from "./life.ts";
import type { BoxEndpoint } from "./platform.ts";
import type { BoxReach } from "./reach.ts";
import { BoxReads } from "./reads.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined }));
vi.mock("../turn-host.ts", () => ({ turnModel: () => model.streamFn, labelModel: () => undefined }));
// The test pool runs no container: each Sylo here reaches the fake platform below.
const held = vi.hoisted(() => ({ reach: undefined as BoxReach | undefined }));
vi.mock("./reach.ts", () => ({ reachBox: () => held.reach }));

const WAIT_MS = 20_000;
const APP = BOARD_URL;
const SHELL = BOARD_SHELL;
const READ = BOARD_READ;
const RUN = new AbortController().signal;

let logged: string[] = [];

afterEach(() => {
  vi.restoreAllMocks();
});

// The backend at its address, the app's shell at its own, and what the Worker logs.
function serve(backend: TestBackend): void {
  const real = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url.startsWith(`${TEST_BACKEND_URL}/`)) {
      return backend.handle(new Request(input, init));
    }
    return url === APP ? new Response(SHELL, { headers: { "content-type": "text/html; charset=utf-8" } }) : real(input, init);
  });
  logged = [];
  // biome-ignore lint/suspicious/noConsole: the test reads what the Worker logged.
  const log = console.log;
  vi.spyOn(console, "log").mockImplementation((...lines: unknown[]) => {
    logged.push(lines.map(String).join(" "));
    log(...lines);
  });
}

function activationKeyOf(frames: readonly ServerFrame[]): string {
  const found = frames.find((frame) => frame.type === "welcome" || frame.type === "rekey");
  const key = found?.type === "welcome" || found?.type === "rekey" ? found.activationKey : undefined;
  if (key === undefined) {
    throw new Error("no activation key");
  }
  return key;
}

function sessionOf(person: TestPerson, activationKey: string): ClientFrame {
  const { id: _, ...frame } = person.session(activationKey);
  return frame;
}

/** The loop fences what a page read handed the model (`fence-outside.ts`); this test is about the text inside, so the two marker lines are taken off. */
const unfenced = (body: string): string =>
  body.replace(/^\[outside content [0-9a-f]+ from [^\n]*\]\n/u, "").replace(/\n\[end of outside content [0-9a-f]+\]$/u, "");

describe("a page read in the box from the conversation", () => {
  it(
    "starts the box for a shell's page, reads it in the box, and neither asks for nor saves the person's logins",
    async () => {
      const person = new TestPerson(["connectors", "conversation", "core", "profile"]);
      const backend = new TestBackend(person);
      serve(backend);
      const box = new FakeBox();
      held.reach = { platform: box };
      const conversation = scriptedModel([{ commands: [`sylo web read --url ${APP}`] }, { text: ["Three hedgehogs were seen tonight."] }]);
      model.streamFn = conversation.streamFn;
      const device = await connect(person.name);
      device.send(sessionOf(person, activationKeyOf(await device.open(0, 29))));
      await device.drain();

      device.send({ type: "send", clientMessageId: "m-1", text: "What does my hedgehog board say?" });
      await vi.waitFor(() => expect(conversation.calls).toHaveLength(2), { timeout: WAIT_MS });
      const results = (conversation.calls[1]?.messages ?? []).filter((message) => message.role === "toolResult").map(textOf);
      expect(unfenced(results.at(-1) ?? "")).toBe(
        [
          "Title: Hedgehog board",
          `Address: ${APP}`,
          "Read in a browser, as the page shows its text only there.",
          "",
          "Hedgehog board",
          "Three hedgehogs seen tonight.",
          "Garden | 2",
        ].join("\n"),
      );
      expect(box.starts).toHaveLength(1);
      const [broker] = box.brokers;
      expect(broker?.ops()).toEqual(["health", "read"]);
      expect(broker?.calls[1]?.args).toEqual({ url: APP });
      expect(broker?.calls[1]?.budgetMs).toBeLessThanOrEqual(30_000);
      expect(broker?.calls[1]?.origin).toBe("turn");

      // The box parks on its idle tail with nothing saved: no task held it, so it holds none of the person's logins.
      const stub = syloStub(env, person.name);
      expect(await stub.boxForDev(person.name, "check")).toMatchObject({ box: { state: "running", held: "idle" } });
      expect(await stub.boxForDev(person.name, "stop")).toMatchObject({ box: { state: "none" } });
      expect(broker?.ops()).toEqual(["health", "read"]);
      expect(device.arrivals.some(({ frame }) => frame.type === "intent_request")).toBe(false);
      expect(backend.blobs.size).toBe(0);
      // Logs name no page.
      expect(logged.join("\n")).toContain("box.read");
      expect(logged.join("\n")).not.toContain("app.example.com");
    },
    WAIT_MS * 2,
  );
});

/** A box's life as a read sees it: a status once asked, or never, and each read it was asked for, by the app whose task read (`undefined`: the person's own turn). */
function life(status: BoxStatus | undefined, asked: (string | undefined)[] = []): { readStarted(app?: string): Promise<BoxStatus> } {
  return {
    readStarted: (app) => {
      asked.push(app);
      return status === undefined ? new Promise(() => undefined) : Promise.resolve(status);
    },
  };
}

const RUNNING: BoxStatus = { state: "running", platform: "container", held: "idle", startedAt: 0, image: "sha256:dddd" };

/** A box that runs, its broker reached through the real bridge. */
function runningBox(): { readonly broker: FakeBroker; readonly bridge: BoxBridge } {
  const start = "AAAAAAAAAAAAAAAAAAAAAA";
  const broker = new FakeBroker(start);
  const endpoint: BoxEndpoint = {
    start,
    secret: "never read by the bridge",
    port: BOX_PORT,
    fetch: () => Promise.reject(new Error("the bridge only upgrades")),
    upgrade: async () => broker.accept(),
  };
  const port: BoxPort = { endpoint: () => endpoint };
  const kept = new Map<string, unknown>();
  const kv = { get: (key: string) => kept.get(key), put: (key: string, value: unknown) => void kept.set(key, value) };
  return { broker, bridge: new BoxBridge({ port, kv, keysHeld: () => true, log: () => undefined }) };
}

function reads(parts: {
  readonly status: BoxStatus | undefined;
  readonly bridge?: BoxBridge;
  readonly budgetMs?: number;
  readonly logs?: string[];
  readonly asked?: (string | undefined)[];
  readonly work?: { readonly runId: string; readonly app?: string };
}) {
  const bridge = parts.bridge ?? runningBox().bridge;
  return new BoxReads({
    box: life(parts.status, parts.asked),
    bridge,
    log: (event, fields) => parts.logs?.push(`${event} ${JSON.stringify(fields)}`),
    now: () => Date.now(),
    startWaitMs: 200,
    ...(parts.budgetMs === undefined ? {} : { budgetMs: parts.budgetMs }),
  }).reads(parts.work === undefined ? { origin: "turn", sliceEndsAt: () => undefined } : { origin: "task", work: parts.work, sliceEndsAt: () => undefined });
}

describe("a read's box", () => {
  it("says the browser couldn't be started, isn't here, or is still starting, leaving where the page goes instead to sylo web read", async () => {
    await expect(reads({ status: { state: "failed", code: "unhealthy" } }).read(APP, { signal: RUN })).rejects.toHaveProperty("error", {
      code: "browser_unreachable",
      message: "The browser couldn't be started, so the page wasn't read.",
    });
    await expect(reads({ status: { state: "unavailable", reason: "no_image" } }).read(APP, { signal: RUN })).rejects.toHaveProperty("error", NEEDS_BROWSER);
    await expect(reads({ status: undefined }).read(APP, { signal: RUN })).rejects.toHaveProperty("error", {
      code: "unavailable",
      message: "The browser is still starting, so the page wasn't read.",
    });
  });

  it(
    "never waits behind a task's call longer than its budget, and never reaches the box after it",
    async () => {
      const { broker, bridge } = runningBox();
      broker.hold = "observe";
      const task: Work = { id: "run-1", origin: "task", sliceEndsAt: () => undefined, asking: () => undefined };
      const observing = bridge.browser(task).call({ op: "observe", args: {} }, { signal: RUN });
      await vi.waitFor(() => expect(broker.ops()).toEqual(["health", "observe"]));
      const logs: string[] = [];
      const startedAt = Date.now();
      await expect(reads({ status: RUNNING, bridge, budgetMs: 1000, logs }).read(APP, { signal: RUN })).rejects.toHaveProperty("error", {
        code: "unavailable",
        message: "The browser was busy with a task, so the page wasn't read.",
      });
      expect(Date.now() - startedAt).toBeLessThan(10_000);
      broker.release();
      await observing;
      expect(broker.ops()).toEqual(["health", "observe"]);
      expect(logs.at(-1)).toMatch(/^box\.read \{"outcome":"busy","ms":\d+\}$/);
    },
    WAIT_MS,
  );

  it("passes the box's answer on, and logs no address", async () => {
    const { broker, bridge } = runningBox();
    const logs: string[] = [];
    expect(await reads({ status: RUNNING, bridge, logs }).read(APP, { signal: RUN })).toEqual({ outcome: "done", text: JSON.stringify(READ) });
    expect(broker.ops()).toEqual(["health", "read"]);
    expect(logs.join("\n")).not.toContain("app.example.com");
  });

  it("asks the box for each read as the app whose task reads, and as the person for a turn's, so the box keeps the read as that reader's hold", async () => {
    const asked: (string | undefined)[] = [];
    await reads({ status: RUNNING, asked, work: { runId: "run-1", app: "notes" } }).read(APP, { signal: RUN });
    await reads({ status: RUNNING, asked }).read(APP, { signal: RUN });
    await reads({ status: RUNNING, asked, work: { runId: "run-2" } }).read(APP, { signal: RUN });
    expect(asked).toEqual(["notes", undefined, undefined]);
  });
});
