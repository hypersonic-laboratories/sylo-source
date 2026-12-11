// The whole account as one archive, against the real crypto core: your Sylo seals every kind the backend keeps, a stand-in backend lists
// them a page at a time, and this device opens each with its own keys. What goes in, in reading order; what an erasure took, in every
// case, never goes in; paging, progress, a cancel and a failure part-way; and nothing secret anywhere in the file.
import { encodeBase64url } from "@sylo/protocol/base64url";
import { describe, expect, it } from "vitest";
import { assemble, EXPORT_FORMAT, EXPORT_VERSION, ExportCancelled, ExportFailed, type ExportProgress } from "./assemble.ts";
import type { ExportDocuments } from "./documents.ts";
import { BACKEND_KINDS } from "./record-map.ts";
import { backendRecords, fetchRecordCount } from "./records.ts";
import type { ExportShown } from "./shown.ts";
import { account, backend, jsonLines, NOW, type StoredRecord, target, unzip } from "./test-export.ts";
import { dayOf } from "./writing.ts";
import { memorySink, ZipWriter } from "./zip.ts";

const STORE = "storeNow";
const OLDER = "storeOld";
const MIN = 60_000;

type Seal = Awaited<ReturnType<typeof account>>["seal"];
type Device = Awaited<ReturnType<typeof account>>["device"];

function message(seal: Seal, seq: number, text: string, more: { from?: "person" | "sylo"; thread?: string; store?: string; at?: number } = {}): StoredRecord {
  const store = more.store ?? STORE;
  const from = more.from ?? (seq % 2 === 0 ? "sylo" : "person");
  const ids = from === "person" ? { clientMessageId: `c${seq}` } : { messageId: `m${seq}` };
  const thread = more.thread === undefined ? {} : { thread: more.thread };
  return seal("conversation", "message", `${store}-${seq}`, { v: 1, store, seq, at: more.at ?? NOW - 1000 * MIN + seq * MIN, from, text, ...ids, ...thread });
}

function erasure(seal: Seal, seq: number, thread: string, store = STORE): StoredRecord {
  return seal("conversation", "erasure", `${store}-e${seq}`, { v: 1, store, seq, at: NOW - 1000 * MIN + seq * MIN, thread });
}

const NO_SHOWN: ExportShown = { titles: new Map(), reactions: new Map(), erasing: [], erased: [], runs: [] };

async function run(
  device: Device,
  records: readonly StoredRecord[],
  options: { shown?: ExportShown; cancelAfter?: number; failAt?: number; epochs?: unknown[]; documents?: ExportDocuments } = {},
) {
  const fake = backend(records, { ...(options.epochs === undefined ? {} : { epochs: options.epochs }), devices: [] });
  if (options.failAt !== undefined) {
    fake.failAt = options.failAt;
  }
  const sink = memorySink();
  const progress: ExportProgress[] = [];
  const about = await fetchRecordCount(target(fake), ["conversation", "core", "connectors"]);
  const outcome = await assemble({
    records: backendRecords(target(fake), device),
    zip: new ZipWriter(sink, NOW),
    now: NOW,
    madeOn: { id: "thisDeviceId", platform: "web", words: "a browser" },
    account: "accountId",
    devices: [{ device: "thisDeviceId", platform: "web", at: NOW - 86_400_000, listed: true }],
    unlockLog: [{ seq: 1, at: NOW - MIN, what: "A permission was signed", who: "This device", suspect: [] }],
    ...(options.shown === undefined ? {} : { shown: options.shown }),
    ...(options.documents === undefined ? {} : { documents: options.documents }),
    ...(about === undefined ? {} : { about }),
    progress: (each) => progress.push(each),
    cancelled: () => options.cancelAfter !== undefined && progress.length > options.cancelAfter,
  }).then(
    (counts) => ({ counts }),
    (error: unknown) => ({ error }),
  );
  return { outcome, sink, progress, asked: fake.asked };
}

async function files(device: Device, records: readonly StoredRecord[], shown: ExportShown = NO_SHOWN) {
  const { outcome, sink } = await run(device, records, { shown });
  if (!("counts" in outcome)) {
    throw outcome.error;
  }
  return { entries: unzip(sink.bytes()), counts: outcome.counts, all: new TextDecoder().decode(sink.bytes()) };
}

