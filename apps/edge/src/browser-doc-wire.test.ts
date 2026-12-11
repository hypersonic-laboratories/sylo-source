// A browser task can keep the document it was asked for, end to end in an account's Sylo in workerd with a scripted model (commands spec, rule 83): its catalogue holds
// `sylo doc`, the document it writes is marked as written beside outside words once the task has read a page, and its card hangs under the task's reply.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { SearchResult } from "@sylo/cli/context";
import cryptoModule from "@sylo/crypto/sylo_crypto.wasm";
import type { StreamFn } from "@sylo/loop/agent-run";
import { firstAsked, readingModel } from "@sylo/loop/testing";
import { decodeBase64url } from "@sylo/protocol/base64url";
import { CHAT_SEARCH_MINOR, type ClientFrame, type ServerFrame } from "@sylo/protocol/client/frames";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SealedStore } from "./sealed-store.ts";
import { syloStub } from "./sylo.ts";
import { SyloKeys } from "./sylo-keys.ts";
import { TEST_BACKEND_URL, TestBackend, TestPerson } from "./test-backend.ts";
import { connect } from "./test-device.ts";

const wire = vi.hoisted(() => ({ model: undefined as StreamFn | undefined }));
vi.mock("./turn-host.ts", () => ({ turnModel: () => wire.model, labelModel: () => undefined }));

// The web as the tests' own: one page of results, so a task can read outside content.
vi.mock("./model/web-search.ts", () => ({
  searchFromEnv: () => ({
    search: (): Promise<SearchResult[]> =>
      Promise.resolve([{ title: "Lisbon stays", url: "https://example.com/stays", snippet: "Six rooms from 1,059 pounds." }]),
  }),
}));

afterEach(() => {
  vi.restoreAllMocks();
});

const TEST_MS = 90_000;
const WAIT_MS = 30_000;
const START = 'sylo task start --browser --url "https://shop.example.com/" --title "Lisbon stays" --brief "TASK-D: find six rooms and keep a comparison doc."';
const WRITE = 'sylo doc write --title "Lisbon stays" --text "# Stays\nSix rooms from 1,059 pounds."';

function serve(backend: TestBackend): void {
  const real = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
    const request = new Request(input, init);
    return request.url.startsWith(`${TEST_BACKEND_URL}/`) ? backend.handle(request) : real(input, init);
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

describe("a browser task's document", () => {
  it("is written by the task, marked as written beside outside words after it read a page, and hangs on the task's reply", { timeout: TEST_MS }, async () => {
    const person = new TestPerson();
    serve(new TestBackend(person));
    const device = await connect(person.name);
    const opening = await device.open(0, CHAT_SEARCH_MINOR);
    const { id: _, ...session } = person.session(activationKeyOf(opening));
    device.send(session as ClientFrame);
    await device.drain();

    let results: readonly string[] = [];
    const task = readingModel((seen, call) => {
      results = seen;
      if (call === 1) {
        return { commands: ['sylo web search --query "lisbon hotels"'] };
      }
      return call === 2 ? { commands: [WRITE] } : { text: ["The six stays are in the doc below."] };
    });
    const turn = readingModel((seen, call) => (seen.length === 0 && call === 1 ? { commands: [START] } : { text: ["On it."] }));
    wire.model = (model, context, options) => (firstAsked(context.messages).includes("TASK-D:") ? task : turn).streamFn(model, context, options);
    device.send({ type: "send", clientMessageId: `task-${crypto.randomUUID()}`, text: "find me six rooms in Lisbon and keep a doc" });
    const reply = await device.until(
      (frame) => frame.type === "message" && frame.from === "sylo" && frame.text.startsWith("The six stays are in the doc below."),
      WAIT_MS,
    );
    await device.drain();

    // `sylo doc write` is in a browser task's catalogue: it made a document, and did not answer unknown_namespace
    expect(results.join("\n")).not.toContain("unknown_namespace");
    expect(results.at(-1)).toContain("ready");
    const sent = reply.frame;
    const card = sent.type === "message" && sent.from === "sylo" ? (sent.artifacts ?? []) : [];
    expect(card).toHaveLength(1);
    expect(card[0]).toMatchObject({ kind: "document", title: "Lisbon stays", state: "ready" });

    // the document's record says outside words were in view when it was written
    const id = card[0]?.id ?? "";
    const outside = await runInDurableObject(syloStub(env, person.name), async (_instance, state) => {
      const keys = new SyloKeys(cryptoModule, "local", person.account, state.storage);
      const opened = person.session(keys.activationKey);
      const intent = decodeBase64url(opened.intent);
      const sealed = decodeBase64url(opened.sealedKeys);
      if (intent === undefined || sealed === undefined) {
        throw new Error("the session did not decode");
      }
      const unlocked = await keys.openSession(intent, sealed, async () => person.heads);
      if (!unlocked.ok) {
        throw new Error(`the session was refused: ${unlocked.code}`);
      }
      return (await new SealedStore(state.storage, keys).artifacts.outside([id])).get(id);
    });
    expect(outside).toBe(true);
  });
});
