// Searching the older chats while diagnostic traces are on (client protocol, rule 649), in workerd: the traces' cutoff covers only the latest
// messages a turn is given, so a search that hands the model an older message that may quote a sensitive fact marks the turn as having read one, and one of work that read Personal Info covers its trace.

import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { SyloCrypto } from "@sylo/crypto";
import cryptoModule from "@sylo/crypto/sylo_crypto.wasm";
import type { StreamFn } from "@sylo/loop/agent-run";
import { INDEX_DIM } from "@sylo/loop/memory-index";
import { readingModel } from "@sylo/loop/testing";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { CHAT_SEARCH_MINOR, type ClientFrame, type ServerFrame } from "@sylo/protocol/client/frames";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Embedder } from "./model/embed.ts";
import type { Sylo } from "./sylo.ts";
import { TEST_BACKEND_URL, TestBackend, TestPerson } from "./test-backend.ts";
import { connect, type Device } from "./test-device.ts";

const wire = vi.hoisted(() => ({ model: undefined as StreamFn | undefined, embedder: undefined as Embedder | undefined }));
vi.mock("./turn-host.ts", () => ({ turnModel: () => wire.model, labelModel: () => undefined }));
vi.mock("./model/embed.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./model/embed.ts")>()),
  embedderFromEnv: () => wire.embedder,
}));

afterEach(() => {
  vi.restoreAllMocks();
  wire.embedder = undefined;
});

const core = SyloCrypto.instantiate(cryptoModule, { environment: "local" });
// vitest.main.ts's DebugSylo reads these as it starts: a team trace key, and the accounts it keeps traces for.
(globalThis as { debugTeamRecipient?: string }).debugTeamRecipient = encodeBase64url(core.createTraceKey().public);
const debugging = { ...env, SYLO: (env as unknown as { SYLO_DEBUG: typeof env.SYLO }).SYLO_DEBUG };

function embedder(): Embedder {
  return {
    model: "fake/words",
    embed: (texts) => {
      const vectors = texts.map((text) => {
        const vector = new Float32Array(INDEX_DIM);
        for (const word of text.toLowerCase().match(/[a-z]{3,}/gu) ?? []) {
          let hash = 7;
          for (const char of word) {
            hash = (hash * 31 + char.charCodeAt(0)) % INDEX_DIM;
          }
          vector[hash] = (vector[hash] ?? 0) + 1;
        }
        return vector;
      });
      return Promise.resolve({ vectors, tokens: texts.length, costUsd: 0.000001 });
    },
  };
}

function activationKeyOf(frames: readonly ServerFrame[]): string {
  const found = frames.find((frame) => frame.type === "welcome" || frame.type === "rekey");
  const key = found?.type === "welcome" || found?.type === "rekey" ? found.activationKey : undefined;
  if (key === undefined) {
    throw new Error("no activation key");
  }
  return key;
}

/** A traced account with its messages indexed, the first about a beagle. */
async function opened(): Promise<{ person: TestPerson; device: Device; stub: DurableObjectStub<Sylo> }> {
  const person = new TestPerson();
  (globalThis as { debugAccounts?: string }).debugAccounts = encodeBase64url(person.account);
  const backend = new TestBackend(person);
  const real = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
    const request = new Request(input, init);
    return request.url.startsWith(`${TEST_BACKEND_URL}/`) ? backend.handle(request) : real(input, init);
  });
  wire.embedder = embedder();
  const device = await connect(person.name, debugging);
  const opening = await device.open(0, CHAT_SEARCH_MINOR);
  const { id: _, ...session } = person.session(activationKeyOf(opening));
  device.send(session as ClientFrame);
  await device.drain();
  // The messages are answered, so no turn is still due when the pass comes; a pass that gives way comes again on the next alarm.
  wire.model = readingModel(() => ({ text: ["Noted."] })).streamFn;
  const texts = ["we adopted a beagle named Biscuit from the shelter", "dinner at eight", "the flat is on Lamar street"];
  device.send(...texts.map((text, at) => ({ type: "send" as const, clientMessageId: `c-${at}`, text })));
  await device.until((frame) => frame.type === "message" && frame.from === "sylo" && frame.text.includes("Noted."));
  await device.drain();
  const stub = debugging.SYLO.get(debugging.SYLO.idFromName(person.name));
  await vi.waitFor(
    async () => {
      await runInDurableObject(stub, async (instance, state) => {
        state.storage.kv.put("memory-index.due", 1);
        await (instance as Sylo).alarm();
      });
      const indexed = await runInDurableObject(stub, (_instance, state) => Number(state.storage.sql.exec("SELECT COUNT(*) AS n FROM memory_messages").one().n));
      expect(indexed).toBe(texts.length + 1);
    },
    { timeout: 10_000, interval: 250 },
  );
  return { person, device, stub };
}

/** Asks the model to look for the beagle in the chats; resolves with the turns that were marked as having read a sensitive fact. */
async function searched(device: Device, stub: DurableObjectStub<Sylo>): Promise<string[]> {
  wire.model = readingModel((_results, call) =>
    call === 1 ? { commands: ['sylo note search --query "beagle shelter" --in chats'] } : { text: ["Found it."] },
  ).streamFn;
  device.send({ type: "send", clientMessageId: "ask-1", text: "which dog did we get?" });
  await device.until((frame) => frame.type === "message" && frame.from === "sylo" && frame.text.includes("Found it."), 10_000);
  return runInDurableObject(stub, (_instance, state) => (state.storage.kv.get("debug_mode.sensitive_runs") as string[] | undefined) ?? []);
}

describe("searching older chats with diagnostic traces on", { timeout: 30_000 }, () => {
  it("marks the turn as having read a sensitive fact when it finds an older message that may quote one", async () => {
    const { device, stub } = await opened();
    // The conversation is short, so the latest messages cover it all; the mark sits on the first message alone, which only the search reaches.
    await runInDurableObject(stub, (_instance, state) => state.storage.kv.put("debug_mode.tainted", [1]));
    expect(await searched(device, stub)).toHaveLength(1);
  });

  it("covers the turn's trace as one that read Personal Info when the message found is of work that did, and doesn't mark it", async () => {
    const { device, stub } = await opened();
    await runInDurableObject(stub, (_instance, state) => state.storage.kv.put("debug_mode.details-replies", [1]));
    expect(await searched(device, stub)).toEqual([]);
    expect(await runInDurableObject(stub, (_instance, state) => state.storage.kv.get("debug_mode.details-work"))).toHaveLength(1);
  });

  it("leaves the turn unmarked when the message found is later than every marked one", async () => {
    const { device, stub } = await opened();
    await searched(device, stub).then((marked) => expect(marked).toEqual([]));
  });
});
