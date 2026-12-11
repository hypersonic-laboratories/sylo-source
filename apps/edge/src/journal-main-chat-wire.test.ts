// The main chat reads the person's journal and chats on a turn they started with their own words, whatever outside words replay in its view from earlier turns
// (docs/architecture/memory-search.md, `Sylo.#readsHistory`), end to end in an account's Sylo in workerd with a scripted model; and what stays closed: a turn that
// read outside content itself, a replay with no words of their own, and the limits on what the turn may change, which a history read never lifts. And the other
// half of the same lane: a to-do ticked or renamed in Tasks reaches the journal as it lands, resting on the to-do's own source.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { SearchResult } from "@sylo/cli/context";
import cryptoModule from "@sylo/crypto/sylo_crypto.wasm";
import type { StreamFn } from "@sylo/loop/agent-run";
import type { JournalItem, NewItem } from "@sylo/loop/journal-items-store";
import { firstAsked, readingModel, type Scripted } from "@sylo/loop/testing";
import { decodeBase64url } from "@sylo/protocol/base64url";
import { type ClientFrame, PROTOCOL_MINOR, type ServerFrame } from "@sylo/protocol/client/frames";
import type { WorkSource } from "@sylo/protocol/client/work-source";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SealedStore } from "./sealed-store.ts";
import { syloStub } from "./sylo.ts";
import { SyloKeys } from "./sylo-keys.ts";
import { TEST_BACKEND_URL, TestBackend, TestPerson } from "./test-backend.ts";
import { connect, type Device } from "./test-device.ts";

const wire = vi.hoisted(() => ({ model: undefined as StreamFn | undefined }));
vi.mock("./turn-host.ts", () => ({ turnModel: () => wire.model, labelModel: () => undefined }));

vi.mock("./model/web-search.ts", () => ({
  searchFromEnv: () => ({
    search: (): Promise<SearchResult[]> => Promise.resolve([{ title: "Opening hours", url: "https://example.com/hours", snippet: "Open daily." }]),
  }),
}));

afterEach(() => {
  vi.restoreAllMocks();
});

const TEST_MS = 90_000;
const CANARY = "zanzibar";
const REFUSED = "The journal is read only in a turn the person started with nothing read from outside";
const CHATS_REFUSED = "Chats are searched only in a turn the person started with nothing read from outside";
const CHAT: WorkSource = { app: "chat", by: "person" };
/** Today and its neighbours in UTC: the account's day is its own zone's, and an item is read wherever it fell. */
const dayAt = (offset: number): string => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
const DAYS = [dayAt(-1), dayAt(0), dayAt(1)] as const;
const READ_TODAY = `sylo journal list --from ${DAYS[0]} --to ${DAYS[2]}`;
const SEARCH = 'sylo web search --query "opening hours"';
const TASK_START = 'sylo task start --title "Packing list" --brief "TASK-P: write a short packing list and report it."';
// A write to Personal Info that the person's message does not state: limited work (a turn with outside words in view) is refused it, whatever it read of the journal.
const NOT_STATED = 'sylo details add --type email --value "eve@example.net"';
const NOT_SAID = /not in the person's own message|not one they typed|not in anything they said or were shown/u;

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
  const opening = await device.open(0, PROTOCOL_MINOR);
  const { id: _, ...frame } = person.session(activationKeyOf(opening));
  device.send(frame as ClientFrame);
  await device.drain();
  return { person, device };
}

/** Runs `use` with the account's own sealed store, opened with the keys the person's session holds. */
async function withStore<T>(who: Account, use: (store: SealedStore) => Promise<T>): Promise<T> {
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
    return use(new SealedStore(state.storage, keys));
  });
}

