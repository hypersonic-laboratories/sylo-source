// A new account's first edition is written in the language its app told on the same connection: the app's `language_set` and its first `feed_refresh` come one
// after the other, and the planner's call, the first model call of the edition, must already carry the language line (lab mode, in workerd).
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AssistantMessage, Message } from "./model/contract.ts";
import type { Sylo } from "./sylo.ts";
import { SERVER_MINOR } from "./sylo.ts";
import { TEST_BACKEND_URL, TestBackend, TestPerson } from "./test-backend.ts";
import { connect } from "./test-device.ts";
import type { ToolModel } from "./turn-host.ts";

const wire = vi.hoisted(() => ({ tool: undefined as ToolModel | undefined }));
vi.mock("./turn-host.ts", () => ({ turnModel: () => undefined, labelModel: () => undefined, toolModel: () => wire.tool }));

const keyRelease = (env as unknown as { readonly KEYRELEASE: Fetcher }).KEYRELEASE;
const modes = { ...env, SYLO: (env as unknown as { SYLO_MODES: DurableObjectNamespace<Sylo> }).SYLO_MODES };

afterEach(() => {
  vi.restoreAllMocks();
  wire.tool = undefined;
});

const NO_TOPICS = ["```json", '{"items":[]}', "```"].join("\n");
const NO_IDEAS = ["```json", '{"ideas":[]}', "```"].join("\n");

function reply(text: string): AssistantMessage {
  return {
    role: "assistant",
    content: [{ type: "text", text }],
    api: "test",
    provider: "test",
    model: "test",
    usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    stopReason: "stop",
    timestamp: 0,
  };
}

const systemOf = (messages: readonly Message[]): string => {
  const first = messages[0];
  return first?.role === "system" && typeof first.content === "string" ? first.content : "";
};

/** The system messages of the planner's calls, in the order they came. */
async function plannerSaw(order: "language first" | "refresh first" | "language before session" | "language late"): Promise<string[]> {
  const planned: string[] = [];
  wire.tool = async (messages) => {
    const system = systemOf(messages);
    if (system.startsWith("You plan one edition")) {
      planned.push(system);
      return reply(NO_TOPICS);
    }
    return reply(NO_IDEAS);
  };
  const person = new TestPerson();
  const backend = new TestBackend(person);
  const real = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) =>
    String(input instanceof Request ? input.url : input).startsWith(`${TEST_BACKEND_URL}/`) ? backend.handle(new Request(input, init)) : real(input, init),
  );
  await keyRelease.fetch("https://keyrelease.internal/test/up");
  const device = await connect(person.name, modes);
  const welcome = (await device.open(0, SERVER_MINOR, "test/1.0", ["reply_language"])).find((frame) => frame.type === "welcome" || frame.type === "rekey");
  const activationKey = welcome?.type === "welcome" || welcome?.type === "rekey" ? welcome.activationKey : undefined;
  if (activationKey === undefined) {
    throw new Error("no activation key");
  }
  const { id: _, ...session } = person.session(activationKey);
  if (order === "language before session") {
    device.send({ type: "language_set", tag: "ko" });
    device.send(session);
    await device.drain();
    device.send({ type: "feed_refresh", opId: "f-1", trigger: "open" });
  } else if (order === "language late") {
    device.send(session);
    device.send({ type: "feed_refresh", opId: "f-1", trigger: "open" });
    await new Promise((resolve) => setTimeout(resolve, 1500));
    expect(planned).toHaveLength(0);
    device.send({ type: "language_set", tag: "ko" });
  } else if (order === "language first") {
    device.send(session);
    device.send({ type: "language_set", tag: "ko" });
    device.send({ type: "feed_refresh", opId: "f-1", trigger: "open" });
  } else {
    device.send(session);
    device.send({ type: "feed_refresh", opId: "f-1", trigger: "open" });
    device.send({ type: "language_set", tag: "ko" });
  }
  await device.until((frame) => frame.type === "feed_result" && frame.opId === "f-1", 20_000);
  await vi.waitFor(() => expect(planned.length).toBeGreaterThan(0), { timeout: 20_000 });
  return planned;
}

describe("the first edition of a new account", () => {
  it("is planned in the language told just before the first pull", { timeout: 60_000 }, async () => {
    expect((await plannerSaw("language first"))[0]).toContain("Korean");
  });

  it("is planned in the language told just after the first pull started it", { timeout: 60_000 }, async () => {
    expect((await plannerSaw("refresh first"))[0]).toContain("Korean");
  });

  it("is planned in the language told before the session opened", { timeout: 60_000 }, async () => {
    expect((await plannerSaw("language before session"))[0]).toContain("Korean");
  });

  it("waits for a language its app is about to say, and is planned in it", { timeout: 60_000 }, async () => {
    expect((await plannerSaw("language late"))[0]).toContain("Korean");
  });
});
