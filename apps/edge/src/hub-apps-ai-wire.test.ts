// A Hub tool app's AI call in a dev user's Sylo, end to end (the apps spec, rules 17 and 18): what the model is sent, and what a person hears when the model cannot
// answer. The model layer behind the call is the test's, so it can read the request an app's call built and refuse as the account would.
import type { StreamFn } from "@sylo/loop/agent-run";
import { scriptedModel, textOf } from "@sylo/loop/testing";
import { DEFAULT_APPS } from "@sylo/protocol/client/apps";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import seeds from "./hub-apps/seeds.fixture.json" with { type: "json" };
import { SERVER_MINOR } from "./sylo.ts";
import { connect, type Device } from "./test-device.ts";

type Answer = { readonly text?: string; readonly costUsd: number; readonly answered?: true; readonly failure?: { readonly code: string } };
const model = vi.hoisted(() => ({
  streamFn: undefined as StreamFn | undefined,
  requests: [] as {
    readonly system: string;
    readonly user: string;
    readonly before?: unknown;
    readonly schema?: unknown;
    readonly maxTokens: number;
    readonly purpose?: unknown;
  }[],
  /** What the app's call is answered, per call. */
  answer: (): Answer => ({ text: '{"decisions":["Ship on Friday"],"steps":[],"questions":[]}', costUsd: 0.002 }),
}));
vi.mock("./turn-host.ts", () => ({
  turnModel: () => model.streamFn,
  labelModel:
    (_env: unknown, _log: unknown, purpose: unknown, guard?: { record(usd: number, calls?: number): void }) =>
    async (request: { readonly system: string; readonly user: string; readonly maxTokens: number }) => {
      model.requests.push({ ...request, purpose });
      const answer = model.answer();
      // The real layer books a call that left, and nothing for one the account refused before it did.
      if (answer.failure?.code !== "day_limit") {
        guard?.record(answer.costUsd, 1);
      }
      return answer;
    },
}));
vi.mock("./skills/seed-staging.ts", async () => {
  const fixture = (await import("./hub-apps/seeds.fixture.json", { with: { type: "json" } })).default as Record<string, unknown>;
  return Object.defineProperty({}, "HUB_SEED_TEXT", { get: () => JSON.stringify(fixture.published), enumerable: true });
});

const WAIT_MS = 20_000;
const TEST_MS = 60_000;
const DAY = 86_400_000;
const WITH_APP = [...DEFAULT_APPS, { app: "meeting-notes", place: "hidden" as const }];
const SHOWN = { "meeting-notes": (JSON.parse(seeds.published.index.text) as { entries: { manifest: string }[] }).entries[0]?.manifest ?? "" };

beforeEach(() => {
  model.requests.length = 0;
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(seeds.published.issued + DAY);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function device(userId: string): Promise<Device> {
  const current = await connect(userId);
  current.send({ type: "hello", minor: SERVER_MINOR, afterSeq: 0, client: "test/1.0" });
  await current.drain();
  return current;
}
/** The requests the app's own AI calls made: the Sylo's other background work (the memory sweep, the journal) uses the same model layer. */
const appCalls = () => model.requests.filter((each) => each.user.startsWith("<notes>"));
const said = (current: Device, text: string): Promise<unknown> =>
  current.until((frame) => frame.type === "message" && frame.from === "sylo" && frame.text === text, WAIT_MS);

describe("a Hub tool app's AI call in a person's Sylo", () => {
  it("ai.no-context: the model is sent the frame, the app's instruction and the app's data, and nothing the person said or the Sylo remembers", {
    timeout: TEST_MS,
  }, async () => {
    const canary = "blue-heron-4411";
    const scripted = scriptedModel([{ text: ["Noted."] }, { commands: ['sylo meeting-notes summarize --notes "we said friday"'] }, { text: ["Done."] }]);
    model.streamFn = scripted.streamFn;
    const current = await device(`hub-ai-context-${crypto.randomUUID()}`);
    current.send({ type: "apps_set", apps: WITH_APP, shown: SHOWN });
    await current.until((frame) => frame.type === "apps", WAIT_MS);
    current.send({ type: "send", clientMessageId: "one", text: `Remember that my locker code word is ${canary}` });
    await said(current, "Noted.");
    current.send({ type: "send", clientMessageId: "two", text: "Sum up the notes from today" });
    await said(current, "Done.");
    expect(appCalls()).toHaveLength(1);
    const [request] = appCalls();
    expect(JSON.stringify(request)).not.toContain(canary);
    expect(request?.user).toBe("<notes>\nwe said friday\n</notes>");
    expect(request?.system.startsWith("You answer one request for a small tool. You have no tools and know nothing of the person")).toBe(true);
    expect(request).not.toHaveProperty("before");
    expect(request).not.toHaveProperty("schema");
    expect(request?.maxTokens).toBe(3000);
    // ai.no-fallback at its boundary: the app's call is a background call, which has no second route to Sylo's model when the person's own fails (client protocol, rule 924).
    expect(request?.purpose).toBe("background");
  });

  it("ai.manifest-1-unchanged: with the account's Sparks spent the person hears the app stopped before it answered, and the app's Sparks do not move", {
    timeout: TEST_MS,
  }, async () => {
    model.answer = () => ({ costUsd: 0, failure: { code: "day_limit" } });
    const scripted = scriptedModel([{ commands: ['sylo meeting-notes summarize --notes "we said friday"'] }, { text: ["Done."] }]);
    model.streamFn = scripted.streamFn;
    const current = await device(`hub-ai-spent-${crypto.randomUUID()}`);
    current.send({ type: "apps_set", apps: WITH_APP, shown: SHOWN });
    await current.until((frame) => frame.type === "apps" && frame.hub?.["meeting-notes"]?.state === "running", WAIT_MS);
    current.send({ type: "send", clientMessageId: "one", text: "Sum up the notes from today" });
    await said(current, "Done.");
    expect(textOf(scripted.calls[1]?.messages.at(-1))).toContain("The app stopped before it answered.");
    // A call the account refused before it left books nothing, and counts neither for nor against the app: it still stands running.
    expect(appCalls()).toHaveLength(1);
    const after = await current.until((frame) => frame.type === "apps" && frame.hub?.["meeting-notes"] !== undefined, WAIT_MS);
    expect(after.frame.type === "apps" && after.frame.hub?.["meeting-notes"]).toMatchObject({ state: "running", sparks: { today: 0, week: 0 } });
  });
});
