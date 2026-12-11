// The day's partition in an account's own Sylo, end to end in workerd: the object's own `ItemsHost.outsideOf` decides what each
// call of a finished day's pass is shown. A day of the main chat holds a turn whose reply the object noted as written after reading a page and a turn of the
// person's own; the Journal is opened, the object reads the day with the background model scripted to echo every word it is shown, and the request that
// holds the page's words never holds the clean turn's, the items that hold the page's words carry no `clean` flag, and the clean turn's item carries it.
// Red when the object's hook is wired to `() => false` (everything clean, one call shown both) or to `() => true` (one call shown both, nothing flagged).
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import cryptoModule from "@sylo/crypto/sylo_crypto.wasm";
import { LAB_DAY_INSTRUCTION, LAB_MERGE_INSTRUCTION, LAB_UNIT_INSTRUCTION } from "@sylo/loop/journal-items";
import type { JournalItem, NewItem } from "@sylo/loop/journal-items-store";
import { decodeBase64url } from "@sylo/protocol/base64url";
import type { ClientFrame, ServerFrame } from "@sylo/protocol/client/frames";
import { JOURNAL_ITEMS_MINOR } from "@sylo/protocol/client/journal-items";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SealedStore } from "./sealed-store.ts";
import { syloStub } from "./sylo.ts";
import { SyloKeys } from "./sylo-keys.ts";
import { TEST_BACKEND_URL, TestBackend, TestPerson } from "./test-backend.ts";
import { connect, type Device } from "./test-device.ts";

const TOKEN = /zq[a-z]+/gu;
const model = vi.hoisted(() => ({ days: [] as string[] }));
// No turn runs here. The Journal's background model echoes every token it is shown into the items it writes, names every turn, and claims the flag itself.
vi.mock("./turn-host.ts", () => ({
  turnModel: () => undefined,
  labelModel: (_env: unknown, _log: unknown, purpose: string = "turn") => (purpose === "background" ? echo : undefined),
}));

/** The background model: every token it is shown goes into what it answers; a day's call names every turn it was shown and claims the flag itself. */
async function echo(request: { readonly system: string; readonly user: string }): Promise<{ readonly text: string; readonly costUsd: number }> {
  const seen = [...new Set(request.user.match(TOKEN) ?? [])].join(" ") || "noted";
  const item = { app: "", ask: seen, done: "done", state: "done", n: 1 };
  if (request.system === LAB_UNIT_INSTRUCTION) {
    return { text: JSON.stringify({ items: [item] }), costUsd: 0.0001 };
  }
  if (request.system !== LAB_DAY_INSTRUCTION && request.system !== LAB_MERGE_INSTRUCTION) {
    return { text: JSON.stringify({ headline: seen, bullets: [seen], still_open: [] }), costUsd: 0.0001 };
  }
  if (request.system === LAB_DAY_INSTRUCTION) {
    model.days.push(request.user);
  }
  const turns = [...request.user.matchAll(/\[turn (\d+)\]/gu)].map((each) => Number(each[1]));
  const items = [{ ...item, turns: turns.length === 0 ? [1, 2] : turns, clean: true }];
  return { text: JSON.stringify({ items, summary: { headline: seen, bullets: [seen], still_open: [] } }), costUsd: 0.0001 };
}

afterEach(() => {
  vi.restoreAllMocks();
  model.days.length = 0;
});

const TEST_MS = 90_000;
const WAIT_MS = 30_000;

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

async function account(): Promise<Account> {
  const person = new TestPerson();
  serve(new TestBackend(person));
  const device = await connect(person.name);
  const opening = await device.open(0, JOURNAL_ITEMS_MINOR);
  const { id: _, ...frame } = person.session(activationKeyOf(opening));
  device.send(frame as ClientFrame);
  await device.drain();
  return { person, device };
}