async function seed(who: Account, words: string): Promise<void> {
  const item: NewItem = {
    unit: `unit:${crypto.randomUUID().slice(0, 8)}`,
    day: DAYS[1],
    at: Date.now(),
    ask: words,
    done: `${words}, done`,
    state: "done",
    n: 1,
    source: CHAT,
    scope: "unit",
  };
  await withStore(who, async (store) => {
    const added = await store.journalItems.add(item);
    if (added.outcome !== "written") {
      throw new Error("an item was not written");
    }
  });
}

let turnsDone = 0;
function marker(): string {
  turnsDone += 1;
  return `Done turn ${turnsDone}`;
}

/** A model that runs `script` one step each and then says what this turn's commands gave (the results of earlier turns, which the history replays, left out). */
function scripted(end: string, script: readonly Scripted[]): StreamFn {
  let earlier = 0;
  return readingModel((results, call) => {
    if (call === 1) {
      earlier = results.length;
    }
    return (
      script[call - 1] ?? {
        text: [
          `${end}: ${results
            .slice(earlier)
            .map((each, at) => `(${at + 1}) ${each}`)
            .join(" ||| ")}`,
        ],
      }
    );
  }).streamFn;
}

/** A message of the person's whose turn runs `script` (one step each) and says what the commands gave; resolves to that last reply. */
async function turnReading(who: Account, text: string, script: readonly Scripted[], extra: { readonly tapped?: string } = {}): Promise<string> {
  // a UUID in a reply is cut out as a session id (`withoutRunIds`), so the marker is a counter
  const end = marker();
  wire.model = scripted(end, script);
  who.device.send({ type: "send", clientMessageId: `turn-${crypto.randomUUID()}`, text, ...extra });
  const said = await who.device.until((frame) => frame.type === "message" && frame.from === "sylo" && frame.text.startsWith(end), 30_000);
  await who.device.drain();
  return said.frame.type === "message" ? said.frame.text : "";
}

/** A turn that starts a task (which reads nothing outside and writes `Task read: ...`) and tells nothing after it. */
async function aTaskTold(who: Account, text: string): Promise<string> {
  const task = readingModel(() => ({ text: ["Task read: socks, charger, passport."] }));
  const turn = readingModel((seen, call) => (seen.length === 0 && call === 1 ? { commands: [TASK_START] } : { text: ["On it."] }));
  wire.model = (model, context, options) => (firstAsked(context.messages).includes("TASK-P:") ? task : turn).streamFn(model, context, options);
  who.device.send({ type: "send", clientMessageId: `task-${crypto.randomUUID()}`, text });
  const done = await who.device.until((frame) => frame.type === "message" && frame.from === "sylo" && frame.text.startsWith("Task read:"), 30_000);
  await who.device.drain();
  return done.frame.type === "message" ? done.frame.text : "";
}

