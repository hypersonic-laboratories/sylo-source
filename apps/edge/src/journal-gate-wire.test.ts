// The person's own live turn reads their journal, end to end in an account's Sylo in workerd with a scripted model (client protocol 1.28, rules 236 to 238). The
// items are seeded into the sealed store by number, so the test names exactly what an item holds.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import cryptoModule from "@sylo/crypto/sylo_crypto.wasm";
import type { StreamFn } from "@sylo/loop/agent-run";
import type { NewItem, PeriodRecord } from "@sylo/loop/journal-items-store";
import { readingModel, type Scripted } from "@sylo/loop/testing";
import { decodeBase64url } from "@sylo/protocol/base64url";
import { CHAT_SEARCH_MINOR, type ClientFrame, type ServerFrame } from "@sylo/protocol/client/frames";
import type { WorkSource } from "@sylo/protocol/client/work-source";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SealedStore } from "./sealed-store.ts";
import { syloStub } from "./sylo.ts";
import { SyloKeys } from "./sylo-keys.ts";
import { TEST_BACKEND_URL, TestBackend, TestPerson } from "./test-backend.ts";
import { connect, type Device } from "./test-device.ts";

const wire = vi.hoisted(() => ({ model: undefined as StreamFn | undefined }));
vi.mock("./turn-host.ts", () => ({ turnModel: () => wire.model, labelModel: () => undefined }));

afterEach(() => {
  vi.restoreAllMocks();
});

const TEST_MS = 90_000;
/** What an item says, so a read shows it: words nothing else in a result holds. */
const CANARY = "zanzibar";
/** The words of the refusal a work that may not read the journal is given (`UNAVAILABLE`, journal-reads.ts). */
const REFUSED = "The journal is read only in a turn the person started with nothing read from outside";
const READ_WEEK = "sylo journal list --from 2026-11-02 --to 2026-11-08";

const CHAT: WorkSource = { app: "chat", by: "person" };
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

interface Account {
  readonly person: TestPerson;
  readonly device: Device;
}

/** An account's Sylo, unlocked by its person's session, with nothing in its journal yet. */
async function account(): Promise<Account> {
  const person = new TestPerson();
  serve(new TestBackend(person));
  const device = await connect(person.name);
  const opening = await device.open(0, CHAT_SEARCH_MINOR);
  const { id: _, ...frame } = person.session(activationKeyOf(opening));
  device.send(frame as ClientFrame);
  await device.drain();
  return { person, device };
}

/** The journal's items and summaries written in this account's own sealed store, as the day pass would have, with the keys the person's session holds. */
async function seed(who: Account, items: readonly NewItem[], periods: readonly PeriodRecord[] = []): Promise<void> {
  await runInDurableObject(syloStub(env, who.person.name), async (_instance, state) => {
    const keys = new SyloKeys(cryptoModule, "local", who.person.account, state.storage);
    const session = who.person.session(keys.activationKey);
    const intent = decodeBase64url(session.intent);
    const sealed = decodeBase64url(session.sealedKeys);
    if (intent === undefined || sealed === undefined) {
      throw new Error("the session did not decode");
    }
    const opened = await keys.openSession(intent, sealed, async () => who.person.heads);
    if (!opened.ok) {
      throw new Error(`the session was refused: ${opened.code}`);
    }
    const store = new SealedStore(state.storage, keys);
    for (const each of items) {
      const added = await store.journalItems.add(each);
      if (added.outcome !== "written") {
        throw new Error("an item was not written");
      }
    }
    for (const period of periods) {
      await store.journalItems.setPeriod(period, Number.MAX_SAFE_INTEGER);
    }
  });
}

let units = 0;
function item(day: string, words: string, more: Partial<NewItem> = {}): NewItem {
  units += 1;
  const at = Date.parse(`${day}T09:00:00Z`) + units * 60_000;
  const source = more.source ?? CHAT;
  // What a unit's item rests on is one conversation (or its own record, for work kept elsewhere); a test that seeds more says it (`scope: "day"`, with a window).
  const scope = more.keep === true || (source.app !== "chat" && source.app !== "tasks" && source.app !== "routine") ? "own" : "unit";
  return { unit: `unit:${units}`, day, at, ask: words, done: `${words}, done`, state: "done", n: 1, source, scope, ...more };
}

let turns = 0;

/** A turn of the person's own that runs `script` (one command per step) and says what the commands gave. */
async function turnReading(who: Account, text: string, script: readonly Scripted[]): Promise<string> {
  // Not an id: the loop takes ids out of a reply, so a marker made of one never reaches the device.
  turns += 1;
  const end = `Finished reading ${turns}`;
  wire.model = readingModel(
    (results, call) => script[call - 1] ?? { text: [`${end}: ${results.map((each, at) => `(${at + 1}) ${each}`).join(" ||| ")}`] },
  ).streamFn;
  who.device.send({ type: "send", clientMessageId: `turn-${crypto.randomUUID()}`, text });
  const said = await who.device.until((frame) => frame.type === "message" && frame.from === "sylo" && frame.text.startsWith(end), 30_000);
  await who.device.drain();
  return said.frame.type === "message" ? said.frame.text : "";
}

describe("the journal in an account's Sylo", () => {
  it("lets the person's own live turn read it", { timeout: TEST_MS }, async () => {
    const who = await account();
    await seed(who, [item("2026-11-03", `book the ${CANARY} ferry`)]);
    const read = await turnReading(who, "what did I do this week?", [{ commands: [READ_WEEK] }]);
    expect(read).toContain(CANARY);
    expect(read).not.toContain(REFUSED);
  });
});