/** Runs `work` on this account's own sealed store, opened with the keys the person's session holds. */
async function withStore<T>(who: Account, work: (store: SealedStore, kv: DurableObjectStorage["kv"]) => Promise<T>): Promise<T> {
  return runInDurableObject(syloStub(env, who.person.name), async (_instance, state) => {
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
    return work(new SealedStore(state.storage, keys), state.storage.kv);
  });
}

/** A finished day of the main chat, three days back: a clean turn, a turn whose reply read a page (noted as the object notes one), and the units' items for both. */
async function seedDay(who: Account): Promise<string> {
  const day = new Date(Date.now() - 3 * 86_400_000).toISOString().slice(0, 10);
  const at = (hour: number, minute = 0) => Date.parse(`${day}T${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}:00Z`);
  await withStore(who, async (store, kv) => {
    const person = async (text: string, when: number) =>
      (await store.transcript.admit({ from: "person", text, clientMessageId: `p-${crypto.randomUUID()}` }, when)).message.seq;
    const sylo = async (text: string, when: number) =>
      (await store.transcript.commit({ from: "sylo", text, messageId: `s-${crypto.randomUUID()}` }, when)).message.seq;
    const a = await person("please zqcleanask the vet", at(10));
    const aReply = await sylo("booked zqcleanreply", at(10, 1));
    const b = await person("please zqtouchedask the hours", at(11));
    const bReply = await sylo("the page said zqinjected", at(11, 1));
    const c = await person("please zqotherask the plants", at(12));
    const cReply = await sylo("watered zqotherreply", at(12, 1));
    kv.put("memory-search.outside-replies", { "": [bReply] });
    const unit = (words: string, lo: number, hi: number, when: number): NewItem => ({
      unit: "chat:main",
      day,
      at: when,
      ask: words,
      done: "done",
      state: "done",
      n: 1,
      source: { app: "chat", by: "person", seq: lo },
      scope: "unit",
      reads: [{ unit: "chat:main", lo, hi }],
    });
    for (const each of [
      unit("zqcleanask zqcleanreply", a, aReply, at(10)),
      unit("zqtouchedask zqinjected", b, bReply, at(11)),
      unit("zqotherask zqotherreply", c, cReply, at(12)),
    ]) {
      const added = await store.journalItems.add(each);
      if (added.outcome !== "written") {
        throw new Error("an item was not written");
      }
    }
  });
  return day;
}

async function dayItems(who: Account, day: string): Promise<readonly JournalItem[]> {
  return withStore(who, async (store) => (await store.journalItems.forDay(day)).items);
}

describe("the day's partition in an account's Sylo (G5)", () => {
  it("reads a finished day in a call for each side by the object's own rule, and flags only the clean side's items", { timeout: TEST_MS }, async () => {
    const who = await account();
    const day = await seedDay(who);
    // Looking at the day is the "ensure closed periods" check: the object reads it now.
    who.device.send({ type: "journal_items_get", opId: "look", day });
    await who.device.until((frame: ServerFrame) => "opId" in frame && frame.opId === "look", WAIT_MS);
    await vi.waitFor(async () => expect((await dayItems(who, day)).some((each) => each.scope === "day")).toBe(true), { timeout: WAIT_MS, interval: 250 });
    const touched = model.days.filter((user) => user.includes("zqinjected"));
    expect(touched.length).toBeGreaterThan(0);
    for (const user of touched) {
      expect(user).not.toContain("zqcleanask");
      expect(user).not.toContain("zqcleanreply");
    }
    expect(model.days.some((user) => user.includes("zqcleanask"))).toBe(true);
    const items = (await dayItems(who, day)).filter((each) => each.scope === "day");
    for (const each of items) {
      const words = new Set(`${each.ask} ${each.done ?? ""}`.match(TOKEN) ?? []);
      if (words.has("zqinjected")) {
        expect(each.clean, `${each.id} holds the page's words`).toBeUndefined();
      }
      if (words.has("zqcleanask")) {
        expect(each.clean, `${each.id} holds only the person's own work`).toBe(true);
      }
    }
    expect(items.some((each) => each.clean === true)).toBe(true);
  });
});