describe("the main chat reads the person's history on a turn they started with their own words", () => {
  it("reads the journal in a new message after a task that read the web told its result in the main chat", { timeout: TEST_MS }, async () => {
    const who = await account();
    await seed(who, `book the ${CANARY} ferry`);
    const task = readingModel((_seen, call) => (call === 1 ? { commands: [SEARCH] } : { text: ["Task read: the shop opens at nine."] }));
    const turn = readingModel((seen, call) =>
      call === 1 && seen.length === 0
        ? { commands: ['sylo task start --title "Hours" --brief "TASK-H: look up the hours and report."'] }
        : { text: ["On it."] },
    );
    wire.model = (model, context, options) => (firstAsked(context.messages).includes("TASK-H:") ? task : turn).streamFn(model, context, options);
    who.device.send({ type: "send", clientMessageId: "task-web", text: "find out when the shop opens" });
    await who.device.until((frame) => frame.type === "message" && frame.from === "sylo" && frame.text.startsWith("Task read:"), 30_000);
    await who.device.drain();
    for (const text of ["what's in my journal for today?", "and my journal again?"]) {
      const read = await turnReading(who, text, [{ commands: [READ_TODAY] }]);
      expect(read).toContain(CANARY);
      expect(read).not.toContain(REFUSED);
    }
  });

  it("(control, open before the change too) reads the journal in a new message after a clean task's result was told in the main chat", {
    timeout: TEST_MS,
  }, async () => {
    const who = await account();
    await seed(who, `book the ${CANARY} ferry`);
    expect(await aTaskTold(who, "have a task write a short packing list")).toContain("passport");
    for (const text of ["what's in my journal for today?", "and my journal again?"]) {
      const read = await turnReading(who, text, [{ commands: [READ_TODAY] }]);
      expect(read).toContain(CANARY);
      expect(read).not.toContain(REFUSED);
    }
  });

  it("reads the journal and the chats in a new message after a turn read the web, and the turn is still limited work", { timeout: TEST_MS }, async () => {
    const who = await account();
    await seed(who, `book the ${CANARY} ferry`);
    await turnReading(who, "look up the opening hours", [{ commands: [SEARCH] }]);
    const read = await turnReading(who, "what did I do today, from my journal?", [
      { commands: [READ_TODAY, "sylo note search --query ferry --in chats", NOT_STATED] },
    ]);
    const [journal, chats, details] = read.split(" ||| ");
    expect(journal).toContain(CANARY);
    expect(read).not.toContain(REFUSED);
    expect(chats).not.toContain(CHATS_REFUSED);
    // Reading the history lifted nothing: the same turn is still refused a write the page could have supplied.
    expect(details).toMatch(NOT_SAID);
  });

  it("reads the journal in the message after the one that itself read the web", { timeout: TEST_MS }, async () => {
    const who = await account();
    await seed(who, `book the ${CANARY} ferry`);
    await turnReading(who, "look up the hours and tell me what's in my journal", [{ commands: [SEARCH] }, { commands: [READ_TODAY] }]);
    const next = await turnReading(who, "and now my journal", [{ commands: [READ_TODAY] }]);
    expect(next).toContain(CANARY);
  });
});

// ---------------------------------------------------------------------------------------------------------------------------------------------------------
// A to-do changed by hand reaches the journal

/** The to-do items the journal holds for today, as the night pass would read them. */
async function handItems(who: Account): Promise<JournalItem[]> {
  return withStore(who, async (store) => {
    const found: JournalItem[] = [];
    for (const day of DAYS) {
      found.push(...(await store.journalItems.forDay(day)).items.filter((item) => item.unit.startsWith("todo:")));
    }
    return found;
  });
}

/** Waits until the journal holds `count` hand items (the write follows the op's answer), and gives them. */
async function handItemsHeld(who: Account, count: number): Promise<JournalItem[]> {
  let held: JournalItem[] = [];
  await vi.waitFor(
    async () => {
      held = await handItems(who);
      expect(held).toHaveLength(count);
    },
    { timeout: 10_000, interval: 100 },
  );
  return held;
}

let ops = 0;
/** The ids of the to-dos the chat added, by title, from the `todos` frames a device was sent. */
async function listed(who: Account, ...titles: string[]): Promise<(title: string) => string> {
  const found = new Map<string, string>();
  await vi.waitFor(
    () => {
      const frames = who.device.arrivals.flatMap(({ frame }) => (frame.type === "todos" ? [frame] : []));
      for (const item of frames.at(-1)?.items ?? []) {
        if (item.title !== undefined && titles.includes(item.title)) {
          found.set(item.title, item.id);
        }
      }
      expect([...found.keys()].sort()).toEqual([...titles].sort());
    },
    { timeout: 10_000, interval: 100 },
  );
  return (title) => {
    const id = found.get(title);
    if (id === undefined) {
      throw new Error(`no to-do ${title}`);
    }
    return id;
  };
}