describe("what goes in", () => {
  it("lists every kind the backend keeps, opens each record, and writes the conversation, notes and the rest", async () => {
    const { seal, device } = await account();
    const records = [
      message(seal, 1, "Hello there"),
      message(seal, 2, "Hi! How can I help?"),
      message(seal, 3, "Book the dentist", { thread: "dentist" }),
      message(seal, 4, "On it.", { thread: "dentist" }),
      seal("core", "note", `${STORE}-n1`, { v: 2, store: STORE, id: 1, at: NOW - 2 * MIN, by: "you", text: "Allergic to penicillin", topic: "Health", rev: 1 }),
      seal("core", "note", `${STORE}-n2`, { v: 2, store: STORE, id: 2, at: NOW - MIN, by: "sylo", text: "Prefers mornings", rev: 1 }),
      seal("core", "profile", `${STORE}-profile`, {
        v: 1,
        name: "Pip",
        character: "hedgehog",
        personName: "Ana",
        words: [{ word: "Sylo", heard: ["silo"] }, { word: "quoll" }],
        details: [
          { id: "d-abcdefghij", type: "email", value: "ana@example.com", label: "Work", primary: true, at: NOW - 6 * MIN },
          { id: "d-klmnopqrst", type: "phone", value: "+44 7700 900123", primary: true, at: NOW - 5 * MIN },
          { id: "d-mnopqrstuv", type: "id", value: "P7654321", label: "Passport", for: "p-miaaaaaaaa", primary: true, at: NOW - 4 * MIN },
          { id: "d-bad", type: "email", value: "not an email", at: NOW },
          { id: "d-nopqrstuvw", type: "phone", value: "+1 555 0100", for: "p-nobodyxxxx", at: NOW },
        ],
        people: [{ id: "p-miaaaaaaaa", name: "Mia", relation: "daughter", page: "person/mia", at: NOW - 7 * MIN }],
        at: NOW - 3 * MIN,
      }),
      seal("core", "keeping", `${STORE}-keeping`, { v: 1, remember: true, say: false, leaveOut: ["Money"], at: NOW - 4 * MIN, rev: 2 }),
      seal("core", "brief", `${STORE}-brief`, {
        v: 1,
        rev: 3,
        at: NOW - 2 * MIN,
        entries: [{ id: 1, section: "safety", by: "you", text: "Allergic to penicillin.", at: NOW - 5 * MIN, version: 1 }],
        removed: [{ id: 2, section: "identity", by: "sylo", at: NOW - 4 * MIN, gone: NOW - 2 * MIN, goneBy: "you" }],
      }),
      seal("core", "autonomy", `${STORE}-autonomy`, { v: 1, level: "conservative", at: NOW - 5 * MIN, rev: 1 }),
      seal(
        "core",
        "stickers",
        `${STORE}-stickers`,
        // Padded to a whole step as your Sylo pads it: JSON reads the spaces as white space.
        `${JSON.stringify({
          v: 1,
          rev: 2,
          earned: {
            "hello-named": { at: NOW - 3 * MIN, seen: true, species: "hedgehog" },
            "zz-from-a-newer-catalog": { at: NOW - 2 * MIN, seen: false, quiet: true },
          },
          introduced: true,
          days: [20_000],
        })}${" ".repeat(3800)}`,
      ),
      seal("core", "journal-entry", `${STORE}-j2`, {
        v: 1,
        store: STORE,
        at: NOW - 2 * MIN,
        day: "2026-10-16",
        kind: "task.finished",
        ref: { run: "run-1" },
        p: { title: "Finding a dentist" },
      }),
      seal("core", "journal-entry", `${STORE}-j1`, {
        v: 1,
        store: STORE,
        at: NOW - 3 * MIN,
        day: "2026-10-16",
        kind: "memory.recalled",
        p: { subject: "Ana" },
      }),
      seal("core", "journal-day", `${STORE}-s0123456789abcdef`, { v: 1, store: STORE, day: "2026-10-16", summary: "I found a dentist.", at: NOW - MIN }),
      seal("core", "journal-item", `${STORE}-i2`, {
        v: 1,
        store: STORE,
        day: "2026-10-16",
        at: NOW - 2 * MIN,
        updatedAt: NOW - MIN,
        unit: "thread:main:9",
        ask: "Find a dentist",
        done: "Booked for Tuesday",
        state: "done",
        n: 1,
        source: { app: "chat", by: "person" },
        from: ["thread:main:3"],
        keep: true,
      }),
      seal("core", "journal-period", `${STORE}-p0123456789abcdee`, {
        v: 1,
        store: STORE,
        kind: "day",
        key: "2026-10-16",
        headline: "A day of errands",
        bullets: ["Found a dentist"],
        stillOpen: [],
        at: NOW - MIN,
      }),
      seal(
        "core",
        "todos",
        `${STORE}-todos`,
        // Padded to a whole step as your Sylo pads it.
        `${JSON.stringify({
          v: 1,
          rev: 3,
          seededAt: NOW - 9 * MIN,
          catalog: 1,
          items: [
            { id: "t-aaaaaaaaaa", starter: "setup", addedAt: NOW - 9 * MIN, state: "todo" },
            { id: "t-bbbbbbbbbb", starter: "autonomy", parent: "t-aaaaaaaaaa", addedAt: NOW - 9 * MIN, state: "done", doneAt: NOW - 6 * MIN, by: "fact" },
            { id: "t-cccccccccc", title: "Book the dentist", addedAt: NOW - 8 * MIN, state: "todo" },
          ],
          order: ["t:t-cccccccccc", "t:t-aaaaaaaaaa"],
        })}${" ".repeat(3800)}`,
      ),
      seal("connectors", "connection", "AAAAAAAAAAAAAAAAAAAAAA", connection("AAAAAAAAAAAAAAAAAAAAAA")),
    ];
    const shown: ExportShown = {
      ...NO_SHOWN,
      titles: new Map([["dentist", "Dentist: Thursday?"]]),
      reactions: new Map([
        [2, { reaction: "❤️" }],
        [1, { syloReaction: "👍" }],
      ]),
      routines: [{ title: "Morning brief", when: "Weekdays at 07:00", zone: "Europe/Lisbon", state: "active", next: NOW + 3_600_000 }],
      runs: [{ title: "Finding a dentist", state: "running", startedAt: NOW - MIN, thread: "dentist" }],
    };
    const { outcome, sink, asked } = await run(device, records, { shown, epochs: [{ kid: "A".repeat(43), records: 10, blobs: 0, scope: "core", epoch: 1 }] });
    expect(outcome).toHaveProperty("counts");
    const entries = unzip(sink.bytes());
    for (const { scope, kind } of BACKEND_KINDS) {
      expect(asked.some((path) => path.startsWith(`/v1/records/${scope}/${kind}?`))).toBe(true);
    }
    expect([...entries.keys()].sort()).toEqual(
      [
        "README.md",
        "conversation/Dentist Thursday (dentist).md",
        "conversation/main.md",
        "data/brief.jsonl",
        "data/connections.jsonl",
        "data/devices.jsonl",
        "data/keeping.jsonl",
        "data/autonomy.jsonl",
        "data/messages.jsonl",
        "data/notes.jsonl",
        "data/pages.jsonl",
        "data/profile.jsonl",
        "data/routines.jsonl",
        "data/runs.jsonl",
        "data/sources.jsonl",
        "data/journal.jsonl",
        "data/stickers.jsonl",
        "data/todos.jsonl",
        "data/unlock-log.jsonl",
        "internal/record-map.json",
        "manifest.json",
        "notes.md",
        "unlock-log.md",
      ].sort(),
    );
    const main = entries.get("conversation/main.md") ?? "";
    expect(main).toMatch(/^# Your conversation with Pip\n/);
    expect(main.indexOf("Hello there")).toBeLessThan(main.indexOf("Hi! How can I help?"));
    expect(main).toContain("**You** · ");
    expect(main).toContain("**Pip** · ");
    expect(main).toContain("_Pip reacted 👍_");
    expect(main).toContain("_You reacted ❤️_");
    expect(main).not.toContain("Book the dentist");
    expect(entries.get("conversation/Dentist Thursday (dentist).md")).toContain("# Side chat: Dentist: Thursday?");
    expect(entries.get("notes.md")).toContain("## Health\n\n- Allergic to penicillin");
    expect(jsonLines(entries.get("data/keeping.jsonl"))).toEqual([
      { store: STORE, remember: true, say: false, leaveOut: ["Money"], at: new Date(NOW - 4 * MIN).toISOString() },
    ]);
    expect(jsonLines(entries.get("data/brief.jsonl"))).toEqual([
      {
        store: STORE,
        at: new Date(NOW - 2 * MIN).toISOString(),
        lines: [{ section: "safety", by: "you", text: "Allergic to penicillin.", at: new Date(NOW - 5 * MIN).toISOString() }],
        removed: [{ section: "identity", by: "sylo", at: new Date(NOW - 4 * MIN).toISOString(), gone: new Date(NOW - 2 * MIN).toISOString(), goneBy: "you" }],
      },
    ]);
    expect(jsonLines(entries.get("data/autonomy.jsonl"))).toEqual([{ store: STORE, level: "conservative", at: new Date(NOW - 5 * MIN).toISOString() }]);
    expect(jsonLines(entries.get("data/profile.jsonl"))).toMatchObject([
      {
        name: "Pip",
        character: "hedgehog",
        personName: "Ana",
        words: [{ word: "Sylo", heard: ["silo"] }, { word: "quoll" }],
        // a member that fails the protocol's checks is left out, the others kept
        details: [
          { id: "d-abcdefghij", type: "email", value: "ana@example.com", label: "Work", primary: true, at: new Date(NOW - 6 * MIN).toISOString() },
          { id: "d-klmnopqrst", type: "phone", value: "+44 7700 900123", primary: true, at: new Date(NOW - 5 * MIN).toISOString() },
          // a detail kept for someone they book for says whose it is, and one for a person the record lacks is left out with them
          {
            id: "d-mnopqrstuv",
            type: "id",
            value: "P7654321",
            label: "Passport",
            for: "p-miaaaaaaaa",
            primary: true,
            at: new Date(NOW - 4 * MIN).toISOString(),
          },
        ],
        people: [{ id: "p-miaaaaaaaa", name: "Mia", relation: "daughter", page: "person/mia", at: new Date(NOW - 7 * MIN).toISOString() }],
        current: true,
      },
    ]);
    expect(jsonLines(entries.get("data/journal.jsonl"))).toEqual([
      {
        record: "entry",
        store: STORE,
        current: true,
        id: "j1",
        day: "2026-10-16",
        at: new Date(NOW - 3 * MIN).toISOString(),
        kind: "memory.recalled",
        p: { subject: "Ana" },
      },
      {
        record: "entry",
        store: STORE,
        current: true,
        id: "j2",
        day: "2026-10-16",
        at: new Date(NOW - 2 * MIN).toISOString(),
        kind: "task.finished",
        ref: { run: "run-1" },
        p: { title: "Finding a dentist" },
      },
      { record: "summary", store: STORE, current: true, day: "2026-10-16", at: new Date(NOW - MIN).toISOString(), summary: "I found a dentist." },
      {
        record: "item",
        store: STORE,
        current: true,
        id: "i2",
        day: "2026-10-16",
        at: new Date(NOW - 2 * MIN).toISOString(),
        updatedAt: new Date(NOW - MIN).toISOString(),
        unit: "thread:main:9",
        ask: "Find a dentist",
        done: "Booked for Tuesday",
        state: "done",
        n: 1,
        source: { app: "chat", by: "person" },
        from: ["thread:main:3"],
        keep: true,
      },
      {
        record: "period",
        store: STORE,
        current: true,
        kind: "day",
        key: "2026-10-16",
        headline: "A day of errands",
        bullets: ["Found a dentist"],
        stillOpen: [],
        at: new Date(NOW - MIN).toISOString(),
      },
    ]);
    expect(jsonLines(entries.get("data/stickers.jsonl"))).toEqual([
      { store: STORE, current: true, id: "hello-named", name: "It has a name", pack: "hello", at: new Date(NOW - 3 * MIN).toISOString(), species: "hedgehog" },
      { store: STORE, current: true, id: "zz-from-a-newer-catalog", name: "A newer sticker", at: new Date(NOW - 2 * MIN).toISOString(), quiet: true },
    ]);
    expect(jsonLines(entries.get("data/todos.jsonl"))).toEqual([
      { store: STORE, current: true, id: "t-aaaaaaaaaa", starter: "setup", position: 2, state: "todo", added: new Date(NOW - 9 * MIN).toISOString() },
      {
        store: STORE,
        current: true,
        id: "t-bbbbbbbbbb",
        starter: "autonomy",
        parent: "t-aaaaaaaaaa",
        state: "done",
        added: new Date(NOW - 9 * MIN).toISOString(),
        done: new Date(NOW - 6 * MIN).toISOString(),
        by: "fact",
      },
      { store: STORE, current: true, id: "t-cccccccccc", title: "Book the dentist", position: 1, state: "todo", added: new Date(NOW - 8 * MIN).toISOString() },
    ]);
    expect(entries.get("README.md")).toContain(
      `## Stickers\n\nWhat you and Pip have done together, in the order you earned them.\n\n- It has a name (Hello), ${dayOf(NOW - 3 * MIN)}\n- A newer sticker, ${dayOf(NOW - 2 * MIN)}\n`,
    );
    expect(jsonLines(entries.get("data/connections.jsonl"))).toEqual([
      { provider: "gmail", label: "ana@example.com", level: "draft", lapsed: false, connectedAt: new Date(NOW).toISOString() },
    ]);
    expect(jsonLines(entries.get("data/routines.jsonl"))).toMatchObject([{ title: "Morning brief", when: "Weekdays at 07:00" }]);
    expect(jsonLines(entries.get("data/runs.jsonl"))).toMatchObject([{ title: "Finding a dentist", state: "running" }]);
    expect(jsonLines(entries.get("data/devices.jsonl"))).toMatchObject([{ device: "thisDeviceId", thisDevice: true, onAccount: true }]);
    expect(entries.get("unlock-log.md")).toContain("A permission was signed");
    expect(jsonLines(entries.get("data/messages.jsonl"))).toHaveLength(4);
    const manifest = JSON.parse(entries.get("manifest.json") ?? "{}");
    expect(manifest).toMatchObject({
      format: EXPORT_FORMAT,
      version: EXPORT_VERSION,
      made: new Date(NOW).toISOString(),
      device: { id: "thisDeviceId", platform: "web" },
      account: "accountId",
      counts: { messages: 4, sideChats: 1, notes: 2, connections: 1, devices: 1, logEntries: 1, erasedLeftOut: 0, unreadErasures: 0, unopened: 0 },
    });
    expect(manifest.unread).toEqual({});
    expect(entries.get("README.md")).toContain("conversation/main.md");
  });

  it("writes each thread in reading order, by seq, though the backend lists records by id", async () => {
    const { seal, device } = await account();
    // ids sort as text: storeNow-10 comes before storeNow-9
    const records = [9, 10, 11, 100, 2].map((seq) => message(seal, seq, `message number ${seq}`));
    const { entries } = await files(device, records);
    const main = entries.get("conversation/main.md") ?? "";
    const order = [2, 9, 10, 11, 100].map((seq) => main.indexOf(`message number ${seq}\n`));
    expect(order.every((at) => at > 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  it("names an earlier start's side chat by its id alone: titles are your Sylo's now", async () => {
    const { seal, device } = await account();
    const records = [
      message(seal, 1, "old side", { store: OLDER, thread: "t", at: NOW - 900 * MIN }),
      message(seal, 1, "Today's hello", { store: STORE, at: NOW - MIN }),
    ];
    const { entries } = await files(device, records, { ...NO_SHOWN, titles: new Map([["t", "Title of today"]]) });
    expect(entries.get("conversation/earlier-1/Side chat (t).md")).toContain("old side");
    expect([...entries.values()].some((text) => text.includes("Title of today"))).toBe(false);
  });

  it("puts what an earlier start of your Sylo kept apart from its current conversation, and its notes only in the JSON lines", async () => {
    const { seal, device } = await account();
    const records = [
      message(seal, 1, "From before the reset", { store: OLDER, at: NOW - 900 * MIN }),
      message(seal, 1, "Today's hello", { store: STORE, at: NOW - MIN }),
      seal("core", "note", `${OLDER}-n1`, { v: 2, store: OLDER, id: 1, at: NOW - 900 * MIN, by: "you", text: "An old note", rev: 1 }),
    ];
    const { entries, counts } = await files(device, records, { ...NO_SHOWN, reactions: new Map([[1, { reaction: "🎉" }]]) });
    expect(entries.get("conversation/main.md")).toContain("Today's hello");
    // reactions are your Sylo's now, by seq: the same seq of an earlier start carries none
    expect(entries.get("conversation/main.md")).toContain("_You reacted 🎉_");
    expect(entries.get("conversation/earlier-1/main.md")).not.toContain("reacted");
    expect(entries.get("conversation/main.md")).not.toContain("From before the reset");
    expect(entries.get("conversation/earlier-1/main.md")).toContain("From before the reset");
    expect(entries.get("notes.md")).not.toContain("An old note");
    expect(jsonLines(entries.get("data/notes.jsonl"))).toMatchObject([{ text: "An old note", current: false }]);
    expect(counts).toMatchObject({ earlierStarts: 1, messages: 2, notes: 0 });
  });

  it("leaves out a removed note's remains, a record that doesn't open, and one whose payload names another place", async () => {
    const { seal, device } = await account();
    const records = [
      message(seal, 1, "kept"),
      seal("core", "note", `${STORE}-n1`, { v: 2, store: STORE, id: 1, gone: NOW - MIN, rev: 3 }),
      // sealed under another record's address: it never opens as this one
      seal("conversation", "message", `${STORE}-2`, { v: 1, store: STORE, seq: 2, at: NOW, from: "person", text: "moved here", clientMessageId: "c2" }, 1, {
        id: `${STORE}-3`,
      }),
      // opens, but says it is another message
      seal("conversation", "message", `${STORE}-4`, { v: 1, store: STORE, seq: 5, at: NOW, from: "person", text: "says it is five", clientMessageId: "c5" }),
      { scope: "conversation", kind: "message", id: `${STORE}-6`, version: 1, envelope: "AAAA" },
      // a message is written once: what is at another version is no message's words (as your Sylo's read-back takes it)
      seal("conversation", "message", `${STORE}-7`, { v: 1, store: STORE, seq: 7, at: NOW, from: "person", text: "at version two", clientMessageId: "c7" }, 2),
    ];
    const { entries, counts, all } = await files(device, records);
    expect(counts).toMatchObject({ messages: 1, unopened: 4, notes: 0 });
    expect(all).not.toContain("at version two");
    expect(all).not.toContain("moved here");
    expect(all).not.toContain("says it is five");
    expect(entries.get("notes.md")).toContain("0 notes");
  });
});

describe("a note's subjects", () => {
  it("go into the JSON lines as the note names them, name and kind only, and under each note in notes.md as Mepedia's own export says them", async () => {
    const { seal, device } = await account();
    const about = [
      { name: "Ana", kind: "person" },
      { name: "Lisbon", kind: "place", key: "lisbon", secret: "not a subject's" },
    ];
    const records = [
      message(seal, 1, "hello"),
      seal("core", "note", `${STORE}-n1`, { v: 2, store: STORE, id: 1, at: NOW - MIN, by: "sylo", text: "Ana lives in Lisbon", rev: 1, about }),
      seal("core", "note", `${STORE}-n2`, { v: 2, store: STORE, id: 2, at: NOW - 2 * MIN, by: "you", text: "No subject", rev: 1, about: "junk" }),
    ];
    const { entries, all } = await files(device, records);
    expect(jsonLines(entries.get("data/notes.jsonl"))).toEqual([
      expect.objectContaining({
        text: "Ana lives in Lisbon",
        about: [
          { name: "Ana", kind: "person" },
          { name: "Lisbon", kind: "place" },
        ],
      }),
      expect.not.objectContaining({ about: expect.anything() }),
    ]);
    expect(all).not.toContain("not a subject's");
    expect(entries.get("notes.md")).toContain("- Ana lives in Lisbon\n  _About Ana (person) · Lisbon (place)_\n");
    expect(entries.get("notes.md")).not.toMatch(/No subject\n {2}_About/);
  });
});

describe("the names a note and a page keep as tokens", () => {
  it("are written as the names the person has now, by each start's own profile, and a {user} that was written stays as written", async () => {
    const { seal, device } = await account();
    const page = (store: string, id: string, extra: Record<string, unknown>) =>
      seal("core", "page", `${store}-p${id}`, { v: 1, store, id, by: "sylo", pins: [], conflicts: 0, rev: 2, ...extra });
    const records = [
      message(seal, 1, "hello"),
      seal("core", "profile", `${STORE}-profile`, { v: 1, name: "Pip", character: "hedgehog", personName: "Ana Lima", at: NOW - MIN }),
      seal("core", "profile", `${OLDER}-profile`, { v: 1, name: "Max", character: "fox", personName: "Bea", at: NOW - 900 * MIN }),
      seal("core", "note", `${STORE}-n1`, {
        v: 2,
        store: STORE,
        id: 1,
        at: NOW - MIN,
        by: "you",
        text: "{user} likes sushi. {user.first} likes tea.",
        rev: 1,
        tk: 1,
      }),
      seal("core", "note", `${STORE}-n2`, { v: 2, store: STORE, id: 2, at: NOW - 2 * MIN, by: "sylo", text: "{sylo} works for {user}.", rev: 1, tk: 1 }),
      // kept as words: a {user} in it is a {user}
      seal("core", "note", `${STORE}-n3`, { v: 2, store: STORE, id: 3, at: NOW - 3 * MIN, by: "you", text: "A template says {user}.", rev: 1 }),
      seal("core", "note", `${OLDER}-n1`, { v: 2, store: OLDER, id: 1, at: NOW - 900 * MIN, by: "you", text: "{user} lived in Oslo.", rev: 1, tk: 1 }),
      // a {user} the person wrote, kept as words by the escape, comes back as they wrote it
      seal("core", "note", `${STORE}-n4`, { v: 2, store: STORE, id: 4, at: NOW - 4 * MIN, by: "you", text: "Type {\u2060user} to greet.", rev: 1, tk: 1 }),
      page(STORE, "B".repeat(22), { address: "person/you", title: "You", article: "[[person/you|{user}]] likes walks.[^n2]", at: NOW - 2 * MIN, tk: 1 }),
    ];
    const { entries } = await files(device, records);
    const notes = entries.get("notes.md") ?? "";
    expect(notes).toContain("Ana Lima likes sushi. Ana likes tea.");
    expect(notes).toContain("Pip works for Ana Lima.");
    expect(notes).toContain("A template says {user}.");
    expect(notes).toContain("Type {user} to greet.");
    expect(notes).not.toContain("{user.first}");
    expect(jsonLines(entries.get("data/notes.jsonl")).map((each) => (each as { text: string }).text)).toContain("Bea lived in Oslo.");
    expect(entries.get("pages/person/you.md")).toContain("Ana Lima");
    expect(entries.get("pages/person/you.md")).not.toContain("{user}");
  });
});

describe("pages of Mepedia", () => {
  it("writes each page of the current start as its article in Markdown, every start's in data/pages.jsonl, and no removed page's remains", async () => {
    const { seal, device } = await account();
    const page = (store: string, id: string, extra: Record<string, unknown>) =>
      seal("core", "page", `${store}-p${id}`, { v: 1, store, id, by: "sylo", pins: [], conflicts: 0, rev: 2, ...extra });
    const ana = "A".repeat(22);
    const records = [
      message(seal, 1, "main one"),
      page(STORE, ana, { address: "person/ana-lima", title: "Ana Lima", article: "Ana designs lamps.[^n1]", at: NOW - MIN }),
      page(STORE, "B".repeat(22), { address: "person/you", title: "You", article: "You like walks.[^n2]\n\n## Work\n\nYou draw.[^n2]", at: NOW - 2 * MIN }),
      page(STORE, "C".repeat(22), { gone: NOW - MIN }),
      page(OLDER, "D".repeat(22), { address: "pet/rex", title: "Rex", article: "Rex barks.[^n1]", at: NOW - 900 * MIN }),
      // one whose address isn't a safe path, or whose record names another page: never written
      page(STORE, "E".repeat(22), { address: "person/../../x", title: "X", article: "X.[^n1]", at: NOW - MIN }),
      seal("core", "page", `${STORE}-p${"F".repeat(22)}`, {
        v: 1,
        store: STORE,
        id: ana,
        address: "person/f",
        title: "F",
        article: "F.[^n1]",
        by: "sylo",
        at: 1,
        rev: 1,
      }),
    ];
    const { entries, counts } = await files(device, records);
    expect(entries.get("pages/person/ana-lima.md")).toBe("# Ana Lima\n\nAna designs lamps.[^n1]\n");
    expect(entries.get("pages/person/you.md")).toBe("# You\n\nYou like walks.[^n2]\n\n## Work\n\nYou draw.[^n2]\n");
    expect([...entries.keys()].filter((name) => name.startsWith("pages/")).sort()).toEqual(["pages/person/ana-lima.md", "pages/person/you.md"]);
    expect(jsonLines(entries.get("data/pages.jsonl")).map((line) => [line.address, line.current])).toEqual(
      expect.arrayContaining([
        ["person/ana-lima", true],
        ["person/you", true],
        ["pet/rex", false],
      ]),
    );
    expect(jsonLines(entries.get("data/pages.jsonl"))).toHaveLength(3);
    expect(counts).toMatchObject({ pages: 2, earlierPages: 1, unopened: 2 });
    expect(entries.get("README.md")).toContain("pages/<kind>/<name>.md");
    // No sticker earned, no list of them.
    expect(entries.get("README.md")).not.toContain("## Stickers");
    expect(entries.get("data/stickers.jsonl")).toBe("");
    expect(entries.get("data/todos.jsonl")).toBe("");
  });
});

describe("the sticker book", () => {
  it("lists every start's stickers in the README, each once as first earned: a book read back may stay under an earlier start's record", async () => {
    const { seal, device } = await account();
    const book = (store: string, earned: Record<string, unknown>) =>
      seal("core", "stickers", `${store}-stickers`, `${JSON.stringify({ v: 1, rev: 1, earned, introduced: false, days: [] })}${" ".repeat(4000)}`);
    const records = [
      message(seal, 1, "main one"),
      book(OLDER, { "hello-named": { at: NOW - 900 * MIN, seen: true }, "sec-night-owl": { at: NOW - 800 * MIN, seen: true } }),
      book(STORE, { "hello-named": { at: NOW - 5 * MIN, seen: false }, "mem-noted": { at: NOW - 4 * MIN, seen: false } }),
    ];
    const { entries } = await files(device, records);
    expect(entries.get("README.md")).toContain(
      `- It has a name (Hello), ${dayOf(NOW - 900 * MIN)}\n- Night owl (Secret), ${dayOf(NOW - 800 * MIN)}\n- Noted (Memory), ${dayOf(NOW - 4 * MIN)}\n`,
    );
    // The data keeps each book as it is, by start.
    const lines = jsonLines(entries.get("data/stickers.jsonl")).map((line) => [line.store, line.id, line.current]);
    expect(lines).toHaveLength(4);
    expect(lines).toEqual(
      expect.arrayContaining([
        [OLDER, "hello-named", false],
        [OLDER, "sec-night-owl", false],
        [STORE, "hello-named", true],
        [STORE, "mem-noted", true],
      ]),
    );
  });
});

describe("the manifest's counts", () => {
  it("match what the archive holds, file by file, across stores, erasures and records that don't open", async () => {
    const { seal, device } = await account();
    const records = [
      message(seal, 1, "old main", { store: OLDER, at: NOW - 900 * MIN }),
      message(seal, 2, "old side", { store: OLDER, thread: "o", at: NOW - 899 * MIN }),
      message(seal, 1, "main one"),
      message(seal, 2, "side one", { thread: "a" }),
      message(seal, 3, "side two", { thread: "b" }),
      message(seal, 4, "erased", { thread: "c" }),
      erasure(seal, 5, "c"),
      { scope: "conversation", kind: "message", id: `${STORE}-6`, version: 1, envelope: "AAAA" },
      seal("core", "note", `${STORE}-n1`, { v: 2, store: STORE, id: 1, at: NOW - 2 * MIN, by: "you", text: "Current note", rev: 1 }),
      seal("core", "note", `${OLDER}-n1`, { v: 2, store: OLDER, id: 1, at: NOW - 900 * MIN, by: "you", text: "Earlier note", rev: 1 }),
      seal("core", "note", `${STORE}-n2`, { v: 2, store: STORE, id: 2, gone: NOW - MIN, rev: 2 }),
      seal("connectors", "connection", "AAAAAAAAAAAAAAAAAAAAAA", connection("AAAAAAAAAAAAAAAAAAAAAA")),
    ];
    const { entries, counts } = await files(device, records);
    const manifest = JSON.parse(entries.get("manifest.json") ?? "{}") as { counts: Record<string, number> };
    expect(manifest.counts).toEqual(counts);
    const conversations = [...entries.keys()].filter((name) => name.startsWith("conversation/"));
    const blocks = conversations.reduce((sum, name) => sum + ((entries.get(name) ?? "").match(/^\*\*(You|your Sylo)\*\* · /gm)?.length ?? 0), 0);
    const notes = jsonLines(entries.get("data/notes.jsonl"));
    expect(counts.messages).toBe(jsonLines(entries.get("data/messages.jsonl")).length);
    expect(counts.messages).toBe(blocks);
    expect(counts.sideChats).toBe(conversations.filter((name) => /^conversation\/[^/]+\(\w+\)\.md$/.test(name)).length);
    expect(counts.earlierStarts).toBe(new Set(conversations.flatMap((name) => name.match(/^conversation\/(earlier-\d+)\//)?.slice(1) ?? [])).size);
    expect(counts.notes).toBe(notes.filter((note) => note.current === true).length);
    expect(counts.notes).toBe((entries.get("notes.md") ?? "").match(/^- /gm)?.length ?? 0);
    expect(counts.earlierNotes).toBe(notes.filter((note) => note.current === false).length);
    expect(counts.connections).toBe(jsonLines(entries.get("data/connections.jsonl")).length);
    expect(counts.devices).toBe(jsonLines(entries.get("data/devices.jsonl")).length);
    expect(counts.logEntries).toBe(jsonLines(entries.get("data/unlock-log.jsonl")).length);
    expect(counts).toMatchObject({ messages: 5, sideChats: 2, earlierStarts: 1, notes: 1, earlierNotes: 1, erasedLeftOut: 1, unopened: 1 });
    // the README says what is left out, and why some parts may be missing
    const readme = entries.get("README.md") ?? "";
    for (const said of ["A side chat you erased isn't here", "tokens your connected", "couldn't open", "reactions on all but", "wasn't connected"]) {
      expect(readme).toContain(said);
    }
  });
});

describe("an erased side chat never goes in", () => {
  it("leaves out every message of a thread older than its erasure, and keeps what was written there since, the other threads and the main one", async () => {
    const { seal, device } = await account();
    const records = [
      message(seal, 1, "main before"),
      message(seal, 2, "erased one", { thread: "gone" }),
      message(seal, 3, "erased two", { thread: "gone" }),
      message(seal, 4, "another side chat", { thread: "other" }),
      erasure(seal, 5, "gone"),
      message(seal, 6, "written there since", { thread: "gone" }),
      message(seal, 7, "main after"),
    ];
    const { entries, counts, all } = await files(device, records);
    expect(all).not.toContain("erased one");
    expect(all).not.toContain("erased two");
    expect(entries.get("conversation/Side chat (gone).md")).toContain("written there since");
    expect(entries.get("conversation/Side chat (other).md")).toContain("another side chat");
    expect(entries.get("conversation/main.md")).toContain("main before");
    expect(entries.get("conversation/main.md")).toContain("main after");
    expect(counts).toMatchObject({ messages: 4, erasedLeftOut: 2, unreadErasures: 0 });
  });

  it("leaves out a journal entry of an erased thread, and every side thread's while an erasure can't be read, and keeps the rest", async () => {
    const journalEntry = (sealer: Seal, seq: number, extra: Record<string, unknown> = {}) =>
      sealer("core", "journal-entry", `${STORE}-j${seq}`, {
        v: 1,
        store: STORE,
        at: NOW - seq * MIN,
        day: "2026-10-16",
        kind: "task.finished",
        p: { title: `Task ${seq}` },
        ...extra,
      });
    const journalItem = (sealer: Seal, seq: number, extra: Record<string, unknown> = {}) =>
      sealer("core", "journal-item", `${STORE}-i${seq}`, {
        v: 1,
        store: STORE,
        day: "2026-10-16",
        at: NOW - seq * MIN,
        updatedAt: NOW - seq * MIN,
        unit: `task:${seq}`,
        ask: `Ask ${seq}`,
        state: "done",
        n: 1,
        ...extra,
      });
    const { seal, device } = await account();
    const read = await files(device, [
      message(seal, 1, "main"),
      message(seal, 2, "side", { thread: "gone" }),
      erasure(seal, 3, "gone"),
      journalEntry(seal, 1),
      journalEntry(seal, 2, { thread: "gone", p: { title: "Erased task ZQE" } }),
      journalEntry(seal, 3, { thread: "other" }),
      journalItem(seal, 1),
      journalItem(seal, 2, { thread: "gone", ask: "Erased ask ZQE" }),
      journalItem(seal, 3, { thread: "other" }),
      // made in the main thread, but drawn from the erased side thread too: it goes with that thread
      journalItem(seal, 4, { ask: "Read from the erased thread ZQE", reads: [{ unit: "chat:gone", thread: "gone", lo: 2, hi: 2 }] }),
      journalItem(seal, 5, { reads: [{ unit: "chat:other", thread: "other", lo: 3, hi: 3 }] }),
    ]);
    expect(read.all).not.toContain("ZQE");
    const lines = jsonLines(read.entries.get("data/journal.jsonl"));
    expect(lines.filter((line) => line.record === "entry").map((line) => line.id)).toEqual(["j3", "j1"]);
    expect(lines.filter((line) => line.record === "item").map((line) => line.id)).toEqual(["i5", "i3", "i1"]);
    // An erasure that doesn't open names no thread: no side thread's entry stays, the main thread's does.
    const unreadable = await files(device, [
      message(seal, 1, "main"),
      seal("conversation", "erasure", `${STORE}-e3`, { v: 1, nope: true }),
      journalEntry(seal, 1),
      journalEntry(seal, 3, { thread: "other" }),
      journalItem(seal, 1),
      journalItem(seal, 3, { thread: "other" }),
    ]);
    const kept = jsonLines(unreadable.entries.get("data/journal.jsonl"));
    expect(kept.filter((line) => line.record === "entry").map((line) => line.id)).toEqual(["j1"]);
    expect(kept.filter((line) => line.record === "item").map((line) => line.id)).toEqual(["i1"]);
  });

  it("leaves out every side-chat message older than an erasure this device can't open, in every thread, and nothing of the main thread", async () => {
    const { seal, device } = await account();
    const records = [
      message(seal, 1, "main kept"),
      message(seal, 2, "side a old", { thread: "a" }),
      message(seal, 3, "side b old", { thread: "b" }),
      // sealed under another address: it doesn't open here, and names only its seq
      seal("conversation", "erasure", `${STORE}-e4`, { v: 1, store: STORE, seq: 4, at: NOW, thread: "a" }, 1, { id: `${STORE}-e9` }),
      message(seal, 5, "side b new", { thread: "b" }),
      message(seal, 6, "main later"),
    ];
    const { entries, counts, all } = await files(device, records);
    expect(all).not.toContain("side a old");
    expect(all).not.toContain("side b old");
    expect(entries.get("conversation/Side chat (b).md")).toContain("side b new");
    expect(entries.get("conversation/main.md")).toContain("main kept");
    expect(counts).toMatchObject({ messages: 3, erasedLeftOut: 2, unreadErasures: 1 });
  });

  it("takes an erasure that opens as something else, or is withheld, for one it can't read", async () => {
    const { seal, device } = await account();
    const records = [
      message(seal, 1, "side old", { thread: "a" }),
      seal("conversation", "erasure", `${STORE}-e2`, { v: 1, note: "not an erasure" }),
      message(seal, 3, "side mid", { thread: "c" }),
      { scope: "conversation", kind: "erasure", id: `${STORE}-e4`, version: 1, withheld: "epoch_not_granted" },
      message(seal, 5, "side new", { thread: "a" }),
    ];
    const { counts, all } = await files(device, records);
    expect(all).not.toContain("side old");
    expect(all).not.toContain("side mid");
    expect(all).toContain("side new");
    expect(counts).toMatchObject({ unreadErasures: 2, erasedLeftOut: 2 });
  });

  it("takes an erasure whose payload names another place than its record for one it can't read", async () => {
    const { seal, device } = await account();
    const records = [
      message(seal, 2, "side a old", { thread: "a" }),
      message(seal, 5, "side b old", { thread: "b" }),
      // record e9, but its payload says it is e3 of thread a: what it took is unknown, so every side message below 9 goes
      seal("conversation", "erasure", `${STORE}-e9`, { v: 1, store: STORE, seq: 3, at: NOW, thread: "a" }),
      message(seal, 10, "side b new", { thread: "b" }),
    ];
    const { all, counts } = await files(device, records);
    expect(all).not.toContain("side a old");
    expect(all).not.toContain("side b old");
    expect(all).toContain("side b new");
    expect(counts).toMatchObject({ unreadErasures: 1, erasedLeftOut: 2 });
  });

  it("filters each store's messages by that store's erasures alone", async () => {
    const { seal, device } = await account();
    const records = [
      message(seal, 2, "older store side", { thread: "t", store: OLDER, at: NOW - 900 * MIN }),
      erasure(seal, 3, "t", OLDER),
      message(seal, 1, "current store side", { thread: "t", store: STORE, at: NOW - MIN }),
      // an unreadable erasure of the current store says nothing of the older store's messages
      { scope: "conversation", kind: "erasure", id: `${STORE}-e9`, version: 1, withheld: "epoch_not_granted" },
      message(seal, 1, "older store main", { store: OLDER, at: NOW - 901 * MIN }),
    ];
    const { all, counts } = await files(device, records);
    expect(all).not.toContain("older store side");
    expect(all).not.toContain("current store side");
    expect(all).toContain("older store main");
    expect(counts).toMatchObject({ erasedLeftOut: 2 });
  });

  it("never lets one store's erasures, read or not, leave out another store's messages", async () => {
    const { seal, device } = await account();
    const records = [
      // an earlier start erased its thread "t" at seq 3; an even earlier one has an erasure this device can't read at seq 90
      erasure(seal, 3, "t", OLDER),
      message(seal, 50, "older side u", { thread: "u", store: OLDER, at: NOW - 900 * MIN }),
      { scope: "conversation", kind: "erasure", id: "storeOldest-e90", version: 1, withheld: "epoch_not_granted" },
      message(seal, 1, "current side t", { thread: "t", store: STORE, at: NOW - MIN }),
    ];
    const { all, counts } = await files(device, records);
    expect(all).toContain("current side t");
    expect(all).toContain("older side u");
    expect(counts).toMatchObject({ messages: 2, erasedLeftOut: 0, unreadErasures: 1 });
  });

  it("leaves out a side chat this device asked to erase, or saw erased, though the backend still holds it", async () => {
    const { seal, device } = await account();
    const records = [
      message(seal, 1, "asked to erase", { thread: "asked" }),
      message(seal, 2, "erased elsewhere", { thread: "seen" }),
      message(seal, 3, "still here", { thread: "kept" }),
    ];
    const { all, counts } = await files(device, records, { ...NO_SHOWN, erasing: ["asked"], erased: ["seen"] });
    expect(all).not.toContain("asked to erase");
    expect(all).not.toContain("erased elsewhere");
    expect(all).toContain("still here");
    expect(counts).toMatchObject({ messages: 1, erasedLeftOut: 2 });
  });
});

/** Whether the archive has reached its central directory: past the conversation files. */
function finishing(sink: ReturnType<typeof memorySink>): boolean {
  return new TextDecoder().decode(sink.bytes()).includes("manifest.json");
}

describe("a side chat erased while the export runs", () => {
  /** An export whose backend gains `later` once the erasures have first been listed, and whose session says `latest` when asked again. */
  async function racing(device: Device, records: StoredRecord[], later: StoredRecord[], latest?: ExportShown) {
    const fake = backend(records, { devices: [] });
    const fetch = fake.fetch;
    let erasureListings = 0;
    const raced: typeof fake.fetch = async (url, init) => {
      const answer = await fetch(url, init);
      if (new URL(url).pathname === "/v1/records/conversation/erasure") {
        erasureListings += 1;
        if (erasureListings === 1) {
          records.push(...later);
        }
      }
      return answer;
    };
    const sink = memorySink();
    const outcome = await assemble({
      records: backendRecords({ ...target(fake), fetch: raced }, device),
      zip: new ZipWriter(sink, NOW),
      now: NOW,
      madeOn: { id: "d", platform: "web", words: "a browser" },
      shown: NO_SHOWN,
      ...(latest === undefined ? {} : { latest: () => latest }),
    }).then(
      (counts) => ({ counts }),
      (error: unknown) => ({ error }),
    );
    return { outcome, sink };
  }

  it("makes no file when an erasure reached the backend after the erasures were listed", async () => {
    const { seal, device } = await account();
    const records = [message(seal, 1, "main"), message(seal, 2, "words erased meanwhile", { thread: "t" })];
    const { outcome, sink } = await racing(device, records, [erasure(seal, 3, "t")]);
    expect("error" in outcome && outcome.error).toBeInstanceOf(ExportFailed);
    expect("error" in outcome && (outcome.error as ExportFailed).cause).toMatchObject({ name: "ErasedWhilePacking" });
    expect(() => unzip(sink.bytes())).toThrow();
  });

  it("makes no file when this device's session heard of the erasure while it packed", async () => {
    const { seal, device } = await account();
    const records = [message(seal, 1, "main"), message(seal, 2, "words erased meanwhile", { thread: "t" })];
    const { outcome } = await racing(device, records, [], { ...NO_SHOWN, erased: ["t"] });
    expect("error" in outcome && (outcome.error as ExportFailed).cause).toMatchObject({ name: "ErasedWhilePacking" });
    const lagging = await racing(device, [message(seal, 1, "main")], [], { ...NO_SHOWN, historyLagging: true });
    expect("error" in lagging.outcome && (lagging.outcome.error as ExportFailed).cause).toMatchObject({ name: "HistoryLagging" });
  });

  it("finishes when what was erased meanwhile is nothing the file holds", async () => {
    const { seal, device } = await account();
    const records = [message(seal, 1, "main"), message(seal, 2, "another side chat", { thread: "u" })];
    const { outcome, sink } = await racing(device, records, [erasure(seal, 3, "t")], { ...NO_SHOWN, erased: ["v"] });
    expect(outcome).toMatchObject({ counts: { messages: 2 } });
    expect(unzip(sink.bytes()).get("conversation/Side chat (u).md")).toContain("another side chat");
  });
});

describe("a large account", () => {
  it("reads every page, says how far it got of about how many, and writes every message", async () => {
    const { seal, device } = await account();
    const records = Array.from({ length: 250 }, (_, index) => message(seal, index + 1, `line ${index + 1}`));
    const { outcome, sink, progress, asked } = await run(device, records, {
      epochs: [{ kid: "A".repeat(43), records: 250, blobs: 0, scope: "conversation", epoch: 1 }],
    });
    expect(outcome).toMatchObject({ counts: { messages: 250 } });
    expect(asked.filter((path) => path.startsWith("/v1/records/conversation/message"))).toHaveLength(3);
    expect(asked.filter((path) => path.startsWith("/v1/records/conversation/message")).every((path) => path.includes("limit=100"))).toBe(true);
    const reading = progress.filter((each) => each.phase === "reading").map((each) => each.records);
    expect(reading).toEqual([...reading].sort((a, b) => a - b));
    expect(reading).toContain(100);
    expect(reading).toContain(200);
    expect(progress.every((each) => each.about === 250)).toBe(true);
    expect(progress.at(-1)).toMatchObject({ phase: "writing", written: 250, kept: 250 });
    const main = unzip(sink.bytes()).get("conversation/main.md") ?? "";
    expect(main.match(/^\*\*/gm)).toHaveLength(250);
  });

  it("stops at a cancel while the conversation files are written, with nothing finished", async () => {
    const { seal, device } = await account();
    const records = Array.from({ length: 250 }, (_, index) => message(seal, index + 1, `line ${index + 1}`));
    const fake = backend(records, { devices: [] });
    const sink = memorySink();
    let writing = false;
    const outcome = await assemble({
      records: backendRecords(target(fake), device),
      zip: new ZipWriter(sink, NOW),
      now: NOW,
      madeOn: { id: "d", platform: "web", words: "a browser" },
      progress: (progress) => {
        writing ||= progress.phase === "writing" && progress.written > 0;
      },
      // only once the files are being written, and never asked again by anything after them
      cancelled: () => writing && !finishing(sink),
    }).catch((error: unknown) => error);
    expect(outcome).toBeInstanceOf(ExportCancelled);
    expect(new TextDecoder().decode(sink.bytes())).not.toContain("line 250\n");
  });

  it("refuses a listing whose next page goes back", async () => {
    const { device } = await account();
    const opener = backendRecords(target(backend([])), device);
    const back: typeof opener = {
      ...opener,
      list: async (_scope, _kind, after) => ({ records: [{ id: "x", version: 1, at: NOW }], next: after === "m" ? "a" : "m" }),
    };
    const outcome = await assemble({
      records: back,
      zip: new ZipWriter(memorySink(), NOW),
      now: NOW,
      madeOn: { id: "d", platform: "web", words: "a browser" },
    }).catch((error: unknown) => error);
    expect(outcome).toBeInstanceOf(ExportFailed);
    expect((outcome as ExportFailed).cause).toMatchObject({ message: "list_records went back" });
  });

  it("stops at a cancel between pages, with nothing finished", async () => {
    const { seal, device } = await account();
    const records = Array.from({ length: 250 }, (_, index) => message(seal, index + 1, `line ${index + 1}`));
    const { outcome, sink, asked } = await run(device, records, { cancelAfter: 2 });
    expect("error" in outcome && outcome.error).toBeInstanceOf(ExportCancelled);
    expect(asked.filter((path) => path.startsWith("/v1/records/conversation/message")).length).toBeLessThan(3);
    expect(() => unzip(sink.bytes())).toThrow();
  });

  it("fails part-way with how far it got, when the backend stops answering", async () => {
    const { seal, device } = await account();
    const records = Array.from({ length: 250 }, (_, index) => message(seal, index + 1, `line ${index + 1}`));
    // listing 1 is the erasures, 2 and 3 the first pages of messages
    const { outcome } = await run(device, records, { failAt: 4 });
    expect("error" in outcome && outcome.error).toBeInstanceOf(ExportFailed);
    expect("error" in outcome && (outcome.error as ExportFailed).reached).toMatchObject({ phase: "reading", records: 200 });
  });
});

describe("nothing secret", () => {
  it("holds no token, key or credential: a connection's tokens, the backend token and this device's keys are nowhere in the file", async () => {
    const { seal, device, store, secrets } = await account();
    const records = [message(seal, 1, "hello"), seal("connectors", "connection", "AAAAAAAAAAAAAAAAAAAAAA", connection("AAAAAAAAAAAAAAAAAAAAAA"))];
    const { sink } = await run(device, records);
    const all = new TextDecoder().decode(sink.bytes());
    expect(all).toContain("ana@example.com");
    for (const secret of ["canary-access-token", "canary-refresh-token", "subject-1081", "backend-token-for-tests"]) {
      expect(all).not.toContain(secret);
    }
    // the activation's key object, each signed intent and the keys sealed to it
    expect(secrets.length).toBeGreaterThanOrEqual(3);
    for (const secret of secrets) {
      for (let at = 0; at + 16 <= secret.length; at += 16) {
        expect(all).not.toContain(secret.slice(at, at + 16));
      }
    }
    // the device's kept file holds its keys: no part of it is in the archive
    const kept = JSON.parse((await store.get("sylo.device")) ?? "{}") as { file?: string };
    expect(kept.file?.length).toBeGreaterThan(40);
    for (let at = 0; at + 24 <= (kept.file?.length ?? 0); at += 24) {
      expect(all).not.toContain(kept.file?.slice(at, at + 24));
    }
    // and no envelope the backend served
    for (const record of records) {
      expect(all).not.toContain(record.envelope?.slice(0, 32));
    }
  });
});

describe("nothing secret, whatever shape a record takes", () => {
  it("takes from a connection of a later shape only its label and the like: no new token, secret or nested credential", async () => {
    const { seal, device } = await account();
    const later = {
      ...connection("BBBBBBBBBBBBBBBBBBBBBB"),
      v: 2,
      clientSecret: "canary-client-secret",
      tokens: { id: "canary-id-token", device: "canary-device-code" },
      label: "ana@example.com",
    };
    const records = [seal("connectors", "connection", "BBBBBBBBBBBBBBBBBBBBBB", later)];
    const { all } = await files(device, records);
    for (const secret of ["canary-client-secret", "canary-id-token", "canary-device-code", "canary-access-token", "canary-refresh-token"]) {
      expect(all).not.toContain(secret);
    }
  });

  it("leaves out a note that says it is gone, whatever else it still holds", async () => {
    const { seal, device } = await account();
    const records = [
      message(seal, 1, "kept"),
      seal("core", "note", `${STORE}-n1`, {
        v: 2,
        store: STORE,
        id: 1,
        at: NOW - 2 * MIN,
        by: "you",
        text: "words on the put-back shelf",
        gone: NOW - MIN,
        rev: 2,
      }),
    ];
    const { all, counts } = await files(device, records);
    expect(all).not.toContain("words on the put-back shelf");
    expect(counts).toMatchObject({ notes: 0 });
  });

  it("wipes each record's opened bytes once read: the plaintext of a connection isn't left for the collector", async () => {
    const { seal, device } = await account();
    const records = [message(seal, 1, "hello"), seal("connectors", "connection", "AAAAAAAAAAAAAAAAAAAAAA", connection("AAAAAAAAAAAAAAAAAAAAAA"))];
    const fake = backend(records, { devices: [] });
    const listed = backendRecords(target(fake), device);
    const opened: Uint8Array[] = [];
    const watched = {
      list: listed.list,
      open: (scope: string, ctx: Parameters<typeof listed.open>[1], envelope: Uint8Array) => {
        const plaintext = listed.open(scope, ctx, envelope);
        if (plaintext !== undefined) {
          opened.push(plaintext);
        }
        return plaintext;
      },
    };
    await assemble({ records: watched, zip: new ZipWriter(memorySink(), NOW), now: NOW, madeOn: { id: "d", platform: "web", words: "a browser" } });
    expect(opened.length).toBeGreaterThanOrEqual(2);
    expect(opened.every((bytes) => bytes.every((byte) => byte === 0))).toBe(true);
  });
});

function connection(id: string) {
  return {
    v: 1,
    provider: "gmail",
    connection: id,
    label: "ana@example.com",
    subject: "subject-1081",
    level: "draft",
    scopes: ["openid"],
    connectedAt: NOW,
    generation: 1,
    access: "canary-access-token",
    accessExpires: NOW + 3_600_000,
    refresh: "canary-refresh-token",
  };
}

describe("the to-do list", () => {
  it("writes every start's list as it is, and leaves out one with an item it can't read", async () => {
    const { seal, device } = await account();
    const list = (store: string, items: unknown[]) =>
      seal("core", "todos", `${store}-todos`, `${JSON.stringify({ v: 1, rev: 1, catalog: 1, items, order: [] })}${" ".repeat(4000)}`);
    const records = [
      message(seal, 1, "main one"),
      list(OLDER, [{ id: "t-dddddddddd", title: "Water the plants", addedAt: NOW - 900 * MIN, state: "todo" }]),
      // An item that is both a starter's and titled, and so none a list holds: the whole list stays out.
      list(STORE, [{ id: "t-eeeeeeeeee", starter: "setup", title: "Both", addedAt: NOW - 5 * MIN, state: "todo" }]),
    ];
    const { entries, counts } = await files(device, records);
    const lines = jsonLines(entries.get("data/todos.jsonl")).map((line) => [line.store, line.id, line.current]);
    expect(lines).toEqual([[OLDER, "t-dddddddddd", false]]);
    expect(counts.unopened).toBe(1);
  });

  it("leaves out a list the edge would not read: a bad item, a repeated id, a parent naming nothing, a bad order or a time too far on", async () => {
    const { seal, device } = await account();
    const good = { id: "t-aaaaaaaaaa", title: "Water the plants", addedAt: NOW - 5 * MIN, state: "todo" };
    const bad: [string, unknown[], unknown[]?][] = [
      ["a done item with no way", [{ ...good, state: "done", doneAt: NOW }]],
      ["a title with spaces around it", [{ ...good, title: " Water " }]],
      ["a title with a control character", [{ ...good, title: "Water\u0007" }]],
      ["a title too long", [{ ...good, title: "x".repeat(121) }]],
      ["a repeated id", [good, { ...good }]],
      ["a parent that holds nothing", [{ ...good, parent: "t-zzzzzzzzzz" }]],
      ["a time past the end of dates", [{ ...good, addedAt: 9e15 }]],
      ["too many items", Array.from({ length: 201 }, (_, index) => ({ ...good, id: `t-${"a".repeat(9)}${String.fromCharCode(97 + (index % 26))}` }))],
      ["an order key of nothing", [good], ["x:nothing"]],
      ["an order key twice", [good], ["t:t-aaaaaaaaaa", "t:t-aaaaaaaaaa"]],
      ["too many order keys", [good], Array.from({ length: 401 }, (_, index) => `r:routine${index}`)],
    ];
    for (const [, items, order] of bad) {
      const records = [
        message(seal, 1, "main one"),
        seal("core", "todos", `${STORE}-todos`, `${JSON.stringify({ v: 1, rev: 1, catalog: 1, items, order: order ?? [] })}${" ".repeat(4000)}`),
      ];
      const { entries, counts } = await files(device, records);
      expect(entries.get("data/todos.jsonl")).toBe("");
      expect(counts.unopened).toBe(1);
    }
  });

  it("leaves out a record that names no start", async () => {
    const { seal, device } = await account();
    const records = [
      message(seal, 1, "main one"),
      seal("core", "todos", "-todos", `${JSON.stringify({ v: 1, rev: 1, catalog: 1, items: [], order: [] })}${" ".repeat(4000)}`),
    ];
    const { entries, counts } = await files(device, records);
    expect(entries.get("data/todos.jsonl")).toBe("");
    expect(counts.unopened).toBe(1);
  });
});

describe("what a paste leaves", () => {
  const first = "AAECAwQFBgcICQoLDA0ODw";
  const second = "AAECAwQFBgcICQoLDA0OEA";
  const third = "AAECAwQFBgcICQoLDA0OEQ";
  const pastedAt = Date.UTC(2026, 9, 14, 9, 0, 0);

  function source(seal: Seal, id: string, more: Record<string, unknown> = {}): StoredRecord {
    return seal("core", "source", `${STORE}-s${id}`, { v: 1, store: STORE, source: id, at: pastedAt, rev: 1, state: "kept", kind: "import", ...more });
  }

  function part(seal: Seal, id: string, number: number, parts: number, text: string): StoredRecord {
    return seal("core", "source-body", `${STORE}-b${id}${String(number).padStart(2, "0")}`, { v: 1, store: STORE, source: id, part: number, parts, text });
  }

  it("writes the words of a paste whole, in a file of their own, and the source with the file's name", async () => {
    const { seal, device } = await account();
    const { entries, counts } = await files(device, [
      source(seal, first, { hasBody: true, from: "chatgpt", recognised: "sure", title: "My ChatGPT memory" }),
      part(seal, first, 2, 2, " and she lives in Lisbon.\nSecond line"),
      part(seal, first, 1, 2, "You have a daughter called Ana"),
      source(seal, second, { kind: "message", anchor: { seq: 3 } }),
    ]);
    const path = `imports/2026-10-14-chatgpt-${first}.txt`;
    expect(entries.get(path)).toBe("You have a daughter called Ana and she lives in Lisbon.\nSecond line");
    expect([...entries.keys()].filter((name) => name.startsWith("imports/"))).toEqual([path]);
    expect(jsonLines(entries.get("data/sources.jsonl"))).toEqual([
      {
        store: STORE,
        current: true,
        source: first,
        kind: "import",
        at: new Date(pastedAt).toISOString(),
        state: "kept",
        from: "chatgpt",
        recognised: "sure",
        title: "My ChatGPT memory",
        body: path,
      },
      { store: STORE, current: true, source: second, kind: "message", at: new Date(pastedAt).toISOString(), state: "kept", anchor: { seq: 3 } },
    ]);
    expect(counts).toMatchObject({ sources: 2, importBodies: 1, unopened: 0 });
    expect(entries.get("README.md")).toContain("imports/<day>-<where from>-<id>.txt");
  });

  it("writes no words for a source that was deleted, though the backend still lists its parts, and none for a body that is not whole", async () => {
    const { seal, device } = await account();
    const { entries, counts, all } = await files(device, [
      source(seal, first, { state: "deleted", deletedAt: pastedAt + MIN, hasBody: true, from: "claude" }),
      part(seal, first, 1, 1, "Words the person deleted"),
      source(seal, second, { hasBody: true, from: "gemini" }),
      part(seal, second, 1, 2, "Only the first of two"),
      source(seal, third, { hasBody: true, from: "file" }),
      part(seal, third, 1, 1, "A paste that stands"),
      // the parts of a source nothing lists
      part(seal, "AAECAwQFBgcICQoLDA0OEg", 1, 1, "Words of a source no record names"),
    ]);
    expect([...entries.keys()].filter((name) => name.startsWith("imports/"))).toEqual([`imports/2026-10-14-file-${third}.txt`]);
    expect(all).not.toContain("Words the person deleted");
    expect(all).not.toContain("Only the first of two");
    expect(all).not.toContain("no record names");
    const lines = jsonLines(entries.get("data/sources.jsonl"));
    expect(lines.map((line) => [line.source, line.state, line.body])).toEqual([
      [first, "deleted", undefined],
      [second, "kept", undefined],
      [third, "kept", `imports/2026-10-14-file-${third}.txt`],
    ]);
    // a body that is not whole is a record the export could not give: it is counted
    expect(counts).toMatchObject({ sources: 3, importBodies: 1, unopened: 1 });
  });

  it("leaves out what is left of a source removed for good, without counting it unread, and a thread an erasure took from an anchor", async () => {
    const { seal, device } = await account();
    const { entries, counts } = await files(device, [
      message(seal, 1, "Hello"),
      erasure(seal, 5, "dentist"),
      seal("core", "source", `${STORE}-s${first}`, { v: 1, store: STORE, source: first, gone: true, rev: 4 }),
      source(seal, second, { kind: "conversation", state: "deleted", deletedAt: pastedAt + MIN, anchor: { thread: "dentist" } }),
      source(seal, third, { kind: "message", anchor: { thread: "other", seq: 2 } }),
    ]);
    expect(jsonLines(entries.get("data/sources.jsonl")).map((line) => [line.source, line.anchor])).toEqual([
      [second, undefined],
      [third, { thread: "other", seq: 2 }],
    ]);
    expect(counts).toMatchObject({ sources: 2, unopened: 0 });
  });

  it("does not take for a source a record whose payload says it belongs to another address", async () => {
    const { seal, device } = await account();
    const { entries, counts } = await files(device, [
      seal("core", "source", `${STORE}-s${first}`, { v: 1, store: STORE, source: second, at: pastedAt, rev: 1, state: "kept", kind: "import", hasBody: true }),
      seal("core", "source-body", `${STORE}-b${second}01`, { v: 1, store: STORE, source: first, part: 1, parts: 1, text: "Moved" }),
    ]);
    expect(entries.get("data/sources.jsonl")).toBe("");
    expect([...entries.keys()].some((name) => name.startsWith("imports/"))).toBe(false);
    expect(counts).toMatchObject({ sources: 0, importBodies: 0, unopened: 2 });
  });
});

describe("the documents your Sylo wrote", () => {
  const ref = (id: string, title: string, over: Record<string, unknown> = {}) => ({
    id: id.padEnd(22, "-"),
    kind: "document" as "document" | "picture",
    format: "md" as "md" | "webp",
    title,
    version: 2,
    state: "ready" as const,
    excerpt: "",
    bytes: 20,
    at: "2026-10-13T09:00:00.000Z",
    changedAt: "2026-10-13T09:30:00.000Z",
    kept: true,
    ...over,
  });
  const library = [
    ref("aaaaaa", "AI dev laptops 2026 comparison"),
    ref("bbbbbb", "AI dev laptops 2026 comparison"),
    ref("cccccc", "Lisbon: trip / plan"),
    ref("dddddd", "Gone quiet"),
  ];
  const bodies = new Map([
    [ref("aaaaaa", "").id, "# One\n\nFirst words."],
    [ref("bbbbbb", "").id, "# Two"],
    [ref("cccccc", "").id, "# Lisbon"],
  ]);
  const reader: ExportDocuments = { list: async () => library, body: async (id) => bodies.get(id) };

  it("writes each as a Markdown file as it is, a line each in data/documents.jsonl, and counts those it could not read", async () => {
    const { device } = await account();
    const { outcome, sink } = await run(device, [], { documents: reader });
    if (!("counts" in outcome)) {
      throw outcome.error;
    }
    const entries = unzip(sink.bytes());
    const names = [...entries.keys()].filter((name) => name.startsWith("documents/")).sort();
    expect(names).toEqual([
      "documents/ai-dev-laptops-2026-comparison-aaaaaa.md",
      "documents/ai-dev-laptops-2026-comparison-bbbbbb.md",
      "documents/lisbon-trip-plan-cccccc.md",
    ]);
    expect(entries.get("documents/ai-dev-laptops-2026-comparison-aaaaaa.md")).toBe("# One\n\nFirst words.");
    const lines = jsonLines(entries.get("data/documents.jsonl") ?? "");
    expect(lines).toHaveLength(4);
    expect(lines[0]).toMatchObject({
      title: "AI dev laptops 2026 comparison",
      version: 2,
      kept: true,
      file: "documents/ai-dev-laptops-2026-comparison-aaaaaa.md",
    });
    expect(lines[3]).toMatchObject({ title: "Gone quiet" });
    expect(lines[3]).not.toHaveProperty("file");
    expect(outcome.counts).toMatchObject({ documents: 3, unreadDocuments: 1 });
    expect(entries.get("README.md")).toContain("documents/<title>-<id>.md");
  });

  it("writes a picture it made as its WebP under pictures/, a line saying so in data/documents.jsonl, and leaves out one whose body is not base64", async () => {
    const { device } = await account();
    const picture = ref("pppppp", "A purple sunset over rolling hills", { kind: "picture", format: "webp", excerpt: "512x384", bytes: 16 });
    const broken = ref("qqqqqq", "A picture whose words are not base64", { kind: "picture", format: "webp", excerpt: "64x64", bytes: 9 });
    const webp = [0x52, 0x49, 0x46, 0x46, 0x1a, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50];
    const pictures: ExportDocuments = {
      list: async () => [picture, broken, library[0] as (typeof library)[number]],
      body: async (id) =>
        new Map([
          [picture.id, btoa(String.fromCharCode(...webp))],
          [broken.id, "<svg/>"],
        ]).get(id) ?? "# One",
    };
    const { outcome, sink } = await run(device, [], { documents: pictures });
    if (!("counts" in outcome)) {
      throw outcome.error;
    }
    const entries = unzip(sink.bytes());
    expect(entries.has(`pictures/${picture.id}.webp`)).toBe(true);
    expect(entries.has(`pictures/${broken.id}.webp`)).toBe(false);
    expect(entries.get(`pictures/${picture.id}.webp`)).toBe(String.fromCharCode(...webp));
    const lines = jsonLines(entries.get("data/documents.jsonl") ?? "");
    expect(lines[0]).toMatchObject({ kind: "picture", size: "512x384", title: "A purple sunset over rolling hills", file: `pictures/${picture.id}.webp` });
    expect(lines[1]).toMatchObject({ kind: "picture" });
    expect(lines[1]).not.toHaveProperty("file");
    // a document's line is as it was
    expect(lines[2]).not.toHaveProperty("kind");
    expect(outcome.counts).toMatchObject({ documents: 2, unreadDocuments: 1 });
    expect(entries.get("README.md")).toContain("pictures/<id>.webp");
  });

  it("makes an empty documents.jsonl, and counts none, when this device is connected but holds none; and none at all when it isn't connected", async () => {
    const { device } = await account();
    const none = await run(device, [], { documents: { list: async () => [], body: async () => undefined } });
    if (!("counts" in none.outcome)) {
      throw none.outcome.error;
    }
    expect(unzip(none.sink.bytes()).get("data/documents.jsonl")).toBe("");
    const offline = await run(device, []);
    if (!("counts" in offline.outcome)) {
      throw offline.outcome.error;
    }
    expect(unzip(offline.sink.bytes()).has("data/documents.jsonl")).toBe(false);
    expect(offline.outcome.counts).toMatchObject({ documents: 0, unreadDocuments: 0 });
  });
});

describe("the pictures of the pages", () => {
  const wire = (words: string) => encodeBase64url(new TextEncoder().encode(words));

  it("writes each as a file under pictures/, a line each in data/pictures.jsonl, and counts them, as the device holds them", async () => {
    const { device } = await account();
    const shown: ExportShown = {
      ...NO_SHOWN,
      pictures: new Map([
        ["sylo", wire("sylo-bytes")],
        ["you", wire("your-bytes")],
        ["AAAAAAAAAAAAAAAAAAAAAA", wire("page-bytes")],
      ]),
    };
    const { outcome, sink } = await run(device, [], { shown });
    if (!("counts" in outcome)) {
      throw outcome.error;
    }
    const entries = unzip(sink.bytes());
    expect([...entries.keys()].filter((name) => name.startsWith("pictures/")).sort()).toEqual([
      "pictures/AAAAAAAAAAAAAAAAAAAAAA.jpg",
      "pictures/sylo.jpg",
      "pictures/you.jpg",
    ]);
    expect(entries.get("pictures/you.jpg")).toBe("your-bytes");
    expect(jsonLines(entries.get("data/pictures.jsonl") ?? "")).toEqual([
      { key: "AAAAAAAAAAAAAAAAAAAAAA", page: "AAAAAAAAAAAAAAAAAAAAAA", bytes: 10, file: "pictures/AAAAAAAAAAAAAAAAAAAAAA.jpg" },
      { key: "sylo", page: "your Sylo's page", bytes: 10, file: "pictures/sylo.jpg" },
      { key: "you", page: "your own page", bytes: 10, file: "pictures/you.jpg" },
    ]);
    expect(outcome.counts).toMatchObject({ pictures: 3 });
    expect(entries.get("README.md")).toContain("pictures/<page>.jpg");
    // the record map says the export holds them
    expect(JSON.parse(entries.get("internal/record-map.json") ?? "[]").find((entry: { kind: string }) => entry.kind === "page-picture")).toMatchObject({
      disposition: { how: "sylo-only", shown: "pictures/" },
    });
  });

  it("makes no pictures file when this device shows none", async () => {
    const { device } = await account();
    const { outcome, sink } = await run(device, []);
    if (!("counts" in outcome)) {
      throw outcome.error;
    }
    expect(unzip(sink.bytes()).has("data/pictures.jsonl")).toBe(false);
    expect(outcome.counts).toMatchObject({ pictures: 0 });
  });
});