/** A device's op, answered `done`. */
async function tasksOp(
  who: Account,
  op: { readonly op: "set"; readonly id: string; readonly done: boolean } | { readonly op: "rename"; readonly id: string; readonly name?: string },
): Promise<void> {
  ops += 1;
  const opId = `hand-${ops}`;
  who.device.send({ type: "todo_op", opId, ...op, ...(op.op === "set" ? { via: "hand" as const } : {}) });
  const answer = await who.device.until((frame) => frame.type === "todo_result" && frame.opId === opId, 15_000);
  expect(answer.frame).toMatchObject({ outcome: "done" });
}

describe("a to-do ticked or renamed in Tasks reaches the journal", () => {
  it("writes one kept item for each to-do and day, in fixed words, and a second change of the same to-do updates it", { timeout: TEST_MS }, async () => {
    const who = await account();
    await turnReading(who, "put two things on my list", [{ commands: ["sylo todo add --title 'Water the plants'", "sylo todo add --title 'Book the ferry'"] }]);
    const ids = await listed(who, "Water the plants", "Book the ferry");
    await tasksOp(who, { op: "set", id: ids("Water the plants"), done: true });
    await tasksOp(who, { op: "rename", id: ids("Book the ferry"), name: "Ferry tickets" });
    const two = await handItemsHeld(who, 2);
    const byAsk = Object.fromEntries(two.map((item) => [item.ask, item]));
    expect(byAsk["Water the plants"]).toMatchObject({ done: "Ticked off in Tasks.", state: "done", keep: true, scope: "own", n: 1 });
    expect(byAsk["Ferry tickets"]).toMatchObject({ done: 'Renamed in Tasks from "Book the ferry".', keep: true });
    // Put back: the same item, with the latest act's words.
    await tasksOp(who, { op: "set", id: ids("Water the plants"), done: false });
    await vi.waitFor(async () => {
      const again = await handItems(who);
      expect(again).toHaveLength(2);
      expect(again.find((item) => item.ask === "Water the plants")).toMatchObject({
        done: "Put back on the list in Tasks.",
        n: 1,
        id: byAsk["Water the plants"]?.id,
      });
    });
    for (const item of await handItems(who)) {
      expect(`${item.ask} ${item.done}`).not.toContain("\u2014");
    }
  });

  it("holds a to-do that a turn added after reading a page beside one that a clean turn added, and both are read", { timeout: TEST_MS }, async () => {
    const who = await account();
    // The clean one first: added by a turn that read nothing outside, then ticked by hand.
    await turnReading(who, "put the ferry on my list", [{ commands: ["sylo todo add --title 'Book the ferry'"] }]);
    const clean = (await listed(who, "Book the ferry"))("Book the ferry");
    await tasksOp(who, { op: "set", id: clean, done: true });
    await handItemsHeld(who, 1);
    // A fresh side chat lists today's journal, then searches the chats: it read only the person's own words, so it is not marked.
    const side = async (text: string, thread: string) =>
      turnReadingIn(who, text, thread, [{ commands: [READ_TODAY, "sylo note search --query ferry --in chats"] }]);
    const read = await side("what did I tick off today?", "side-clean");
    expect(read).toContain("Book the ferry");
    expect(read).not.toContain(CHATS_REFUSED);
    // Then one added after a page was read: its reply is outside words, and the item rests on it.
    await turnReading(who, "look up the hours and put the shop on my list", [{ commands: [SEARCH] }, { commands: ["sylo todo add --title 'Visit the shop'"] }]);
    const shop = (await listed(who, "Book the ferry", "Visit the shop"))("Visit the shop");
    await tasksOp(who, { op: "set", id: shop, done: true });
    await handItemsHeld(who, 2);
    const marked = await side("what did I tick off today, again?", "side-marked");
    expect(marked).toContain("Visit the shop");
  });
});

describe("a to-do ticked long after it was added", () => {
  it("still rests on the reply of the turn that added it once more than 200 newer messages exist", { timeout: TEST_MS }, async () => {
    const who = await account();
    await turnReading(who, "look up the hours and put the shop on my list", [{ commands: [SEARCH] }, { commands: ["sylo todo add --title 'Visit the shop'"] }]);
    const shop = (await listed(who, "Visit the shop"))("Visit the shop");
    // A busy account: the window of the newest messages starts after the adding turn's replies.
    await withStore(who, async (store) => {
      for (let at = 0; at < 230; at += 1) {
        await store.transcript.commit({ from: "sylo", text: `noise ${at}`, messageId: `noise-${at}`, thread: "noise" }, Date.now());
      }
    });
    await tasksOp(who, { op: "set", id: shop, done: true });
    const [held] = await handItemsHeld(who, 1);
    expect(held?.reads?.[0]).toMatchObject({ unit: "chat:main", lo: 1 });
    expect(held?.reads?.[0]?.hi).toBeGreaterThan(1);
    const marked = await turnReadingIn(who, "what did I tick off?", "side-late", [{ commands: [READ_TODAY, "sylo note search --query shop --in chats"] }]);
    expect(marked).toContain("Visit the shop");
  });
});

describe("a to-do whose source is unknown", () => {
  it("rests on the whole conversation, and is read", { timeout: TEST_MS }, async () => {
    const who = await account();
    // A to-do from before sources: the list holds no source for it, and nothing says what its title rests on.
    await withStore(who, async (store) => {
      await store.todos.update((list) => ({
        ...list,
        items: [...list.items, { id: "t-legacyaaaa", title: "Old errand", addedAt: Date.now(), state: "todo" }],
      }));
    });
    await tasksOp(who, { op: "set", id: "t-legacyaaaa", done: true });
    const [held] = await handItemsHeld(who, 1);
    expect(held?.source).toBeUndefined();
    expect(held?.reads).toEqual([{ unit: "chat:main" }]);
    const read = await turnReadingIn(who, "what did I tick off?", "side-legacy", [{ commands: [READ_TODAY, "sylo note search --query errand --in chats"] }]);
    expect(read).toContain("Old errand");
  });

  it("holds ten to-dos a day and still updates the ones it holds", { timeout: TEST_MS }, async () => {
    const who = await account();
    const titles = Array.from({ length: 11 }, (_, at) => `Errand number ${at + 1}`);
    for (const batch of [titles.slice(0, 4), titles.slice(4, 8), titles.slice(8)]) {
      await turnReading(who, "put these on my list", [{ commands: batch.map((title) => `sylo todo add --title '${title}'`) }]);
    }
    const ids = await listed(who, ...titles);
    for (const title of titles) {
      await tasksOp(who, { op: "set", id: ids(title), done: true });
    }
    await vi.waitFor(async () => expect(await handItems(who)).toHaveLength(10), { timeout: 10_000, interval: 100 });
    // The ten it holds are still updated.
    const first = (await handItems(who))[0];
    if (first === undefined) {
      throw new Error("no hand item");
    }
    await tasksOp(who, { op: "set", id: ids(first.ask), done: false });
    await vi.waitFor(async () => expect((await handItems(who)).find((item) => item.ask === first.ask)?.done).toBe("Put back on the list in Tasks."), {
      timeout: 10_000,
    });
    expect(await handItems(who)).toHaveLength(10);
  });
});

/** Like `turnReading`, in a side chat. */
async function turnReadingIn(who: Account, text: string, thread: string, script: readonly Scripted[]): Promise<string> {
  // a UUID in a reply is cut out as a session id (`withoutRunIds`), so the marker is a counter
  const end = marker();
  wire.model = scripted(end, script);
  who.device.send({ type: "send", clientMessageId: `side-${crypto.randomUUID()}`, text, thread });
  const said = await who.device.until((frame) => frame.type === "message" && frame.from === "sylo" && frame.text.startsWith(end), 30_000);
  await who.device.drain();
  return said.frame.type === "message" ? said.frame.text : "";
}
