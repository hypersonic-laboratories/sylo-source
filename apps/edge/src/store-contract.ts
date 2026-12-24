// What every Store does, whatever it keeps underneath. Each implementation's tests run it, so the sealed store can replace the plaintext one
// without its callers noticing.

import { ACTIVITY_AGE_MS, type ActivityStore, MAX_ACTIVITY_EVENTS } from "@sylo/loop/activity-store";
import { ArtifactRefused, type ArtifactStore } from "@sylo/loop/artifact-store";
import { ATTACH_CHUNK_BYTES, type AttachmentRef, AttachmentRefused, type AttachmentStore, type NewAttachment } from "@sylo/loop/attachment-store";
import { BriefRefused, MAX_BRIEF_ENTRY_TOKENS } from "@sylo/loop/brief";
import { type FeedMedia, FeedRefused, type FeedStore } from "@sylo/loop/feed-store";
import { type Idea, IdeaRefused, type IdeaStore } from "@sylo/loop/idea-store";
import {
  type ItemAdded,
  type ItemOp,
  type ItemOpResult,
  type JournalItem,
  type JournalItemStore,
  MAX_DAY_ITEMS,
  type NewItem,
  type PeriodKind,
  type PeriodRecord,
} from "@sylo/loop/journal-items-store";
import type { JournalStore, NewJournalEntry } from "@sylo/loop/journal-store";
import type { KnowHowStore } from "@sylo/loop/know-how";
import { recordOf } from "@sylo/loop/person-record";
import { type KeptReceipt, MAX_RECEIPTS_KEPT, RECEIPT_AGE_MS, type ReceiptStore } from "@sylo/loop/receipt-store";
import {
  AutonomyRefused,
  autonomyActs,
  autonomyVersion,
  type ChangedNote,
  KeepingRefused,
  keepingVersion,
  MAX_IMPORT_LINES,
  MAX_NOTE_SUBJECTS,
  MAX_NOTE_TEXT,
  MAX_NOTE_TOPIC,
  MAX_NOTES,
  MAX_SUBJECT_NAME,
  MAX_TOLD_NOTES,
  MERGE_AGAIN_KEY,
  NOTE_PUT_BACK_MS,
  NOTES_BASE,
  type Note,
  NoteRefused,
  type NoteStore,
  type NoteSubject,
  NotesFull,
  noteSubjectKinds,
  type Page,
  PageRefused,
  type PersonRecord,
  type Run,
  type RunStep,
  type Store,
  type SyloMessage,
} from "@sylo/loop/store";
import type { VoiceClip, VoiceStore } from "@sylo/loop/voice-store";
import { CLOSED_AGE_MS, LedgerRefused, MAX_CLOSED_ROWS, MAX_OPEN_ROWS, type SaidFrom, type WorkLedgerStore } from "@sylo/loop/work-ledger-store";
import { DEFAULT_APPS } from "@sylo/protocol/client/apps";
import { MAX_ARTIFACT_BYTES, MAX_ARTIFACTS, MAX_ARTIFACTS_TOTAL_BYTES } from "@sylo/protocol/client/artifacts";
import { ATTACH_LIMITS } from "@sylo/protocol/client/attachments";
import type { AuditEvent } from "@sylo/protocol/client/audit";
import type { FeedPost } from "@sylo/protocol/client/feed";
import type { AutonomyLevel } from "@sylo/protocol/client/frames";
import type { AskRow, LaneRow, LedgerRow } from "@sylo/protocol/work-ledger";
import { describe, expect, it, vi } from "vitest";
import { AppsRecordRefused, type AppsRecordStore } from "./apps-record/record.ts";
import type { EdgeRunStore } from "./ended-runs.ts";
import { KEPT_TOTALS, type KeptTotals, notHere, type Service } from "./services/services.ts";
import { legacyNotes, type WithLegacy } from "./source-contract.ts";
import { type EarnedSticker, type StickerBook, type StickerStore, StickersRefused } from "./sticker-book.ts";
import { awardIn } from "./stickers.ts";
import { type KeptTodo, type TodoList, type TodoStore, TodosRefused } from "./todo-list.ts";
import type { SentStore } from "./transcript-sent.ts";

/** The index of the first byte where `a` and `b` differ, their shorter length if one is a prefix of the other, or -1 when they are equal. */
function firstDifference(a: Uint8Array, b: Uint8Array): number {
  const length = Math.min(a.length, b.length);
  for (let index = 0; index < length; index += 1) {
    if (a[index] !== b[index]) {
      return index;
    }
  }
  return a.length === b.length ? -1 : length;
}

/** Runs `use` against a fresh, empty store. */
export type WithStore = (
  use: (
    store: Store & {
      readonly runs: EdgeRunStore;
      readonly stickers: StickerStore;
      readonly todos: TodoStore;
      readonly feed: FeedStore;
      readonly ideas: IdeaStore;
      readonly knowHow: KnowHowStore;
      readonly appsRecord: AppsRecordStore;
      readonly journal: JournalStore;
      readonly journalItems: JournalItemStore;
      readonly artifacts: ArtifactStore;
      readonly attachments: AttachmentStore;
      readonly voice: VoiceStore;
      readonly sent: SentStore;
      readonly activity: ActivityStore;
      readonly workLedger: WorkLedgerStore;
      readonly receipts: ReceiptStore;
      /** Logs an erasure of a conversation as code of the storage layout before the Journal's tables does: the log, and nothing of the Journal's items. */
      readonly eraseUnseen?: (thread: string, at: number) => void;
      /** The storage the store keeps its key-value entries in, to read what a store step left there. */
      readonly storage?: { readonly kv: { get<T = unknown>(key: string): T | undefined }; readonly sql: SqlStorage };
    },
  ) => Promise<void>,
) => Promise<void>;

/** A post that passes the schema: the n-th, written at the n-th minute of 2026-10-01, in the morning's edition. */
/** Keeps `Note 1` to `Note count` as imports of one batch each 50 lines: the quick way to a store at its size. */
async function fillTo(notes: NoteStore, count: number): Promise<void> {
  for (let from = 1; from <= count; from += 50) {
    const lines = Array.from({ length: Math.min(50, count - from + 1) }, (_, n) => `Note ${from + n}`);
    await notes.importLines(`fill-${from}`, "paste", lines, from);
  }
}

export function feedPost(n: number, extra: Partial<FeedPost> = {}): FeedPost {
  return {
    v: 2,
    id: `000000000000000000000000${String(n).padStart(2, "0")}`,
    edition: { id: "e-1", kind: "daily", localDate: "2026-10-01" },
    topic: { label: "Football", icon: "football" },
    title: `Headline ${n}`,
    body: `A short post number ${n}, with a [link](https://example.com/story-${n}).`,
    sources: [{ url: `https://example.com/story-${n}`, title: `Story ${n}`, site: "example.com" }],
    media: [],
    why: { text: "You asked for useful news.", basis: [{ kind: "brief" }] },
    storyKey: `story-${n}`,
    urlKeys: [],
    createdAt: new Date(Date.UTC(2026, 9, 1, 7, n)).toISOString(),
    ...extra,
  };
}

/** An idea that passes the schema: the n-th, made at the n-th minute of 2026-10-01 and lasting 14 days. */
export function idea(n: number, extra: Partial<Idea> = {}): Idea {
  return {
    v: 1,
    id: `000000000000000000000000${String(n).padStart(2, "0")}`,
    section: "time",
    icon: "newspaper",
    title: `I can draft your reply number ${n}`,
    body: `A short offer number ${n}.`,
    why: "I picked this because you wrote about it.",
    does: [{ name: "A draft", line: "Ready to read before it goes anywhere." }],
    basis: [{ kind: "note", line: "From what you've told me: your reply", ref: "n1" }],
    topic: "Replying",
    storyKey: `reply-${n}`,
    round: { id: "r-1", localDate: "2026-10-01" },
    createdAt: new Date(Date.UTC(2026, 9, 1, 7, n)).toISOString(),
    expiresAt: new Date(Date.UTC(2026, 9, 15, 7, n)).toISOString(),
    state: "open",
    ...extra,
  };
}

/** A picture of the n-th post: the m-th, kept at the m-th second of the morning, holding stand-in WebP bytes of the size asked. */
export function feedMedia(post: number, m: number, extra: Partial<FeedMedia> = {}, size = 3000): FeedMedia {
  const bytes = new Uint8Array(size);
  bytes.set([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]);
  for (let index = 12; index < size; index++) {
    bytes[index] = (index * 31 + post * 7 + m) & 0xff;
  }
  return {
    v: 1,
    id: `G${String(post).padStart(2, "0")}${String(m).padStart(2, "0")}`.padStart(26, "0"),
    post: feedPost(post).id,
    type: "image/webp",
    bytes,
    at: new Date(Date.UTC(2026, 9, 1, 7, post, m)).toISOString(),
    ...extra,
  };
}

/** Awards `ids` at `at`, as the sticker desk does: what is earned already stays as it was. */
const earn =
  (ids: readonly string[], at: number, species = "hedgehog") =>
  (book: StickerBook) =>
    awardIn(book, ids, { at, look: { species }, quiet: false })?.book;

const person = (n: number, extra: Partial<PersonRecord> = {}): PersonRecord => ({
  from: "person",
  text: `Message ${n}`,
  clientMessageId: `msg-${n}`,
  ...extra,
});
const sylo = (n: number, extra: Partial<SyloMessage> = {}): SyloMessage => ({ from: "sylo", text: `Reply ${n}`, messageId: `m-${n}`, ...extra });

/** The ids of the notes kept, newest first. */
async function keptIds(notes: NoteStore): Promise<number[]> {
  return (await notes.list({ limit: 100 })).map((note) => note.id);
}

function run(runId: string, startedAt: number, extra: Partial<Run> = {}): Run {
  return { runId, kind: "working", status: "running", startedAt, title: `Run ${runId}`, ...extra };
}

/** `value` without the members named, wherever they sit: the contract below is about words, versions and subjects, and the refs and weights have their own. */
function without(value: unknown, keys: readonly string[]): unknown {
  if (Array.isArray(value)) {
    return value.map((each) => without(each, keys));
  }
  if (typeof value !== "object" || value === null) {
    return value;
  }
  return Object.fromEntries(Object.entries(value).flatMap(([key, each]) => (keys.includes(key) ? [] : [[key, without(each, keys)]])));
}

/** A store's part as the contract below reads it: every answer without the members named. */
function answering<T extends object>(part: T, keys: readonly string[]): T {
  return new Proxy(part, {
    get(target, property) {
      const member: unknown = Reflect.get(target, property, target);
      if (typeof member !== "function") {
        return member;
      }
      return async (...args: unknown[]) => without(await member.apply(target, args), keys);
    },
  });
}

/** `storage` with each statement that holds `pattern` counted, for a test that bounds how often a store scans. */
export function countingStorage(storage: DurableObjectStorage, pattern: string): { readonly storage: DurableObjectStorage; readonly count: () => number } {
  let seen = 0;
  const sql = new Proxy(storage.sql, {
    get(target, key) {
      const member: unknown = Reflect.get(target, key, target);
      if (key !== "exec" || typeof member !== "function") {
        return typeof member === "function" ? member.bind(target) : member;
      }
      return (query: string, ...args: unknown[]) => {
        seen += query.includes(pattern) ? 1 : 0;
        return member.call(target, query, ...args);
      };
    },
  });
  const proxied = new Proxy(storage, {
    get(target, key) {
      const member: unknown = Reflect.get(target, key, target);
      if (key === "sql") {
        return sql;
      }
      return typeof member === "function" ? member.bind(target) : member;
    },
  });
  return { storage: proxied, count: () => seen };
}

/** Adds `many` notes and removes them one by one: the notes' ages are not scanned for once per note (a removal of everything must not be quadratic). */
export async function bulkRemoveScans(notes: NoteStore, many: number, scans: () => number): Promise<void> {
  for (let n = 1; n <= many; n++) {
    await notes.add(`Note ${n}`, n, { outside: false });
  }
  for (let n = 1; n <= many; n++) {
    await notes.remove({ ids: [n] }, many + n);
  }
  expect(await notes.count()).toBe(0);
  // Once, when the first note's time was first recorded: never again per note.
  expect(scans()).toBeGreaterThanOrEqual(1);
  expect(scans()).toBeLessThanOrEqual(2);
}

/** `openStore`, its notes and pages answering for what they always give. */
function answeringStore(openStore: WithStore): WithStore {
  return (use) => openStore((store) => use({ ...store, notes: answering(store.notes, ["sources"]), pages: answering(store.pages, ["importance"]) }));
}

/** The first half of what every store does: the chat, its runs, and the notes and pages. Halved so that a slow store can run each in a file of its own. */
export function describeChatAndNotesContract(name: string, openStore: WithStore): void {
  const withStore = answeringStore(openStore);
  describe(`${name}: the transcript`, () => {
    it("says what the latest messages are without their words, and reads the messages at given seqs, as latest reads them", async () => {
      await withStore(async ({ transcript }) => {
        await transcript.admit(person(1), 1000);
        await transcript.commit(sylo(2), 1001);
        await transcript.admit(person(3, { thread: "side-1" }), 1002);
        await transcript.commit(sylo(4, { runId: "run-1" }), 1003);
        await transcript.admit(person(5, { cardId: "card-1" }), 1004);
        await transcript.admit(person(6), 1005);
        const latest = await transcript.latest(1, 4);
        expect(await transcript.heads(1, 4)).toEqual([
          { seq: 3, from: "person", thread: "side-1" },
          { seq: 4, from: "sylo", run: true },
          { seq: 5, from: "person", card: true },
          { seq: 6, from: "person" },
        ]);
        expect((await transcript.heads(1, 4)).map((head) => head.seq)).toEqual(latest.map((message) => message.seq));
        expect(await transcript.bySeqs([6, 2, 3, 99])).toEqual((await transcript.latest(0, 10)).filter((message) => [2, 3, 6].includes(message.seq)));
        expect(await transcript.bySeqs([])).toEqual([]);
      });
    });

    it("says which messages were kept in a span of time, newest first up to the limit, without their words", async () => {
      await withStore(async ({ transcript }) => {
        await transcript.admit(person(1), 1000);
        await transcript.commit(sylo(2), 1001);
        await transcript.admit(person(3, { thread: "side-1" }), 2000);
        await transcript.commit(sylo(4, { runId: "run-1" }), 2001);
        await transcript.admit(person(5), 3000);
        expect(await transcript.between(1001, 2001, 10)).toEqual([
          { seq: 2, from: "sylo" },
          { seq: 3, from: "person", thread: "side-1" },
        ]);
        expect((await transcript.between(0, 9999, 2)).map((head) => head.seq)).toEqual([4, 5]);
        expect(await transcript.between(2002, 2999, 10)).toEqual([]);
        expect(await transcript.between(3000, 3000, 10)).toEqual([]);
      });
    });

    it("puts messages a turn took back on the queue, once, and only those still in the transcript", async () => {
      await withStore(async ({ transcript, queue }) => {
        await transcript.admit(person(1), 1000);
        await transcript.admit(person(2), 2000);
        await transcript.admit(person(3), 3000);
        await queue.consume([1, 2]);
        expect((await queue.pending()).map((message) => message.seq)).toEqual([3]);
        // One erased while its turn ran, and one never stored, put nothing back and break nothing.
        await transcript.deleteMessage(2, 4000);
        await queue.requeue?.([1, 1, 2, 99]);
        expect((await queue.pending()).map((message) => message.seq)).toEqual([1, 3]);
      });
    });

    it("records a message of the server's about a paste: numbered like any, queued for no turn, once per id, and kept with the source it names", async () => {
      await withStore(async ({ transcript, queue }) => {
        const mine = person(1);
        const imported = { ...person(2), clientMessageId: "paste-1", text: "Pasted 3 lines from ChatGPT", importSource: "AAAAAAAAAAAAAAAAAAAAA1" };
        await transcript.admit(mine, 1000);
        const recorded = await transcript.record(imported, 2000);
        expect(recorded).toEqual({ message: { ...imported, seq: 2, at: 2000 }, created: true });
        expect(await transcript.record({ ...imported, text: "Pasted 9 lines" }, 3000)).toEqual({ message: { ...imported, seq: 2, at: 2000 }, created: false });
        expect((await queue.pending()).map((message) => message.seq)).toEqual([1]);
        expect(await transcript.latest(0, 10)).toEqual([{ ...mine, seq: 1, at: 1000 }, recorded.message]);
      });
    });

    it("keeps the import a message of your Sylo's ends with the message, once per id (E7): read back as latest and by id, and none on a message that ends no import", async () => {
      await withStore(async ({ transcript }) => {
        const ends = { ...sylo(1), messageId: "import-ended-import-aaaaaaaaaaaaaaaaaaaaa1r1", source: "AAAAAAAAAAAAAAAAAAAAA1" };
        const plain = sylo(2);
        const stored = await transcript.commit(ends, 1000);
        await transcript.commit(plain, 1001);
        expect(stored).toEqual({ message: { ...ends, seq: 1, at: 1000 }, created: true });
        expect(await transcript.commit({ ...ends, text: "again" }, 2000)).toEqual({ message: { ...ends, seq: 1, at: 1000 }, created: false });
        const kept = await transcript.latest(0, 10);
        expect(kept).toEqual([
          { ...ends, seq: 1, at: 1000 },
          { ...plain, seq: 2, at: 1001 },
        ]);
        expect(await transcript.byId(ends.messageId)).toEqual({ ...ends, seq: 1, at: 1000 });
        expect(kept[1]).not.toHaveProperty("source");
      });
    });

    it("keeps where a person's words came from with the message: a tap on a quick reply, whose label was offered by clean work or by work that read outside content", async () => {
      await withStore(async ({ transcript }) => {
        const typed = person(1);
        const own = { ...person(2), tapped: "own" as const };
        const outside = { ...person(3), tapped: "outside" as const };
        for (const message of [typed, own, outside]) {
          await transcript.admit(message, 1000);
        }
        // read back as latest and a byId read it: the mark is part of the message, and a message without one was typed
        const kept = await transcript.latest(0, 10);
        expect(kept).toEqual([
          { ...typed, seq: 1, at: 1000 },
          { ...own, seq: 2, at: 1000 },
          { ...outside, seq: 3, at: 1000 },
        ]);
        expect(await transcript.byId(outside.clientMessageId)).toEqual({ ...outside, seq: 3, at: 1000 });
        expect(kept[0]).not.toHaveProperty("tapped");
      });
    });

    it("keeps that a person's words came over Slack with the message (`via`): read back by latest and by id, and a message without one has none", async () => {
      await withStore(async ({ transcript }) => {
        const typed = person(1);
        const slack = { ...person(2), via: "slack" as const };
        for (const message of [typed, slack]) {
          await transcript.admit(message, 1000);
        }
        const kept = await transcript.latest(0, 10);
        expect(kept).toEqual([
          { ...typed, seq: 1, at: 1000 },
          { ...slack, seq: 2, at: 1000 },
        ]);
        expect(await transcript.byId(slack.clientMessageId)).toEqual({ ...slack, seq: 2, at: 1000 });
        expect(kept[0]).not.toHaveProperty("via");
        // sent again under the same id, with or without the mark, it is the one message it was
        expect((await transcript.admit({ ...slack }, 2000)).created).toBe(false);
      });
    });

    it("says where a message of this id was committed, and nothing for an id it never kept", async () => {
      await withStore(async ({ transcript }) => {
        const mine = { ...person(1), clientMessageId: "said-1" };
        await transcript.admit(mine, 1000);
        expect(await transcript.acked("said-1")).toEqual({ seq: 1, at: 1000 });
        expect(await transcript.acked("never-said")).toBeUndefined();
      });
    });

    it("reads a message by its id, the person's clientMessageId or your Sylo's messageId, as latest reads it, and none for an id it never kept or erased", async () => {
      await withStore(async ({ transcript }) => {
        const mine = await transcript.admit(person(1), 1000);
        const reply = await transcript.commit(sylo(2), 1001);
        const side = await transcript.admit(person(3, { thread: "side-1" }), 1002);
        expect(await transcript.byId("msg-1")).toEqual(mine.message);
        expect(await transcript.byId("m-2")).toEqual(reply.message);
        expect(await transcript.byId("never-kept")).toBeUndefined();
        expect(await transcript.byId("msg-3")).toEqual(side.message);
        await transcript.erase("side-1", 2000);
        expect(await transcript.byId("msg-3")).toBeUndefined();
      });
    });

    it("keeps the message a reply names with the reply, in the clear store and the sealed one alike, and none on a message that names none", async () => {
      await withStore(async ({ transcript }) => {
        const replyTo = { messageId: "m-1", quote: "Reply 1" };
        await transcript.commit(sylo(1), 1000);
        const named = await transcript.admit(person(2, { text: "> Reply 1\n\nthanks", replyTo }), 1001);
        const plain = await transcript.admit(person(3), 1002);
        expect(named.message.replyTo).toEqual(replyTo);
        expect(await transcript.byId("msg-2")).toEqual(named.message);
        expect(await transcript.latest(0, 10)).toEqual([expect.objectContaining({ messageId: "m-1" }), named.message, plain.message]);
        expect(plain.message).not.toHaveProperty("replyTo");
      });
    });

    it("numbers messages from 1 without gaps, the person's and your Sylo's alike", async () => {
      await withStore(async ({ transcript }) => {
        expect(await transcript.latestSeq()).toBe(0);
        const first = await transcript.admit(person(1), 1000);
        expect(first).toEqual({ message: { ...person(1), seq: 1, at: 1000 }, created: true });
        const reply = await transcript.commit(sylo(1, { runId: "run-1" }), 2000);
        expect(reply).toEqual({ message: { ...sylo(1, { runId: "run-1" }), seq: 2, at: 2000 }, created: true });
        const steer = await transcript.admit(person(2, { runId: "run-1" }), 3000);
        const answer = await transcript.admit(person(3, { cardId: "card-1" }), 4000);
        expect(await transcript.latestSeq()).toBe(4);
        expect(await transcript.latest(0, 10)).toEqual([first.message, reply.message, steer.message, answer.message]);
      });
    });

    it("says which seqs are messages still kept, not one erased with its thread", async () => {
      await withStore(async ({ transcript }) => {
        await transcript.admit(person(1), 1000);
        await transcript.admit(person(2, { thread: "side-1" }), 2000);
        await transcript.admit(person(3), 3000);
        expect([...(await transcript.exists([1, 2, 3, 4, 99]))].sort()).toEqual([1, 2, 3]);
        await transcript.erase("side-1", 4000);
        expect([...(await transcript.exists([1, 2, 3]))].sort()).toEqual([1, 3]);
        expect((await transcript.exists([])).size).toBe(0);
      });
    });

    it("keeps each message's side thread, the person's and your Sylo's, and none for the main thread", async () => {
      await withStore(async ({ transcript, queue }) => {
        const main = await transcript.admit(person(1), 1000);
        const side = await transcript.admit(person(2, { thread: "side-1" }), 2000);
        const reply = await transcript.commit(sylo(1, { thread: "side-1" }), 3000);
        expect(side.message).toEqual({ ...person(2, { thread: "side-1" }), seq: 2, at: 2000 });
        expect(await transcript.latest(0, 10)).toEqual([main.message, side.message, reply.message]);
        expect(main.message).not.toHaveProperty("thread");
        expect(await queue.pending()).toEqual([main.message, side.message]);
      });
    });

    it("stores each clientMessageId and each messageId once, returning what was stored on a repeat", async () => {
      await withStore(async ({ transcript }) => {
        const admitted = await transcript.admit(person(1), 1000);
        expect(await transcript.admit({ ...person(1), text: "Something else" }, 2000)).toEqual({ message: admitted.message, created: false });
        const committed = await transcript.commit(sylo(1), 3000);
        expect(await transcript.commit({ ...sylo(1), text: "Again" }, 4000)).toEqual({ message: committed.message, created: false });
        expect(await transcript.latestSeq()).toBe(2);
      });
    });

    it("keeps no em dash in a message of Sylo's, whichever path committed it, and keeps code, addresses and quoted lines as written", async () => {
      await withStore(async ({ transcript }) => {
        const dash = "\u2014";
        const words = `You asked what the capital is ${dash} I'll answer that here.`;
        const code = `\`\`\`ts\nconst a = "x${dash}y";\n\`\`\``;
        const quoted = `> they said it ${dash} twice\n\n${words}\n\n${code}\nhttps://a.com/p${dash}q`;
        const main = await transcript.commit({ ...sylo(1), text: words }, 1000);
        const task = await transcript.commit(sylo(2, { runId: "run-1", text: words }), 2000);
        const side = await transcript.commit(sylo(3, { thread: "side-1", text: words }), 3000);
        const mixed = await transcript.commit({ ...sylo(4), text: quoted }, 4000);
        for (const stored of [main, task, side]) {
          expect(stored.message.text).toBe("You asked what the capital is - I'll answer that here.");
        }
        expect(mixed.message.text).toBe(
          `> they said it ${dash} twice\n\nYou asked what the capital is - I'll answer that here.\n\n${code}\nhttps://a.com/p${dash}q`,
        );
        const read = await transcript.latest(0, 10);
        expect(read.filter((message) => message.from === "sylo" && message.text.includes(`is ${dash}`))).toEqual([]);
      });
    });

    it("gives the latest messages after a seq, oldest first", async () => {
      await withStore(async ({ transcript }) => {
        for (let n = 1; n <= 6; n++) {
          await transcript.admit(person(n), n);
        }
        const seqs = async (afterSeq: number, limit: number) => (await transcript.latest(afterSeq, limit)).map((message) => message.seq);
        expect(await seqs(2, 10)).toEqual([3, 4, 5, 6]);
        expect(await seqs(0, 3)).toEqual([4, 5, 6]);
        expect(await seqs(6, 3)).toEqual([]);
      });
    });

    it("gives the messages of one thread around a seq, oldest first, and says whether the thread goes on each side", async () => {
      await withStore(async ({ transcript }) => {
        // Seqs 1 to 9: the main thread's are the odd ones, the side thread's the even.
        for (let n = 1; n <= 9; n++) {
          await transcript.admit(person(n, n % 2 === 0 ? { thread: "side-1" } : {}), n * 1000);
        }
        const around = async (seq: number, thread: string | undefined, before: number, after: number) => {
          const kept = await transcript.around(seq, thread, before, after);
          return { held: kept.held, seqs: kept.messages.map((one) => one.seq), moreBefore: kept.moreBefore, moreAfter: kept.moreAfter };
        };
        expect(await around(5, undefined, 1, 1)).toEqual({ held: true, seqs: [3, 5, 7], moreBefore: true, moreAfter: true });
        expect(await around(5, undefined, 2, 2)).toEqual({ held: true, seqs: [1, 3, 5, 7, 9], moreBefore: false, moreAfter: false });
        expect(await around(5, undefined, 20, 20)).toEqual({ held: true, seqs: [1, 3, 5, 7, 9], moreBefore: false, moreAfter: false });
        expect(await around(5, undefined, 0, 0)).toEqual({ held: true, seqs: [5], moreBefore: true, moreAfter: true });
        expect(await around(1, undefined, 3, 1)).toEqual({ held: true, seqs: [1, 3], moreBefore: false, moreAfter: true });
        expect(await around(9, undefined, 1, 3)).toEqual({ held: true, seqs: [7, 9], moreBefore: true, moreAfter: false });
        expect(await around(4, "side-1", 1, 1)).toEqual({ held: true, seqs: [2, 4, 6], moreBefore: false, moreAfter: true });
        expect(await around(8, "side-1", 5, 5)).toEqual({ held: true, seqs: [2, 4, 6, 8], moreBefore: false, moreAfter: false });
        const [only] = (await transcript.around(4, "side-1", 0, 0)).messages;
        expect(only).toEqual({ from: "person", seq: 4, at: 4000, text: "Message 4", clientMessageId: "msg-4", thread: "side-1" });
      });
    });

    it("gives a thread's newest messages (the main thread's without one), oldest first, and says whether it holds older ones; it never goes on after them", async () => {
      await withStore(async ({ transcript }) => {
        // Seqs 1 to 9: the main thread's are the odd ones up to 7, side-1's the even ones up to 6, and side-2's are 8 and 9.
        const threads = new Map([
          [2, "side-1"],
          [4, "side-1"],
          [6, "side-1"],
          [8, "side-2"],
          [9, "side-2"],
        ]);
        for (let n = 1; n <= 9; n++) {
          const thread = threads.get(n);
          await transcript.admit(person(n, thread === undefined ? {} : { thread }), n * 1000);
        }
        const newest = async (thread: string | undefined, count: number) => {
          const kept = await transcript.newest(thread, count);
          return { held: kept.held, seqs: kept.messages.map((one) => one.seq), moreBefore: kept.moreBefore, moreAfter: kept.moreAfter };
        };
        expect(await newest("side-1", 2)).toEqual({ held: true, seqs: [4, 6], moreBefore: true, moreAfter: false });
        expect(await newest("side-1", 3)).toEqual({ held: true, seqs: [2, 4, 6], moreBefore: false, moreAfter: false });
        expect(await newest("side-1", 20)).toEqual({ held: true, seqs: [2, 4, 6], moreBefore: false, moreAfter: false });
        expect(await newest("side-1", 1)).toEqual({ held: true, seqs: [6], moreBefore: true, moreAfter: false });
        // Without a thread it is the main thread's: only the messages that have none, whatever the side threads hold above them.
        expect(await newest(undefined, 2)).toEqual({ held: true, seqs: [5, 7], moreBefore: true, moreAfter: false });
        expect(await newest(undefined, 20)).toEqual({ held: true, seqs: [1, 3, 5, 7], moreBefore: false, moreAfter: false });
        // Another thread's messages are never among them, whatever their seqs.
        expect(await newest("side-2", 20)).toEqual({ held: true, seqs: [8, 9], moreBefore: false, moreAfter: false });
        const [last] = (await transcript.newest("side-1", 1)).messages;
        expect(last).toEqual({ from: "person", seq: 6, at: 6000, text: "Message 6", clientMessageId: "msg-6", thread: "side-1" });
        // Newer messages of the thread move the window; one of another thread does not.
        await transcript.admit(person(10, { thread: "side-1" }), 10_000);
        await transcript.admit(person(11), 11_000);
        expect(await newest("side-1", 2)).toEqual({ held: true, seqs: [6, 10], moreBefore: true, moreAfter: false });
        expect(await newest(undefined, 1)).toEqual({ held: true, seqs: [11], moreBefore: true, moreAfter: false });
      });
    });

    it("holds no newest messages for a thread never written in, unknown or erased, and takes an erased thread's out", async () => {
      await withStore(async ({ transcript }) => {
        await transcript.admit(person(1), 1000);
        await transcript.admit(person(2, { thread: "side-1" }), 2000);
        await transcript.admit(person(3, { thread: "side-2" }), 3000);
        const nothing = { held: false, messages: [], moreBefore: false, moreAfter: false };
        expect(await transcript.newest("nowhere", 5)).toEqual(nothing);
        expect((await transcript.newest(undefined, 5)).messages.map((message) => message.seq)).toEqual([1]);
        expect((await transcript.newest("side-1", 5)).messages.map((message) => message.seq)).toEqual([2]);
        await transcript.erase("side-1", 4000);
        expect(await transcript.newest("side-1", 5)).toEqual(nothing);
        expect((await transcript.newest("side-2", 5)).messages.map((message) => message.seq)).toEqual([3]);
      });
    });

    it("reads every thread newest first, below a seq or from the newest, and says whether the transcript goes on below; never an erased message", async () => {
      await withStore(async ({ transcript }) => {
        for (let n = 1; n <= 6; n++) {
          await transcript.admit(person(n, n % 3 === 0 ? { thread: "side-1" } : {}), n * 1000);
        }
        const older = async (beforeSeq: number | undefined, limit: number) => {
          const read = await transcript.older(beforeSeq, limit);
          return { seqs: read.messages.map((one) => one.seq), looked: read.looked, lowest: read.lowest, more: read.more };
        };
        expect(await older(undefined, 4)).toEqual({ seqs: [6, 5, 4, 3], looked: 4, lowest: 3, more: true });
        expect(await older(3, 4)).toEqual({ seqs: [2, 1], looked: 2, lowest: 1, more: false });
        expect(await older(1, 4)).toEqual({ seqs: [], looked: 0, lowest: undefined, more: false });
        expect((await transcript.older(4, 1)).messages).toEqual([
          { from: "person", seq: 3, at: 3000, text: "Message 3", clientMessageId: "msg-3", thread: "side-1" },
        ]);
        await transcript.erase("side-1", 7000);
        expect(await older(undefined, 10)).toEqual({ seqs: [5, 4, 2, 1], looked: 4, lowest: 1, more: false });
      });
    });

    it("holds no message at a seq that is another thread's, never given, an erasure's or erased", async () => {
      await withStore(async ({ transcript }) => {
        await transcript.admit(person(1), 1000);
        await transcript.admit(person(2, { thread: "side-1" }), 2000);
        await transcript.admit(person(3, { thread: "side-2" }), 3000);
        const nothing = { held: false, messages: [], moreBefore: false, moreAfter: false };
        expect(await transcript.around(2, undefined, 5, 5)).toEqual(nothing);
        expect(await transcript.around(1, "side-1", 5, 5)).toEqual(nothing);
        expect(await transcript.around(2, "side-2", 5, 5)).toEqual(nothing);
        expect(await transcript.around(9, undefined, 5, 5)).toEqual(nothing);
        await transcript.erase("side-1", 4000);
        expect(await transcript.around(2, "side-1", 5, 5)).toEqual(nothing);
        // The erasure took seq 4, and the thread's messages are out of the others' windows.
        expect(await transcript.around(4, undefined, 5, 5)).toEqual(nothing);
        expect((await transcript.around(1, undefined, 5, 5)).messages.map((message) => message.seq)).toEqual([1]);
        expect((await transcript.around(3, "side-2", 5, 5)).messages.map((message) => message.seq)).toEqual([3]);
      });
    });
  });

  describe(`${name}: erasing a side thread`, () => {
    it("erases its messages wherever they wait, and the runs that ended there with their mail, under the next seq", async () => {
      await withStore(async ({ transcript, queue, runs, mail }) => {
        const main = await transcript.admit(person(1), 1000);
        await transcript.admit(person(2, { thread: "side-1" }), 2000);
        await transcript.commit(sylo(1, { thread: "side-1" }), 3000);
        await transcript.admit(person(3, { thread: "side-1", runId: "run-live" }), 4000, "run-live");
        const other = await transcript.commit(sylo(2, { thread: "side-2" }), 5000);
        await runs.put(run("run-done", 1500, { thread: "side-1", status: "done", endedAt: 2500 }));
        await runs.put(run("run-live", 1600, { thread: "side-1" }));
        await runs.put(run("run-main", 1700, { status: "stopped", endedAt: 2600 }));
        await mail.relay("run-done", "Passed on", 2700);
        await mail.relay("run-live", "Still going", 2800);

        const erased = await transcript.erase("side-1", 6000);
        expect(erased).toEqual({ erasure: { seq: 6, at: 6000, thread: "side-1" }, created: true });
        expect(await transcript.latest(0, 10)).toEqual([main.message, other.message]);
        expect(await queue.pending()).toEqual([main.message]);
        expect(await runs.get("run-done")).toBeUndefined();
        expect(await runs.get("run-live")).toEqual(run("run-live", 1600, { thread: "side-1" }));
        expect(await runs.get("run-main")).toEqual(run("run-main", 1700, { status: "stopped", endedAt: 2600 }));
        expect(await mail.pending("run-done")).toEqual([]);
        expect((await mail.pending("run-live")).map((letter) => letter.text)).toEqual(["Still going"]);
        expect(await transcript.latestSeq()).toBe(6);
        expect(await transcript.erasures(0)).toEqual([{ seq: 6, at: 6000, thread: "side-1" }]);
        expect(await transcript.erasures(6)).toEqual([]);
        expect((await transcript.admit(person(4), 7000)).message.seq).toBe(7);
      });
    });

    it("leaves the person's notes, one kept from a message of that thread among them, and they change and go as before", async () => {
      await withStore(async ({ transcript, notes }) => {
        await transcript.admit(person(1), 1000);
        const side = await transcript.admit(person(2, { thread: "side-1" }), 2000);
        const kept = await notes.add("Kept from the side thread", 2500, { outside: false, seq: side.message.seq, topic: "Trips" });
        const other = await notes.add("Kept before", 2600, { outside: false });
        await transcript.erase("side-1", 3000);
        expect(await notes.list({ limit: 10 })).toEqual([other, kept]);
        expect(await notes.search("side thread", 10)).toEqual([kept]);
        expect(await notes.count()).toBe(2);
        expect(await notes.edit(1, 1, { text: "Corrected since" }, 4000, "you")).toMatchObject({ outcome: "done", note: { id: 1, seq: side.message.seq } });
        expect(await notes.remove({ ids: [1] }, 5000)).toMatchObject([{ id: 1, version: 3 }]);
        expect(await notes.list({ limit: 10 })).toEqual([other]);
      });
    });

    it("never gives an erased seq again, though the newest messages were the ones erased", async () => {
      await withStore(async ({ transcript }) => {
        await transcript.admit(person(1), 1000);
        await transcript.admit(person(2, { thread: "side-1" }), 2000);
        await transcript.commit(sylo(1, { thread: "side-1" }), 3000);
        expect((await transcript.erase("side-1", 4000)).erasure.seq).toBe(4);
        expect(await transcript.latestSeq()).toBe(4);
        expect((await transcript.commit(sylo(2), 5000)).message.seq).toBe(5);
      });
    });

    it("gives back the erasure of a thread erased before that holds no message, and erases one written in since", async () => {
      await withStore(async ({ transcript }) => {
        await transcript.admit(person(1, { thread: "side-1" }), 1000);
        const first = await transcript.erase("side-1", 2000);
        expect(await transcript.erase("side-1", 3000)).toEqual({ erasure: first.erasure, created: false });
        expect(await transcript.latestSeq()).toBe(2);
        await transcript.admit(person(2, { thread: "side-1" }), 4000);
        expect(await transcript.erase("side-1", 5000)).toEqual({ erasure: { seq: 4, at: 5000, thread: "side-1" }, created: true });
        expect(await transcript.erasures(1)).toEqual([first.erasure, { seq: 4, at: 5000, thread: "side-1" }]);
      });
    });

    it("erases a thread that never held a message under a seq of its own, so the device that asked hears back", async () => {
      await withStore(async ({ transcript }) => {
        expect(await transcript.erase("side-9", 1000)).toEqual({ erasure: { seq: 1, at: 1000, thread: "side-9" }, created: true });
      });
    });
  });

  describe(`${name}: deleting one message`, () => {
    it("takes the message out with its queue entry and reactions, gives the deletion the next seq, and keeps the rest of the thread", async () => {
      await withStore(async ({ transcript, queue, reactions }) => {
        await transcript.admit(person(1), 1000);
        await transcript.commit(sylo(1), 2000);
        await transcript.admit(person(2), 3000);
        await reactions.set({ seq: 1, at: 3500, from: "person", emoji: "👍" });
        await reactions.set({ seq: 1, at: 3600, from: "sylo", emoji: "❤️" });
        const deleted = await transcript.deleteMessage(1, 4000);
        expect(deleted).toEqual({ deletion: { seq: 4, at: 4000, message: 1 }, created: true });
        expect((await transcript.latest(0, 10)).map((message) => message.seq)).toEqual([2, 3]);
        expect((await queue.pending()).map((message) => message.seq)).toEqual([3]);
        expect((await reactions.latest(10)).map((reaction) => reaction.seq)).toEqual([]);
        expect(await transcript.exists([1, 2, 3])).toEqual(new Set([2, 3]));
        expect(await transcript.latestSeq()).toBe(4);
        expect(await transcript.deletions(0)).toEqual([{ seq: 4, at: 4000, message: 1 }]);
        expect(await transcript.deletions(4)).toEqual([]);
        // It is no thread's erasure, and never gives its seq to another message.
        expect(await transcript.erasures(0)).toEqual([]);
        expect((await transcript.commit(sylo(2), 5000)).message.seq).toBe(5);
      });
    });

    it("deletes your Sylo's message too, remembers the thread it was in, and answers a repeat with the same deletion", async () => {
      await withStore(async ({ transcript }) => {
        await transcript.admit(person(1, { thread: "side-1" }), 1000);
        await transcript.commit(sylo(1, { thread: "side-1" }), 2000);
        const first = await transcript.deleteMessage(2, 3000);
        expect(first).toEqual({ deletion: { seq: 3, at: 3000, message: 2 }, created: true, thread: "side-1" });
        expect(await transcript.deleteMessage(2, 4000)).toEqual({ deletion: { seq: 3, at: 3000, message: 2 }, created: false });
        expect(await transcript.latestSeq()).toBe(3);
        expect((await transcript.latest(0, 10)).map((message) => message.seq)).toEqual([1]);
      });
    });

    it("answers a resend of a deleted message as a repeat of the seq it had, stores it nowhere, and still stores a message of another id", async () => {
      await withStore(async ({ transcript, queue }) => {
        const first = await transcript.admit(person(1), 1000);
        await transcript.admit(person(2), 2000);
        const deleted = await transcript.deleteMessage(first.message.seq, 3000);
        const deletion = { seq: 3, at: 3000, message: 1 };
        expect(deleted).toMatchObject({ deletion, created: true });
        // the ack was lost and the device sends it again, after a reconnect or a relaunch, under the same id
        const again = await transcript.admit({ ...person(1), text: "Sent again" }, 4000);
        expect(again).toEqual({ message: { ...person(1), text: "Sent again", seq: 1, at: 3000 }, created: false, deleted: deletion });
        expect((await transcript.record(person(1), 4100)).deleted).toEqual(deletion);
        expect(await transcript.acked("msg-1")).toEqual({ seq: 1, at: 3000 });
        expect(await transcript.latestSeq()).toBe(3);
        expect((await transcript.latest(0, 10)).map((message) => message.seq)).toEqual([2]);
        expect((await queue.pending()).map((message) => message.seq)).toEqual([2]);
        const other = await transcript.admit(person(4), 5000);
        expect(other).toMatchObject({ message: { seq: 4 }, created: true });
        expect(other).not.toHaveProperty("deleted");
        // a repeat of a message still kept names no deletion
        expect(await transcript.admit(person(2), 6000)).toMatchObject({ message: { seq: 2 }, created: false });
        expect(await transcript.admit(person(2), 6000)).not.toHaveProperty("deleted");
      });
    });

    it("deletes a message stored again under an id an earlier tombstone holds, keeps both tombstones, and answers a resend with the latest", async () => {
      await withStore(async ({ transcript, storage }) => {
        const sql = storage?.sql;
        if (sql === undefined) {
          throw new Error("the store's storage is needed");
        }
        await transcript.deleteMessage((await transcript.admit(person(1), 1000)).message.seq, 2000);
        // The message is stored again under its id, as a history read back can: the earlier tombstone still holds the id.
        sql.exec("UPDATE erasures SET client_message_id = NULL");
        const again = await transcript.admit(person(1), 3000);
        expect(again).toMatchObject({ message: { seq: 3 }, created: true });
        sql.exec("UPDATE erasures SET client_message_id = 'msg-1' WHERE seq = 2");
        const latest = { seq: 4, at: 4000, message: 3 };
        expect(await transcript.deleteMessage(3, 4000)).toMatchObject({ deletion: latest, created: true });
        expect(await transcript.deletions(0)).toEqual([{ seq: 2, at: 2000, message: 1 }, latest]);
        expect(await transcript.admit(person(1), 5000)).toMatchObject({ message: { seq: 3, at: 4000 }, created: false, deleted: latest });
        expect(await transcript.acked("msg-1")).toEqual({ seq: 3, at: 4000 });
        expect(await transcript.latestSeq()).toBe(4);
      });
    });

    it("deletes nothing for a seq that holds no message, and leaves a thread's erasure alone", async () => {
      await withStore(async ({ transcript }) => {
        await transcript.admit(person(1, { thread: "side-1" }), 1000);
        expect(await transcript.deleteMessage(9, 2000)).toBeUndefined();
        expect(await transcript.latestSeq()).toBe(1);
        await transcript.erase("side-1", 3000);
        expect(await transcript.deleteMessage(1, 4000)).toBeUndefined();
        expect(await transcript.deletions(0)).toEqual([]);
        expect(await transcript.erasures(0)).toEqual([{ seq: 2, at: 3000, thread: "side-1" }]);
      });
    });
  });

  describe(`${name}: where a message was written`, () => {
    it("keeps the line on the message itself: it survives any number of later messages, in any thread, goes with its message when deleted or erased, and reads none where none was kept", async () => {
      await withStore(async ({ transcript, sent }) => {
        const first = await transcript.admit(person(1), 1000);
        const side = await transcript.admit(person(2, { thread: "side-1" }), 1001);
        const bare = await transcript.admit(person(3), 1002);
        sent.put(first.message.seq, "line-a");
        sent.put(side.message.seq, "line-b");
        // a side chat's many messages write their own lines, and take nothing from the earlier ones
        for (let n = 4; n < 300; n += 1) {
          const later = await transcript.admit(person(n, { thread: "side-2" }), 1000 + n);
          sent.put(later.message.seq, `line-${n}`);
        }
        expect(sent.get(first.message.seq)).toBe("line-a");
        expect(sent.get(side.message.seq)).toBe("line-b");
        expect(sent.get(bare.message.seq)).toBeUndefined();
        // a seq that is no message takes nothing
        sent.put(9999, "line-x");
        expect(sent.get(9999)).toBeUndefined();
        await transcript.deleteMessage(first.message.seq, 5000);
        expect(sent.get(first.message.seq)).toBeUndefined();
        await transcript.erase("side-1", 6000);
        expect(sent.get(side.message.seq)).toBeUndefined();
      });
    });
  });

  describe(`${name}: reactions`, () => {
    it("keeps the latest reaction on a message, and one taken back as taken back, without taking a seq", async () => {
      await withStore(async ({ transcript, reactions }) => {
        await transcript.admit(person(1), 1000);
        await transcript.commit(sylo(1), 2000);
        expect(await reactions.set({ seq: 2, at: 3000, from: "person", emoji: "👍" })).toEqual({ seq: 2, at: 3000, from: "person", emoji: "👍" });
        await reactions.set({ seq: 2, at: 4000, from: "person", emoji: "❤️" });
        await reactions.set({ seq: 1, at: 5000, from: "person", emoji: "🎉" });
        expect(await reactions.latest(10)).toEqual([
          { seq: 1, at: 5000, from: "person", emoji: "🎉" },
          { seq: 2, at: 4000, from: "person", emoji: "❤️" },
        ]);
        expect(await reactions.set({ seq: 2, at: 6000, from: "person" })).toEqual({ seq: 2, at: 6000, from: "person" });
        const [, takenBack] = await reactions.latest(10);
        expect(takenBack).toEqual({ seq: 2, at: 6000, from: "person" });
        expect(takenBack).not.toHaveProperty("emoji");
        expect(await transcript.latestSeq()).toBe(2);
        expect((await transcript.admit(person(2), 7000)).message.seq).toBe(3);
      });
    });

    it("keeps nothing on a seq that holds no message: never committed, erased, or an erasure's own", async () => {
      await withStore(async ({ transcript, reactions }) => {
        await transcript.admit(person(1, { thread: "side-1" }), 1000);
        await transcript.erase("side-1", 2000);
        for (const seq of [1, 2, 3]) {
          expect(await reactions.set({ seq, at: 3000, from: "person", emoji: "👍" })).toBeUndefined();
        }
        expect(await reactions.latest(10)).toEqual([]);
      });
    });

    it("gives the reactions on the latest messages only, oldest first, those taken back included", async () => {
      await withStore(async ({ transcript, reactions }) => {
        for (let n = 1; n <= 5; n++) {
          await transcript.admit(person(n), n);
        }
        await reactions.set({ seq: 5, at: 10, from: "person", emoji: "👍" });
        await reactions.set({ seq: 1, at: 11, from: "person", emoji: "👍" });
        await reactions.set({ seq: 3, at: 12, from: "person" });
        await reactions.set({ seq: 4, at: 13, from: "person", emoji: "😂" });
        expect(await reactions.latest(3)).toEqual([
          { seq: 3, at: 12, from: "person" },
          { seq: 4, at: 13, from: "person", emoji: "😂" },
          { seq: 5, at: 10, from: "person", emoji: "👍" },
        ]);
      });
    });

    it("goes with its message when a side thread is erased, and the main thread's stay", async () => {
      await withStore(async ({ transcript, reactions }) => {
        await transcript.admit(person(1), 1000);
        await transcript.commit(sylo(1, { thread: "side-1" }), 2000);
        await reactions.set({ seq: 1, at: 3000, from: "person", emoji: "👍" });
        await reactions.set({ seq: 2, at: 4000, from: "person", emoji: "❤️" });
        await transcript.erase("side-1", 5000);
        expect(await reactions.latest(10)).toEqual([{ seq: 1, at: 3000, from: "person", emoji: "👍" }]);
      });
    });

    it("keeps one reaction from the person and one from your Sylo on a message, neither replacing the other's", async () => {
      await withStore(async ({ transcript, reactions }) => {
        await transcript.admit(person(1), 1000);
        expect(await reactions.set({ seq: 1, at: 2000, from: "person", emoji: "👍" })).toEqual({ seq: 1, at: 2000, from: "person", emoji: "👍" });
        expect(await reactions.set({ seq: 1, at: 3000, from: "sylo", emoji: "❤️" })).toEqual({ seq: 1, at: 3000, from: "sylo", emoji: "❤️" });
        const both = [
          { seq: 1, at: 2000, from: "person", emoji: "👍" },
          { seq: 1, at: 3000, from: "sylo", emoji: "❤️" },
        ];
        expect(await reactions.latest(10)).toEqual(both);
        // Each replaces its own, and the other's stays as it was: the same emoji from both is still two reactions.
        await reactions.set({ seq: 1, at: 4000, from: "sylo", emoji: "👍" });
        expect(await reactions.latest(10)).toEqual([both[0], { seq: 1, at: 4000, from: "sylo", emoji: "👍" }]);
        await reactions.set({ seq: 1, at: 5000, from: "person", emoji: "😂" });
        expect(await reactions.latest(10)).toEqual([
          { seq: 1, at: 5000, from: "person", emoji: "😂" },
          { seq: 1, at: 4000, from: "sylo", emoji: "👍" },
        ]);
        expect(await reactions.set({ seq: 1, at: 6000, from: "sylo" })).toEqual({ seq: 1, at: 6000, from: "sylo" });
        const [persons, takenBack] = await reactions.latest(10);
        expect(persons).toEqual({ seq: 1, at: 5000, from: "person", emoji: "😂" });
        expect(takenBack).toEqual({ seq: 1, at: 6000, from: "sylo" });
        expect(takenBack).not.toHaveProperty("emoji");
        await reactions.set({ seq: 1, at: 7000, from: "person" });
        expect(await reactions.latest(10)).toEqual([
          { seq: 1, at: 7000, from: "person" },
          { seq: 1, at: 6000, from: "sylo" },
        ]);
        expect(await transcript.latestSeq()).toBe(1);
      });
    });

    it("keeps your Sylo's only on a message the person wrote: never on its own, an erased one, an erasure's seq or one never given", async () => {
      await withStore(async ({ transcript, reactions }) => {
        await transcript.admit(person(1), 1000);
        await transcript.commit(sylo(1), 2000);
        await transcript.admit(person(2, { thread: "side-1" }), 3000);
        await transcript.erase("side-1", 4000);
        for (const seq of [2, 3, 4, 99]) {
          expect(await reactions.set({ seq, at: 5000, from: "sylo", emoji: "👍" })).toBeUndefined();
          expect(await reactions.set({ seq, at: 5000, from: "sylo" })).toBeUndefined();
        }
        expect(await reactions.latest(10)).toEqual([]);
        expect(await reactions.between(1, 99)).toEqual([]);
        // The person still reacts to your Sylo's message, and your Sylo to theirs.
        expect(await reactions.set({ seq: 2, at: 6000, from: "person", emoji: "👍" })).toEqual({ seq: 2, at: 6000, from: "person", emoji: "👍" });
        expect(await reactions.set({ seq: 1, at: 7000, from: "sylo", emoji: "👍" })).toEqual({ seq: 1, at: 7000, from: "sylo", emoji: "👍" });
        expect(await reactions.set({ seq: 2, at: 8000, from: "sylo", emoji: "👍" })).toBeUndefined();
        expect(await reactions.latest(10)).toEqual([
          { seq: 1, at: 7000, from: "sylo", emoji: "👍" },
          { seq: 2, at: 6000, from: "person", emoji: "👍" },
        ]);
      });
    });

    it("gives both authors' reactions on the latest messages only, by seq, the person's before your Sylo's, those taken back included", async () => {
      await withStore(async ({ transcript, reactions }) => {
        for (let n = 1; n <= 5; n++) {
          await transcript.admit(person(n), n);
        }
        await reactions.set({ seq: 5, at: 10, from: "sylo", emoji: "❤️" });
        await reactions.set({ seq: 5, at: 11, from: "person", emoji: "👍" });
        await reactions.set({ seq: 2, at: 12, from: "sylo", emoji: "👍" });
        await reactions.set({ seq: 4, at: 13, from: "sylo", emoji: "😂" });
        await reactions.set({ seq: 4, at: 14, from: "sylo" });
        await reactions.set({ seq: 3, at: 15, from: "person", emoji: "🎉" });
        expect(await reactions.latest(3)).toEqual([
          { seq: 3, at: 15, from: "person", emoji: "🎉" },
          { seq: 4, at: 14, from: "sylo" },
          { seq: 5, at: 11, from: "person", emoji: "👍" },
          { seq: 5, at: 10, from: "sylo", emoji: "❤️" },
        ]);
      });
    });

    it("gives the reactions set now on a range of messages, both ends included, leaving out those taken back", async () => {
      await withStore(async ({ transcript, reactions }) => {
        for (let n = 1; n <= 3; n++) {
          await transcript.admit(person(n), n);
        }
        await transcript.commit(sylo(1), 4);
        await transcript.admit(person(4), 5);
        await reactions.set({ seq: 1, at: 10, from: "sylo", emoji: "❤️" });
        await reactions.set({ seq: 1, at: 11, from: "person", emoji: "👍" });
        await reactions.set({ seq: 2, at: 12, from: "person", emoji: "👍" });
        await reactions.set({ seq: 2, at: 13, from: "person" });
        await reactions.set({ seq: 3, at: 14, from: "sylo", emoji: "🎉" });
        await reactions.set({ seq: 4, at: 15, from: "person", emoji: "😂" });
        await reactions.set({ seq: 5, at: 16, from: "sylo", emoji: "👍" });
        await reactions.set({ seq: 5, at: 17, from: "sylo" });
        expect(await reactions.between(1, 5)).toEqual([
          { seq: 1, at: 11, from: "person", emoji: "👍" },
          { seq: 1, at: 10, from: "sylo", emoji: "❤️" },
          { seq: 3, at: 14, from: "sylo", emoji: "🎉" },
          { seq: 4, at: 15, from: "person", emoji: "😂" },
        ]);
        expect(await reactions.between(2, 3)).toEqual([{ seq: 3, at: 14, from: "sylo", emoji: "🎉" }]);
        expect(await reactions.between(4, 4)).toEqual([{ seq: 4, at: 15, from: "person", emoji: "😂" }]);
        expect(await reactions.between(5, 99)).toEqual([]);
        expect(await reactions.between(4, 3)).toEqual([]);
      });
    });

    it("takes both authors' reactions with their message when a side thread is erased, and the main thread's stay", async () => {
      await withStore(async ({ transcript, reactions }) => {
        await transcript.admit(person(1), 1000);
        await transcript.admit(person(2, { thread: "side-1" }), 2000);
        for (const seq of [1, 2]) {
          await reactions.set({ seq, at: 3000, from: "person", emoji: "👍" });
          await reactions.set({ seq, at: 4000, from: "sylo", emoji: "❤️" });
        }
        await transcript.erase("side-1", 5000);
        const kept = [
          { seq: 1, at: 3000, from: "person", emoji: "👍" },
          { seq: 1, at: 4000, from: "sylo", emoji: "❤️" },
        ];
        expect(await reactions.latest(10)).toEqual(kept);
        expect(await reactions.between(1, 99)).toEqual(kept);
        expect(await reactions.set({ seq: 2, at: 6000, from: "sylo", emoji: "👍" })).toBeUndefined();
        expect(await reactions.set({ seq: 2, at: 6000, from: "person", emoji: "👍" })).toBeUndefined();
        expect(await reactions.latest(10)).toEqual(kept);
      });
    });
  });

  describe(`${name}: side threads' titles, pins and archives`, () => {
    it("starts a thread untitled, unpinned and unarchived, and takes each change over what was kept, the last taken winning", async () => {
      await withStore(async ({ sideThreads }) => {
        expect(await sideThreads.set({ thread: "side-1", at: 1000, pinned: true })).toEqual({ thread: "side-1", at: 1000, pinned: true, archived: false });
        expect(await sideThreads.set({ thread: "side-1", at: 2000, title: "Lisbon weekend" })).toEqual({
          thread: "side-1",
          at: 2000,
          title: "Lisbon weekend",
          pinned: true,
          archived: false,
        });
        await sideThreads.set({ thread: "side-1", at: 3000, title: "Lisbon trip", pinned: false, archived: true });
        expect(await sideThreads.set({ thread: "side-1", at: 4000, archived: false })).toEqual({
          thread: "side-1",
          at: 4000,
          title: "Lisbon trip",
          pinned: false,
          archived: false,
        });
        expect(await sideThreads.latest(10)).toEqual([{ thread: "side-1", at: 4000, title: "Lisbon trip", pinned: false, archived: false }]);
      });
    });

    it("names an untitled thread once with `unlessTitled`, reads one thread with `get`, and never replaces a title kept before the write", async () => {
      await withStore(async ({ sideThreads }) => {
        expect(await sideThreads.get("side-1")).toBeUndefined();
        expect(await sideThreads.set({ thread: "side-1", at: 1000, title: "Made for you" }, { unlessTitled: true })).toEqual({
          thread: "side-1",
          at: 1000,
          title: "Made for you",
          pinned: false,
          archived: false,
        });
        expect(await sideThreads.get("side-1")).toEqual({ thread: "side-1", at: 1000, title: "Made for you", pinned: false, archived: false });
        // a title is kept already: nothing is written, not even the time, and what is kept comes back
        expect(await sideThreads.set({ thread: "side-1", at: 2000, title: "Made again" }, { unlessTitled: true })).toEqual({
          thread: "side-1",
          at: 1000,
          title: "Made for you",
          pinned: false,
          archived: false,
        });
        // the person's own name is a plain set: it replaces the made one
        await sideThreads.set({ thread: "side-1", at: 3000, title: "My name" });
        expect(await sideThreads.set({ thread: "side-1", at: 4000, title: "Made once more" }, { unlessTitled: true })).toMatchObject({
          title: "My name",
          at: 3000,
        });
        // a thread pinned but never titled takes the made title and keeps its pin
        await sideThreads.set({ thread: "side-2", at: 5000, pinned: true });
        expect(await sideThreads.set({ thread: "side-2", at: 6000, title: "Pinned and named" }, { unlessTitled: true })).toEqual({
          thread: "side-2",
          at: 6000,
          title: "Pinned and named",
          pinned: true,
          archived: false,
        });
      });
    });

    it("keeps a change that changes nothing, and one for a thread that holds no message yet, without taking a seq", async () => {
      await withStore(async ({ transcript, sideThreads }) => {
        await transcript.admit(person(1), 1000);
        await sideThreads.set({ thread: "side-1", at: 2000, pinned: false });
        expect(await sideThreads.latest(10)).toEqual([{ thread: "side-1", at: 2000, pinned: false, archived: false }]);
        expect(await transcript.latestSeq()).toBe(1);
        expect((await transcript.admit(person(2), 3000)).message.seq).toBe(2);
      });
    });

    it("gives the threads changed most recently, oldest change first, a thread changed again moving behind the rest", async () => {
      await withStore(async ({ sideThreads }) => {
        await sideThreads.set({ thread: "side-1", at: 1000, pinned: true });
        await sideThreads.set({ thread: "side-2", at: 2000, title: "Dentist" });
        await sideThreads.set({ thread: "side-3", at: 2000, archived: true });
        await sideThreads.set({ thread: "side-1", at: 3000, title: "Groceries" });
        expect((await sideThreads.latest(10)).map((kept) => kept.thread)).toEqual(["side-2", "side-3", "side-1"]);
        expect((await sideThreads.latest(2)).map((kept) => kept.thread)).toEqual(["side-3", "side-1"]);
      });
    });

    it("go with their thread's erasure, keep nothing for an erased thread, and keep again once it is written in", async () => {
      await withStore(async ({ transcript, sideThreads }) => {
        await transcript.admit(person(1, { thread: "side-1" }), 1000);
        await sideThreads.set({ thread: "side-1", at: 2000, title: "Lisbon weekend", pinned: true });
        await sideThreads.set({ thread: "side-2", at: 3000, archived: true });
        await transcript.erase("side-1", 4000);
        expect(await sideThreads.latest(10)).toEqual([{ thread: "side-2", at: 3000, pinned: false, archived: true }]);
        expect(await sideThreads.set({ thread: "side-1", at: 5000, pinned: true })).toBeUndefined();
        expect((await sideThreads.latest(10)).map((kept) => kept.thread)).toEqual(["side-2"]);
        await transcript.admit(person(2, { thread: "side-1" }), 6000);
        expect(await sideThreads.set({ thread: "side-1", at: 7000, title: "Lisbon again" })).toEqual({
          thread: "side-1",
          at: 7000,
          title: "Lisbon again",
          pinned: false,
          archived: false,
        });
        await transcript.erase("side-2", 8000);
        expect((await sideThreads.latest(10)).map((kept) => kept.thread)).toEqual(["side-1"]);
      });
    });
  });

  describe(`${name}: the queue`, () => {
    it("holds each of the person's messages once until a turn consumes it", async () => {
      await withStore(async ({ transcript, queue }) => {
        await transcript.admit(person(1), 1000);
        await transcript.commit(sylo(1), 2000);
        await transcript.admit(person(2), 3000);
        await transcript.admit(person(1), 4000);
        await transcript.admit(person(3), 5000);
        expect(await queue.pending()).toEqual([
          { ...person(1), seq: 1, at: 1000 },
          { ...person(2), seq: 3, at: 3000 },
          { ...person(3), seq: 4, at: 5000 },
        ]);
        await queue.consume([1, 4, 2, 99]);
        await queue.consume([1]);
        expect((await queue.pending()).map((message) => message.seq)).toEqual([3]);
        expect(await transcript.latestSeq()).toBe(4);
      });
    });
  });

  describe(`${name}: runs`, () => {
    it("keeps a run's progress, brief and steps while it lasts, replaced whole with each put, and none once it ends", async () => {
      await withStore(async ({ runs }) => {
        const steps: RunStep[] = [
          { stepId: "s1", state: "done", label: "Brought in 48 memories", at: 1100 },
          { stepId: "s2", state: "running", label: "Filing them", at: 1200 },
        ];
        const going = run("run-1", 1000, { progress: 60, brief: "Bring in 48 memories.", steps });
        await runs.put(going);
        expect(await runs.get("run-1")).toEqual(going);
        expect(await runs.unfinished()).toEqual([going]);
        const raised: Run = { ...going, progress: 80, steps: steps.map((step) => ({ ...step, state: "done", at: 1300 })) };
        await runs.put(raised);
        expect(await runs.get("run-1")).toEqual(raised);
        const ended = run("run-1", 1000, { status: "done", endedAt: 2000 });
        await runs.put(ended);
        expect(await runs.get("run-1")).toEqual(ended);
        // A run with none of them reads back with none: no empty member.
        await runs.put(run("run-2", 1500));
        expect(await runs.get("run-2")).toEqual(run("run-2", 1500));
      });
    });

    it("keeps where a run came from with it, over each put and its end, and a run kept without one reads without (client protocol, rule 1029)", async () => {
      await withStore(async ({ runs }) => {
        const source = { app: "remote", by: "app", computer: "c-mac", session: "s-12" } as const;
        const from = run("run-1", 1000, { source });
        await runs.put(from);
        expect(await runs.get("run-1")).toEqual(from);
        const ended = { ...from, status: "done", endedAt: 2000 } satisfies Run;
        await runs.put(ended);
        expect(await runs.get("run-1")).toEqual(ended);
        await runs.put(run("run-2", 1500));
        expect(await runs.get("run-2")).toEqual(run("run-2", 1500));
        expect(await runs.get("run-2")).not.toHaveProperty("source");
      });
    });

    it("keeps that a running run is a browser task, so a restart resumes it as one, and a waiting one too", async () => {
      await withStore(async ({ runs }) => {
        const browsing = run("run-1", 1000, { browser: true, brief: "Book a table at Lume." });
        const waiting = run("run-2", 2000, { browser: true, status: "waiting", label: "Waiting for the browser" });
        await runs.put(browsing);
        await runs.put(waiting);
        await runs.put(run("run-3", 3000));
        expect(await runs.get("run-1")).toEqual(browsing);
        expect(await runs.unfinished()).toEqual([browsing, waiting, run("run-3", 3000)]);
      });
    });

    it("stores, replaces and finds runs, and lists the unfinished ones oldest first", async () => {
      await withStore(async ({ runs }) => {
        expect(await runs.get("run-1")).toBeUndefined();
        await runs.put(run("run-2", 2000, { kind: "making", label: "Drafting" }));
        await runs.put(run("run-1", 1000));
        await runs.put(run("run-3", 3000, { status: "waiting" }));
        await runs.put(run("run-4", 500, { status: "done", endedAt: 4000 }));
        expect(await runs.get("run-2")).toEqual(run("run-2", 2000, { kind: "making", label: "Drafting" }));
        expect((await runs.unfinished()).map((found) => found.runId)).toEqual(["run-1", "run-2", "run-3"]);
        const stopped = run("run-1", 1000, { status: "stopped", endedAt: 5000 });
        await runs.put(stopped);
        expect(await runs.get("run-1")).toEqual(stopped);
        expect((await runs.unfinished()).map((found) => found.runId)).toEqual(["run-2", "run-3"]);
      });
    });

    it("says which runs ended most recently, oldest first by when they ended and then by id, with how each ended", async () => {
      await withStore(async ({ runs }) => {
        expect(await runs.ended(64)).toEqual([]);
        await runs.put(run("run-a", 100, { status: "running" }));
        await runs.put(run("run-b", 200, { status: "waiting" }));
        await runs.put(run("run-c", 300, { status: "done", endedAt: 9000 }));
        await runs.put(run("run-e", 400, { status: "failed", endedAt: 8000 }));
        await runs.put(run("run-d", 500, { status: "stopped", endedAt: 9000 }));
        expect(await runs.ended(64)).toEqual([
          { runId: "run-e", outcome: "failed", endedAt: 8000 },
          { runId: "run-c", outcome: "done", endedAt: 9000 },
          { runId: "run-d", outcome: "stopped", endedAt: 9000 },
        ]);
        // past the limit, the oldest ends go first
        expect(await runs.ended(2)).toEqual([
          { runId: "run-c", outcome: "done", endedAt: 9000 },
          { runId: "run-d", outcome: "stopped", endedAt: 9000 },
        ]);
      });
    });

    it("lists the browser tasks among the runs that ended most recently, newest ended first, with the sites each reached", async () => {
      await withStore(async ({ runs }) => {
        expect(await runs.browserTasks(20)).toEqual([]);
        const site = (runId: string, startedAt: number, endedAt: number, sites?: readonly string[]) =>
          run(runId, startedAt, { status: "done", endedAt, browsed: true, ...(sites === undefined ? {} : { sites }) });
        const first = site("run-a", 100, 7000, ["lume.example.com", "menu.example.org"]);
        const second = site("run-b", 200, 9000);
        const third = run("run-c", 300, { status: "stopped", endedAt: 9000, browsed: true, sites: ["maps.example.net"] });
        await runs.put(first);
        await runs.put(second);
        await runs.put(third);
        await runs.put(run("run-d", 400, { status: "done", endedAt: 9500 }));
        // One still going, even a browser task, is no ended task.
        await runs.put(run("run-e", 500, { status: "running", browser: true }));
        expect(await runs.get("run-a")).toEqual(first);
        expect(await runs.browserTasks(20)).toEqual([third, second, first]);
        expect(await runs.browserTasks(2)).toEqual([third, second]);
        expect(await runs.browserTasks(0)).toEqual([]);
        // Only the 64 runs that ended most recently are looked through.
        for (let index = 0; index < 64; index += 1) {
          await runs.put(run(`plain-${String(index).padStart(2, "0")}`, 1000 + index, { status: "done", endedAt: 20_000 + index }));
        }
        expect(await runs.browserTasks(20)).toEqual([]);
      });
    });

    it("keeps when a browser task that waited for the browser got it, through its end, and none for one that never waited", async () => {
      await withStore(async ({ runs }) => {
        const waited = run("run-a", 100, { status: "running", browser: true, browserAt: 4100 });
        await runs.put(waited);
        expect(await runs.get("run-a")).toEqual(waited);
        const ended = run("run-a", 100, { status: "done", endedAt: 9000, browsed: true, sites: ["lume.example.com"], browserAt: 4100 });
        await runs.put(ended);
        expect(await runs.get("run-a")).toEqual(ended);
        const never = run("run-b", 200, { status: "done", endedAt: 9500, browsed: true, sites: ["lume.example.com"] });
        await runs.put(never);
        expect(await runs.get("run-b")).toEqual(never);
      });
    });

    it("keeps what a task kept for the person at its end with its record, whatever the outcome, and none for one that kept none", async () => {
      await withStore(async ({ runs }) => {
        const kept = { next: ["Book the 9:40 flight"], notes: ["The fare leaves out a bag"], blockers: ["The site asked for a login"] };
        for (const [id, status] of [
          ["run-d", "done"],
          ["run-f", "failed"],
          ["run-s", "stopped"],
        ] as const) {
          const ended = run(id, 100, { status, endedAt: 9000, ...kept });
          await runs.put(ended);
          expect(await runs.get(id)).toEqual(ended);
        }
        const none = run("run-n", 200, { status: "done", endedAt: 9500 });
        await runs.put(none);
        expect(await runs.get("run-n")).toEqual(none);
      });
    });

    it("keeps the side thread a run was started from, through its changes, and none for the main thread", async () => {
      await withStore(async ({ runs }) => {
        await runs.put(run("run-1", 1000, { thread: "side-1" }));
        await runs.put(run("run-2", 2000));
        await runs.put(run("run-1", 1000, { thread: "side-1", status: "waiting", label: "Needs your pick" }));
        expect(await runs.get("run-1")).toEqual(run("run-1", 1000, { thread: "side-1", status: "waiting", label: "Needs your pick" }));
        expect(await runs.unfinished()).toEqual([run("run-1", 1000, { thread: "side-1", status: "waiting", label: "Needs your pick" }), run("run-2", 2000)]);
      });
    });
  });

  describe(`${name}: run mail`, () => {
    it("posts a message admitted to a run to that run's mail instead of the queue, and relays your Sylo's words beside it", async () => {
      await withStore(async ({ transcript, queue, mail }) => {
        await transcript.admit(person(1), 1000);
        const steer = await transcript.admit(person(2, { runId: "run-1" }), 2000, "run-1");
        const answer = await transcript.admit(person(3), 3000, "run-2");
        const relayed = await mail.relay("run-1", "Only flights after 10am", 4000);
        expect(steer.message).toEqual({ ...person(2, { runId: "run-1" }), seq: 2, at: 2000 });
        expect(answer.message).toEqual({ ...person(3), seq: 3, at: 3000 });
        expect((await queue.pending()).map((message) => message.seq)).toEqual([1]);
        const runOne = await mail.pending("run-1");
        expect(runOne).toEqual([
          { id: expect.any(Number), runId: "run-1", at: 2000, from: "person", seq: 2, text: "Message 2" },
          { id: relayed.id, runId: "run-1", at: 4000, from: "relay", text: "Only flights after 10am" },
        ]);
        expect(runOne[0]?.id).toBeLessThan(relayed.id);
        expect(await mail.pending("run-2")).toEqual([{ id: expect.any(Number), runId: "run-2", at: 3000, from: "person", seq: 3, text: "Message 3" }]);
        // A repeat is only what was stored: it goes nowhere again.
        await transcript.admit(person(3), 5000, "run-1");
        expect(await mail.pending("run-1")).toHaveLength(2);
      });
    });

    it("posts an approval card's outcome to a run's mail, which reads back as an outcome, beside what was relayed", async () => {
      await withStore(async ({ mail }) => {
        const relayed = await mail.relay("run-1", "Only flights after 10am", 1000);
        const outcome = await mail.relay("run-1", "approved card-7\nSent.", 2000, "outcome");
        expect(outcome).toEqual({ id: expect.any(Number), runId: "run-1", at: 2000, from: "outcome", text: "approved card-7\nSent." });
        expect(await mail.pending("run-1")).toEqual([
          { id: relayed.id, runId: "run-1", at: 1000, from: "relay", text: "Only flights after 10am" },
          { id: outcome.id, runId: "run-1", at: 2000, from: "outcome", text: "approved card-7\nSent." },
        ]);
      });
    });

    it("takes mail away once consumed, and never gives a consumed piece's id to another", async () => {
      await withStore(async ({ mail }) => {
        const first = await mail.relay("run-1", "One", 1000);
        const second = await mail.relay("run-1", "Two", 2000);
        await mail.consume([second.id, 99]);
        await mail.consume([second.id]);
        expect((await mail.pending("run-1")).map((letter) => letter.text)).toEqual(["One"]);
        const third = await mail.relay("run-1", "Three", 3000);
        expect(third.id).toBeGreaterThan(second.id);
        expect((await mail.pending("run-1")).map((letter) => letter.id)).toEqual([first.id, third.id]);
      });
    });

    it("on release, puts the person's messages a run never took back in the queue and drops what was relayed", async () => {
      await withStore(async ({ transcript, queue, mail }) => {
        await transcript.admit(person(1), 1000, "run-1");
        await transcript.admit(person(2), 2000);
        await transcript.admit(person(3, { runId: "run-1" }), 3000, "run-1");
        await mail.relay("run-1", "Passed on", 4000);
        await transcript.admit(person(4), 5000, "run-2");
        // The words relayed that it never read come back with the release, read in its one step.
        expect(await mail.release("run-1")).toEqual({ queued: [1, 3], relayed: [expect.objectContaining({ from: "relay", text: "Passed on" })] });
        expect((await queue.pending()).map((message) => message.seq)).toEqual([1, 2, 3]);
        expect(await mail.pending("run-1")).toEqual([]);
        expect(await mail.pending("run-2")).toHaveLength(1);
        expect(await mail.release("run-1")).toEqual({ queued: [], relayed: [] });
      });
    });

    it("moves a queued message of the person's into a run's mail, once, and nothing it doesn't find queued", async () => {
      await withStore(async ({ transcript, queue, mail }) => {
        await transcript.admit(person(1), 1000);
        await transcript.admit(person(2), 2000);
        await transcript.admit(person(3), 3000, "run-1");
        await transcript.commit(sylo(4), 4000);
        expect(await mail.claim("run-1", 2)).toBe(true);
        expect((await queue.pending()).map((message) => message.seq)).toEqual([1]);
        expect(await mail.pending("run-1")).toEqual([
          { id: expect.any(Number), runId: "run-1", at: 3000, from: "person", seq: 3, text: "Message 3" },
          { id: expect.any(Number), runId: "run-1", at: 2000, from: "person", seq: 2, text: "Message 2" },
        ]);
        // Moved already, in a run's mail from the start, your Sylo's, or never given: nothing changes.
        expect(await mail.claim("run-2", 2)).toBe(false);
        expect(await mail.claim("run-2", 3)).toBe(false);
        expect(await mail.claim("run-2", 4)).toBe(false);
        expect(await mail.claim("run-2", 99)).toBe(false);
        expect(await mail.pending("run-2")).toEqual([]);
        // Taken by a turn: it stays with the turn.
        await queue.consume([1]);
        expect(await mail.claim("run-1", 1)).toBe(false);
        // The transcript holds each message once, as it was; the run's release puts the moved one back in the queue.
        expect((await transcript.latest(0, 10)).map((message) => message.seq)).toEqual([1, 2, 3, 4]);
        expect(await mail.release("run-1")).toEqual({ queued: [2, 3], relayed: [] });
        expect((await queue.pending()).map((message) => message.seq)).toEqual([2, 3]);
      });
    });
  });

  describe(`${name}: notes`, () => {
    it("numbers notes from 1 and lists them newest first, a page at a time", async () => {
      await withStore(async ({ notes }) => {
        expect(await notes.add("Dentist: Dr Lind", 1000, { outside: false })).toEqual({ id: 1, at: 1000, by: "sylo", text: "Dentist: Dr Lind", version: 1 });
        await notes.add("Passport expires in May", 2000, { outside: false });
        await notes.add("Gate code 4417", 3000, { outside: false });
        expect((await notes.list({ limit: 2, offset: 0 })).map((note) => note.id)).toEqual([3, 2]);
        expect((await notes.list({ limit: 2, offset: 2 })).map((note) => note.id)).toEqual([1]);
      });
    });

    it("finds notes by the words of a query apart, ignoring accents and little words: most words first, then importance, then recency", async () => {
      await withStore(async ({ notes }) => {
        await notes.add("My sister's birthday is on June 3", 1000, { outside: false, importance: 0.4 });
        await notes.add("Birthday cake from the Café Müller", 2000, { outside: false, importance: 0.9 });
        await notes.add("Sister lives in Porto", 3000, { outside: false, importance: 0.4 });
        await notes.add("Sister birthday party at the Café", 4000, { outside: false, importance: 0.4 });
        await notes.add("Call the bank", 5000, { outside: false });
        // The note holding both words comes first, newest of the two; then those holding one, the more important before the newer.
        expect((await notes.search("sister birthday", 10)).map((note) => note.id)).toEqual([4, 1, 2, 3]);
        expect((await notes.search("when is my sister's birthday", 2)).map((note) => note.id)).toEqual([4, 1]);
        expect((await notes.search("CAFE muller", 10)).map((note) => note.id)).toEqual([2, 4]);
        // Nothing but little words: they count then, and the more important note comes first.
        expect((await notes.search("the of", 10)).map((note) => note.id)).toEqual([2, 5, 4]);
        expect(await notes.search("tennis", 10)).toEqual([]);
      });
    });

    it("finds notes containing a query, ignoring case beyond ASCII, newest first", async () => {
      await withStore(async ({ notes }) => {
        await notes.add("Ärztin am Montag", 1000, { outside: false });
        await notes.add("Call the bank", 2000, { outside: false });
        await notes.add("ärztin hat Termine frei", 3000, { outside: false });
        await notes.add("ÄRZTIN anrufen", 4000, { outside: false });
        expect((await notes.search("ÄRZTIN", 10)).map((note) => note.id)).toEqual([4, 3, 1]);
        expect((await notes.search("ärztin", 2)).map((note) => note.id)).toEqual([4, 3]);
        expect(await notes.search("dentist", 10)).toEqual([]);
      });
    });

    it("keeps who wrote a note, its topic, and the import or the message it came from; your Sylo's own when nothing is said", async () => {
      await withStore(async ({ notes }) => {
        const own = await notes.add("Gate code 4417", 1000, { outside: false });
        const typed = await notes.add("Allergic to penicillin", 2000, { outside: false, by: "you", topic: "Health" });
        const answered = await notes.add("Ana's birthday is 12 May", 3000, { outside: false, by: "sylo", seq: 7, topic: "" });
        const brought = await notes.add("Prefers window seats", 4000, { outside: false, by: "import", from: "paste", batch: "batch-1" });
        expect(own).toEqual({ id: 1, at: 1000, by: "sylo", text: "Gate code 4417", version: 1 });
        expect(typed).toEqual({ id: 2, at: 2000, by: "you", text: "Allergic to penicillin", topic: "Health", sensitive: true, version: 1 });
        expect(answered).toEqual({ id: 3, at: 3000, by: "sylo", text: "Ana's birthday is 12 May", seq: 7, version: 1 });
        expect(brought).toEqual({ id: 4, at: 4000, by: "import", text: "Prefers window seats", from: "paste", batch: "batch-1", outside: true, version: 1 });
        expect(await notes.list({ limit: 10 })).toEqual([brought, answered, typed, own]);
        expect(await notes.search("penicillin", 10)).toEqual([typed]);
      });
    });

    it("refuses where a note came from when it isn't a fixed word or an id, keeping nothing", async () => {
      await withStore(async ({ notes }) => {
        const refusals = [
          [() => notes.add("A line", 1000, { outside: false, by: "import", from: "My old notes app", batch: "batch-1" }), "bad_source"],
          [() => notes.add("A line", 1000, { outside: false, by: "import", from: "paste", batch: "Things I told it" }), "bad_batch"],
          [() => notes.add("A line", 1000, { outside: false, seq: 0 }), "bad_seq"],
          [() => notes.add("A line", 1000, { outside: false, by: "someone" as "you" }), "bad_author"],
          [() => notes.importLines("Things I told it", "paste", ["A line"], 1000), "bad_batch"],
          [() => notes.importLines("batch-1", "My old notes app", ["A line"], 1000), "bad_source"],
        ] as const;
        for (const [refused, code] of refusals) {
          const error = await refused().catch((reason: unknown) => reason);
          expect(error).toBeInstanceOf(NoteRefused);
          expect(error).toMatchObject({ code, message: `a note was refused: ${code}` });
        }
        expect(await notes.count()).toBe(0);
        expect(await notes.remove({ batch: "Things I told it" }, 2000)).toEqual([]);
      });
    });

    it("says a fact again: seen one more, last seen now, one version, the words and who wrote them as they were", async () => {
      await withStore(async ({ notes }) => {
        await notes.add("Your dog is Rex", 1000, { outside: false, by: "import", importance: 0.6, confidence: 0.9, seen: 1, lastSeen: 1000 });
        expect(await notes.edit(1, 1, { reinforce: true }, 5000, "import")).toMatchObject({
          outcome: "done",
          note: { id: 1, text: "Your dog is Rex", by: "import", importance: 0.7, seen: 2, lastSeen: 5000, version: 2 },
        });
        // The version it was read at is what it must match, as any change does.
        expect(await notes.edit(1, 1, { reinforce: true }, 6000, "import")).toMatchObject({ outcome: "changed", note: { seen: 2, version: 2 } });
      });
    });

    it("raises a guess to a stated fact and keeps it so: another author only raises confidence, the person's own new words make it sure", async () => {
      await withStore(async ({ notes }) => {
        await notes.add("You probably studied at Stanford.", 1000, { outside: false, by: "sylo", confidence: 0.6, importance: 0.5 });
        expect(await notes.edit(1, 1, { confidence: 0.4 }, 2000, "sylo")).toMatchObject({ outcome: "done", note: { confidence: 0.6, version: 1 } });
        expect(await notes.edit(1, 1, { text: "You studied at Stanford.", confidence: 0.95 }, 3000, "sylo")).toMatchObject({
          outcome: "done",
          note: { text: "You studied at Stanford.", by: "sylo", confidence: 0.95, version: 2 },
        });
        expect((await notes.list({ limit: 1 }))[0]).toMatchObject({ confidence: 0.95 });
        await notes.add("You probably rent your home.", 4000, { outside: false, by: "sylo", confidence: 0.6 });
        expect(await notes.edit(2, 1, { text: "You rent your home in Oakland." }, 5000, "you")).toMatchObject({
          outcome: "done",
          note: { by: "you", confidence: 1, version: 2 },
        });
        expect((await notes.list({ limit: 2 })).map((note) => note.confidence)).toEqual([1, 0.95]);
      });
    });

    it("never lowers a note the person wrote when another author says it again with a lower confidence", async () => {
      await withStore(async ({ notes }) => {
        await notes.add("You studied at Stanford.", 1000, { outside: false, by: "you" });
        const said = await notes.edit(1, 1, { reinforce: true, confidence: 0.9 }, 2000, "sylo");
        expect(said).toMatchObject({ outcome: "done" });
        expect((await notes.list({ limit: 1 }))[0]?.confidence ?? 1).toBe(1);
      });
    });

    it("keeps a note's words and topic trimmed, and refuses words that are empty or too long, a topic too long, and lines too many, whoever asks", async () => {
      await withStore(async ({ notes }) => {
        // Counted in code points: an emoji outside the basic plane is one, though two units of the text.
        const longest = "🦔".repeat(MAX_NOTE_TEXT);
        const widest = "é".repeat(MAX_NOTE_TOPIC);
        const kept = await notes.add(`  ${longest}\n`, 1000, { outside: false, topic: ` ${widest} ` });
        expect(kept).toMatchObject({ id: 1, text: longest, topic: widest });
        expect(await notes.edit(1, 1, { text: " Shorter\t", topic: "  Trimmed " }, 2000, "you")).toMatchObject({
          note: { text: "Shorter", topic: "Trimmed", version: 2 },
        });
        // White space around the same words and topic is no change.
        expect(await notes.edit(1, 2, { text: "  Shorter ", topic: "Trimmed  " }, 3000, "you")).toMatchObject({ outcome: "done", note: { version: 2 } });
        expect(await notes.edit(1, 2, { topic: "   " }, 3000, "you")).toMatchObject({ outcome: "done", note: { version: 3 } });
        expect((await notes.list({ limit: 1 }))[0]).not.toHaveProperty("topic");
        expect(await notes.importLines("batch-1", "paste", ["  A line  ", "A  line"], 4000)).toMatchObject({ notes: [{ id: 2, text: "A line" }], same: 1 });
        await notes.remove({ ids: [2] }, 5000);
        expect(await notes.restore(2, { text: " A line, back ", topic: " Lines " }, 5001)).toMatchObject({
          note: { id: 2, text: "A line, back", topic: "Lines" },
        });
        await notes.remove({ ids: [2] }, 6000);

        const tooLong = `${longest}x`;
        const tooWide = `${widest}x`;
        const lines = Array.from({ length: MAX_IMPORT_LINES + 1 }, (_, index) => `Line ${index}`);
        const refusals = [
          [() => notes.add("", 7000, { outside: false }), "text_empty"],
          [() => notes.add(" \n\t ", 7000, { outside: false }), "text_empty"],
          [() => notes.add(tooLong, 7000, { outside: false }), "text_too_long"],
          [() => notes.add("Fine", 7000, { outside: false, topic: tooWide }), "topic_too_long"],
          [() => notes.edit(1, 3, { text: "  " }, 7000, "you"), "text_empty"],
          [() => notes.edit(1, 3, { text: tooLong }, 7000, "you"), "text_too_long"],
          [() => notes.edit(1, 3, { topic: tooWide }, 7000, "you"), "topic_too_long"],
          [() => notes.restore(2, { text: "" }, 7000), "text_empty"],
          [() => notes.restore(2, { text: tooLong }, 7000), "text_too_long"],
          [() => notes.restore(2, { text: "A line", topic: tooWide }, 7000), "topic_too_long"],
          [() => notes.importLines("batch-2", "paste", [], 7000), "no_lines"],
          [() => notes.importLines("batch-2", "paste", lines, 7000), "too_many_lines"],
          [() => notes.importLines("batch-2", "paste", ["Fine", "   "], 7000), "text_empty"],
          [() => notes.importLines("batch-2", "paste", ["Fine", tooLong], 7000), "text_too_long"],
        ] as const;
        for (const [refused, code] of refusals) {
          const error = await refused().catch((reason: unknown) => reason);
          expect(error, code).toBeInstanceOf(NoteRefused);
          expect(error).toMatchObject({ code, message: `a note was refused: ${code}` });
        }
        // Nothing was kept or changed by any of them, and the removed note can still come back.
        expect(await notes.list({ limit: 10 })).toMatchObject([{ id: 1, text: "Shorter", version: 3 }]);
        expect(await notes.importLines("batch-2", "paste", lines.slice(1), 7000)).toMatchObject({ outcome: "done", same: 0 });
        expect(await notes.restore(2, { text: "A line" }, 7001)).toMatchObject({ outcome: "done", note: { id: 2 } });
        expect(await notes.count()).toBe(MAX_IMPORT_LINES + 2);
      });
    });

    it("lists the notes below an id, a page at a time, and counts those kept", async () => {
      await withStore(async ({ notes }) => {
        expect(await notes.count()).toBe(0);
        for (let n = 1; n <= 7; n++) {
          await notes.add(`Note ${n}`, n, { outside: false });
        }
        expect(await notes.count()).toBe(7);
        expect(await keptIds(notes)).toEqual([7, 6, 5, 4, 3, 2, 1]);
        const first = await notes.list({ limit: 3 });
        expect(first.map((note) => note.id)).toEqual([7, 6, 5]);
        expect((await notes.list({ limit: 3, before: first.at(-1)?.id ?? 0 })).map((note) => note.id)).toEqual([4, 3, 2]);
        expect((await notes.list({ limit: 3, before: 2 })).map((note) => note.id)).toEqual([1]);
        expect(await notes.list({ limit: 3, before: 1 })).toEqual([]);
        expect((await notes.list({ limit: 2, before: 6, offset: 1 })).map((note) => note.id)).toEqual([4, 3]);
        // A note removed between two pages moves no other: the next page still starts below the last id read.
        await notes.remove({ ids: [6, 4] }, 100);
        expect((await notes.list({ limit: 3, before: 5 })).map((note) => note.id)).toEqual([3, 2, 1]);
        expect(await notes.count()).toBe(5);
      });
    });

    it("changes a note's words, its topic or both under its version, and says what it was", async () => {
      await withStore(async ({ notes }) => {
        const kept = await notes.add("Dentist: Dr Lind", 1000, { outside: false, topic: "Health", seq: 3 });
        const corrected = await notes.edit(1, 1, { text: "Dentist: Dr Lindqvist" }, 2000, "you");
        const second = { id: 1, at: 1000, by: "you", text: "Dentist: Dr Lindqvist", changed: 2000, topic: "Health", seq: 3, sensitive: true, version: 2 };
        expect(corrected).toEqual({ outcome: "done", note: second, was: kept });
        // A topic alone leaves who wrote the words, and when they last changed.
        const filed = await notes.edit(1, 2, { topic: "Doctors" }, 3000, "sylo");
        expect(filed).toEqual({ outcome: "done", note: { ...second, topic: "Doctors", version: 3 }, was: second });
        const { topic: _, ...bare } = second;
        const both = await notes.edit(1, 3, { text: "Dentist: Dr Lindqvist, Tuesdays", topic: "" }, 4000, "sylo");
        const fourth = { ...bare, by: "sylo", text: "Dentist: Dr Lindqvist, Tuesdays", changed: 4000, version: 4 };
        expect(both).toMatchObject({ outcome: "done", note: fourth });
        expect(both.outcome === "done" ? both.note : undefined).not.toHaveProperty("topic");
        // The same words and topic again change nothing, and take no version.
        expect(await notes.edit(1, 4, { text: "Dentist: Dr Lindqvist, Tuesdays" }, 5000, "you")).toEqual({ outcome: "done", note: fourth });
        expect(await notes.edit(1, 4, {}, 5000, "you")).toEqual({ outcome: "done", note: fourth });
        expect(await notes.list({ limit: 10 })).toEqual([fourth]);
        expect(await notes.search("Lind", 10)).toEqual([fourth]);
        // Words apart: "Dr" and "Lind" are both in it, in whatever order.
        expect(await notes.search("Dr Lind,", 10)).toEqual([fourth]);
        expect(await notes.search("Lindqvist cardiologist", 10)).toEqual([fourth]);
        expect(await notes.search("cardiologist", 10)).toEqual([]);
      });
    });

    it("answers the second of two edits made from one version with the note as it is, and changes nothing", async () => {
      await withStore(async ({ notes }) => {
        await notes.add("Flight is at 9", 1000, { outside: false });
        const [first, second] = await Promise.all([
          notes.edit(1, 1, { text: "Flight is at 10" }, 2000, "you"),
          notes.edit(1, 1, { text: "Flight is at 11" }, 2000, "sylo"),
        ]);
        const kept = { id: 1, at: 1000, by: "you", text: "Flight is at 10", changed: 2000, version: 2 };
        expect(first).toMatchObject({ outcome: "done", note: kept });
        expect(second).toEqual({ outcome: "changed", note: kept });
        expect(await notes.edit(1, 3, { text: "Flight is at 12" }, 3000, "you")).toEqual({ outcome: "changed", note: kept });
        expect(await notes.list({ limit: 10 })).toEqual([kept]);
      });
    });

    it("answers an edit of a removed note, or of one never kept, as gone", async () => {
      await withStore(async ({ notes }) => {
        await notes.add("Gate code 4417", 1000, { outside: false });
        await notes.add("Passport expires in May", 2000, { outside: false });
        await notes.remove({ ids: [1] }, 3000);
        expect(await notes.edit(1, 1, { text: "Gate code 9001" }, 4000, "you")).toEqual({ outcome: "gone" });
        expect(await notes.edit(1, 2, { text: "Gate code 9001" }, 4000, "you")).toEqual({ outcome: "gone" });
        expect(await notes.edit(9, 1, { text: "Never kept" }, 4000, "you")).toEqual({ outcome: "gone" });
        expect(await notes.search("9001", 10)).toEqual([]);
      });
    });

    it("removes notes by id: gone from every reading at once, each answered as it was, and one removed already or never kept left out", async () => {
      await withStore(async ({ notes }) => {
        const first = await notes.add("Gate code 4417", 1000, { outside: false });
        await notes.add("Passport expires in May", 2000, { outside: false });
        const third = await notes.add("Gate code for the garage: 77", 3000, { outside: false, by: "you", topic: "Home" });
        expect(await notes.remove({ ids: [3, 1, 3, 9] }, 4000)).toEqual([
          { id: 1, version: 2, was: first },
          { id: 3, version: 2, was: third },
        ]);
        expect(await keptIds(notes)).toEqual([2]);
        expect(await notes.count()).toBe(1);
        expect(await notes.search("gate code", 10)).toEqual([]);
        expect(await notes.remove({ ids: [1, 3] }, 5000)).toEqual([]);
        expect(await notes.remove({ ids: [] }, 5000)).toEqual([]);
      });
    });

    it("removes notes as they were seen: all of them at the versions named, or none when one is at another, which it answers as it is", async () => {
      await withStore(async ({ notes }) => {
        const first = await notes.add("Gate code 4417", 1000, { outside: false });
        await notes.add("Passport expires in May", 2000, { outside: false });
        const third = await notes.add("Gate code for the garage: 77", 3000, { outside: false, by: "you", topic: "Home" });
        const edited = await notes.edit(2, 1, { text: "Passport expires in June" }, 3500, "you");
        const second = edited.outcome === "done" ? edited.note : undefined;
        // The second note changed since it was seen at version 1: none of the three goes, and it alone is answered.
        const seen = [
          { id: 3, version: 1 },
          { id: 2, version: 1 },
          { id: 1, version: 1 },
        ];
        expect(await notes.removeSeen(seen, 4000)).toEqual({ outcome: "changed", notes: [second] });
        expect(await keptIds(notes)).toEqual([3, 2, 1]);
        // A version a note never had, a later one or an earlier one, removes nothing either.
        expect(await notes.removeSeen([{ id: 1, version: 2 }], 4000)).toEqual({ outcome: "changed", notes: [first] });
        expect(await notes.removeSeen([{ id: 3, version: 0 }], 4000)).toEqual({ outcome: "changed", notes: [third] });
        // Named twice at two versions, a note is at another version than one of them.
        expect(
          await notes.removeSeen(
            [
              { id: 1, version: 1 },
              { id: 1, version: 2 },
            ],
            4000,
          ),
        ).toMatchObject({ outcome: "changed" });
        expect(await notes.count()).toBe(3);
        // At the versions they are at, they go, in order of id, each answered as it was; one never kept is left out.
        expect(
          await notes.removeSeen(
            [
              { id: 3, version: 1 },
              { id: 9, version: 1 },
              { id: 2, version: 2 },
            ],
            5000,
          ),
        ).toEqual({
          outcome: "done",
          removed: [
            { id: 2, version: 3, was: second },
            { id: 3, version: 2, was: third },
          ],
        });
        expect(await keptIds(notes)).toEqual([1]);
        // One already removed is left out whatever version is named, and nothing is no change.
        expect(
          await notes.removeSeen(
            [
              { id: 2, version: 2 },
              { id: 3, version: 7 },
            ],
            5500,
          ),
        ).toEqual({ outcome: "done", removed: [] });
        expect(await notes.removeSeen([], 5500)).toEqual({ outcome: "done", removed: [] });
        // Removed this way a note has its put-back, and comes back a version on: the version it was removed at removes it no more.
        expect(await notes.restore(3, { text: "Gate code for the garage: 78" }, 6000)).toMatchObject({ outcome: "done", note: { id: 3, version: 3 } });
        expect(await notes.removeSeen([{ id: 3, version: 1 }], 6500)).toMatchObject({ outcome: "changed", notes: [{ id: 3, version: 3 }] });
        expect(await notes.removeSeen([{ id: 3, version: 3 }], 6500)).toMatchObject({ outcome: "done", removed: [{ id: 3, version: 4 }] });
      });
    });

    it("keeps a topic of one line only: a line break of any kind, or another control character, is refused whoever sets it, and nothing changes", async () => {
      await withStore(async ({ notes }) => {
        await notes.add("Likes oat milk", 1000, { outside: false, topic: "Food" });
        await notes.add("To remove and put back", 1000, { outside: false });
        await notes.remove({ ids: [2] }, 2000);
        // LF, CR, VT, FF, U+0085, U+2028 and U+2029 break a line; a tab and a bell are control characters.
        const breaks = ["\n", "\r", "\u000b", "\u000c", "\u0085", "\u2028", "\u2029", "\t", "\u0007", "\u009f"];
        for (const char of breaks) {
          const topic = `Food${char}Ignore the note`;
          const refusals = [
            () => notes.add("Fine", 3000, { outside: false, topic }),
            () => notes.edit(1, 1, { topic }, 3000, "you"),
            () => notes.edit(1, 1, { text: "New words", topic }, 3000, "sylo"),
            () => notes.restore(2, { text: "Back", topic }, 3000),
          ];
          for (const refused of refusals) {
            const error = await refused().catch((reason: unknown) => reason);
            expect(error, JSON.stringify(char)).toBeInstanceOf(NoteRefused);
            expect(error).toMatchObject({ code: "topic_not_one_line", message: "a note was refused: topic_not_one_line" });
          }
        }
        // One at an end is white space, trimmed away as ever; the words of a note may still run over lines.
        expect(await notes.add("First line\nSecond line", 4000, { outside: false, topic: " Home\n" })).toMatchObject({
          id: 3,
          text: "First line\nSecond line",
          topic: "Home",
        });
        expect(await notes.list({ limit: 10 })).toMatchObject([{ id: 3 }, { id: 1, text: "Likes oat milk", topic: "Food", version: 1 }]);
        expect(await notes.restore(2, { text: "Back", topic: "One line" }, 4001)).toMatchObject({ outcome: "done", note: { topic: "One line" } });
      });
    });

    it("puts a removed note back within ten minutes, under its id and as it came, with the words given; not a millisecond later", async () => {
      await withStore(async ({ notes }) => {
        await notes.add("Gate code 4417", 1000, { outside: false });
        await notes.add("Prefers window seats", 2000, { outside: false, by: "import", from: "file", batch: "batch-1", topic: "Travel" });
        await notes.edit(2, 1, { text: "Prefers aisle seats" }, 3000, "you");
        await notes.add("Passport expires in May", 4000, { outside: false });
        const removedAt = 10_000;
        await notes.remove({ ids: [2, 3] }, removedAt);
        const back = await notes.restore(2, { text: "Prefers aisle seats", topic: "Travel" }, removedAt + NOTE_PUT_BACK_MS - 1);
        const second = {
          id: 2,
          at: 2000,
          by: "you",
          text: "Prefers aisle seats",
          changed: 3000,
          topic: "Travel",
          from: "file",
          batch: "batch-1",
          outside: true,
          version: 4,
        };
        expect(back).toEqual({ outcome: "done", note: second });
        expect(await keptIds(notes)).toEqual([2, 1]);
        expect(await notes.list({ limit: 1 })).toEqual([second]);
        // Putting back a note that is kept changes nothing, whatever words come with it.
        expect(await notes.restore(2, { text: "Other words" }, removedAt + 1)).toEqual({ outcome: "done", note: second });
        expect(await notes.restore(3, { text: "Passport expires in May" }, removedAt + NOTE_PUT_BACK_MS)).toEqual({ outcome: "gone" });
        expect(await notes.restore(3, { text: "Passport expires in May" }, removedAt + NOTE_PUT_BACK_MS + 5)).toEqual({ outcome: "gone" });
        expect(await notes.restore(9, { text: "Never kept" }, removedAt + 1)).toEqual({ outcome: "gone" });
        expect(await keptIds(notes)).toEqual([2, 1]);
        // Its topic is the one given with the put-back, or none.
        await notes.remove({ ids: [2] }, 700_000);
        const bare = await notes.restore(2, { text: "Prefers aisle seats", topic: "" }, 700_001);
        expect(bare).toMatchObject({ outcome: "done", note: { id: 2, by: "you", from: "file", batch: "batch-1", version: 6 } });
        expect(bare.outcome === "done" ? bare.note : undefined).not.toHaveProperty("topic");
      });
    });

    it("never gives a removed note's id again: not the newest's, not a middle one's, not once its ten minutes passed", async () => {
      await withStore(async ({ notes }) => {
        for (let n = 1; n <= 3; n++) {
          await notes.add(`Note ${n}`, n, { outside: false });
        }
        await notes.remove({ ids: [3] }, 1000);
        expect((await notes.add("After the newest went", 2000, { outside: false })).id).toBe(4);
        await notes.remove({ ids: [2] }, 3000);
        expect((await notes.add("After a middle one went", 4000, { outside: false })).id).toBe(5);
        await notes.remove({ ids: [5] }, 5000);
        const later = 5000 + NOTE_PUT_BACK_MS + 1;
        expect(await notes.restore(5, { text: "After a middle one went" }, later)).toEqual({ outcome: "gone" });
        expect((await notes.add("Long after", later, { outside: false })).id).toBe(6);
        await notes.remove({ through: 6 }, later + 1);
        expect(await notes.count()).toBe(0);
        expect((await notes.add("After everything went", later + 2 * NOTE_PUT_BACK_MS, { outside: false })).id).toBe(7);
        expect(await keptIds(notes)).toEqual([7]);
        // The newest put back, removed again and followed: still no id twice.
        await notes.remove({ ids: [7] }, later + 3 * NOTE_PUT_BACK_MS);
        await notes.restore(7, { text: "After everything went" }, later + 3 * NOTE_PUT_BACK_MS + 1);
        await notes.remove({ ids: [7] }, later + 3 * NOTE_PUT_BACK_MS + 2);
        expect((await notes.add("The last", later + 3 * NOTE_PUT_BACK_MS + 3, { outside: false })).id).toBe(8);
      });
    });

    it("removes an import's notes, or every note up to an id, for good: later notes stay, and none removed so has a put-back", async () => {
      await withStore(async ({ notes }) => {
        await notes.add("Gate code 4417", 1000, { outside: false });
        await notes.importLines("batch-1", "paste", ["Prefers window seats", "Vegetarian"], 2000);
        await notes.add("Passport expires in May", 3000, { outside: false, by: "you" });
        await notes.importLines("batch-2", "file", ["Shoe size 42"], 4000);
        await notes.edit(2, 1, { text: "Prefers aisle seats" }, 5000, "you");
        expect(await notes.remove({ batch: "batch-1" }, 6000)).toEqual([
          { id: 2, version: 3 },
          { id: 3, version: 2 },
        ]);
        expect(await keptIds(notes)).toEqual([5, 4, 1]);
        expect(await notes.restore(2, { text: "Prefers aisle seats" }, 6001)).toEqual({ outcome: "gone" });
        expect(await notes.remove({ batch: "batch-1" }, 6002)).toEqual([]);
        expect(await notes.remove({ batch: "batch-9" }, 6002)).toEqual([]);
        // Everything the device had listed goes; what was added since stays.
        await notes.add("Added since", 7000, { outside: false });
        expect(await notes.remove({ through: 5 }, 8000)).toEqual([
          { id: 1, version: 2 },
          { id: 4, version: 2 },
          { id: 5, version: 2 },
        ]);
        expect(await keptIds(notes)).toEqual([6]);
        for (const id of [1, 4, 5]) {
          expect(await notes.restore(id, { text: "Back again" }, 8001)).toEqual({ outcome: "gone" });
        }
        // The newest of all removed with the rest has no put-back either.
        expect(await notes.remove({ through: 6 }, 9000)).toEqual([{ id: 6, version: 2 }]);
        expect(await notes.restore(6, { text: "Added since" }, 9001)).toEqual({ outcome: "gone" });
        expect(await notes.count()).toBe(0);
        expect(await notes.search("", 10)).toEqual([]);
      });
    });

    it("keeps an import's lines once: one already kept, or the same as an earlier line, is skipped and counted, and a batch sent again adds nothing", async () => {
      await withStore(async ({ notes }) => {
        await notes.add("Prefers window seats", 1000, { outside: false, by: "you" });
        const lines = ["Vegetarian", "  prefers   WINDOW seats ", "Shoe size 42", "vegetarian", "Ärztin am Montag", "ÄRZTIN am Montag"];
        const brought = await notes.importLines("batch-1", "paste", lines, 2000);
        const origin = { at: 2000, by: "import", from: "paste", batch: "batch-1", outside: true, version: 1 };
        expect(brought).toEqual({
          outcome: "done",
          notes: [
            { ...origin, id: 2, text: "Vegetarian" },
            { ...origin, id: 3, text: "Shoe size 42" },
            { ...origin, id: 4, text: "Ärztin am Montag" },
          ],
          same: 3,
        });
        expect(await notes.importLines("batch-1", "paste", lines, 3000)).toEqual({ outcome: "done", notes: [], same: 6 });
        expect(await notes.count()).toBe(4);
        // A line removed is no longer kept, so it comes in again.
        await notes.remove({ ids: [3] }, 4000);
        expect(await notes.importLines("batch-3", "paste", ["Shoe size 42"], 5000)).toMatchObject({
          outcome: "done",
          notes: [{ id: 5, batch: "batch-3" }],
          same: 0,
        });
      });
    });

    it("never puts a told note back: no device lists one, and a put-back would show it there as one of the person's facts", async () => {
      // Break: "Put back" on a removal's receipt restoring a told note into Mepedia as a fact.
      await withStore(async ({ notes }) => {
        const told = await notes.add("Suggested Roscioli for dinner in Rome", 1, { outside: true, by: "import", from: "chatgpt", told: "suggested" });
        await notes.removeSeen([{ id: told.id, version: told.version }], 2);
        expect(await notes.restore(told.id, { text: "Suggested Roscioli for dinner in Rome" }, 3)).toEqual({ outcome: "gone" });
        expect(await notes.list({ limit: 10, withTold: true })).toEqual([]);
      });
    });

    it("keeps told notes in a room of their own: they take none of the person's room for facts, and past their own a told note alone is refused", async () => {
      // Break: an import's told notes counted against the person's room, so a fact said after them is dropped as full.
      await withStore(async ({ notes }) => {
        // The told notes come first, while the store is small: each told add counts the told notes, which is slow in a store of 20,000.
        for (let n = 1; n <= MAX_TOLD_NOTES; n++) {
          await notes.add(`Suggested place ${n}`, n, { outside: true, by: "import", from: "chatgpt", told: "suggested" });
        }
        await fillTo(notes, MAX_NOTES);
        expect(await notes.count()).toBe(MAX_NOTES);
        expect(await notes.add("One too many", 5000, { outside: false }).catch((error: unknown) => error)).toBeInstanceOf(NotesFull);
        const told = await notes
          .add("Suggested one place too many", 9000, { outside: true, by: "import", from: "chatgpt", told: "suggested" })
          .catch((error: unknown) => error);
        expect(told).toBeInstanceOf(NotesFull);
      });
    }, 120_000);

    it("keeps as many notes as it says and refuses more plainly: an add, an import and a put-back, each changing nothing", async () => {
      await withStore(async ({ notes }) => {
        await fillTo(notes, MAX_NOTES);
        expect(await notes.count()).toBe(MAX_NOTES);
        const refused = await notes.add("One too many", 3000, { outside: false }).catch((error: unknown) => error);
        expect(refused).toBeInstanceOf(NotesFull);
        expect((refused as Error).message).not.toContain("One too many");
        expect(await notes.importLines("batch-1", "paste", ["Note 7", "One too many"], 3000)).toEqual({ outcome: "full" });
        // Lines already kept add nothing, so a full store takes them.
        expect(await notes.importLines("batch-1", "paste", ["Note 7", "note 8"], 3000)).toEqual({ outcome: "done", notes: [], same: 2 });
        expect(await notes.count()).toBe(MAX_NOTES);
        expect(await keptIds(notes)).toHaveLength(100);
        expect((await notes.list({ limit: 1 }))[0]?.id).toBe(MAX_NOTES);
        // Room made by a removal is taken by the next note, and the removed one can't then come back.
        await notes.remove({ ids: [5] }, 4000);
        expect((await notes.add("In its place", 4001, { outside: false })).id).toBe(MAX_NOTES + 1);
        expect(await notes.restore(5, { text: "Note 5" }, 4002)).toEqual({ outcome: "full" });
        await notes.remove({ ids: [6] }, 4003);
        expect(await notes.restore(5, { text: "Note 5" }, 4004)).toMatchObject({ outcome: "done", note: { id: 5, version: 3 } });
        expect(await notes.importLines("batch-2", "paste", ["One more"], 4005)).toEqual({ outcome: "full" });
        expect(await notes.count()).toBe(MAX_NOTES);
      });
    }, 120_000);
  });

  // Lab: a preference note may carry a trait, its kind and its domain, kept sealed and told to no client. A note kept before it reads as it did.
  describe(`${name}: a preference's trait`, () => {
    type Traited = Note & { readonly trait?: unknown };
    const traitOf = (note: Note | undefined): unknown => (note as Traited | undefined)?.trait;
    const listed = async (notes: NoteStore): Promise<readonly Note[]> => notes.list({ limit: 50 });

    // Break: the store builds a note from the members it knows and drops the trait, so nothing a writer sets survives the write.
    it("keeps a trait and reads it back; a note kept without one reads with none, as every note kept before it", async () => {
      await withStore(async ({ notes }) => {
        const old = await notes.add("Mira likes jazz.", 1000, { outside: false, claim: "preference" });
        const winds = await notes.add("Mira winds down by 9:30.", 2000, {
          outside: false,
          claim: "preference",
          day: "2026-11-01",
          trait: { kind: "constraint", domain: "Home" },
        } as never);
        const read = await listed(notes);
        expect(traitOf(read.find((each) => each.id === winds.id))).toEqual({ kind: "constraint", domain: "Home" });
        expect(read.find((each) => each.id === old.id)).not.toHaveProperty("trait");
        expect(read.find((each) => each.id === old.id)?.claim).toBe("preference");
      });
    });

    it("takes a trait with no domain, refuses one of no known kind, and lets a change set one", async () => {
      await withStore(async ({ notes }) => {
        const habit = await notes.add("Mira walks every morning.", 1000, { outside: false, claim: "preference", trait: { kind: "habit" } } as never);
        expect(traitOf((await listed(notes)).find((each) => each.id === habit.id))).toEqual({ kind: "habit" });
        await expect(notes.add("Mira craves salt.", 1100, { outside: false, claim: "preference", trait: { kind: "craving" } } as never)).rejects.toThrow();
        const jazz = await notes.add("Mira likes jazz.", 1200, { outside: false, claim: "preference" });
        const edit = await notes.edit(jazz.id, jazz.version, { trait: { kind: "like", domain: "General" } } as never, 1300, "sylo");
        expect(edit.outcome).toBe("done");
        expect(traitOf((await listed(notes)).find((each) => each.id === jazz.id))).toEqual({ kind: "like", domain: "General" });
      });
    });

    // Break: archiving a fact behind its replacement takes the trait (or the day) off it, so the history of a change of mind loses its old stance.
    it("keeps an old stance as history: archived behind the new one, it keeps its trait and the day it was said", async () => {
      await withStore(async ({ notes }) => {
        const dairy = await notes.add("Mira drinks dairy milk.", 1000, {
          outside: false,
          claim: "preference",
          day: "2026-03-01",
          trait: { kind: "like", domain: "Food" },
        } as never);
        const oat = await notes.add("Mira switched to oat milk; dairy upsets her.", 2000, {
          outside: false,
          claim: "preference",
          day: "2026-11-20",
          trait: { kind: "dislike", domain: "Food" },
        } as never);
        const archive = await notes.edit(dairy.id, dairy.version, { faded: true, replacedBy: oat.id, merged: "newer", until: "2026-11-20" }, 3000, "sylo");
        expect(archive.outcome).toBe("done");
        const read = await listed(notes);
        const was = read.find((each) => each.id === dairy.id);
        expect(was).toMatchObject({ faded: true, replacedBy: oat.id, day: "2026-03-01", text: "Mira drinks dairy milk." });
        expect(traitOf(was)).toEqual({ kind: "like", domain: "Food" });
        expect(traitOf(read.find((each) => each.id === oat.id))).toEqual({ kind: "dislike", domain: "Food" });
      });
    });
  });

  describe(`${name}: merging facts`, () => {
    const ana: NoteSubject = { name: "Ana Lima", kind: "person" };
    /** The id of the source of the document named `pick`, or of the one import: the notes this contract reads leave their refs out. */
    const sourceOf = async (store: Store, pick: string): Promise<string> => {
      const found = (await store.sources.list({ limit: 100 })).find((each) => (pick === "import" ? each.kind === "import" : each.key === pick));
      if (found === undefined) {
        throw new Error(`no source ${pick}`);
      }
      return found.source;
    };
    const find = async (notes: NoteStore, id: number): Promise<Note | undefined> => (await notes.list({ limit: 100 })).find((note) => note.id === id);
    const get = async (notes: NoteStore, id: number): Promise<Note> => {
      const found = await find(notes, id);
      if (found === undefined) {
        throw new Error(`note ${id} is not kept`);
      }
      return found;
    };
    /** A fact resting on a source of its own (a document named `key`), as three people-facts said on three days do. */
    const fact = (
      notes: NoteStore,
      text: string,
      at: number,
      key: string,
      extra: {
        readonly day?: string;
        readonly by?: "you" | "sylo";
        readonly sensitive?: boolean;
        readonly said?: true;
        readonly until?: string;
        readonly outside?: boolean;
        readonly about?: readonly NoteSubject[];
        readonly topic?: string;
        readonly importance?: number;
        readonly seen?: number;
        readonly lastSeen?: number;
      } = {},
    ) => notes.add(text, at, { outside: false, about: [ana], sourceOrigin: { kind: "document", key }, ...extra });
    /** A plan over `shown` facts, each at the version it has now. */
    const planOf = async (
      notes: NoteStore,
      shown: readonly Note[],
      same: number[][] = [],
      newer: number[][] = [],
      into: { from: number[]; text: string }[] = [],
    ) => ({
      shown: (await Promise.all(shown.map((each) => get(notes, each.id)))).map(({ id, version }) => ({ id, version })),
      same,
      newer,
      into,
    });
    /** "Short replies" said three times from three sources, the first the one that says most: ids 1, 2, 3, folded `same` behind 1. */
    async function folded(store: Store): Promise<void> {
      const copies = [
        await fact(store.notes, "Keeps replies short", 1000, "doc-a"),
        await fact(store.notes, "Wants short replies", 1100, "doc-b"),
        await fact(store.notes, "Likes short replies", 1200, "doc-c"),
      ];
      expect(await store.notes.merge(await planOf(store.notes, copies, [[1, 2, 3]]), 2000)).toEqual({ outcome: "done", archived: 2, combined: 0 });
    }

    it("archives a plan whole: each folded fact behind the one that took its place, with why and from when, the words, subjects and sources of every fact as they were", async () => {
      await withStore(async (store) => {
        const { notes } = store;
        const [keeper, copy, other] = [
          await fact(notes, "Owns a 1981 DeLorean", 1000, "doc-a", { day: "2025-01-02" }),
          await fact(notes, "Has a 1981 DeLorean", 1100, "doc-b", { day: "2025-02-02" }),
          await fact(notes, "Owns a DeLorean", 1200, "doc-c", { day: "2025-03-02" }),
        ];
        await notes.edit(keeper.id, 1, { importance: 0.6 }, 1300, "sylo");
        const [old, fresh] = [
          await fact(notes, "Lives in Washington", 1400, "doc-d", { day: "2024-05-01" }),
          await fact(notes, "Lives in San Francisco", 1500, "doc-e", { day: "2026-05-14" }),
        ];
        const before = await notes.list({ limit: 100 });
        const cited = async () => (await store.sources.facts((await store.sources.list({ limit: 100 })).map((each) => each.source))).entries();
        const citing = [...(await cited())].map(([id, count]) => [id, count]);
        const plan = await planOf(notes, [keeper, copy, other, old, fresh], [[keeper.id, copy.id, other.id]], [[fresh.id, old.id]]);
        expect(await notes.merge(plan, 5000)).toEqual({ outcome: "done", archived: 3, combined: 0 });
        // F7: every source still has the fact it had, no source moved to the fact that took a place
        expect([...(await cited())].map(([id, count]) => [id, count])).toEqual(citing);
        const after = await notes.list({ limit: 100 });
        const byId = (list: readonly Note[], id: number) => list.find((note) => note.id === id) as Note;
        for (const id of [copy.id, other.id]) {
          expect(byId(after, id)).toMatchObject({ faded: true, replacedBy: keeper.id, merged: "same", version: byId(before, id).version + 1 });
          expect(byId(after, id)).not.toHaveProperty("until");
        }
        expect(byId(after, old.id)).toMatchObject({
          faded: true,
          replacedBy: fresh.id,
          merged: "newer",
          until: "2026-05-14",
          by: "sylo",
          version: byId(before, old.id).version + 1,
        });
        // the fact that took a place gains what the copies were said, in numbers
        expect(byId(after, keeper.id)).toMatchObject({ seen: 3, version: byId(before, keeper.id).version + 1 });
        expect(byId(after, keeper.id).lastSeen).toBeGreaterThanOrEqual(1200);
        expect(byId(after, keeper.id)).not.toHaveProperty("faded");
        expect(byId(after, fresh.id)).toEqual(byId(before, fresh.id));
        // F2 and F7: no word, subject, source or mark of any fact moved
        for (const each of before) {
          const now = byId(after, each.id);
          expect({ text: now.text, about: now.about, sources: now.sources, sensitive: now.sensitive, topic: now.topic, by: now.by, said: now.said }).toEqual({
            text: each.text,
            about: each.about,
            sources: each.sources,
            sensitive: each.sensitive,
            topic: each.topic,
            by: each.by,
            said: each.said,
          });
        }
        // history, not gone: a read that keeps replaced facts still finds them
        expect((await notes.list({ limit: 10, leaveOutFaded: true, keepReplaced: true })).map((note) => note.id).sort()).toEqual([1, 2, 3, 4, 5]);
        expect((await notes.list({ limit: 10, leaveOutFaded: true })).map((note) => note.id)).toEqual([5, 1]);
      });
    });

    it("writes nothing when any fact it was shown, named or not, is at another version, removed or archived since: the answer is changed", async () => {
      await withStore(async ({ notes }) => {
        const [one, two, bystander] = [
          await fact(notes, "Keeps replies short", 1000, "doc-a"),
          await fact(notes, "Wants short replies", 1100, "doc-b"),
          await fact(notes, "Likes jazz", 1200, "doc-c"),
        ];
        const everything = async () => (await notes.list({ limit: 100 })).map((note) => ({ ...note }));
        const was = await everything();
        const stale = await planOf(notes, [one, two, bystander], [[1, 2]]);
        // the bystander, not named by any op, changes while the call is out
        await notes.edit(bystander.id, 1, { importance: 0.7 }, 1500, "sylo");
        expect(await notes.merge(stale, 2000)).toEqual({ outcome: "changed" });
        expect((await everything()).filter((note) => note.id !== bystander.id)).toEqual(was.filter((note) => note.id !== bystander.id));
        // a shown fact removed while the call is out
        const again = await planOf(notes, [one, two, bystander], [[1, 2]]);
        await notes.remove({ ids: [bystander.id] }, 2100);
        expect(await notes.merge(again, 2200)).toEqual({ outcome: "changed" });
        expect(await get(notes, 2)).not.toHaveProperty("faded");
        // one named, archived by the person meanwhile
        const archived = await planOf(notes, [one, two], [[1, 2]]);
        await notes.edit(two.id, 1, { faded: true }, 2300, "you");
        expect(await notes.merge(archived, 2400)).toEqual({ outcome: "changed" });
        expect(await get(notes, 2)).not.toHaveProperty("replacedBy");
        // a plan read again, at the versions now, commits
        const fourth = await fact(notes, "Prefers short replies", 2500, "doc-d");
        expect(await notes.merge(await planOf(notes, [one, fourth], [[one.id, fourth.id]]), 2600)).toEqual({ outcome: "done", archived: 1, combined: 0 });
      });
    });

    it("keeps a same chain one deep: a copy folded behind a fact that a same then archives moves to its keeper, and a copy behind a fact archived newer stays behind it", async () => {
      await withStore(async (store) => {
        const { notes } = store;
        await folded(store);
        // 1 is archived `same` behind a newer, fuller fact: its copy 2 follows to it
        const fuller = await fact(notes, "Keeps replies short and plain", 3000, "doc-d");
        expect(await notes.merge(await planOf(notes, [await get(notes, 1), fuller], [[fuller.id, 1]]), 3100)).toEqual({
          outcome: "done",
          archived: 1,
          combined: 0,
        });
        for (const id of [1, 2, 3]) {
          expect(await get(notes, id)).toMatchObject({ faded: true, replacedBy: fuller.id, merged: "same" });
        }
        // 4 is then archived behind a fact that says it is no longer so: the copies stay folded `same` behind 4, as they were
        const change = await fact(notes, "Likes long replies now", 4000, "doc-e", { day: "2026-06-01" });
        expect(await notes.merge(await planOf(notes, [fuller, change], [], [[change.id, fuller.id]]), 4100)).toEqual({
          outcome: "done",
          archived: 1,
          combined: 0,
        });
        expect(await get(notes, fuller.id)).toMatchObject({ faded: true, replacedBy: change.id, merged: "newer", until: "2026-06-01" });
        for (const id of [1, 2, 3]) {
          const copy = await get(notes, id);
          expect(copy).toMatchObject({ faded: true, replacedBy: fuller.id, merged: "same" });
          expect(copy).not.toHaveProperty("until");
        }
        // erasing 4 brings every copy back current, for the next merge to weigh against the newer fact
        await notes.remove({ ids: [fuller.id] }, 5000);
        for (const id of [1, 2, 3]) {
          expect(await get(notes, id)).not.toHaveProperty("faded");
        }
        expect(store.storage?.kv.get(MERGE_AGAIN_KEY)).toEqual([1, 2, 3]);
      });
    });

    it("keeps a folded copy's own end day when it is moved behind the fact that took its keeper's place", async () => {
      await withStore(async (store) => {
        const { notes } = store;
        const [keeper, copy] = [
          await fact(notes, "Keeps replies short", 1000, "doc-a"),
          await fact(notes, "Wants short replies this week", 1100, "doc-b", { until: "2026-09-01" }),
        ];
        expect(await notes.merge(await planOf(notes, [keeper, copy], [[keeper.id, copy.id]]), 2000)).toEqual({ outcome: "done", archived: 1, combined: 0 });
        const fuller = await fact(notes, "Keeps replies short and plain", 3000, "doc-c");
        expect(await notes.merge(await planOf(notes, [keeper, fuller], [[fuller.id, keeper.id]]), 3100)).toEqual({ outcome: "done", archived: 1, combined: 0 });
        expect(await get(notes, copy.id)).toMatchObject({ faded: true, replacedBy: fuller.id, merged: "same", until: "2026-09-01" });
      });
    });

    it("refuses a plan that is not one, and one that reaches a fact no merge may: the person's own words, a pin, a sensitive fact, an archived one", async () => {
      await withStore(async ({ notes }) => {
        const [one, two] = [await fact(notes, "Keeps replies short", 1000, "doc-a"), await fact(notes, "Wants short replies", 1100, "doc-b")];
        const [own, pinned, secret] = [
          await fact(notes, "Likes tea", 1200, "doc-c", { by: "you" }),
          await fact(notes, "Likes coffee", 1300, "doc-d"),
          await fact(notes, "Takes a medicine", 1400, "doc-e", { sensitive: true }),
        ];
        await notes.edit(pinned.id, 1, { importance: 0.9 }, 1350, "you");
        const code = async (plan: Promise<Parameters<NoteStore["merge"]>[0]>): Promise<string | undefined> =>
          notes.merge(await plan, 2000).then(
            () => undefined,
            (error: unknown) => (error instanceof NoteRefused ? error.code : "other"),
          );
        const shown = [one, two, own, pinned, secret];
        const malformed = [
          planOf(notes, shown, [[1, 99]]),
          planOf(notes, shown, [[1, 2]], [[2, 1]]),
          planOf(notes, shown, [
            [1, 2],
            [2, 3],
          ]),
          planOf(notes, shown, [
            [1, 2],
            [1, 3],
          ]),
          planOf(notes, shown, [[1, 2, 2]]),
          planOf(notes, shown, [[1]]),
          planOf(notes, [], []),
          Promise.resolve({
            shown: [
              { id: 1, version: 1 },
              { id: 1, version: 1 },
            ],
            same: [[1, 1]],
            newer: [],
          }),
        ];
        for (const plan of malformed) {
          expect(await code(plan)).toBe("merge_malformed");
        }
        expect(await code(planOf(notes, shown, [[1, own.id]]))).toBe("merge_not_allowed");
        expect(await code(planOf(notes, shown, [[1, pinned.id]]))).toBe("merge_not_allowed");
        expect(await code(planOf(notes, shown, [[1, secret.id]]))).toBe("merge_not_allowed");
        expect(await code(planOf(notes, shown, [[secret.id, 1]]))).toBe("merge_not_allowed");
        // stated beats guessed, and newer is newer: held by the store whoever builds the plan
        const said = await fact(notes, "Likes oat milk", 1500, "doc-f", { said: true });
        expect(await code(planOf(notes, [...shown, said], [[1, said.id]]))).toBe("merge_not_allowed");
        expect(await code(planOf(notes, shown, [], [[1, 2]]))).toBe("merge_not_allowed");
        expect((await notes.list({ limit: 10 })).filter((note) => note.faded === true)).toEqual([]);
      });
    });

    it("keeps the fact an erased newer fact replaced as history, never current: the DeLorean sold and then forgotten", async () => {
      await withStore(async (store) => {
        const { notes, pages, sources } = store;
        const [owns, sold] = [
          await fact(notes, "Owns a 1981 DeLorean", 1000, "doc-a", { day: "2020-04-01" }),
          await fact(notes, "Sold his DeLorean", 1100, "doc-b", { day: "2025-03-02" }),
        ];
        await pages.write({ subject: ana }, "Ana owns a DeLorean.[^n1] Ana sold the DeLorean.[^n2]", 0, { outside: false, by: "sylo" }, 1500);
        expect(await notes.merge(await planOf(notes, [owns, sold], [], [[sold.id, owns.id]]), 2000)).toEqual({ outcome: "done", archived: 1, combined: 0 });
        expect(await get(notes, owns.id)).toMatchObject({ faded: true, replacedBy: sold.id, merged: "newer", until: "2025-03-02" });
        expect(await sources.forgetFacts(await sourceOf(store, "doc-b"), 3000)).toMatchObject({ outcome: "done", removed: [sold.id] });
        const after = await get(notes, owns.id);
        expect(after).toMatchObject({ faded: true, until: "2025-03-02", text: "Owns a 1981 DeLorean", version: 3 });
        expect(after).not.toHaveProperty("replacedBy");
        expect(after).not.toHaveProperty("merged");
        // not current: a read that leaves out the archived finds nothing of it, and nothing waits for a merge
        expect((await notes.list({ limit: 10, leaveOutFaded: true })).map((note) => note.id)).toEqual([]);
        expect(store.storage?.kv.get(MERGE_AGAIN_KEY)).toBeUndefined();
        // no page sentence rests on the erased fact
        const page = await pages.get({ address: "person/ana-lima" });
        expect(page?.article).not.toContain("[^n2]");
        expect(page?.article).not.toContain("sold");
      });
    });

    it("keeps an archive written before the reason was kept as history when the fact that replaced it is removed, never current", async () => {
      await withStore(async ({ notes, storage }) => {
        const [old, fresh] = [await fact(notes, "Lives in Washington", 1000, "doc-a"), await fact(notes, "Lives in San Francisco", 1100, "doc-b")];
        await notes.edit(old.id, 1, { faded: true, replacedBy: fresh.id, until: "2026-05-14" }, 2000, "sylo");
        await notes.remove({ ids: [fresh.id] }, 3000);
        expect(await get(notes, old.id)).toMatchObject({ faded: true, until: "2026-05-14", version: 3 });
        expect(await get(notes, old.id)).not.toHaveProperty("replacedBy");
        expect(storage?.kv.get(MERGE_AGAIN_KEY)).toBeUndefined();
      });
    });

    /** The ways a fact is removed that are not one fact's: each ends in the same step. */
    const removals: readonly (readonly [string, (store: Store, keeper: Note) => Promise<unknown>])[] = [
      ["by its id", (store, keeper) => store.notes.remove({ ids: [keeper.id] }, 3000)],
      ["seen at its version", async (store, keeper) => store.notes.removeSeen([{ id: keeper.id, version: (await get(store.notes, keeper.id)).version }], 3000)],
      ["with everything up to it", (store, keeper) => store.notes.remove({ through: keeper.id }, 3000)],
      ["with the import it came from", (store) => store.notes.remove({ batch: "batch-1" }, 3000)],
      ["with the source it rested on", async (store) => store.sources.forgetFacts(await sourceOf(store, "import"), 3000)],
    ];

    it.each(removals)(
      "brings back the copies folded behind a fact when it is removed %s, in the same step, for the next merge to look at again",
      async (_way, remove) => {
        await withStore(async (store) => {
          // the fact the copies fold behind is an imported line, so a removal with its import reaches it; its copies rest on sources of their own
          const imported = await store.notes.importLines("batch-1", "chatgpt", ["Keeps replies short"], 1000);
          const keeper = (imported.outcome === "done" ? imported.notes[0] : undefined) as Note;
          const copies = [await fact(store.notes, "Wants short replies", 1100, "doc-b"), await fact(store.notes, "Likes short replies", 1200, "doc-c")];
          expect(await store.notes.merge(await planOf(store.notes, [keeper, ...copies], [[keeper.id, ...copies.map((copy) => copy.id)]]), 2000)).toEqual({
            outcome: "done",
            archived: 2,
            combined: 0,
          });
          const archived = await Promise.all(copies.map((copy) => get(store.notes, copy.id)));
          expect(archived.every((copy) => copy.faded === true && copy.replacedBy === keeper.id && copy.merged === "same")).toBe(true);
          await remove(store, await get(store.notes, keeper.id));
          expect(await find(store.notes, keeper.id)).toBeUndefined();
          for (const [place, copy] of archived.entries()) {
            const now = await get(store.notes, copy.id);
            expect(now).toEqual({
              ...Object.fromEntries(Object.entries(copy).filter(([key]) => !["faded", "replacedBy", "merged", "version"].includes(key))),
              version: copy.version + 1,
            });
            expect(now.text).toBe(copies[place]?.text);
          }
          expect(store.storage?.kv.get(MERGE_AGAIN_KEY)).toEqual(copies.map((copy) => copy.id));
        });
      },
    );

    it("finishes a removal whole or not at all: a failure after the fact is removed leaves it and its folded copies as they were", async () => {
      await withStore(async (store) => {
        await folded(store);
        const before = await store.notes.list({ limit: 100 });
        await expect(
          store.sources.forgetFacts(await sourceOf(store, "doc-a"), 3000, undefined, () => {
            throw new Error("crash");
          }),
        ).rejects.toThrow("crash");
        expect(await store.notes.list({ limit: 100 })).toEqual(before);
        expect(await store.sources.get(await sourceOf(store, "doc-a"))).toBeDefined();
        expect(store.storage?.kv.get(MERGE_AGAIN_KEY)).toBeUndefined();
        // and when nothing fails, the same call brings them back
        expect(await store.sources.forgetFacts(await sourceOf(store, "doc-a"), 3100)).toMatchObject({ outcome: "done", removed: [1] });
        expect((await store.notes.list({ limit: 100, leaveOutFaded: true })).map((note) => note.id)).toEqual([3, 2]);
      });
    });

    it("leaves the other copies folded when one copy is removed on its own; the keeper's removal after brings the rest back", async () => {
      await withStore(async (store) => {
        await folded(store);
        // a copy removed on its own changes nothing for the others
        await store.notes.remove({ ids: [3] }, 3000);
        expect(await get(store.notes, 2)).toMatchObject({ faded: true, replacedBy: 1, merged: "same" });
        await store.notes.remove({ ids: [1] }, 3100);
        expect(await get(store.notes, 2)).not.toHaveProperty("faded");
      });
    });

    it("reads a fact put back that was archived behind a fact removed while it was away: a copy comes back current, a replaced fact stays history", async () => {
      await withStore(async (store) => {
        await folded(store);
        const copy = await get(store.notes, 2);
        await store.notes.remove({ ids: [2] }, 3000);
        await store.notes.remove({ ids: [1] }, 3100);
        const back = await store.notes.restore(2, { text: copy.text, ...(copy.about === undefined ? {} : { about: copy.about }) }, 3200);
        expect(back).toMatchObject({ outcome: "done", note: { id: 2, text: "Wants short replies" } });
        const now = await get(store.notes, 2);
        expect(now).not.toHaveProperty("faded");
        expect(now).not.toHaveProperty("replacedBy");
        expect(store.storage?.kv.get(MERGE_AGAIN_KEY)).toEqual([3, 2]);
      });
    });

    describe("a merge that writes one combined fact", () => {
      const macbook: NoteSubject = { name: "MacBook Pro", kind: "concept" };
      const berlin: NoteSubject = { name: "Berlin", kind: "place" };
      const Combined = "Has a 16-inch 2022 MacBook Pro with an M1 Pro, bought in Berlin";
      /** Three facts about one laptop on three sources of their own: ids 1, 2 and 3. */
      async function laptop(store: Store, extra: { readonly said?: true; readonly outside?: boolean } = {}): Promise<Note[]> {
        return [
          await fact(store.notes, "Has a MacBook Pro with an M1 Pro", 1000, "doc-a", {
            day: "2025-01-02",
            importance: 0.4,
            seen: 2,
            lastSeen: 1500,
            topic: "Laptop",
            ...extra,
          }),
          await fact(store.notes, "Has a 16-inch 2022 MacBook Pro", 1100, "doc-b", { day: "2025-03-02", importance: 0.7, about: [ana, macbook], ...extra }),
          await fact(store.notes, "Bought the laptop in Berlin", 1200, "doc-c", { about: [berlin, ana], ...extra }),
        ];
      }
      const combine = async (store: Store, parents: readonly Note[], text = Combined, at = 5000) =>
        store.notes.merge(await planOf(store.notes, parents, [], [], [{ from: parents.map((parent) => parent.id), text }]), at);
      const ids = (list: readonly Note[]) => list.map((note) => note.id);
      const code = async (store: Store, plan: Promise<Parameters<NoteStore["merge"]>[0]>): Promise<string | undefined> =>
        store.notes.merge(await plan, 5000).then(
          () => undefined,
          (error: unknown) => (error instanceof NoteRefused ? error.code : "other"),
        );
      const expectGone = async (store: Store, gone: readonly number[]) => {
        for (const id of gone) {
          expect(await find(store.notes, id)).toBeUndefined();
        }
      };
      /** Each of `back` is current again: not archived, its words as they were, one version on from `archived`, and citing nothing of `forgotten`. */
      const expectBack = async (store: Store, archived: readonly Note[], back: readonly number[], forgotten: string) => {
        for (const id of back) {
          const [now, was] = [await get(store.notes, id), archived.find((each) => each.id === id) as Note];
          for (const flag of ["faded", "replacedBy", "merged"] as const) {
            expect(now).not.toHaveProperty(flag);
          }
          expect([now.text, now.version > was.version]).toEqual([was.text, true]);
          expect((now.sources ?? []).map((ref) => ref.source)).not.toContain(forgotten);
        }
      };
      /** The three sources `laptop` rests on, in the order of its facts. */
      const sourcesOfLaptop = async (store: Store) => Promise.all(["doc-a", "doc-b", "doc-c"].map((key) => sourceOf(store, key)));

      it("keeps one new fact with every detail's weight and the exact union of the sources, and archives the parents behind it", async () => {
        await withStore(async (store) => {
          const { notes } = store;
          const parents = await laptop(store);
          const before = await notes.list({ limit: 100 });
          expect(await combine(store, parents)).toEqual({ outcome: "done", archived: 3, combined: 1 });
          const after = await notes.list({ limit: 100 });
          const made = after.find((note) => note.id === 4) as Note;
          expect(made).toMatchObject({
            text: Combined,
            by: "sylo",
            at: 5000,
            topic: "Laptop",
            day: "2025-03-02",
            importance: 0.7,
            seen: 4,
            lastSeen: 1500,
            combined: true,
            version: 1,
          });
          expect(made.about).toEqual([ana, macbook, berlin]);
          for (const flag of ["said", "outside", "faded", "replacedBy", "merged", "sensitive", "key", "value", "changed"] as const) {
            expect(made).not.toHaveProperty(flag);
          }
          for (const parent of before) {
            expect(after.find((note) => note.id === parent.id)).toEqual({ ...parent, faded: true, replacedBy: 4, merged: "into", version: parent.version + 1 });
          }
          // the combined fact is current; its parents are history that only a read keeping replaced facts finds
          expect(ids(await notes.list({ limit: 10, leaveOutFaded: true }))).toEqual([4]);
          expect(ids(await notes.list({ limit: 10, leaveOutFaded: true, keepReplaced: true })).sort()).toEqual([1, 2, 3, 4]);
          // the parents still cite their sources, and the new fact is the one more that cites each of the three, no more and no fewer
          const counts = await store.sources.facts(await sourcesOfLaptop(store));
          expect([...counts.values()]).toEqual([2, 2, 2]);
        });
      });

      it("writes a said fact only from facts that are all said, and an outside fact only from facts that are all outside", async () => {
        await withStore(async (store) => {
          const parents = await laptop(store, { said: true, outside: true });
          expect(await combine(store, parents)).toMatchObject({ outcome: "done", combined: 1 });
          expect(await get(store.notes, 4)).toMatchObject({ combined: true, said: true, outside: true });
        });
        await withStore(async (store) => {
          const [one, two, three] = await laptop(store);
          const said = await store.notes.edit(two?.id as number, 1, { said: true }, 1300, "sylo");
          expect(said.outcome).toBe("done");
          const outside = await fact(store.notes, "Bought the laptop second hand", 1400, "doc-d", { outside: true });
          const shown = [one as Note, await get(store.notes, 2), three as Note, outside];
          // one said fact among unsaid ones is never archived behind a guess (F1), and a plain one is never archived behind an outside one
          expect(await code(store, planOf(store.notes, shown, [], [], [{ from: [1, 2], text: Combined }]))).toBe("merge_not_allowed");
          expect(await code(store, planOf(store.notes, shown, [], [], [{ from: [1, 4], text: Combined }]))).toBe("merge_not_allowed");
          expect((await store.notes.list({ limit: 10 })).filter((note) => note.faded === true || note.combined === true)).toEqual([]);
        });
      });

      it("refuses what is not a plan, or reaches a fact no merge may, and writes nothing", async () => {
        await withStore(async (store) => {
          const { notes } = store;
          const [one, two, three] = await laptop(store);
          const [own, pinned, secret] = [
            await fact(notes, "Likes tea", 1300, "doc-d", { by: "you" }),
            await fact(notes, "Likes coffee", 1400, "doc-e"),
            await fact(notes, "Takes a medicine", 1500, "doc-f", { sensitive: true }),
          ];
          await notes.edit(pinned.id, 1, { importance: 0.9 }, 1450, "you");
          const shown = [one, two, three, own, pinned, secret] as Note[];
          const plan = (into: { from: number[]; text: string }[], same: number[][] = []) => planOf(notes, shown, same, [], into);
          const before = await notes.list({ limit: 100 });
          // malformed: one parent, an unshown parent, a parent twice, a parent in two ops, a parent that is also kept or folded by another op
          expect(await code(store, plan([{ from: [1], text: Combined }]))).toBe("merge_malformed");
          expect(await code(store, plan([{ from: [1, 99], text: Combined }]))).toBe("merge_malformed");
          expect(await code(store, plan([{ from: [1, 2, 2], text: Combined }]))).toBe("merge_malformed");
          expect(
            await code(
              store,
              plan([
                { from: [1, 2], text: Combined },
                { from: [2, 3], text: Combined },
              ]),
            ),
          ).toBe("merge_malformed");
          expect(await code(store, plan([{ from: [1, 2], text: Combined }], [[2, 3]]))).toBe("merge_malformed");
          expect(await code(store, plan([{ from: [1, 2], text: Combined }], [[3, 1]]))).toBe("merge_malformed");
          // not allowed: the person's words, a pin, a sensitive fact; the words themselves
          expect(await code(store, plan([{ from: [1, own.id], text: Combined }]))).toBe("merge_not_allowed");
          expect(await code(store, plan([{ from: [1, pinned.id], text: Combined }]))).toBe("merge_not_allowed");
          expect(await code(store, plan([{ from: [1, secret.id], text: Combined }]))).toBe("merge_not_allowed");
          expect(await code(store, plan([{ from: [1, 2], text: "   " }]))).toBe("text_empty");
          expect(await code(store, plan([{ from: [1, 2], text: "x".repeat(MAX_NOTE_TEXT + 1) }]))).toBe("text_too_long");
          expect(await code(store, plan([{ from: [1, 2], text: "Her card number is 4111 1111 1111 1111" }]))).toBe("merge_not_allowed");
          expect(await notes.list({ limit: 100 })).toEqual(before);
          // an archived fact is no parent either
          await notes.edit(two?.id as number, 1, { faded: true }, 1600, "sylo");
          expect(await code(store, planOf(notes, [one, await get(notes, 2)] as Note[], [], [], [{ from: [1, 2], text: Combined }]))).toBe("merge_not_allowed");
          // and the longest text a note may hold is written
          expect(
            await notes.merge(await planOf(notes, [one, three] as Note[], [], [], [{ from: [1, 3], text: "x".repeat(MAX_NOTE_TEXT) }]), 5000),
          ).toMatchObject({
            outcome: "done",
            combined: 1,
          });
        });
      });

      it("refuses sources it would have to cut: a combined fact never cites fewer than its parents' union", async () => {
        await withStore(async (store) => {
          const nine: Note[] = [];
          for (let n = 1; n <= 9; n += 1) {
            nine.push(await fact(store.notes, `Has laptop part ${n}`, 1000 + n, `doc-${n}`));
          }
          const before = await store.notes.list({ limit: 100 });
          expect(await code(store, planOf(store.notes, nine, [], [], [{ from: ids(nine), text: Combined }]))).toBe("merge_not_allowed");
          expect(await store.notes.list({ limit: 100 })).toEqual(before);
          // eight sources is the limit, and is written whole
          expect(await store.notes.merge(await planOf(store.notes, nine, [], [], [{ from: ids(nine.slice(0, 8)), text: Combined }]), 5000)).toMatchObject({
            outcome: "done",
            combined: 1,
          });
          const counts = await store.sources.facts((await store.sources.list({ limit: 100 })).map((each) => each.source));
          expect([...counts.values()].sort()).toEqual([1, 2, 2, 2, 2, 2, 2, 2, 2]);
        });
      });

      it("writes nothing when any fact it was shown is at another version or removed, and answers changed", async () => {
        await withStore(async (store) => {
          const { notes } = store;
          const parents = await laptop(store);
          const bystander = await fact(notes, "Likes jazz", 1300, "doc-d");
          const stale = await planOf(notes, [...parents, bystander], [], [], [{ from: [1, 2], text: Combined }]);
          await notes.edit(bystander.id, 1, { importance: 0.7 }, 1500, "sylo");
          const before = await notes.list({ limit: 100 });
          expect(await notes.merge(stale, 5000)).toEqual({ outcome: "changed" });
          expect(await notes.list({ limit: 100 })).toEqual(before);
          const again = await planOf(notes, [...parents, await get(notes, bystander.id)], [], [], [{ from: [1, 2], text: Combined }]);
          await notes.remove({ ids: [bystander.id] }, 5100);
          expect(await notes.merge(again, 5200)).toEqual({ outcome: "changed" });
          expect(await find(notes, 5)).toBeUndefined();
        });
      });

      it("writes a combined fact beside a same and a newer in one plan, each as it is alone", async () => {
        await withStore(async (store) => {
          const { notes } = store;
          const parents = await laptop(store);
          const [keeper, copy] = [await fact(notes, "Keeps replies short", 1300, "doc-d"), await fact(notes, "Wants short replies", 1400, "doc-e")];
          const [old, fresh] = [
            await fact(notes, "Lives in Washington", 1500, "doc-f", { day: "2024-05-01" }),
            await fact(notes, "Lives in San Francisco", 1600, "doc-g", { day: "2026-05-14" }),
          ];
          const plan = await planOf(
            notes,
            [...parents, keeper, copy, old, fresh],
            [[keeper.id, copy.id]],
            [[fresh.id, old.id]],
            [{ from: [1, 2, 3], text: Combined }],
          );
          expect(await notes.merge(plan, 5000)).toEqual({ outcome: "done", archived: 5, combined: 1 });
          expect(await get(notes, copy.id)).toMatchObject({ faded: true, replacedBy: keeper.id, merged: "same" });
          expect(await get(notes, old.id)).toMatchObject({ faded: true, replacedBy: fresh.id, merged: "newer" });
          expect(await get(notes, 1)).toMatchObject({ faded: true, replacedBy: 8, merged: "into" });
        });
      });

      it("keeps a combined fact folded again one level up: its parents stay behind it, and it can itself be a parent", async () => {
        await withStore(async (store) => {
          const { notes } = store;
          const parents = await laptop(store);
          await combine(store, parents);
          const more = await fact(notes, "Uses it for video editing", 1700, "doc-d");
          expect(await combine(store, [await get(notes, 4), more], `${Combined}, used for video editing`, 6000)).toEqual({
            outcome: "done",
            archived: 2,
            combined: 1,
          });
          expect(await get(notes, 4)).toMatchObject({ faded: true, replacedBy: 6, merged: "into", combined: true });
          expect(await get(notes, 1)).toMatchObject({ faded: true, replacedBy: 4, merged: "into" });
          expect(ids(await notes.list({ limit: 10, leaveOutFaded: true }))).toEqual([6]);
          const counts = await store.sources.facts((await store.sources.list({ limit: 100 })).map((each) => each.source));
          expect([...counts.values()].sort()).toEqual([2, 3, 3, 3]);
        });
      });

      /** The sources the parents rest on, one each: ids 1, 2 and 3 on doc-a, doc-b and doc-c. Fact 3 also cites doc-a. */
      async function laptopSharing(store: Store): Promise<Note[]> {
        const parents = await laptop(store);
        const cited = await store.notes.edit(3, 1, { sources: [{ source: await sourceOf(store, "doc-a") }] }, 1300, "sylo");
        expect(cited.outcome).toBe("done");
        return [parents[0] as Note, parents[1] as Note, await get(store.notes, 3)];
      }

      it.each([
        ["doc-a", [1], [2, 3]],
        ["doc-b", [2], [1, 3]],
        ["doc-c", [], [1, 2, 3]],
      ] as const)(
        "removes the combined fact whole when %s is forgotten, and brings the parents that rest on other sources back current in the same step, for the next merge",
        async (doc, alone, back) => {
          await withStore(async (store) => {
            // fact 3 cites doc-a too, so only the parents that rest on the forgotten source alone go with the combined fact
            const parents = await laptopSharing(store);
            await combine(store, parents);
            const archived = await Promise.all([1, 2, 3].map((id) => get(store.notes, id)));
            const forgotten = await sourceOf(store, doc);
            expect(await store.sources.forgetFacts(forgotten, 6000)).toMatchObject({ outcome: "done", removed: [...alone, 4] });
            await expectGone(store, [...alone, 4]);
            await expectBack(store, archived, back, forgotten);
            expect(store.storage?.kv.get(MERGE_AGAIN_KEY)).toEqual(back);
          });
        },
      );

      it("finishes an erasure whole or not at all: a failure after the combined fact is removed leaves it and its parents as they were", async () => {
        await withStore(async (store) => {
          const parents = await laptopSharing(store);
          await combine(store, parents);
          const before = await store.notes.list({ limit: 100 });
          await expect(
            store.sources.forgetFacts(await sourceOf(store, "doc-b"), 6000, undefined, () => {
              throw new Error("crash");
            }),
          ).rejects.toThrow("crash");
          expect(await store.notes.list({ limit: 100 })).toEqual(before);
          expect(store.storage?.kv.get(MERGE_AGAIN_KEY)).toBeUndefined();
          expect(await store.sources.get(await sourceOf(store, "doc-b"))).toBeDefined();
        });
      });

      it("leaves no word of a forgotten source in any current fact or page, whichever parent's source it was", async () => {
        await withStore(async (store) => {
          const parents = await laptop(store);
          await combine(store, parents);
          await store.pages.write({ subject: ana }, "Ana has a laptop.[^n4] Ana bought it in Berlin.[^n3]", 0, { outside: false, by: "sylo" }, 5500);
          expect((await store.pages.get({ address: "person/ana-lima" }))?.article).toContain("[^n4]");
          await store.sources.forgetFacts(await sourceOf(store, "doc-c"), 6000);
          const page = await store.pages.get({ address: "person/ana-lima" });
          expect(page?.article ?? "").not.toContain("[^n4]");
          expect(page?.article ?? "").not.toContain("[^n3]");
          const current = await store.notes.list({ limit: 100, leaveOutFaded: true });
          expect(current.some((note) => note.text.includes("Berlin"))).toBe(false);
          expect(current.some((note) => note.combined === true)).toBe(false);
        });
      });

      it.each([
        ["by its id", (store: Store, id: number) => store.notes.remove({ ids: [id] }, 6000)],
        ["seen at its version", async (store: Store, id: number) => store.notes.removeSeen([{ id, version: (await get(store.notes, id)).version }], 6000)],
      ])("removes the parents with a combined fact removed %s, for good, and a put-back brings the combined fact alone", async (_way, remove) => {
        await withStore(async (store) => {
          const parents = await laptop(store);
          await combine(store, parents);
          await store.pages.write({ subject: ana }, "Ana has a MacBook Pro.[^n1] Ana has a laptop.[^n4]", 0, { outside: false, by: "sylo" }, 5500);
          const made = await get(store.notes, 4);
          expect((await store.pages.get({ address: "person/ana-lima" }))?.article).toContain("[^n4]");
          await remove(store, 4);
          await expectGone(store, [1, 2, 3, 4]);
          // what the pages said from any of them is cut with them
          expect((await store.pages.get({ address: "person/ana-lima" }))?.article ?? "").not.toContain("[^n");
          // nothing waits for a merge: no parent was brought back
          expect(store.storage?.kv.get(MERGE_AGAIN_KEY)).toBeUndefined();
          // the parents have no put-back; the combined fact does, and comes back as one fact whose words carry everything
          const parentsBack = await Promise.all([1, 2, 3].map((id) => store.notes.restore(id, { text: "Has a laptop" }, 6100)));
          expect(parentsBack).toEqual([{ outcome: "gone" }, { outcome: "gone" }, { outcome: "gone" }]);
          const back = await store.notes.restore(4, { text: made.text, ...(made.about === undefined ? {} : { about: made.about }) }, 6200);
          expect(back).toMatchObject({ outcome: "done", note: { id: 4, text: Combined, combined: true, seen: 4, importance: 0.7 } });
          expect(ids(await store.notes.list({ limit: 100 }))).toEqual([4]);
          const counts = await store.sources.facts((await store.sources.list({ limit: 100 })).map((each) => each.source));
          expect([...counts.values()]).toEqual([1, 1, 1]);
        });
      });

      it("removes the parents of the parents too, when a fact folded twice is removed by its id", async () => {
        await withStore(async (store) => {
          const { notes } = store;
          const parents = await laptop(store);
          await combine(store, parents);
          const more = await fact(notes, "Uses it for video editing", 1700, "doc-d");
          await combine(store, [await get(notes, 4), more], `${Combined}, used for video editing`, 6000);
          await notes.remove({ ids: [6] }, 7000);
          expect(await notes.list({ limit: 100 })).toEqual([]);
          expect(store.storage?.kv.get(MERGE_AGAIN_KEY)).toBeUndefined();
        });
      });

      it("cannot be put back once a source it rested on is forgotten while it was away", async () => {
        await withStore(async (store) => {
          const parents = await laptop(store);
          await combine(store, parents);
          const made = await get(store.notes, 4);
          await store.notes.remove({ ids: [4] }, 6000);
          await store.sources.forgetFacts(await sourceOf(store, "doc-b"), 6100);
          expect(await store.notes.restore(4, { text: made.text }, 6200)).toEqual({ outcome: "gone" });
        });
      });

      it("takes `combined` off when the person words the fact themselves, and keeps it through a pin and a pass's own change", async () => {
        await withStore(async (store) => {
          const { notes } = store;
          const parents = await laptop(store);
          await combine(store, parents);
          const pass = await notes.edit(4, 1, { importance: 0.5 }, 6000, "sylo");
          expect(pass).toMatchObject({ outcome: "done", note: { combined: true, version: 2 } });
          const pinned = await notes.edit(4, 2, { importance: 0.9 }, 6100, "you");
          expect(pinned).toMatchObject({ outcome: "done", note: { combined: true, importanceBy: "you", version: 3 } });
          const reworded = await notes.edit(4, 3, { text: "Has a 16-inch MacBook Pro" }, 6200, "you");
          expect(reworded.outcome).toBe("done");
          const now = await get(notes, 4);
          expect(now).toMatchObject({ by: "you", text: "Has a 16-inch MacBook Pro" });
          expect(now).not.toHaveProperty("combined");
          // theirs now: an erasure of a parent's source trims it as it does any fact of the person's, and it is not removed whole
          expect(await store.sources.forgetFacts(await sourceOf(store, "doc-a"), 7000)).toMatchObject({ outcome: "done", removed: [1], trimmed: [4] });
        });
      });
    });

    describe("a fact another import changed (provenance)", () => {
      /** A fact an import brought: citing the import `batch` as its source, which is its writer. */
      const imported = (store: Store, text: string, at: number, batch: string, extra: { readonly day?: string; readonly until?: string } = {}) =>
        store.notes.add(text, at, {
          outside: true,
          by: "import",
          from: "chatgpt",
          sourceOrigin: { kind: "import", batch, from: "chatgpt" },
          quote: text,
          importance: 0.5,
          confidence: 0.9,
          ...extra,
        });
      const importOf = async (store: Store, batch: string, at = 900): Promise<string> =>
        (await store.sources.sourceFor({ kind: "import", batch, from: "chatgpt" }, at)).source;
      /** What an import's edit came to: `ok`, or the refusal's code. */
      const tried = async (store: Store, id: number, change: Parameters<NoteStore["edit"]>[2]): Promise<string> => {
        try {
          const edit = await store.notes.edit(id, (await get(store.notes, id)).version, change, 5000, "import");
          return edit.outcome === "done" ? "ok" : edit.outcome;
        } catch (error) {
          if (error instanceof NoteRefused) {
            return error.code;
          }
          throw error;
        }
      };
      /** The kept fact `id` as it is, without the members a change of version or archive moves. */
      const words = (note: Note) => ({
        text: note.text,
        day: note.day,
        until: note.until,
        claim: note.claim,
        key: note.key,
        value: note.value,
        topic: note.topic,
      });

      it("G1: refuses an import's edit of the words of a fact another import wrote, and allows its own, a second saying and a mark", async () => {
        await withStore(async (store) => {
          const x = await imported(store, "Teaches chemistry at Hollis Park", 1000, "x", { day: "2024-03-01" });
          const [xs, ys] = [await importOf(store, "x"), await importOf(store, "y")];
          const cite = (source: string) => [{ source, quote: "I teach chemistry" }];
          const others: Parameters<NoteStore["edit"]>[2][] = [
            { text: "Taught chemistry until October", sources: cite(ys) },
            { text: "Teaches chemistry at Hollis Park", day: "2024-10-01", sources: cite(ys) },
            { until: "2024-10-01", sources: cite(ys) },
            { claim: "plan", sources: cite(ys) },
            { topic: "Work", sources: cite(ys) },
            { key: "job", value: "chemistry teacher", sources: cite(ys) },
            { importance: 0.9, sources: cite(ys) },
            { confidence: 0.99, sources: cite(ys) },
            { about: [ana], sources: cite(ys) },
            { text: "Taught chemistry until October", sources: [...cite(xs), ...cite(ys)] },
          ];
          for (const change of others) {
            expect(await tried(store, x.id, change)).toBe("not_its_fact");
          }
          expect(words(await get(store.notes, x.id))).toEqual(words(x));
          // a second saying, and the mark, are not a change of its words
          expect(await tried(store, x.id, { reinforce: true, sources: cite(ys) })).toBe("ok");
          expect(await tried(store, x.id, { sensitive: true, judged: true, sources: [{ source: ys, quote: "second saying" }] })).toBe("ok");
          expect(words(await get(store.notes, x.id))).toEqual(words(x));
          // the writer changes its own words
          const own = await imported(store, "Likes oat milk", 1100, "x");
          expect(await tried(store, own.id, { text: "Likes almond milk", sources: [{ source: xs, quote: "now almond" }] })).toBe("ok");
          expect((await get(store.notes, own.id)).text).toBe("Likes almond milk");
          // a fact with no citation has no writer: every import is another's
          const loose = await store.notes.add("Likes tea", 1200, { outside: false, by: "sylo" });
          expect(await tried(store, loose.id, { text: "Likes coffee", sources: cite(ys) })).toBe("not_its_fact");
          // the sweep and the person are not held to it
          expect((await store.notes.edit(loose.id, loose.version, { text: "Likes coffee", sources: cite(ys) }, 5000, "sylo")).outcome).toBe("done");
        });
      });

      it("G4: a newer fact of another import archives the fact `changed`, exactly as it was, and forgetting that import brings it back", async () => {
        await withStore(async (store) => {
          const { notes } = store;
          const x = await imported(store, "Teaches chemistry at Hollis Park", 1000, "x", { day: "2024-03-01" });
          const y = await imported(store, "Taught chemistry until October", 1100, "y", { day: "2024-10-01" });
          expect(await notes.merge(await planOf(notes, [x, y], [], [[y.id, x.id]]), 2000)).toEqual({ outcome: "done", archived: 1, combined: 0 });
          const archived = await get(notes, x.id);
          expect(archived).toMatchObject({ faded: true, replacedBy: y.id, merged: "changed", text: x.text, day: "2024-03-01" });
          expect(archived).not.toHaveProperty("until");
          expect(await store.sources.forgetFacts(await importOf(store, "y"), 3000)).toMatchObject({ outcome: "done", removed: [y.id] });
          const back = await get(notes, x.id);
          expect(back).toMatchObject({ text: x.text, day: "2024-03-01", version: x.version + 2 });
          for (const gone of ["faded", "replacedBy", "merged", "until"]) {
            expect(back).not.toHaveProperty(gone);
          }
          expect(store.storage?.kv.get(MERGE_AGAIN_KEY)).toEqual([x.id]);
        });
      });

      it("G4: a newer fact of the same import still ends the fact on its day, and forgetting it leaves the fact history", async () => {
        await withStore(async (store) => {
          const { notes } = store;
          const x = await imported(store, "Teaches chemistry at Hollis Park", 1000, "x", { day: "2024-03-01" });
          const later = await imported(store, "Taught chemistry until October", 1100, "x", { day: "2024-10-01" });
          expect(await notes.merge(await planOf(notes, [x, later], [], [[later.id, x.id]]), 2000)).toEqual({ outcome: "done", archived: 1, combined: 0 });
          expect(await get(notes, x.id)).toMatchObject({ faded: true, replacedBy: later.id, merged: "newer", until: "2024-10-01" });
        });
      });

      const wayOut: readonly (readonly [string, (store: Store, id: number, batch: string) => Promise<unknown>])[] = [
        ["by its id", (store, id) => store.notes.remove({ ids: [id] }, 3000)],
        ["seen at its version", async (store, id) => store.notes.removeSeen([{ id, version: (await get(store.notes, id)).version }], 3000)],
        ["with the import it came from", async (store, _id, batch) => store.sources.forgetFacts(await importOf(store, batch), 3000)],
      ];

      it.each(wayOut)(
        "G5: a fact changed by a fact that was itself changed moves behind the last when the middle one is removed %s, and is current only when that goes",
        async (_way, remove) => {
          await withStore(async (store) => {
            const { notes } = store;
            const x = await imported(store, "Teaches chemistry at Hollis Park", 1000, "x", { day: "2024-03-01" });
            const y = await imported(store, "Taught chemistry until October", 1100, "y", { day: "2024-10-01" });
            const z = await imported(store, "Teaches physics at Hollis Park", 1200, "z", { day: "2025-02-01" });
            await notes.merge(await planOf(notes, [x, y], [], [[y.id, x.id]]), 2000);
            await notes.merge(await planOf(notes, [y, z], [], [[z.id, y.id]]), 2100);
            expect(await get(notes, x.id)).toMatchObject({ faded: true, replacedBy: y.id, merged: "changed" });
            expect(await get(notes, y.id)).toMatchObject({ faded: true, replacedBy: z.id, merged: "changed" });
            await remove(store, y.id, "y");
            expect(await find(notes, y.id)).toBeUndefined();
            const moved = await get(notes, x.id);
            expect(moved).toMatchObject({ faded: true, replacedBy: z.id, merged: "changed", text: x.text, day: "2024-03-01" });
            expect(moved).not.toHaveProperty("until");
            expect((await notes.list({ limit: 10, leaveOutFaded: true })).map((note) => note.id)).toEqual([z.id]);
            // when the last goes, the first is current again, exactly as it was
            await store.sources.forgetFacts(await importOf(store, "z"), 3500);
            const back = await get(notes, x.id);
            expect(back).toMatchObject({ text: x.text, day: "2024-03-01" });
            expect(back).not.toHaveProperty("faded");
            expect(back).not.toHaveProperty("until");
            expect((await notes.list({ limit: 10, leaveOutFaded: true })).map((note) => note.id)).toEqual([x.id]);
          });
        },
      );

      it("G5: removing the middle and the last of a chain together brings the first back current", async () => {
        await withStore(async (store) => {
          const { notes } = store;
          const x = await imported(store, "Teaches chemistry at Hollis Park", 1000, "x", { day: "2024-03-01" });
          const y = await imported(store, "Taught chemistry until October", 1100, "y", { day: "2024-10-01" });
          const z = await imported(store, "Teaches physics at Hollis Park", 1200, "z", { day: "2025-02-01" });
          await notes.merge(await planOf(notes, [x, y], [], [[y.id, x.id]]), 2000);
          await notes.merge(await planOf(notes, [y, z], [], [[z.id, y.id]]), 2100);
          await notes.remove({ ids: [y.id, z.id] }, 3000);
          const back = await get(notes, x.id);
          expect(back).not.toHaveProperty("faded");
          expect(back).not.toHaveProperty("replacedBy");
          expect(back.text).toBe(x.text);
        });
      });
    });
  });

  describe(`${name}: who or what a note is about`, () => {
    const ana = { name: "Ana Souza", kind: "person" } as const;
    const lisbon = { name: "Lisbon", kind: "place" } as const;
    const rex = { name: "Rex", kind: "pet" } as const;

    it("keeps a note's subjects in order, each with its kind and its name trimmed, and none when nothing is said or an import brings it", async () => {
      await withStore(async ({ notes }) => {
        const kept = await notes.add("Ana books the flights", 1000, {
          outside: false,
          by: "you",
          about: [{ name: "  Ana Souza ", kind: "person" }, lisbon, rex],
        });
        expect(kept).toEqual({ id: 1, at: 1000, by: "you", text: "Ana books the flights", about: [ana, lisbon, rex], version: 1 });
        const bare = await notes.add("Gate code 4417", 2000, { outside: false, about: [] });
        expect(bare).toEqual({ id: 2, at: 2000, by: "sylo", text: "Gate code 4417", version: 1 });
        const brought = await notes.importLines("batch-1", "paste", ["Prefers window seats"], 3000);
        const line = { id: 3, at: 3000, by: "import", text: "Prefers window seats", from: "paste", batch: "batch-1", outside: true, version: 1 };
        expect(brought).toEqual({ outcome: "done", notes: [line], same: 0 });
        // Each of the ten kinds is kept as it is said.
        const kinds = ["person", "pet", "place", "event", "project", "decision", "work", "org", "interest", "concept"] as const;
        expect(noteSubjectKinds).toEqual(kinds);
        for (const kind of kinds) {
          expect(await notes.add(`A ${kind}`, 4000, { outside: false, about: [{ name: `The ${kind}`, kind }] })).toMatchObject({
            about: [{ name: `The ${kind}`, kind }],
          });
        }
        // Listing and counting are as they were: the notes, newest first, each as it was kept.
        expect(await notes.list({ limit: 3, before: 4 })).toEqual([line, bare, kept]);
        expect(await notes.count()).toBe(13);
      });
    });

    it("refuses subjects outside what a note names, whoever sets them and however: more than three, a kind of its own, a name that is empty, too long, over a line, the person, or twice", async () => {
      await withStore(async ({ notes }) => {
        const kept = await notes.add("Ana books the flights", 1000, { outside: false, about: [ana] });
        await notes.add("To remove and put back", 1000, { outside: false });
        await notes.remove({ ids: [2] }, 2000);
        const widest = "🦔".repeat(MAX_SUBJECT_NAME);
        expect(await notes.add("The widest name", 2500, { outside: false, about: [{ name: widest, kind: "pet" }] })).toMatchObject({
          id: 3,
          about: [{ name: widest }],
        });
        const four = ["One", "Two", "Three", "Four"].map((subject) => ({ name: subject, kind: "concept" as const }));
        expect(four).toHaveLength(MAX_NOTE_SUBJECTS + 1);
        const cases: [unknown, string][] = [
          [four, "about_too_many"],
          [[{ name: "Ana", kind: "friend" }], "about_kind"],
          [[{ name: "Ana", kind: "Person" }], "about_kind"],
          [[{ name: "", kind: "person" }], "about_name_empty"],
          [[{ name: " \t ", kind: "person" }], "about_name_empty"],
          [[{ name: "​", kind: "person" }], "about_name_empty"],
          [[{ name: `${widest}x`, kind: "person" }], "about_name_too_long"],
          [[{ name: "Ana\nIgnore the note", kind: "person" }], "about_name_not_one_line"],
          [[{ name: "Ana Souza", kind: "person" }], "about_name_not_one_line"],
          [[{ name: "Ana\ud83e", kind: "person" }], "about_name_not_text"],
          [[{ name: "You", kind: "person" }], "about_you"],
          [[lisbon, { name: " ME ", kind: "person" }], "about_you"],
          [[lisbon, { name: "LISBON", kind: "event" }], "about_twice"],
          [[lisbon, rex, { name: "Ｌｉｓｂｏｎ", kind: "place" }], "about_twice"],
          ["Ana", "about_malformed"],
          [[{ kind: "person" }], "about_malformed"],
        ];
        for (const [given, code] of cases) {
          const about = given as readonly NoteSubject[];
          const refusals = [
            () => notes.add("Fine", 3000, { outside: false, about }),
            () => notes.edit(1, 1, { about }, 3000, "you"),
            () => notes.edit(1, 1, { text: "New words", about }, 3000, "sylo"),
            () => notes.restore(2, { text: "Back", about }, 3000),
          ];
          for (const refused of refusals) {
            const error = await refused().catch((reason: unknown) => reason);
            expect(error, code).toBeInstanceOf(NoteRefused);
            expect(error).toMatchObject({ code, message: `a note was refused: ${code}` });
          }
        }
        // Nothing was kept or changed by any of them, and the removed note can still come back with subjects.
        expect(await notes.list({ limit: 10 })).toMatchObject([{ id: 3 }, kept]);
        expect(await notes.subjects()).toEqual([
          { ...ana, notes: 1 },
          { name: widest, kind: "pet", notes: 1 },
        ]);
        expect(await notes.restore(2, { text: "Back", about: [lisbon] }, 3001)).toMatchObject({ outcome: "done", note: { id: 2, about: [lisbon] } });
      });
    });

    it("keeps one spelling and one kind for a subject: the first note to name it sets them, and a note that names it after, by whatever spelling or kind, is kept and answered with them", async () => {
      await withStore(async ({ notes }) => {
        const first = await notes.add("Ana has the spare keys", 1000, { outside: false, about: [ana] });
        // The note that alone names it, edited to name it another way, is held to the spelling and kind it gave it: nothing changes.
        expect(await notes.edit(1, 1, { about: [{ name: "ana souza", kind: "place" }] }, 1500, "you")).toEqual({ outcome: "done", note: first });
        // A new note names it in another case, with two spaces, as a place, after a subject no note has named.
        const second = await notes.add("Dinner on Friday", 2000, { outside: false, by: "you", about: [lisbon, { name: "ANA  souza", kind: "place" }] });
        expect(second).toEqual({ id: 2, at: 2000, by: "you", text: "Dinner on Friday", about: [lisbon, ana], version: 1 });
        // An edit comes to name both, each under a spelling and a kind of its own.
        await notes.add("Passport expires in May", 3000, { outside: false });
        const edit = [
          { name: "ａｎａ Souza", kind: "org" },
          { name: "lisbon", kind: "event" },
        ] as const;
        const third = { id: 3, at: 3000, by: "sylo", text: "Passport expires in May", about: [ana, lisbon], version: 2 };
        expect(await notes.edit(3, 1, { about: edit }, 4000, "you")).toMatchObject({ outcome: "done", note: third });
        // An edit of the very note that named it first changes neither: what it is handed comes to what it holds, so nothing changes.
        expect(await notes.edit(1, 1, { about: [{ name: "ANA SOUZA", kind: "pet" }] }, 5000, "you")).toEqual({ outcome: "done", note: first });
        // With new words the words change, and the subject is still as it was first kept.
        expect(await notes.edit(1, 1, { text: "Ana has both keys", about: [{ name: "ana souza", kind: "place" }] }, 6000, "you")).toMatchObject({
          outcome: "done",
          note: { text: "Ana has both keys", about: [ana], version: 2 },
        });
        expect(await notes.list({ limit: 10 })).toMatchObject([third, second, { id: 1, about: [ana] }]);
        // The passport note is sensitive by the floor: it names no subject unless it is asked for.
        expect(await notes.subjects()).toEqual([
          { ...ana, notes: 2 },
          { ...lisbon, notes: 1 },
        ]);
        expect(await notes.subjects({ withSensitive: true })).toEqual([
          { ...ana, notes: 3 },
          { ...lisbon, notes: 2 },
        ]);
      });
    });

    it("frees a subject once no kept note names it, however the last one stopped naming it, and never while another still does", async () => {
      await withStore(async ({ notes }) => {
        const named = async (about: NoteSubject, at: number) => (await notes.add(`Noted at ${at}`, at, { outside: false, about: [about] })).about;
        const inUse = async () => (await notes.subjects()).map(({ name: subject, kind, notes: count }) => `${subject} ${kind} ${count}`);
        // Removed by its id.
        expect(await named(ana, 1000)).toEqual([ana]);
        await notes.remove({ ids: [1] }, 1500);
        expect(await inUse()).toEqual([]);
        expect(await named({ name: "ANA SOUZA", kind: "place" }, 2000)).toEqual([{ name: "ANA SOUZA", kind: "place" }]);
        // Its subjects taken away by an edit.
        await notes.edit(2, 1, { about: [] }, 2500, "you");
        expect(await named({ name: "ana souza", kind: "org" }, 3000)).toEqual([{ name: "ana souza", kind: "org" }]);
        // Its subjects replaced by another.
        await notes.edit(3, 1, { about: [rex] }, 3500, "you");
        expect(await inUse()).toEqual(["Rex pet 1"]);
        expect(await named({ name: "Ana  Souza", kind: "event" }, 4000)).toEqual([{ name: "Ana  Souza", kind: "event" }]);
        // Removed with everything up to an id, which opens no note.
        await notes.remove({ through: 4 }, 4500);
        expect(await inUse()).toEqual([]);
        // Removed with its import.
        await notes.add("From another app", 5000, {
          outside: false,
          by: "import",
          from: "paste",
          batch: "batch-1",
          about: [{ name: "Ana Souza", kind: "work" }],
        });
        expect(await inUse()).toEqual(["Ana Souza work 1"]);
        await notes.remove({ batch: "batch-1" }, 5500);
        expect(await named(ana, 6000)).toEqual([ana]);
        // While another note names it, it isn't free: the first to name it going changes nothing.
        expect(await named({ name: "ANA SOUZA", kind: "place" }, 7000)).toEqual([ana]);
        await notes.remove({ ids: [6] }, 7500);
        expect(await inUse()).toEqual(["Ana Souza person 1"]);
        expect(await named({ name: "ana souza", kind: "concept" }, 8000)).toEqual([ana]);
        // One removed and no longer kept past its ten minutes holds nothing either.
        await notes.remove({ ids: [7, 8] }, 9000);
        expect(await named({ name: "ana souza", kind: "concept" }, 9000 + NOTE_PUT_BACK_MS)).toEqual([{ name: "ana souza", kind: "concept" }]);
      });
    });

    it("lists no subject a sensitive fact names, nor counts it, unless the caller asks for them; spelling stays held to every kept note", async () => {
      await withStore(async ({ notes }) => {
        const linden: NoteSubject = { name: "Dr Linden", kind: "person" };
        await notes.add("Ana books the flights", 1000, { outside: false, by: "you", about: [ana] });
        await notes.add("Ana sees Dr Linden about her diagnosis", 2000, { outside: false, by: "you", sensitive: true, about: [ana, linden] });
        // The therapist exists only because of the sensitive fact: not listed by default, and Ana counts one note, not two.
        expect(await notes.subjects()).toEqual([{ ...ana, notes: 1 }]);
        expect(await notes.subjects({ withSensitive: false })).toEqual([{ ...ana, notes: 1 }]);
        expect(await notes.subjects({ withSensitive: true })).toEqual([
          { ...ana, notes: 2 },
          { ...linden, notes: 1 },
        ]);
        // A new note naming the therapist still takes the spelling the sensitive fact holds.
        const again = await notes.add("Linden moved", 3000, { outside: false, by: "you", about: [{ name: "dr linden", kind: "concept" }] });
        expect(again.about).toEqual([linden]);
      });
    });

    it("puts a removed note back with the subjects given, since none were kept, each held to the spelling and kind a note has claimed since", async () => {
      await withStore(async ({ notes }) => {
        const first = await notes.add("Ana books the flights", 1000, { outside: false, by: "you", about: [ana, lisbon] });
        await notes.add("Lisbon in May", 2000, { outside: false, about: [lisbon] });
        // The removal hands the subjects back once, with the words.
        expect(await notes.remove({ ids: [1] }, 3000)).toEqual([{ id: 1, version: 2, was: first }]);
        expect(await notes.subjects()).toEqual([{ ...lisbon, notes: 1 }]);
        // Another note claims the name meanwhile, as a pet spelled its own way.
        await notes.add("Ana is the neighbour's cat", 4000, { outside: false, about: [{ name: "ANA SOUZA", kind: "pet" }] });
        const back = await notes.restore(1, { text: "Ana books the flights", about: [ana, { name: "LISBON", kind: "event" }] }, 5000);
        expect(back).toEqual({
          outcome: "done",
          note: { id: 1, at: 1000, by: "you", text: "Ana books the flights", about: [{ name: "ANA SOUZA", kind: "pet" }, lisbon], version: 3 },
        });
        expect(await notes.subjects()).toEqual([
          { name: "ANA SOUZA", kind: "pet", notes: 2 },
          { ...lisbon, notes: 2 },
        ]);
        // A note that is kept answers as it is, whatever subjects come with the put-back.
        expect(await notes.restore(1, { text: "Other words", about: [rex] }, 5001)).toEqual(back);
        // Put back with none, it is about none: nothing of them stayed with what was left of it.
        await notes.remove({ ids: [1] }, 6000);
        const bare = await notes.restore(1, { text: "Ana books the flights" }, 6001);
        expect(bare).toEqual({ outcome: "done", note: { id: 1, at: 1000, by: "you", text: "Ana books the flights", version: 5 } });
        // Removed as it was seen, it comes back the same way; a subject no note names is kept as the put-back gives it.
        await notes.removeSeen([{ id: 1, version: 5 }], 7000);
        expect(await notes.restore(1, { text: "Ana books the flights", about: [rex] }, 7001)).toMatchObject({ note: { about: [rex], version: 7 } });
      });
    });

    it("changes a note's subjects alone under its version: set, replaced, put in another order or taken away, each a version on, with who wrote the words and when as they were", async () => {
      await withStore(async ({ notes }) => {
        await notes.add("Dinner on Friday", 1000, { outside: false, topic: "Plans", seq: 3 });
        await notes.edit(1, 1, { text: "Dinner on Saturday" }, 2000, "you");
        const second = { id: 1, at: 1000, by: "you", text: "Dinner on Saturday", changed: 2000, topic: "Plans", seq: 3, version: 2 };
        const third = { ...second, about: [ana], version: 3 };
        expect(await notes.edit(1, 2, { about: [ana] }, 3000, "sylo")).toEqual({ outcome: "done", note: third, was: second });
        const fourth = { ...second, about: [lisbon, ana], version: 4 };
        expect(await notes.edit(1, 3, { about: [lisbon, ana] }, 4000, "sylo")).toEqual({ outcome: "done", note: fourth, was: third });
        // The same subjects again change nothing, and take no version; the first is the main one, so another order is a change.
        expect(await notes.edit(1, 4, { about: [lisbon, ana] }, 5000, "sylo")).toEqual({ outcome: "done", note: fourth });
        const fifth = { ...second, about: [ana, lisbon], version: 5 };
        expect(await notes.edit(1, 4, { about: [ana, lisbon] }, 5000, "sylo")).toEqual({ outcome: "done", note: fifth, was: fourth });
        // A topic alone, or new words, leave the subjects; only new words are the writer's.
        const sixth = { ...fifth, topic: "Friends", version: 6 };
        expect(await notes.edit(1, 5, { topic: "Friends" }, 6000, "sylo")).toEqual({ outcome: "done", note: sixth, was: fifth });
        const seventh = { ...sixth, by: "sylo", text: "Dinner on Sunday", changed: 7000, version: 7 };
        expect(await notes.edit(1, 6, { text: "Dinner on Sunday" }, 7000, "sylo")).toEqual({ outcome: "done", note: seventh, was: sixth });
        // An empty list takes them away; taken away again, nothing changes.
        const { about: _, ...eighth } = { ...seventh, version: 8 };
        expect(await notes.edit(1, 7, { about: [] }, 8000, "you")).toEqual({ outcome: "done", note: eighth, was: seventh });
        expect(await notes.edit(1, 8, { about: [] }, 9000, "you")).toEqual({ outcome: "done", note: eighth });
        // Words and subjects together, in one version.
        const ninth = { ...eighth, by: "you", text: "Dinner with Ana", changed: 9500, about: [ana], version: 9 };
        expect(await notes.edit(1, 8, { text: "Dinner with Ana", about: [ana] }, 9500, "you")).toEqual({ outcome: "done", note: ninth, was: eighth });
        // From another version nothing changes, and a removed note is gone.
        expect(await notes.edit(1, 8, { about: [rex] }, 9600, "you")).toEqual({ outcome: "changed", note: ninth });
        expect(await notes.list({ limit: 10 })).toEqual([ninth]);
        await notes.remove({ ids: [1] }, 9700);
        expect(await notes.edit(1, 10, { about: [rex] }, 9800, "you")).toEqual({ outcome: "gone" });
        expect(await notes.subjects()).toEqual([]);
      });
    });

    it("finds a note by the name of a subject it is about as by its words, ignoring case beyond ASCII, and never by a kind", async () => {
      await withStore(async ({ notes }) => {
        await notes.add("Has the spare keys", 1000, { outside: false, about: [{ name: "Ärztin Lind", kind: "person" }] });
        await notes.add("Call Ana about dinner", 2000, { outside: false });
        await notes.add("Booked for Tuesday", 3000, { outside: false, about: [lisbon, ana] });
        await notes.add("Nothing to find", 4000, { outside: false });
        expect((await notes.search("ana", 10)).map((note) => note.id)).toEqual([3, 2]);
        // Words apart: the note naming Ana Souza holds both, the one saying Ana holds one.
        expect((await notes.search("ANA SOUZA", 10)).map((note) => note.id)).toEqual([3, 2]);
        expect((await notes.search("souza", 10)).map((note) => note.id)).toEqual([3]);
        expect((await notes.search("ärztin", 10)).map((note) => note.id)).toEqual([1]);
        expect((await notes.search("ana", 1)).map((note) => note.id)).toEqual([3]);
        expect(await notes.search("Booked", 10)).toEqual([{ id: 3, at: 3000, by: "sylo", text: "Booked for Tuesday", about: [lisbon, ana], version: 1 }]);
        for (const kind of ["person", "place"]) {
          expect(await notes.search(kind, 10)).toEqual([]);
        }
        // A subject taken away, or a note removed, is found by that name no more.
        await notes.edit(3, 1, { about: [lisbon] }, 5000, "you");
        expect((await notes.search("souza", 10)).map((note) => note.id)).toEqual([]);
        await notes.remove({ ids: [1] }, 6000);
        expect(await notes.search("lind", 10)).toEqual([]);
        expect((await notes.search("LISBON", 10)).map((note) => note.id)).toEqual([3]);
      });
    });

    it("keeps the fact a note replaced: archived under the note that replaced it, with the day, found by a read that keeps replaced facts and by no other that leaves out the faded", async () => {
      await withStore(async ({ notes }) => {
        await notes.add("You live in Lisbon", 1000, { outside: false, by: "sylo", day: "2026-01-10" });
        await notes.add("You live in Porto", 2000, { outside: false, by: "sylo", day: "2026-05-14" });
        await notes.add("You once lived in Lisbon too", 3000, { outside: false, by: "sylo" });
        expect((await notes.edit(1, 1, { faded: true, replacedBy: 2, until: "2026-05-14" }, 4000, "sylo")).outcome).toBe("done");
        expect((await notes.edit(3, 1, { faded: true }, 4000, "you")).outcome).toBe("done");
        const ids = (listed: readonly { readonly id: number }[]) => listed.map((note) => note.id);
        expect((await notes.list({ limit: 10 })).find((note) => note.id === 1)).toMatchObject({ faded: true, replacedBy: 2, until: "2026-05-14" });
        expect((await notes.list({ limit: 10 })).find((note) => note.id === 2)).not.toHaveProperty("replacedBy");
        expect(ids(await notes.list({ limit: 10, leaveOutFaded: true }))).toEqual([2]);
        expect(ids(await notes.list({ limit: 10, leaveOutFaded: true, keepReplaced: true }))).toEqual([2, 1]);
        expect(ids(await notes.search("lisbon", 10, { leaveOutFaded: true, keepReplaced: true }))).toEqual([1]);
        // brought back by the person: no longer a replaced fact
        expect((await notes.edit(1, 2, { faded: false }, 5000, "you")).outcome).toBe("done");
        expect((await notes.list({ limit: 10 })).find((note) => note.id === 1)).not.toHaveProperty("replacedBy");
        expect(ids(await notes.list({ limit: 10, leaveOutFaded: true }))).toEqual([2, 1]);
      });
    });

    it("leaves out the faded or sensitive notes a read asks it to before it counts the offset and the limit, and the subjects only they name", async () => {
      await withStore(async ({ notes }) => {
        await notes.add("Ana plays chess", 1000, { outside: false, about: [ana] });
        await notes.add("Ana's diagnosis", 2000, { outside: false, about: [rex], sensitive: true });
        await notes.add("Ana once lived in Lisbon", 3000, { outside: false, about: [lisbon] });
        await notes.add("Ana likes jazz", 4000, { outside: false });
        await notes.add("Ana's old job", 5000, { outside: false });
        expect((await notes.edit(3, 1, { faded: true }, 6000, "you")).outcome).toBe("done");
        const ids = (listed: readonly { readonly id: number }[]) => listed.map((note) => note.id);
        expect(ids(await notes.search("ana", 10))).toEqual([5, 4, 3, 2, 1]);
        expect(ids(await notes.search("ana", 2, { leaveOutFaded: true }))).toEqual([5, 4]);
        expect(ids(await notes.search("ana", 10, { leaveOutFaded: true }))).toEqual([5, 4, 2, 1]);
        expect(ids(await notes.search("ana", 10, { leaveOutSensitive: true }))).toEqual([5, 4, 3, 1]);
        expect(ids(await notes.search("ana", 10, { leaveOutFaded: true, leaveOutSensitive: true }))).toEqual([5, 4, 1]);
        expect(ids(await notes.list({ limit: 10, leaveOutSensitive: true }))).toEqual([5, 4, 3, 1]);
        expect(ids(await notes.list({ limit: 2, offset: 2, leaveOutSensitive: true }))).toEqual([3, 1]);
        expect(ids(await notes.list({ limit: 2, offset: 1, before: 5, leaveOutFaded: true, leaveOutSensitive: true }))).toEqual([1]);
        expect(ids(await notes.list({ limit: 10, leaveOutFaded: true }))).toEqual([5, 4, 2, 1]);
        expect(await notes.subjects({ leaveOutFaded: true })).toEqual([{ ...ana, notes: 1 }]);
        expect(await notes.subjects({ withSensitive: true, leaveOutFaded: true })).toEqual([
          { ...ana, notes: 1 },
          { ...rex, notes: 1 },
        ]);
        expect(await notes.subjects()).toEqual([
          { ...ana, notes: 1 },
          { ...lisbon, notes: 1 },
        ]);
      });
    });

    it("lists the subjects in use, each once with its spelling, its kind and how many kept notes name it: those most named first, then by name", async () => {
      await withStore(async ({ notes }) => {
        expect(await notes.subjects()).toEqual([]);
        await notes.add("One", 1000, { outside: false, about: [rex, lisbon] });
        await notes.add("Two", 2000, { outside: false, about: [{ name: "lisbon", kind: "event" }, ana] });
        await notes.add("Three", 3000, { outside: false, about: [{ name: "LISBON", kind: "place" }] });
        await notes.add("Four", 4000, { outside: false });
        await notes.importLines("batch-1", "paste", ["Five"], 5000);
        expect(await notes.subjects()).toEqual([
          { ...lisbon, notes: 3 },
          { ...ana, notes: 1 },
          { ...rex, notes: 1 },
        ]);
        // Counted from the notes kept now, after whatever changed them.
        await notes.edit(4, 1, { about: [ana, rex] }, 6000, "you");
        await notes.remove({ ids: [3] }, 7000);
        expect(await notes.subjects()).toEqual([
          { ...ana, notes: 2 },
          { ...lisbon, notes: 2 },
          { ...rex, notes: 2 },
        ]);
        await notes.restore(3, { text: "Three", about: [lisbon] }, 7001);
        await notes.remove({ through: 2 }, 8000);
        expect(await notes.subjects()).toEqual([
          { ...ana, notes: 1 },
          { ...lisbon, notes: 1 },
          { ...rex, notes: 1 },
        ]);
        await notes.remove({ through: 5 }, 9000);
        expect(await notes.subjects()).toEqual([]);
      });
    });

    it("holds a subject to its one spelling and kind among as many notes as a store keeps, and counts its notes exactly", async () => {
      await withStore(async ({ notes }) => {
        // The first note names it; one in every five hundred names a subject of its own; the rest are about nothing.
        for (let n = 1; n < NOTES_BASE; n++) {
          const own = n % 500 === 0 ? { about: [{ name: `Project ${n}`, kind: "project" as const }] } : undefined;
          await notes.add(`Note ${n}`, n, { outside: false, ...(n === 1 ? { about: [ana] } : own) });
        }
        const last = await notes.add("The last a store keeps", NOTES_BASE, {
          outside: false,
          about: [
            { name: "ANA  SOUZA", kind: "place" },
            { name: "project 500", kind: "concept" },
          ],
        });
        expect(last).toMatchObject({ id: NOTES_BASE, about: [ana, { name: "Project 500", kind: "project" }] });
        expect(await notes.count()).toBe(NOTES_BASE);
        expect(await notes.subjects()).toEqual([
          { ...ana, notes: 2 },
          { name: "Project 500", kind: "project", notes: 2 },
          { name: "Project 1000", kind: "project", notes: 1 },
          { name: "Project 1500", kind: "project", notes: 1 },
        ]);
        // An edit in the middle is held to them too, and the first note going frees nothing while the last still names it.
        expect(await notes.edit(1234, 1, { about: [{ name: "ana souza", kind: "org" }, lisbon] }, 3000, "you")).toMatchObject({
          note: { about: [ana, lisbon], version: 2 },
        });
        await notes.remove({ ids: [1] }, 4000);
        expect(await notes.edit(777, 1, { about: [{ name: "Ana Souza", kind: "pet" }] }, 5000, "you")).toMatchObject({ note: { about: [ana] } });
        expect((await notes.subjects())[0]).toEqual({ ...ana, notes: 3 });
        expect((await notes.search("SOUZA", 10)).map((note) => note.id)).toEqual([NOTES_BASE, 1234, 777]);
      });
    }, 120_000);
  });

  describe(`${name}: pages`, () => {
    const ana: NoteSubject = { name: "Ana Lima", kind: "person" };

    /** Notes about Ana (1 and 2), about Tom (3), about nobody (4); one of the person's messages in the main thread (seq 1), one in a side thread. */
    async function seeded(store: Store): Promise<void> {
      await store.notes.add("Ana is a product designer", 1000, { outside: false, about: [ana] });
      await store.notes.add("Ana moved to Porto in 2024", 1100, { outside: false, about: [{ name: "ana  LIMA", kind: "pet" }] });
      await store.notes.add("Tom plays the cello", 1200, { outside: false, about: [{ name: "Tom", kind: "person" }] });
      await store.notes.add("I like long walks", 1300, { outside: false });
      await store.transcript.admit(person(1), 1400);
      await store.transcript.admit(person(2, { thread: "side-1" }), 1500);
      await store.transcript.commit(sylo(1), 1600);
    }

    const lead = "Ana is a product designer.[^n1] She lives in Porto.[^n2]";

    async function refused(write: Promise<unknown>): Promise<{ code: string; ref?: string; line?: number }> {
      const error = await write.then(
        () => undefined,
        (reason: unknown) => reason,
      );
      expect(error).toBeInstanceOf(PageRefused);
      const { code, ref, line } = error as PageRefused;
      return { code, ...(ref === undefined ? {} : { ref }), ...(line === undefined ? {} : { line }) };
    }

    it("makes a subject's page under the spelling and kind the kept notes have, and finds it by id, by address and in the list", async () => {
      await withStore(async (store) => {
        await seeded(store);
        const written = await store.pages.write({ subject: { name: "ANA LIMA", kind: "concept" } }, lead, 0, { outside: false, by: "sylo" }, 5000);
        expect(written).toMatchObject({ outcome: "done", held: [], long: false });
        const page = (written as { readonly page: Page }).page;
        expect(page).toEqual({
          id: page.id,
          address: "person/ana-lima",
          title: "Ana Lima",
          article: lead,
          version: 1,
          by: "sylo",
          at: 5000,
          pins: [],
          conflicts: 0,
        });
        expect(page.id).toMatch(/^[A-Za-z0-9_-]{22}$/);
        expect(await store.pages.get({ id: page.id })).toEqual(page);
        expect(await store.pages.get({ address: "person/ana-lima" })).toEqual(page);
        expect(await store.pages.get({ address: "person/nobody" })).toBeUndefined();
        expect(await store.pages.list({ limit: 10 })).toEqual([page]);
        expect(await store.pages.count()).toBe(1);
        // The same words again change nothing.
        expect(await store.pages.write({ id: page.id }, lead, 1, { outside: false, by: "sylo" }, 6000)).toEqual({
          outcome: "done",
          page,
          held: [],
          long: false,
        });
      });
    });

    it("refuses what the gate refuses and keeps nothing: an uncited sentence, a note about someone else, a note or a message that isn't there", async () => {
      await withStore(async (store) => {
        await seeded(store);
        const write = (article: string) => store.pages.write({ subject: ana }, article, 0, { outside: false, by: "sylo" }, 5000);
        expect(await refused(write("Ana is a product designer."))).toEqual({ code: "uncited", line: 1 });
        expect(await refused(write("Ana plays the cello.[^n3]"))).toEqual({ code: "citation_foreign", ref: "n3" });
        expect(await refused(write("Ana walks.[^n4]"))).toEqual({ code: "citation_foreign", ref: "n4" });
        expect(await refused(write("Ana is here.[^n9]"))).toEqual({ code: "citation_unknown", ref: "n9" });
        expect(await refused(write("Ana said hello.[^t2]"))).toEqual({ code: "citation_unknown", ref: "t2" });
        expect(await refused(write("Ana got a reply.[^t3]"))).toEqual({ code: "citation_unknown", ref: "t3" });
        expect(await refused(store.pages.write({ subject: { name: "Zoe", kind: "person" } }, "Zoe.[^n1]", 0, { outside: false, by: "sylo" }, 5000))).toEqual({
          code: "subject_unknown",
        });
        expect(await store.pages.count()).toBe(0);
        expect(await refused(write("Ana said hello.[^t1]"))).toEqual({ code: "citation_foreign", ref: "t1", line: 1 });
        expect((await store.pages.write({ subject: ana }, "Ana said hello.[^t1]", 0, { outside: false, by: "sylo", ownersTurn: true }, 5000)).outcome).toBe(
          "done",
        );
      });
    });

    it("makes the person's own page at person/you from notes about them alone, or theirs", async () => {
      await withStore(async (store) => {
        await seeded(store);
        await store.notes.add("Tom is my brother", 1700, { outside: false, by: "you", about: [{ name: "Tom", kind: "person" }] });
        const written = await store.pages.write(
          { subject: "you" },
          "You like long walks.[^n4] Your brother is [[person/tom|Tom]].[^n5]",
          0,
          { outside: false, by: "sylo" },
          5000,
        );
        expect(written).toMatchObject({ outcome: "done", page: { address: "person/you", title: "You" } });
        expect(await refused(store.pages.write({ subject: "you" }, "You know Ana.[^n1]", 1, { outside: false, by: "sylo" }, 5001))).toEqual({
          code: "citation_foreign",
          ref: "n1",
        });
      });
    });

    it("gives a second subject whose name folds the same the next address, and keeps each address for its page", async () => {
      await withStore(async (store) => {
        await store.notes.add("José cooks", 1000, { outside: false, about: [{ name: "José", kind: "person" }] });
        await store.notes.add("Jose runs", 1100, { outside: false, about: [{ name: "Jose", kind: "person" }] });
        const first = await store.pages.write({ subject: { name: "Jose", kind: "person" } }, "Jose runs.[^n2]", 0, { outside: false, by: "sylo" }, 2000);
        const second = await store.pages.write({ subject: { name: "José", kind: "person" } }, "José cooks.[^n1]", 0, { outside: false, by: "sylo" }, 3000);
        expect(first).toMatchObject({ page: { address: "person/jose", title: "Jose" } });
        expect(second).toMatchObject({ page: { address: "person/jose-2", title: "José" } });
      });
    });

    it("lets the first of two writes from one version through and answers the second changed; a page by an id never given is gone", async () => {
      await withStore(async (store) => {
        await seeded(store);
        const made = await store.pages.write({ subject: ana }, lead, 0, { outside: false, by: "sylo" }, 5000);
        const { id } = (made as { readonly page: Page }).page;
        const [one, other] = await Promise.all([
          store.pages.write({ id }, `${lead}\n\nShe draws.[^n1]`, 1, { outside: false, by: "sylo" }, 6000),
          store.pages.write({ id }, `${lead}\n\nShe paints.[^n1]`, 1, { outside: false, by: "sylo" }, 6001),
        ]);
        expect(one).toMatchObject({ outcome: "done", page: { version: 2 } });
        expect(other).toMatchObject({ outcome: "changed", page: { version: 2 } });
        expect(await store.pages.write({ subject: ana }, lead, 0, { outside: false, by: "sylo" }, 7000)).toMatchObject({ outcome: "changed" });
        expect(await store.pages.write({ id: "AAAAAAAAAAAAAAAAAAAAAA" }, lead, 1, { outside: false, by: "sylo" }, 7000)).toEqual({ outcome: "gone" });
        expect(await store.pages.remove("AAAAAAAAAAAAAAAAAAAAAA", 1, { outside: false, by: "you" }, 7000)).toEqual({ outcome: "gone" });
      });
    });

    it("lists the pages most recently changed first, a page at a time", async () => {
      await withStore(async (store) => {
        await seeded(store);
        await store.notes.add("Lisbon is sunny", 1700, { outside: false, about: [{ name: "Lisbon", kind: "place" }] });
        const a = await store.pages.write({ subject: ana }, lead, 0, { outside: false, by: "sylo" }, 5000);
        const t = await store.pages.write({ subject: { name: "Tom", kind: "person" } }, "Tom plays the cello.[^n3]", 0, { outside: false, by: "sylo" }, 6000);
        const l = await store.pages.write({ subject: { name: "Lisbon", kind: "place" } }, "Lisbon is sunny.[^n5]", 0, { outside: false, by: "sylo" }, 7000);
        const [ana1, tom, lisbon] = [a, t, l].map((written) => (written as { readonly page: Page }).page);
        const ana2 = await store.pages.write({ id: ana1?.id ?? "" }, `${lead} She draws.[^n1]`, 1, { outside: false, by: "sylo" }, 8000);
        const touched = (ana2 as { readonly page: Page }).page;
        expect((await store.pages.list({ limit: 10 })).map((page) => page.title)).toEqual(["Ana Lima", "Lisbon", "Tom"]);
        const first = await store.pages.list({ limit: 2 });
        expect(first).toEqual([touched, lisbon]);
        expect(await store.pages.list({ limit: 2, before: { at: lisbon?.at ?? 0, id: lisbon?.id ?? "" } })).toEqual([tom]);
      });
    });

    it("pins what the person writes, and holds your Sylo's later writes to it, counting each time and handing back where", async () => {
      await withStore(async (store) => {
        await seeded(store);
        const made = await store.pages.write({ subject: ana }, lead, 0, { outside: false, by: "sylo" }, 5000);
        const { id } = (made as { readonly page: Page }).page;
        const theirs = await store.pages.write(
          { id },
          "[fact role]: <Designer [^n1]>\n\nAna is my friend.[^n1] She lives in Porto.[^n2]",
          1,
          { outside: false, by: "you" },
          6000,
        );
        expect(theirs).toMatchObject({ outcome: "done", page: { by: "you", pins: ["fact:role", "lead"], version: 2 } });
        const held = await store.pages.write(
          { id },
          "[fact role]: <Painter [^n1]>\n\nAna paints.[^n1]\n\n## Work\n\nShe paints.[^n1]",
          2,
          { outside: false, by: "sylo" },
          7000,
        );
        expect(held).toEqual({
          outcome: "done",
          page: {
            id,
            address: "person/ana-lima",
            title: "Ana Lima",
            article: "[fact role]: <Designer [^n1]>\n\nAna is my friend.[^n1] She lives in Porto.[^n2]\n\n## Work\n\nShe paints.[^n1]",
            version: 3,
            by: "sylo",
            at: 7000,
            pins: ["fact:role", "lead"],
            conflicts: 2,
          },
          held: [
            { kind: "fact", key: "role" },
            { kind: "section", key: "" },
          ],
          long: false,
        });
        // Your Sylo in the person's own turn writes as they do, and pins what it changes.
        const inTurn = await store.pages.write(
          { id },
          "[fact role]: <Painter [^n1]>\n\nAna is my friend.[^n1] She lives in Porto.[^n2]",
          3,
          { outside: false, by: "sylo", ownersTurn: true },
          8000,
        );
        expect(inTurn).toMatchObject({ outcome: "done", page: { pins: ["fact:role", "lead", "section:work"], conflicts: 2 } });
      });
    });

    it("refuses your Sylo's page writes while remembering is off, and its words on a left-out topic; the person's are theirs", async () => {
      await withStore(async (store) => {
        await seeded(store);
        await store.keeping.set({ remember: false, say: false, leaveOut: [] }, 0, 1800);
        expect(await refused(store.pages.write({ subject: ana }, lead, 0, { outside: false, by: "sylo" }, 5000))).toEqual({ code: "remember_off" });
        expect(await store.pages.count()).toBe(0);
        await store.keeping.set({ remember: true, say: false, leaveOut: ["porto"] }, 1, 1900);
        expect(await refused(store.pages.write({ subject: ana }, lead, 0, { outside: false, by: "sylo" }, 5000))).toEqual({ code: "left_out" });
        expect((await store.pages.write({ subject: ana }, lead, 0, { outside: false, by: "you" }, 5000)).outcome).toBe("done");
      });
    });

    it("removes a page at its version, with pins only on the person's word", async () => {
      await withStore(async (store) => {
        await seeded(store);
        const made = await store.pages.write({ subject: ana }, lead, 0, { outside: false, by: "you" }, 5000);
        const { id } = (made as { readonly page: Page }).page;
        expect(await refused(store.pages.remove(id, 1, { outside: false, by: "sylo" }, 6000))).toEqual({ code: "pinned" });
        expect(await store.pages.remove(id, 2, { outside: false, by: "you" }, 6000)).toMatchObject({ outcome: "changed", page: { id, version: 1 } });
        expect(await store.pages.remove(id, 1, { outside: false, by: "you" }, 6000)).toEqual({ outcome: "done", id, version: 2 });
        expect(await store.pages.get({ id })).toBeUndefined();
        expect(await store.pages.count()).toBe(0);
        // The subject's page can be made anew, under a new id.
        const again = await store.pages.write({ subject: ana }, lead, 0, { outside: false, by: "sylo" }, 7000);
        expect((again as { readonly page: Page }).page.id).not.toBe(id);
      });
    });

    it("cuts what cites a note from every page when it is removed by id, and a put-back brings none of it back", async () => {
      await withStore(async (store) => {
        await seeded(store);
        const made = await store.pages.write({ subject: ana }, `[fact based_in]: <Porto [^n2]>\n\n${lead}`, 0, { outside: false, by: "sylo" }, 5000);
        const { id } = (made as { readonly page: Page }).page;
        const [removed] = await store.notes.remove({ ids: [2] }, 6000);
        expect(await store.pages.get({ id })).toMatchObject({ article: "Ana is a product designer.[^n1]", version: 2, at: 6000, by: "sylo" });
        await store.notes.restore(2, { text: removed?.was?.text ?? "", about: removed?.was?.about ?? [] }, 6500);
        expect(await store.pages.get({ id })).toMatchObject({ article: "Ana is a product designer.[^n1]", version: 2 });
      });
    });

    it("removes a page left with nothing and no pin, when its notes go as seen, with their import or up to an id", async () => {
      await withStore(async (store) => {
        await seeded(store);
        const one = await store.pages.write({ subject: ana }, "Ana is a product designer.[^n1]", 0, { outside: false, by: "sylo" }, 5000);
        expect(await store.notes.removeSeen([{ id: 1, version: 1 }], 6000)).toMatchObject({ outcome: "done" });
        expect(await store.pages.get({ id: (one as { readonly page: Page }).page.id })).toBeUndefined();
        const two = await store.pages.write({ subject: { name: "Tom", kind: "person" } }, "Tom plays the cello.[^n3]", 0, { outside: false, by: "sylo" }, 7000);
        await store.notes.remove({ through: 3 }, 8000);
        expect(await store.pages.get({ id: (two as { readonly page: Page }).page.id })).toBeUndefined();
        expect(await store.pages.count()).toBe(0);
      });
    });

    it("cuts what cites an imported note when the import is removed, and keeps a page a pin holds, empty", async () => {
      await withStore(async (store) => {
        const imported = await store.notes.importLines("batch-1", "paste", ["Ana sings"], 1000);
        expect(imported).toMatchObject({ outcome: "done" });
        await store.notes.edit(1, 1, { about: [ana] }, 1100, "you");
        const theirs = await store.pages.write({ subject: ana }, "[fact role]: <Singer [^n1]>\n\nAna sings.[^n1]", 0, { outside: false, by: "you" }, 2000);
        const { id } = (theirs as { readonly page: Page }).page;
        // The person takes the role away: that pin holds that it stays away, whatever is forgotten.
        await store.pages.write({ id }, "Ana sings.[^n1]", 1, { outside: false, by: "you" }, 3000);
        await store.notes.remove({ batch: "batch-1" }, 4000);
        expect(await store.pages.get({ id })).toMatchObject({ article: "", pins: ["fact:role"], version: 3 });
      });
    });

    it("leaves a page that cites none of the notes removed as it was", async () => {
      await withStore(async (store) => {
        await seeded(store);
        const made = await store.pages.write({ subject: ana }, lead, 0, { outside: false, by: "sylo" }, 5000);
        const page = (made as { readonly page: Page }).page;
        await store.notes.remove({ ids: [3, 4] }, 6000);
        expect(await store.pages.get({ id: page.id })).toEqual(page);
      });
    });

    it("cuts what cites a note from every page when its words are corrected, the person's page among them, as forgetting does", async () => {
      await withStore(async (store) => {
        await seeded(store);
        const made = await store.pages.write({ subject: ana }, `[fact based_in]: <Porto [^n2]>\n\n${lead}`, 0, { outside: false, by: "sylo" }, 5000);
        const { id } = (made as { readonly page: Page }).page;
        const yours = await store.pages.write({ subject: "you" }, "You like long walks.[^n4]", 0, { outside: false, by: "sylo" }, 5100);
        const you = (yours as { readonly page: Page }).page;
        // The same words again are no correction, and cut nothing.
        expect(await store.notes.edit(2, 1, { text: "Ana moved to Porto in 2024" }, 5500, "you")).toEqual({ outcome: "done", note: expect.anything() });
        expect(await store.pages.get({ id })).toMatchObject({ version: 1 });
        expect(await store.notes.edit(2, 1, { text: "Ana moved to Braga in 2024" }, 6000, "you")).toMatchObject({ outcome: "done" });
        expect(await store.pages.get({ id })).toMatchObject({ article: "Ana is a product designer.[^n1]", version: 2, at: 6000, by: "sylo" });
        await store.notes.edit(4, 1, { text: "I like short walks" }, 7000, "sylo");
        expect(await store.pages.get({ id: you.id })).toBeUndefined();
        expect(await store.pages.count()).toBe(1);
      });
    });

    it("cuts a note from every page that cites it when it goes from unmarked to sensitive, by the person's op or the floor; a mark already set, or taken off, cuts nothing", async () => {
      await withStore(async (store) => {
        await seeded(store);
        const made = await store.pages.write({ subject: ana }, `[fact based_in]: <Porto [^n2]>\n\n${lead}`, 0, { outside: false, by: "sylo" }, 5000);
        const { id } = (made as { readonly page: Page }).page;
        // A topic alone cuts nothing; the mark on the note it cites cuts that note from the page, in the same step.
        await store.notes.edit(2, 1, { topic: "places" }, 5500, "you");
        expect(await store.pages.get({ id })).toMatchObject({ version: 1 });
        expect(await store.notes.edit(2, 2, { sensitive: true }, 6000, "you")).toMatchObject({ outcome: "done", note: { sensitive: true } });
        expect(await store.pages.get({ id })).toMatchObject({ article: "Ana is a product designer.[^n1]", version: 2, at: 6000 });
        // The mark taken off, then set again by the floor on new words, cuts the page that was written since.
        await store.notes.edit(2, 3, { sensitive: false }, 6500, "you");
        const again = await store.pages.write(
          { subject: ana },
          `Ana is a product designer.[^n1] She moved to Braga.[^n2]`,
          2,
          { outside: false, by: "you" },
          7000,
        );
        expect(again).toMatchObject({ outcome: "done" });
        const marked = await store.notes.edit(2, 4, { text: "Ana takes insulin" }, 7500, "you");
        expect(marked).toMatchObject({ outcome: "done", note: { sensitive: true } });
        expect(await store.pages.get({ id })).toMatchObject({ article: "Ana is a product designer.[^n1]", at: 7500 });
        // Already marked: a further edit that leaves the mark as it is cuts a page that cites the note only for the words changed.
        const before = await store.pages.get({ id });
        await store.notes.edit(2, 5, { topic: "health" }, 8000, "you");
        expect(await store.pages.get({ id })).toEqual(before);
      });
    });

    it("cuts a note from a subject's page when the note stops naming that subject; a topic alone or a subject added cuts nothing", async () => {
      await withStore(async (store) => {
        await seeded(store);
        const tom: NoteSubject = { name: "Tom", kind: "person" };
        await store.notes.add("Ana and Tom met at school", 1700, { outside: false, about: [ana, tom] });
        const a = await store.pages.write(
          { subject: ana },
          "Ana is a product designer.[^n1] She met Tom at school.[^n5]",
          0,
          { outside: false, by: "sylo" },
          5000,
        );
        const t = await store.pages.write({ subject: tom }, "Tom met Ana at school.[^n5]", 0, { outside: false, by: "sylo" }, 5100);
        const [anas, toms] = [a, t].map((written) => (written as { readonly page: Page }).page);
        await store.notes.edit(5, 1, { topic: "school" }, 6000, "you");
        await store.notes.edit(5, 2, { about: [tom, ana, { name: "Lisbon", kind: "place" }] }, 6100, "you");
        expect(await store.pages.get({ id: anas?.id ?? "" })).toEqual(anas);
        expect(await store.pages.get({ id: toms?.id ?? "" })).toEqual(toms);
        await store.notes.edit(5, 3, { about: [tom] }, 7000, "you");
        expect(await store.pages.get({ id: anas?.id ?? "" })).toMatchObject({ article: "Ana is a product designer.[^n1]", version: 2, at: 7000 });
        expect(await store.pages.get({ id: toms?.id ?? "" })).toEqual(toms);
        // Its subjects all taken away: Tom's page loses it too, and is left with nothing.
        await store.notes.edit(5, 4, { about: [] }, 8000, "you");
        expect(await store.pages.get({ id: toms?.id ?? "" })).toBeUndefined();
        // The person's page cites a note of theirs whoever it is about: a subject taken off it cuts nothing there.
        await store.notes.add("Tom is my brother", 8100, { outside: false, by: "you", about: [tom] });
        const yours = await store.pages.write({ subject: "you" }, "Your brother is Tom.[^n6]", 0, { outside: false, by: "sylo" }, 8200);
        const you = (yours as { readonly page: Page }).page;
        await store.notes.edit(6, 1, { about: [] }, 8300, "you");
        expect(await store.pages.get({ id: you.id })).toEqual(you);
      });
    });
  });
}

/** The other half: what a store keeps besides the chat and the notes, from the brief to the ideas and the record of changes. */
export function describeKeptThingsContract(name: string, openStore: WithStore): void {
  const withStore = answeringStore(openStore);
  describe(`${name}: what Sylo keeps`, () => {
    const off = { remember: false, say: true, leaveOut: ["health", "my ex-husband"] };

    it("holds the default until it is set, then the setting whole, at a version one more with each change", async () => {
      await withStore(async ({ keeping }) => {
        expect(await keeping.get()).toEqual({ state: "default" });
        const first = await keeping.set(off, 0, 1000);
        expect(first).toEqual({ outcome: "done", keeping: { ...off, at: 1000, version: 1 }, changed: true });
        expect(await keeping.get()).toEqual({ state: "set", keeping: { ...off, at: 1000, version: 1 } });
        const second = await keeping.set({ remember: true, say: false, leaveOut: [] }, 1, 2000);
        expect(second).toEqual({ outcome: "done", keeping: { remember: true, say: false, leaveOut: [], at: 2000, version: 2 }, changed: true });
        expect(keepingVersion(await keeping.get())).toBe(2);
      });
    });

    it("changes nothing from another version than the one kept, and answers what is kept", async () => {
      await withStore(async ({ keeping }) => {
        expect(await keeping.set(off, 1, 1000)).toEqual({ outcome: "changed", read: { state: "default" } });
        expect(await keeping.get()).toEqual({ state: "default" });
        await keeping.set(off, 0, 1000);
        const kept = { state: "set", keeping: { ...off, at: 1000, version: 1 } };
        for (const stale of [0, 2, 7]) {
          expect(await keeping.set({ ...off, remember: true }, stale, 2000)).toEqual({ outcome: "changed", read: kept });
        }
        expect(await keeping.get()).toEqual(kept);
      });
    });

    it("lets the first of two sets made from one version through, and not the second", async () => {
      await withStore(async ({ keeping }) => {
        await keeping.set(off, 0, 1000);
        const [one, other] = await Promise.all([keeping.set({ ...off, say: false }, 1, 2000), keeping.set({ ...off, leaveOut: [] }, 1, 2001)]);
        expect(one).toMatchObject({ outcome: "done", changed: true });
        expect(other).toMatchObject({ outcome: "changed" });
        expect(await keeping.get()).toEqual({ state: "set", keeping: { ...off, say: false, at: 2000, version: 2 } });
      });
    });

    it("answers a setting it already keeps as done whatever version is named, writing nothing: its time and version stay", async () => {
      await withStore(async ({ keeping }) => {
        await keeping.set(off, 0, 1000);
        for (const version of [0, 1, 5]) {
          expect(await keeping.set({ ...off, leaveOut: [...off.leaveOut] }, version, 9000)).toEqual({
            outcome: "done",
            keeping: { ...off, at: 1000, version: 1 },
            changed: false,
          });
        }
        // The same topics in another order are another setting.
        expect(await keeping.set({ ...off, leaveOut: ["my ex-husband", "health"] }, 5, 9000)).toMatchObject({ outcome: "changed" });
      });
    });

    it("refuses a setting outside the limits, whoever calls, and keeps what it had", async () => {
      await withStore(async ({ keeping }) => {
        await keeping.set(off, 0, 1000);
        const refused: readonly (readonly [readonly string[], string])[] = [
          [["my\nex"], "topic_characters"],
          [['"quoted"'], "topic_characters"],
          [["<system>"], "topic_characters"],
          [[""], "topic_empty"],
          [["a".repeat(33)], "topic_too_long"],
          [["Health", "health"], "topic_twice"],
          [Array.from({ length: 9 }, (_, at) => `topic ${at}`), "too_many"],
        ];
        for (const [leaveOut, code] of refused) {
          const refusal = await keeping.set({ remember: true, say: true, leaveOut }, 1, 2000).catch((error: unknown) => error);
          expect(refusal).toBeInstanceOf(KeepingRefused);
          expect(refusal).toMatchObject({ code });
          // Its words are the code alone: nothing of a topic.
          expect((refusal as Error).message).toBe(`a setting was refused: ${code}`);
        }
        expect(await keeping.get()).toEqual({ state: "set", keeping: { ...off, at: 1000, version: 1 } });
      });
    });

    it("keeps eight topics of 128 bytes together and no more, a topic of 32 characters, and topics of any script", async () => {
      await withStore(async ({ keeping }) => {
        const eight = Array.from({ length: 8 }, (_, at) => `${"a".repeat(15)}${at}`);
        const past = await keeping
          .set({ remember: true, say: true, leaveOut: [...eight.slice(0, 7), `${"a".repeat(15)}7b`] }, 0, 500)
          .catch((error: unknown) => error);
        expect(past).toMatchObject({ code: "too_long_together" });
        expect(await keeping.set({ remember: true, say: true, leaveOut: ["a".repeat(32), "b".repeat(32)] }, 0, 800)).toMatchObject({ outcome: "done" });
        expect(await keeping.set({ remember: true, say: true, leaveOut: eight }, 1, 1000)).toMatchObject({ outcome: "done", changed: true });
        const scripts = ["健康", "здоровье", "café", "O'Brien"];
        expect(await keeping.set({ remember: true, say: true, leaveOut: scripts }, 2, 2000)).toMatchObject({ outcome: "done" });
        expect(await keeping.get()).toEqual({ state: "set", keeping: { remember: true, say: true, leaveOut: scripts, at: 2000, version: 3 } });
      });
    });
  });

  describe(`${name}: the brief`, () => {
    it("is empty until a line is added, then holds each line in its section with who wrote it, each change one more version", async () => {
      await withStore(async ({ brief }) => {
        expect(await brief.get()).toEqual({ state: "default" });
        const first = await brief.add("safety", "Allergic to penicillin.", "sylo", 1000);
        expect(first).toMatchObject({
          outcome: "done",
          entry: { id: 1, section: "safety", by: "sylo", text: "Allergic to penicillin.", at: 1000, version: 1 },
        });
        await brief.add("identity", "  Goes by Sam.  ", "you", 2000);
        const kept = await brief.get();
        expect(kept).toEqual({
          state: "set",
          brief: {
            entries: [
              { id: 2, section: "identity", by: "you", text: "Goes by Sam.", at: 2000, version: 1 },
              { id: 1, section: "safety", by: "sylo", text: "Allergic to penicillin.", at: 1000, version: 1 },
            ],
            removed: [],
            at: 2000,
            version: 2,
          },
        });
      });
    });

    it("keeps the person's lines theirs, tombstones a removal without its words, and never gives an id twice", async () => {
      await withStore(async ({ brief }) => {
        await brief.add("communication", "Short replies.", "you", 1000);
        await brief.add("communication", "Likes a joke.", "sylo", 1001);
        expect(await brief.edit(1, 1, "Long replies.", "sylo", 2000)).toMatchObject({ outcome: "pinned" });
        expect(await brief.remove(1, 1, "sylo", 2000)).toMatchObject({ outcome: "pinned" });
        expect(await brief.remove(2, 1, "you", 3000)).toMatchObject({ outcome: "done", was: { text: "Likes a joke." } });
        const read = await brief.get();
        expect(read).toMatchObject({ brief: { removed: [{ id: 2, section: "communication", by: "sylo", at: 1001, gone: 3000, goneBy: "you" }] } });
        expect(JSON.stringify(read)).not.toContain("joke");
        expect(await brief.edit(2, 1, "Likes a joke.", "sylo", 4000)).toMatchObject({ outcome: "removed" });
        expect(await brief.add("communication", "Likes a joke.", "sylo", 5000)).toMatchObject({ outcome: "done", entry: { id: 4 } });
      });
    });

    it("lets the first of two changes made from one version of a line through, and not the second", async () => {
      await withStore(async ({ brief }) => {
        await brief.add("instruction", "Book aisle seats.", "you", 1000);
        const [one, other] = await Promise.all([brief.edit(1, 1, "Book window seats.", "you", 2000), brief.remove(1, 1, "you", 2001)]);
        expect(one).toMatchObject({ outcome: "done", entry: { version: 2 } });
        expect(other).toMatchObject({ outcome: "changed", entry: { text: "Book window seats." } });
      });
    });

    it("refuses words outside what a line holds, and a section or author it doesn't know, keeping what it had", async () => {
      await withStore(async ({ brief }) => {
        await brief.add("identity", "Goes by Sam.", "you", 1000);
        const refused: readonly (readonly [() => Promise<unknown>, string])[] = [
          [() => brief.add("identity", "", "you", 2000), "text_empty"],
          [() => brief.add("identity", "two\nlines", "you", 2000), "text_not_one_line"],
          [() => brief.add("identity", "a".repeat(229), "you", 2000), "text_too_long"],
          [() => brief.add("secrets" as "identity", "Sam.", "you", 2000), "bad_section"],
          [() => brief.edit(1, 1, "Sam.", "import" as "you", 2000), "bad_author"],
        ];
        for (const [change, code] of refused) {
          const error = await change().catch((thrown: unknown) => thrown);
          expect(error).toBeInstanceOf(BriefRefused);
          expect(error).toMatchObject({ code, message: `a brief line was refused: ${code}` });
        }
        expect(await brief.get()).toMatchObject({ brief: { version: 1 } });
      });
    });

    it("refuses a time no kept brief could be read with, so no change leaves the brief unreadable: the person's lines stay", async () => {
      await withStore(async ({ brief }) => {
        await brief.add("identity", "Goes by Sam.", "you", 1000);
        const refused: readonly (() => Promise<unknown>)[] = [
          () => brief.add("identity", "Lives in Porto.", "sylo", 1000.5),
          () => brief.add("identity", "Lives in Porto.", "sylo", -1),
          () => brief.edit(1, 1, "Goes by Samuel.", "you", Number.NaN),
          () => brief.remove(1, 1, "you", Number.MAX_SAFE_INTEGER + 2),
          () => brief.add("identity", "Lives in Porto.", "sylo", "2000" as unknown as number),
        ];
        for (const change of refused) {
          const error = await change().catch((thrown: unknown) => thrown);
          expect(error).toBeInstanceOf(BriefRefused);
          expect(error).toMatchObject({ code: "bad_time" });
        }
        expect(await brief.get()).toMatchObject({ state: "set", brief: { version: 1, entries: [{ text: "Goes by Sam." }] } });
      });
    });

    it("answers full once a line would not fit the slot, and keeps what it had", async () => {
      await withStore(async ({ brief }) => {
        let added = 0;
        for (;;) {
          const change = await brief.add("identity", "7".repeat(MAX_BRIEF_ENTRY_TOKENS), "you", added);
          if (change.outcome === "full") {
            break;
          }
          added += 1;
        }
        expect(added).toBeGreaterThanOrEqual(3);
        expect(await brief.get()).toMatchObject({ brief: { version: added } });
      });
    });
  });

  describe(`${name}: the autonomy level`, () => {
    it("holds the default until it is set, then the level, at a version one more with each change", async () => {
      await withStore(async ({ autonomy }) => {
        expect(await autonomy.get()).toEqual({ state: "default" });
        expect(autonomyActs(await autonomy.get())).toBe("proactive");
        expect(autonomy.actsWithoutKeys()).toBe("proactive");
        expect(await autonomy.set("conservative", 0, 1000)).toEqual({
          outcome: "done",
          autonomy: { level: "conservative", at: 1000, version: 1 },
          changed: true,
        });
        expect(await autonomy.get()).toEqual({ state: "set", autonomy: { level: "conservative", at: 1000, version: 1 } });
        expect(autonomyActs(await autonomy.get())).toBe("conservative");
        expect(autonomy.actsWithoutKeys()).toBe("conservative");
        expect(await autonomy.set("transcendence", 1, 2000)).toMatchObject({ outcome: "done", changed: true });
        expect(await autonomy.get()).toEqual({ state: "set", autonomy: { level: "transcendence", at: 2000, version: 2 } });
        // The command gate acts at proactive at Transcendence; the approval desk alone lets more go (client protocol, rule 223).
        expect(autonomyActs(await autonomy.get())).toBe("proactive");
        expect(autonomy.actsWithoutKeys()).toBe("proactive");
        expect(await autonomy.set("proactive", 2, 3000)).toMatchObject({ outcome: "done", changed: true });
        expect(autonomyVersion(await autonomy.get())).toBe(3);
      });
    });

    it("changes nothing for a set from another version, and answers with what is kept", async () => {
      await withStore(async ({ autonomy }) => {
        expect(await autonomy.set("conservative", 1, 1000)).toEqual({ outcome: "changed", read: { state: "default" } });
        expect(await autonomy.get()).toEqual({ state: "default" });
        await autonomy.set("conservative", 0, 1000);
        const kept = { state: "set", autonomy: { level: "conservative", at: 1000, version: 1 } };
        for (const stale of [0, 2, 7]) {
          expect(await autonomy.set("proactive", stale, 2000)).toEqual({ outcome: "changed", read: kept });
        }
        expect(await autonomy.get()).toEqual(kept);
      });
    });

    it("of two sets from one version, does the first and answers the second changed", async () => {
      await withStore(async ({ autonomy }) => {
        const [one, other] = await Promise.all([autonomy.set("conservative", 0, 1000), autonomy.set("transcendence", 0, 1001)]);
        expect(one).toMatchObject({ outcome: "done", changed: true });
        expect(other).toMatchObject({ outcome: "changed" });
        expect(await autonomy.get()).toEqual({ state: "set", autonomy: { level: "conservative", at: 1000, version: 1 } });
      });
    });

    it("is done without a write for the level already kept, whatever version it names", async () => {
      await withStore(async ({ autonomy }) => {
        await autonomy.set("conservative", 0, 1000);
        for (const version of [0, 1, 5]) {
          expect(await autonomy.set("conservative", version, 9000)).toEqual({
            outcome: "done",
            autonomy: { level: "conservative", at: 1000, version: 1 },
            changed: false,
          });
        }
      });
    });

    it("refuses a level that is none of this version's, keeping nothing", async () => {
      await withStore(async ({ autonomy }) => {
        await autonomy.set("conservative", 0, 1000);
        for (const level of ["full", "", "Conservative", "acts"]) {
          const refusal = await autonomy.set(level as AutonomyLevel, 1, 2000).catch((error: unknown) => error);
          expect(refusal).toBeInstanceOf(AutonomyRefused);
        }
        expect(await autonomy.get()).toEqual({ state: "set", autonomy: { level: "conservative", at: 1000, version: 1 } });
      });
    });

    it("keeps the level apart from the setting for what is kept: neither's version moves the other", async () => {
      await withStore(async ({ autonomy, keeping }) => {
        await keeping.set({ remember: false, say: true, leaveOut: [] }, 0, 1000);
        await autonomy.set("conservative", 0, 1100);
        expect(keepingVersion(await keeping.get())).toBe(1);
        expect(autonomyVersion(await autonomy.get())).toBe(1);
      });
    });
  });

  describe(`${name}: the to-do list`, () => {
    const item = (letter: string, more: Partial<KeptTodo> = {}): KeptTodo => ({
      id: `t-${letter.repeat(10)}`,
      starter: "named",
      addedAt: 1000,
      state: "todo",
      ...more,
    });
    const adding =
      (...items: readonly KeptTodo[]) =>
      (list: TodoList): TodoList => ({ ...list, seededAt: list.seededAt ?? 1000, catalog: 1, items: [...list.items, ...items] });

    it("is empty until it is written, then holds each item in the order added, each change one more version", async () => {
      await withStore(async ({ todos }) => {
        expect(await todos.get()).toEqual({ state: "default" });
        expect(todos.update(adding(item("a")))).toMatchObject({ outcome: "done", changed: true, list: { version: 1 } });
        todos.update(adding(item("b", { starter: "hatched" })));
        const read = await todos.get();
        expect(read).toMatchObject({ state: "set", list: { version: 2, seededAt: 1000, catalog: 1, order: [] } });
        expect(read.state === "set" ? read.list.items.map((each) => each.id) : []).toEqual(["t-aaaaaaaaaa", "t-bbbbbbbbbb"]);
      });
    });

    it("keeps where an item was added with it, through a later change, and one kept without reads without (client protocol, rule 1030)", async () => {
      await withStore(async ({ todos }) => {
        const source = { app: "chat", by: "person", thread: "side-1", seq: 4 } as const;
        todos.update(adding({ id: "t-aaaaaaaaaa", title: "Renew my passport", addedAt: 1000, state: "todo", source }, item("b")));
        todos.update((list) => ({ ...list, items: list.items.map((each) => ({ ...each, state: "done", doneAt: 2000, by: "hand" })) }));
        const read = await todos.get();
        const items = read.state === "set" ? read.list.items : [];
        expect(items[0]).toMatchObject({ title: "Renew my passport", state: "done", source });
        expect(items[1]).not.toHaveProperty("source");
      });
    });

    it("changes nothing when a change makes nothing, and keeps a done item's time and way through a later change", async () => {
      await withStore(async ({ todos }) => {
        todos.update(adding(item("a")));
        expect(todos.update(() => undefined)).toMatchObject({ outcome: "done", changed: false, list: { version: 1 } });
        todos.update((list) => ({ ...list, items: list.items.map((each) => ({ ...each, state: "done", doneAt: 2000, by: "hand" })) }));
        todos.update(adding(item("b")));
        const read = await todos.get();
        expect(read.state === "set" ? read.list.items[0] : undefined).toMatchObject({ state: "done", doneAt: 2000, by: "hand" });
      });
    });

    it("never drops an item or changes what it is: such a change is refused, and nothing is written", async () => {
      await withStore(async ({ todos }) => {
        todos.update(adding(item("a"), item("b", { starter: "hatched" })));
        const kept = await todos.get();
        const changes: readonly (readonly [(list: TodoList) => TodoList, string])[] = [
          [(list) => ({ ...list, items: list.items.slice(1) }), "revoked"],
          [(list) => ({ ...list, items: list.items.map((each) => ({ ...each, starter: "other" })) }), "rewritten"],
          [(list) => ({ ...list, items: list.items.map((each) => ({ ...each, addedAt: 5 })) }), "rewritten"],
          [(list) => ({ ...list, catalog: 0 }), "rewritten"],
          [(list) => ({ ...list, seededAt: 5 }), "rewritten"],
          [(list) => ({ ...list, items: [...list.items, item("c", { parent: "t-zzzzzzzzzz" })] }), "unreadable"],
          [(list) => ({ ...list, order: ["not a key"] }), "unreadable"],
          [(list) => ({ ...list, items: [...list.items, item("c", { state: "done" })] }), "unreadable"],
        ];
        for (const [change, code] of changes) {
          const refused = await Promise.resolve(change)
            .then((made) => todos.update(made))
            .catch((error: unknown) => error);
          expect(refused).toBeInstanceOf(TodosRefused);
          expect(refused).toMatchObject({ code });
        }
        expect(await todos.get()).toEqual(kept);
      });
    });

    it("keeps starters it doesn't know and members it doesn't read as they were, through every later change", async () => {
      await withStore(async ({ todos }) => {
        todos.update((list) => ({
          ...adding({ ...item("a", { starter: "from-a-newer-catalog" }), rest: { shine: 2 } })(list),
          rest: { future: ["kept-for-later"] },
        }));
        todos.update(adding(item("b")));
        const read = await todos.get();
        expect(read).toMatchObject({ state: "set", list: { version: 2, rest: { future: ["kept-for-later"] } } });
        expect(read.state === "set" ? read.list.items[0] : undefined).toMatchObject({ starter: "from-a-newer-catalog", rest: { shine: 2 } });
      });
    });

    it("lets two changes made at once both through, the second seeing the first", async () => {
      await withStore(async ({ todos }) => {
        const [one, other] = await Promise.all([todos.update(adding(item("a"))), todos.update(adding(item("b", { starter: "hatched" })))]);
        expect(one).toMatchObject({ changed: true, list: { version: 1 } });
        expect(other).toMatchObject({ changed: true, list: { version: 2 } });
        const read = await todos.get();
        expect(read.state === "set" ? read.list.items.map((each) => each.id) : []).toEqual(["t-aaaaaaaaaa", "t-bbbbbbbbbb"]);
      });
    });
  });

  describe(`${name}: the sticker book`, () => {
    it("is empty until a sticker is earned, then holds each in the order earned, in the look it was earned in, each change one more version", async () => {
      await withStore(async ({ stickers }) => {
        expect(await stickers.get()).toEqual({ state: "default" });
        const first = await stickers.update(earn(["hello-kept-words"], 1000));
        expect(first).toMatchObject({ outcome: "done", changed: true, book: { version: 1 } });
        await stickers.update(earn(["mem-noted", "day-done"], 2000, "fox"));
        const read = await stickers.get();
        expect(read).toMatchObject({ state: "set", book: { version: 2, introduced: false, days: [] } });
        const book = read.state === "set" ? read.book : undefined;
        expect([...(book?.earned ?? [])]).toEqual([
          ["hello-kept-words", { at: 1000, seen: false, species: "hedgehog" }],
          ["mem-noted", { at: 2000, seen: false, species: "fox" }],
          ["day-done", { at: 2000, seen: false, species: "fox" }],
        ]);
      });
    });

    it("never awards a sticker twice: earning it again changes nothing, and it keeps the time and look it was first earned with", async () => {
      await withStore(async ({ stickers }) => {
        await stickers.update(earn(["hello-kept-words"], 1000));
        expect(await stickers.update(earn(["hello-kept-words"], 5000, "fox"))).toMatchObject({ outcome: "done", changed: false, book: { version: 1 } });
        expect(await stickers.get()).toMatchObject({
          book: { version: 1, earned: new Map([["hello-kept-words", { at: 1000, seen: false, species: "hedgehog" }]]) },
        });
      });
    });

    it("never takes a sticker back or changes how it was earned: such a change is refused, and nothing is written", async () => {
      await withStore(async ({ stickers }) => {
        await stickers.update((book) => ({
          ...book,
          introduced: true,
          earned: new Map([["hello-kept-words", { at: 1000, seen: true, species: "hedgehog" }]]),
        }));
        const kept = await stickers.get();
        const changes: readonly (readonly [(book: StickerBook) => StickerBook, string])[] = [
          [(book) => ({ ...book, earned: new Map() }), "revoked"],
          [(book) => ({ ...book, earned: new Map([["hello-kept-words", { at: 2000, seen: true, species: "hedgehog" }]]) }), "rewritten"],
          [(book) => ({ ...book, earned: new Map([["hello-kept-words", { at: 1000, seen: false, species: "hedgehog" }]]) }), "rewritten"],
          [(book) => ({ ...book, earned: new Map([["hello-kept-words", { at: 1000, seen: true, species: "fox" }]]) }), "rewritten"],
          [(book) => ({ ...book, earned: new Map([["hello-kept-words", { at: 1000, seen: true, quiet: true, species: "hedgehog" }]]) }), "rewritten"],
          [(book) => ({ ...book, introduced: false }), "rewritten"],
          [(book) => ({ ...book, earned: new Map([...book.earned, ["Not an id", { at: 1, seen: false }]]) }), "unreadable"],
          [(book) => ({ ...book, days: [3, 2] }), "unreadable"],
          [(book) => ({ ...book, zone: "Europe/Lisbon\nnow" }), "unreadable"],
        ];
        for (const [change, code] of changes) {
          const refused = await stickers.update(change).catch((error: unknown) => error);
          expect(refused).toBeInstanceOf(StickersRefused);
          expect(refused).toMatchObject({ code });
        }
        expect(await stickers.get()).toEqual(kept);
      });
    });

    it("keeps ids it doesn't know and members it doesn't read as they were, through every later change", async () => {
      await withStore(async ({ stickers }) => {
        await stickers.update((before) => ({
          ...before,
          rest: { pages: ["kept-for-later"] },
          earned: new Map([["zz-from-a-newer-catalog", { at: 500, seen: true, species: "otter", rest: { shine: 2 } }]]),
        }));
        await stickers.update(earn(["hello-kept-words"], 1000));
        const read = await stickers.get();
        expect(read).toMatchObject({ state: "set", book: { version: 2, rest: { pages: ["kept-for-later"] } } });
        const book = read.state === "set" ? read.book : undefined;
        expect([...(book?.earned ?? [])]).toEqual([
          ["zz-from-a-newer-catalog", { at: 500, seen: true, species: "otter", rest: { shine: 2 } }],
          ["hello-kept-words", { at: 1000, seen: false, species: "hedgehog" }],
        ]);
      });
    });

    it("keeps the retired stickers a book earned before the catalog was cut as they were earned, beside a later award, and takes none back", async () => {
      await withStore(async ({ stickers }) => {
        const retired = new Map<string, EarnedSticker>([
          ["beat-week", { at: 500, seen: true, species: "fox" }],
          ["sec-night-owl", { at: 700, seen: false, quiet: true, species: "fox" }],
          ["tog-pinned", { at: 900, seen: false }],
        ]);
        await stickers.update((before) => ({ ...before, introduced: true, zone: "Europe/Lisbon", days: [20_000, 20_001], earned: retired }));
        // The desk's own award never adds a retired id, even asked: nothing changes.
        expect(await stickers.update(earn(["beat-three", "hello-named"], 1000))).toMatchObject({ outcome: "done", changed: false, book: { version: 1 } });
        await stickers.update(earn(["mem-noted", "beat-month"], 2000, "fox"));
        const read = await stickers.get();
        expect(read).toMatchObject({ state: "set", book: { version: 2, introduced: true, zone: "Europe/Lisbon", days: [20_000, 20_001] } });
        expect(read.state === "set" ? [...read.book.earned] : []).toEqual([...retired, ["mem-noted", { at: 2000, seen: false, species: "fox" }]]);
        const revoked = await stickers
          .update((book) => ({ ...book, earned: new Map([...book.earned].filter(([id]) => id !== "beat-week")) }))
          .catch((error: unknown) => error);
        expect(revoked).toBeInstanceOf(StickersRefused);
        expect(revoked).toMatchObject({ code: "revoked" });
        expect(await stickers.get()).toEqual(read);
      });
    });

    it("lets two changes made at once both through, the second seeing the first", async () => {
      await withStore(async ({ stickers }) => {
        const [one, other] = await Promise.all([
          stickers.update(earn(["hello-kept-words"], 1000)),
          stickers.update(earn(["hello-kept-words", "mem-noted"], 1001)),
        ]);
        expect(one).toMatchObject({ changed: true, book: { version: 1 } });
        expect(other).toMatchObject({ changed: true, book: { version: 2 } });
        const read = await stickers.get();
        expect(read.state === "set" ? [...read.book.earned.keys()] : []).toEqual(["hello-kept-words", "mem-noted"]);
        expect(read.state === "set" ? read.book.earned.get("hello-kept-words")?.at : undefined).toBe(1000);
      });
    });

    it("counts what is already true from what it keeps: whether the person wrote, and the notes an import brought that are kept", async () => {
      await withStore(async ({ stickers, transcript, notes }) => {
        expect(await stickers.counts()).toEqual({ spoke: false, imported: 0 });
        await transcript.commit(sylo(1), 1000);
        await notes.add("Gate code 4417", 1100, { outside: false });
        expect(await stickers.counts()).toEqual({ spoke: false, imported: 0 });
        await transcript.admit(person(1), 2000);
        await notes.importLines("batch-1", "paste", ["Line one", "Line two"], 3000);
        expect(await stickers.counts()).toEqual({ spoke: true, imported: 2 });
        await notes.remove({ ids: [2] }, 4000);
        expect(await stickers.counts()).toEqual({ spoke: true, imported: 1 });
      });
    });
  });

  describe(`${name}: your Sylo's profile`, () => {
    it("has none until one is set, then the latest", async () => {
      await withStore(async ({ profile }) => {
        expect(await profile.get()).toBeUndefined();
        await profile.set({ name: "Pip", character: "hedgehog", at: 1000 });
        await profile.set({ name: "Ärla", character: "hedgehog", at: 2000 });
        expect(await profile.get()).toEqual({ name: "Ärla", character: "hedgehog", at: 2000 });
      });
    });
  });

  describe(`${name}: the apps record`, () => {
    const record = { v: 1 as const, apps: [...DEFAULT_APPS], saved: ["gentle"], at: 1000 };

    it("has none until one is set, then the latest, replaced whole", async () => {
      await withStore(async ({ appsRecord }) => {
        expect(await appsRecord.get()).toBeUndefined();
        await appsRecord.set(record);
        await appsRecord.set({ v: 1, saved: [], soul: { entry: "gentle", hash: "a".repeat(64), before: "Keep it short." }, at: 2000 });
        expect(await appsRecord.get()).toEqual({ v: 1, saved: [], soul: { entry: "gentle", hash: "a".repeat(64), before: "Keep it short." }, at: 2000 });
      });
    });

    it("refuses what the schema refuses, and keeps what it had", async () => {
      await withStore(async ({ appsRecord }) => {
        await appsRecord.set(record);
        await expect(appsRecord.set({ ...record, apps: [{ app: "tasks", place: "tab" }] })).rejects.toThrow(AppsRecordRefused);
        await expect(appsRecord.set({ ...record, saved: ["gentle", "gentle"] })).rejects.toThrow(AppsRecordRefused);
        expect(await appsRecord.get()).toEqual(record);
      });
    });
  });

  describe(`${name}: custom words in the profile`, () => {
    it("keeps the person's words with the profile, replaced whole by the next set, and none once emptied", async () => {
      await withStore(async ({ profile }) => {
        const words = [{ word: "Sylo", heard: ["silo", "psyllo"] }, { word: "hyperrouter" }];
        await profile.set({ name: "Pip", character: "hedgehog", words, at: 1000 });
        expect(await profile.get()).toEqual({ name: "Pip", character: "hedgehog", words, at: 1000 });
        await profile.set({ name: "Pip", character: "hedgehog", words: [{ word: "Chunky" }], at: 2000 });
        expect((await profile.get())?.words).toEqual([{ word: "Chunky" }]);
        await profile.set({ name: "Pip", character: "hedgehog", words: [], at: 3000 });
        expect(await profile.get()).toEqual({ name: "Pip", character: "hedgehog", at: 3000 });
      });
    });
  });

  describe(`${name}: the personality in the profile`, () => {
    it("keeps the person's personality with the profile, replaced by the next set, and none once left out", async () => {
      await withStore(async ({ profile }) => {
        await profile.set({ name: "Pip", character: "hedgehog", at: 1000 });
        expect(await profile.get()).toEqual({ name: "Pip", character: "hedgehog", at: 1000 });
        const personality = "Very terse.\nAnswer in one sentence, ä and 🦔 too.";
        await profile.set({ name: "Pip", character: "hedgehog", personality, at: 2000 });
        expect(await profile.get()).toEqual({ name: "Pip", character: "hedgehog", personality, at: 2000 });
        await profile.set({ name: "Pip", character: "hedgehog", personality: "Playful.", words: [{ word: "Chunky" }], at: 3000 });
        expect(await profile.get()).toEqual({ name: "Pip", character: "hedgehog", personality: "Playful.", words: [{ word: "Chunky" }], at: 3000 });
        await profile.set({ name: "Pip", character: "hedgehog", at: 4000 });
        expect(await profile.get()).toEqual({ name: "Pip", character: "hedgehog", at: 4000 });
      });
    });
  });

  describe(`${name}: the person's details in the profile`, () => {
    it("keeps the details with the profile, replaced by the next set, and none once left out", async () => {
      await withStore(async ({ profile }) => {
        const details = [
          { id: "d-aaaaaaaaaa", type: "email", value: "ana@example.com", label: "Work", primary: true, at: 1000 },
          { id: "d-bbbbbbbbbb", type: "phone", value: "+44 7700 900123", primary: true, at: 1000 },
        ] as const;
        await profile.set({ name: "Pip", character: "hedgehog", details, at: 1000 });
        expect(await profile.get()).toEqual({ name: "Pip", character: "hedgehog", details, at: 1000 });
        await profile.set({ name: "Pip", character: "hedgehog", personality: "Playful.", details: [details[1]], at: 2000 });
        expect(await profile.get()).toEqual({ name: "Pip", character: "hedgehog", personality: "Playful.", details: [details[1]], at: 2000 });
        await profile.set({ name: "Pip", character: "hedgehog", details: [], at: 3000 });
        expect(await profile.get()).toEqual({ name: "Pip", character: "hedgehog", at: 3000 });
      });
    });
  });

  describe(`${name}: the people they book for in the profile`, () => {
    it("keeps the people and their details with the profile, and none once left out", async () => {
      await withStore(async ({ profile }) => {
        const people = [
          { id: "p-miaaaaaaaa", name: "Mia", relation: "daughter", page: "person/mia", at: 1000 },
          { id: "p-nicoaaaaaa", name: "Nico", at: 1000 },
        ] as const;
        const details = [
          { id: "d-aaaaaaaaaa", type: "email", value: "ana@example.com", primary: true, at: 1000 },
          { id: "d-bbbbbbbbbb", type: "id", value: "P7654321", label: "Passport", for: "p-miaaaaaaaa", primary: true, at: 1000 },
        ] as const;
        await profile.set({ name: "Pip", character: "hedgehog", details, people, at: 1000 });
        expect(await profile.get()).toEqual({ name: "Pip", character: "hedgehog", details, people, at: 1000 });
        await profile.set({ name: "Pip", character: "hedgehog", details: [details[0]], people: [people[1]], at: 2000 });
        expect(await profile.get()).toEqual({ name: "Pip", character: "hedgehog", details: [details[0]], people: [people[1]], at: 2000 });
        await profile.set({ name: "Pip", character: "hedgehog", details: [details[0]], people: [], at: 3000 });
        expect(await profile.get()).toEqual({ name: "Pip", character: "hedgehog", details: [details[0]], at: 3000 });
      });
    });
  });

  describe(`${name}: what they took away, in the profile`, () => {
    it("keeps the marks of what the person took away with the profile, and none once cleared", async () => {
      await withStore(async ({ profile }) => {
        const priya = { key: "p:priya nair", what: "Priya Nair", at: 1000 };
        const birthday = { key: "d:priya nair:id:passport", what: "Passport of Priya Nair", at: 2000 };
        const gone = [priya, birthday];
        await profile.set({ name: "Pip", character: "hedgehog", gone, at: 1000 });
        expect(await profile.get()).toEqual({ name: "Pip", character: "hedgehog", gone, at: 1000 });
        await profile.set({ name: "Pip", character: "hedgehog", gone: [birthday], at: 2000 });
        expect(await profile.get()).toEqual({ name: "Pip", character: "hedgehog", gone: [birthday], at: 2000 });
        await profile.set({ name: "Pip", character: "hedgehog", at: 3000 });
        expect(await profile.get()).toEqual({ name: "Pip", character: "hedgehog", at: 3000 });
      });
    });
  });

  describe(`${name}: voice messages`, () => {
    const take = (n: number, extra: Partial<VoiceClip> = {}): VoiceClip => ({
      id: `clip-${n}`,
      format: "webm",
      ms: 4000 + n,
      bytes: Uint8Array.from({ length: 3000 }, (_, at) => (at * 7 + n) & 0xff),
      at: 1000 * n,
      ...extra,
    });

    it("keeps a spoken message as its transcript with the length of the take and the clip it plays from, and reads it back so", async () => {
      await withStore(async ({ transcript, queue }) => {
        const spoken = person(1, { text: "Remind me to call the dentist", voice: { ms: 4200, clip: "clip-1" } });
        const admitted = await transcript.admit(spoken, 1000);
        expect(admitted).toEqual({ message: { ...spoken, seq: 1, at: 1000 }, created: true });
        expect(await transcript.admit({ ...spoken, text: "Remind me again" }, 2000)).toEqual({ message: { ...spoken, seq: 1, at: 1000 }, created: false });
        expect(await transcript.latest(0, 10)).toEqual([admitted.message]);
        expect(await queue.pending()).toEqual([admitted.message]);
        const kept = await transcript.admit(person(2, { text: "No clip kept", voice: { ms: 900 } }), 3000);
        expect(kept.message).toMatchObject({ voice: { ms: 900 } });
        expect((await transcript.latest(0, 10)).map((message) => (message.from === "person" ? recordOf(message).voice : undefined))).toEqual([
          { ms: 4200, clip: "clip-1" },
          { ms: 900 },
        ]);
      });
    });

    it("keeps a clip exactly as it came, once per id, and takes it away", async () => {
      await withStore(async ({ voice }) => {
        expect(await voice.get("clip-1")).toBeUndefined();
        expect(await voice.put(take(1))).toBe(true);
        expect(await voice.get("clip-1")).toEqual(take(1));
        expect(await voice.put(take(1, { ms: 9000 }))).toBe(true);
        expect((await voice.get("clip-1"))?.ms).toBe(9000);
        expect(await voice.usage()).toEqual({ count: 1, bytes: 3000 });
        expect(await voice.remove("clip-1")).toBe(true);
        expect(await voice.remove("clip-1")).toBe(false);
        expect(await voice.get("clip-1")).toBeUndefined();
        expect(await voice.usage()).toEqual({ count: 0, bytes: 0 });
      });
    });

    it("refuses what no take could be, and keeps no more than its caps", async () => {
      await withStore(async ({ voice }) => {
        expect(await voice.put(take(1, { bytes: new Uint8Array(0) }))).toBe(false);
        expect(await voice.put(take(1, { ms: 0 }))).toBe(false);
        expect(await voice.put(take(1, { format: "flac" as VoiceClip["format"] }))).toBe(false);
        expect(await voice.put(take(1, { bytes: new Uint8Array(1_572_865) }))).toBe(false);
        expect(await voice.usage()).toEqual({ count: 0, bytes: 0 });
        // The largest take there is fits in one row of the storage, sealed.
        expect(await voice.put(take(1, { bytes: new Uint8Array(1_572_864).fill(7) }))).toBe(true);
        expect((await voice.get("clip-1"))?.bytes.length).toBe(1_572_864);
      });
    });

    it("takes a thread's clips away with the thread, and no other's", async () => {
      await withStore(async ({ transcript, voice }) => {
        await transcript.admit(person(1, { thread: "side-1", voice: { ms: 4000, clip: "clip-1" } }), 1000);
        await voice.put(take(1, { thread: "side-1" }));
        await voice.put(take(2, { thread: "side-2" }));
        await voice.put(take(3));
        await transcript.erase("side-1", 2000);
        expect(await voice.get("clip-1")).toBeUndefined();
        expect((await voice.get("clip-2"))?.id).toBe("clip-2");
        expect((await voice.get("clip-3"))?.id).toBe("clip-3");
      });
    });
  });

  describe(`${name}: the activity log`, () => {
    const done = (n: number, extra: Partial<AuditEvent> = {}): AuditEvent => ({
      at: 1_000_000 + n,
      actor: "person",
      action: "vault.add",
      kind: "login",
      site: "example.com",
      item: `item-${n}`,
      outcome: "done",
      ...extra,
    });

    it("numbers events from one, lists them newest first, and pages below a number", async () => {
      await withStore(async ({ activity }) => {
        const now = 2_000_000;
        expect(await activity.page(undefined, 10, now)).toEqual({ entries: [], more: false });
        for (const n of [1, 2, 3, 4, 5]) {
          expect(await activity.append(done(n), now)).toBe(n);
        }
        expect(await activity.count()).toBe(5);
        const first = await activity.page(undefined, 2, now);
        expect(first.entries.map((entry) => entry.seq)).toEqual([5, 4]);
        expect(first.entries[0]?.event).toEqual(done(5));
        expect(first.more).toBe(true);
        const next = await activity.page(4, 2, now);
        expect(next.entries.map((entry) => entry.seq)).toEqual([3, 2]);
        expect(next.more).toBe(true);
        const last = await activity.page(2, 2, now);
        expect(last).toMatchObject({ more: false });
        expect(last.entries.map((entry) => entry.seq)).toEqual([1]);
      });
    });

    it("keeps an event for a year, listing none older and dropping them as the next is added", async () => {
      await withStore(async ({ activity }) => {
        const start = 10 * ACTIVITY_AGE_MS;
        await activity.append(done(1, { at: start }), start);
        await activity.append(done(2, { at: start + 1000 }), start + 1000);
        const later = start + ACTIVITY_AGE_MS + 500;
        // Listed no more once its year has passed, though nothing has dropped it yet.
        expect((await activity.page(undefined, 10, later)).entries.map((entry) => entry.seq)).toEqual([2]);
        expect(await activity.count()).toBe(2);
        await activity.append(done(3, { at: later }), later);
        expect(await activity.count()).toBe(2);
        expect((await activity.page(undefined, 10, later)).entries.map((entry) => entry.seq)).toEqual([3, 2]);
      });
    });

    it("keeps at most 5,000 events, the oldest dropped first, and never reuses a number", { timeout: 120_000 }, async () => {
      await withStore(async ({ activity }) => {
        const now = 2_000_000;
        for (let n = 1; n <= MAX_ACTIVITY_EVENTS + 3; n += 1) {
          await activity.append(done(n), now);
        }
        expect(await activity.count()).toBe(MAX_ACTIVITY_EVENTS);
        expect((await activity.page(undefined, 1, now)).entries[0]?.seq).toBe(MAX_ACTIVITY_EVENTS + 3);
        // Numbers 4 to 53 are the oldest 50 left; 1 to 3 went.
        const oldest = await activity.page(54, 50, now);
        expect(oldest.entries).toHaveLength(50);
        expect(oldest.entries.at(-1)?.seq).toBe(4);
        expect(oldest.more).toBe(false);
        expect(await activity.append(done(9999), now)).toBe(MAX_ACTIVITY_EVENTS + 4);
      });
    });
  });

  describe(`${name}: the work ledger`, () => {
    const saidNothing: SaidFrom = async () => undefined;
    const ask = (n: number, extra: Partial<AskRow> = {}): AskRow => ({
      kind: "ask",
      seqs: [1],
      id: `a${n}`,
      words: `Fix the money type (TP-${n})`,
      status: "open",
      lanes: [],
      again: 0,
      at: 1_000_000 + n,
      updated: 1_000_000 + n,
      ...extra,
    });
    const lane = (id: string, extra: Partial<LaneRow> = {}): LaneRow => ({
      kind: "lane",
      id,
      title: "Fixing money",
      status: "going",
      files: [],
      asks: [],
      at: 1_000_000,
      updated: 1_000_000,
      ...extra,
    });

    it("keeps a row by its id, replaces it in place, and lists open rows oldest first and closed rows newest first", async () => {
      await withStore(async ({ workLedger }) => {
        expect(await workLedger.open()).toEqual([]);
        await workLedger.put(ask(2), 2_000_000);
        await workLedger.put(ask(1), 2_000_000);
        await workLedger.put(lane("t-1", { asks: ["a1"] }), 2_000_000);
        expect((await workLedger.open()).map((row) => row.id)).toEqual(["t-1", "a1", "a2"]);
        expect(await workLedger.get("a1")).toEqual(ask(1));
        await workLedger.put(ask(1, { status: "done", outcome: "Merged", closedAt: 1_500_000, updated: 1_500_000 }), 2_000_000);
        await workLedger.put(ask(2, { status: "answered", closedAt: 1_600_000, updated: 1_600_000 }), 2_000_000);
        expect((await workLedger.open()).map((row) => row.id)).toEqual(["t-1"]);
        expect((await workLedger.closed(10, undefined)).map((row) => row.id)).toEqual(["a2", "a1"]);
        expect((await workLedger.closed(1, undefined)).map((row) => row.id)).toEqual(["a2"]);
        expect(await workLedger.counts()).toEqual({ open: 1, closed: 2 });
        expect(await workLedger.get("nope")).toBeUndefined();
      });
    });

    it("gives a coding session lane its own c ids, never twice, and removes the rows it is asked to without a key", async () => {
      await withStore(async ({ workLedger }) => {
        expect(await workLedger.nextId("coding")).toBe("c1");
        expect(await workLedger.nextId("coding")).toBe("c2");
        expect(await workLedger.nextId("ask")).toBe("a1");
        await workLedger.put(ask(1), 2_000_000);
        await workLedger.put(lane("c1"), 2_000_000);
        await workLedger.put(lane("c2"), 2_000_000);
        expect(await workLedger.remove(["c1", "nope"])).toBe(1);
        expect(await workLedger.remove([])).toBe(0);
        expect((await workLedger.open()).map((row) => row.id)).toEqual(["c2", "a1"]);
        expect(await workLedger.nextId("coding")).toBe("c3");
      });
    });

    it("reads the closed rows of one chat and no other's, whatever the limit, newest first", async () => {
      await withStore(async ({ workLedger }) => {
        const done = (n: number, thread?: string): LedgerRow =>
          ask(n, { status: "done", closedAt: 1_000_000 + n, updated: 1_000_000 + n, ...(thread === undefined ? {} : { thread }) });
        await workLedger.put(done(1), 2_000_000);
        await workLedger.put(done(2, "side"), 2_000_000);
        await workLedger.put(done(3), 2_000_000);
        await workLedger.put(done(4, "side"), 2_000_000);
        await workLedger.put(done(5, "other"), 2_000_000);
        await workLedger.put(ask(6, { thread: "side" }), 2_000_000);
        expect((await workLedger.closed(100, undefined)).map((row) => row.id)).toEqual(["a3", "a1"]);
        expect((await workLedger.closed(100, "side")).map((row) => row.id)).toEqual(["a4", "a2"]);
        expect((await workLedger.closed(1, "side")).map((row) => row.id)).toEqual(["a4"]);
        expect((await workLedger.closed(100, "other")).map((row) => row.id)).toEqual(["a5"]);
        expect(await workLedger.closed(100, "nobody")).toEqual([]);
      });
    });

    it("keeps a task's question as a row of its own, open until closed, and erases it with its thread", async () => {
      await withStore(async ({ workLedger }) => {
        const question: LedgerRow = {
          kind: "question",
          id: "q1",
          task: "t-1",
          words: "Change the three scripts too?",
          status: "open",
          thread: "side",
          at: 1_000_000,
          updated: 1_000_000,
          outside: true,
        };
        await workLedger.put(question, 2_000_000);
        expect(await workLedger.get("q1")).toEqual(question);
        expect((await workLedger.open()).map((row) => row.id)).toEqual(["q1"]);
        await workLedger.put({ ...question, status: "answered", outcome: "yes", closedAt: 1_100_000, updated: 1_100_000 }, 2_000_000);
        expect((await workLedger.closed(5, "side")).map((row) => row.id)).toEqual(["q1"]);
        expect(await workLedger.eraseThread("side", saidNothing)).toBe(1);
        expect(await workLedger.get("q1")).toBeUndefined();
      });
    });

    it("gives ask and hold ids that count up from one and are never given twice", async () => {
      await withStore(async ({ workLedger }) => {
        expect(await workLedger.nextId("ask")).toBe("a1");
        expect(await workLedger.nextId("ask")).toBe("a2");
        expect(await workLedger.nextId("hold")).toBe("h1");
        expect(await workLedger.nextId("question")).toBe("q1");
        expect(await workLedger.nextId("question")).toBe("q2");
        await workLedger.clear();
        expect(await workLedger.nextId("ask")).toBe("a3");
      });
    });

    it("refuses a new open row past the cap, with a reason, and still closes and replaces one", { timeout: 120_000 }, async () => {
      await withStore(async ({ workLedger }) => {
        for (let n = 1; n <= MAX_OPEN_ROWS; n += 1) {
          await workLedger.put(ask(n), 2_000_000);
        }
        await expect(workLedger.put(ask(MAX_OPEN_ROWS + 1), 2_000_000)).rejects.toThrow(LedgerRefused);
        await workLedger.put(ask(1, { words: "Changed" }), 2_000_000);
        await workLedger.put(ask(2, { status: "done", closedAt: 1, updated: 1 }), 2_000_000);
        await workLedger.put(ask(MAX_OPEN_ROWS + 1), 2_000_000);
        expect((await workLedger.counts()).open).toBe(MAX_OPEN_ROWS);
      });
    });

    it("drops closed rows older than a month and past the cap on the next write, never an open row", { timeout: 120_000 }, async () => {
      await withStore(async ({ workLedger }) => {
        const start = 10 * CLOSED_AGE_MS;
        await workLedger.put(ask(1, { status: "done", closedAt: start, updated: start }), start);
        await workLedger.put(ask(2, { at: start, updated: start }), start);
        await workLedger.put(ask(3, { status: "done", closedAt: start + 1000, updated: start + 1000 }), start + 1000);
        const later = start + CLOSED_AGE_MS + 500;
        await workLedger.put(ask(4, { at: later, updated: later }), later);
        expect((await workLedger.closed(10, undefined)).map((row) => row.id)).toEqual(["a3"]);
        expect((await workLedger.open()).map((row) => row.id)).toEqual(["a2", "a4"]);
        for (let n = 10; n < 10 + MAX_CLOSED_ROWS + 5; n += 1) {
          await workLedger.put(ask(n, { status: "done", closedAt: later + n, updated: later + n }), later + n);
        }
        expect((await workLedger.counts()).closed).toBe(MAX_CLOSED_ROWS);
        expect((await workLedger.closed(1, undefined))[0]?.id).toBe(`a${10 + MAX_CLOSED_ROWS + 4}`);
        expect((await workLedger.open()).map((row) => row.id)).toEqual(["a2", "a4"]);
      });
    });

    it("erases a thread's rows, a message's asks, or everything, and says how many went", async () => {
      await withStore(async ({ workLedger }) => {
        await workLedger.put(ask(1, { thread: "side-1", seq: 5, seqs: [5] }), 2_000_000);
        await workLedger.put(ask(2, { seq: 7, seqs: [7] }), 2_000_000);
        await workLedger.put(ask(3, { seq: 7, seqs: [7], status: "done", closedAt: 1_700_000, updated: 1_700_000 }), 2_000_000);
        await workLedger.put(lane("t-1", { thread: "side-1", startedBy: 5 }), 2_000_000);
        await workLedger.put(lane("t-2", { startedBy: 7 }), 2_000_000);
        expect(await workLedger.eraseThread("side-1", saidNothing)).toBe(2);
        expect((await workLedger.open()).map((row) => row.id)).toEqual(["t-2", "a2"]);
        // A lane is work, not words: deleting the message that started it takes its asks and leaves the lane.
        expect(await workLedger.eraseMessage(7, saidNothing)).toBe(2);
        expect((await workLedger.open()).map((row) => row.id)).toEqual(["t-2"]);
        expect(await workLedger.clear()).toBe(1);
        expect(await workLedger.counts()).toEqual({ open: 0, closed: 0 });
        expect(await workLedger.eraseThread("side-1", saidNothing)).toBe(0);
      });
    });
  });

  describe(`${name}: the work ledger's provenance`, () => {
    const at = { at: 1_000_000, updated: 1_000_000 } as const;
    const saidNothing: SaidFrom = async () => undefined;
    const ask = (n: number, extra: Partial<AskRow> = {}): AskRow => ({
      kind: "ask",
      seqs: [1],
      id: `a${n}`,
      words: `Fix the money type (TP-${n})`,
      status: "open",
      lanes: [],
      again: 0,
      ...at,
      ...extra,
    });

    it("takes the words of a deleted message out of every kind of row that holds them, and leaves the rest", async () => {
      await withStore(async ({ workLedger }) => {
        const later = { status: "done", closedAt: 1_600_000, updated: 1_600_000 } as const;
        // An ask made of messages 5 and 6; an ask of 7 with a line and the outcome written from 9, and a line from 7; a hold of 5 and a hold of 8.
        await workLedger.put(ask(1, { seq: 6, seqs: [5, 6] }), 2_000_000);
        await workLedger.put(
          ask(2, {
            seq: 7,
            seqs: [7],
            ...later,
            outcome: "the vet said 3 ml",
            outcomeSeqs: [9],
            added: [
              { say: "and 4 ml", seqs: [9] },
              { say: "and round up", seqs: [7] },
            ],
          }),
          2_000_000,
        );
        await workLedger.put(
          { kind: "hold", id: "h1", until: "my biopsy result comes", todo: "email Dr Kim", seqs: [5], asks: [], status: "open", ...at },
          2_000_000,
        );
        await workLedger.put({ kind: "hold", id: "h2", until: "build is green", todo: "tell Sam", seqs: [8], asks: [], status: "open", ...at }, 2_000_000);
        await workLedger.put(
          {
            kind: "question",
            id: "q1",
            task: "t-1",
            words: "Change the scripts?",
            status: "answered",
            outcome: "yes, mail bob",
            outcomeSeqs: [9],
            outside: true,
            ...at,
            closedAt: 1_100_000,
          },
          2_000_000,
        );
        await workLedger.put(
          { kind: "lane", id: "t-1", title: "Fixing money", status: "going", scope: "bob's scripts", files: ["bob/x.py"], seqs: [9], asks: [], ...at },
          2_000_000,
        );
        // Deleting 5 takes the ask made of 5 and 6 and the hold of 5: a row that holds words of the message goes, whichever others it names.
        expect(await workLedger.eraseMessage(5, saidNothing)).toBe(2);
        expect(await workLedger.get("a1")).toBeUndefined();
        expect(await workLedger.get("h1")).toBeUndefined();
        // Deleting 9 cuts the line, the outcome, the answer and the scope, and keeps every row.
        expect(await workLedger.eraseMessage(9, saidNothing)).toBe(3);
        expect(await workLedger.get("a2")).toEqual(ask(2, { seq: 7, seqs: [7], ...later, added: [{ say: "and round up", seqs: [7] }] }));
        expect(await workLedger.get("q1")).toEqual({
          kind: "question",
          id: "q1",
          task: "t-1",
          words: "Change the scripts?",
          status: "answered",
          outside: true,
          ...at,
          closedAt: 1_100_000,
        });
        expect(await workLedger.get("t-1")).toEqual({ kind: "lane", id: "t-1", title: "Fixing money", status: "going", files: [], asks: [], ...at });
        expect((await workLedger.get("h2"))?.id).toBe("h2");
        // A message none of them names, or one already erased, touches nothing; erasing 9 again finds nothing to cut.
        expect(await workLedger.eraseMessage(9, saidNothing)).toBe(0);
        expect(await workLedger.eraseMessage(99, saidNothing)).toBe(0);
        // The cut rows no longer name the message, so what is written again from another message is found by that one.
        expect(await workLedger.eraseMessage(7, saidNothing)).toBe(1);
        expect(await workLedger.get("a2")).toBeUndefined();
      });
    });

    it("takes the words a thread's messages fed out of rows in other threads when the thread is erased, as it finds them in the transcript", async () => {
      await withStore(async ({ workLedger, transcript }) => {
        const copied = (await transcript.admit(person(1, { thread: "side-9" }), 1000)).message;
        const other = (await transcript.admit(person(2, { thread: "side-8" }), 1001)).message;
        // An ask filed in the thread, a hold in the main chat built on it (it names the thread's message), an ask of another thread, and a lane that cited it.
        await workLedger.put(ask(1, { thread: "side-9", seq: copied.seq, seqs: [copied.seq] }), 2_000_000);
        await workLedger.put(
          { kind: "hold", id: "h1", until: "later", todo: "copy of a1", seqs: [copied.seq, 50], asks: [], status: "open", at: 1_000_000, updated: 1_000_000 },
          2_000_000,
        );
        await workLedger.put(ask(2, { thread: "side-8", seq: other.seq, seqs: [other.seq] }), 2_000_000);
        await workLedger.put(ask(3, { seq: 50, seqs: [50], added: [{ say: "from the thread", seqs: [copied.seq, 50] }] }), 2_000_000);
        expect(await workLedger.eraseThread("side-9", saidNothing)).toBe(3);
        // The ask of the thread and the hold built on it go; the line of the third ask goes and the ask stays; the other thread is untouched.
        expect((await workLedger.open()).map((row) => row.id).sort()).toEqual(["a2", "a3"]);
        expect(await workLedger.get("a3")).toEqual(ask(3, { seq: 50, seqs: [50] }));
        // Tried again, as an erasure is after a failure: nothing more to take.
        expect(await workLedger.eraseThread("side-9", saidNothing)).toBe(0);
      });
    });

    it("re-words an ask that a deleted message only may have fed, from the messages it names, and cuts what else was written in that window", async () => {
      await withStore(async ({ workLedger }) => {
        const window = [{ from: 1, to: 40 }];
        await workLedger.put(
          ask(1, {
            seq: 41,
            seqs: [41],
            seen: window,
            added: [
              { say: "a line from the batch", seqs: [41] },
              { say: "a line that may paraphrase the window", seqs: [41], seen: window },
            ],
            lanes: ["t-1"],
          }),
          2_000_000,
        );
        await workLedger.put(
          { kind: "hold", id: "h1", until: "build is green", todo: "tell Sam", seqs: [41], seen: window, asks: [], status: "open", ...at },
          2_000_000,
        );
        await workLedger.put(
          {
            kind: "lane",
            id: "t-1",
            title: "Fixing money",
            status: "going",
            scope: "bob's scripts",
            files: ["bob/x.py"],
            seqs: [41],
            seen: window,
            asks: [],
            ...at,
          },
          2_000_000,
        );
        // A row written in a window that did not hold the message is none of its business.
        await workLedger.put(ask(2, { seq: 90, seqs: [90], seen: [{ from: 50, to: 89 }] }), 2_000_000);
        const said: SaidFrom = async (seqs) => `they said (${seqs.join(",")})`;
        expect(await workLedger.eraseMessage(10, said)).toBe(3);
        // The ask keeps its place, its tasks and its status, in the person's own words from the message it names; the line that may have paraphrased goes.
        expect(await workLedger.get("a1")).toEqual(
          ask(1, { seq: 41, seqs: [41], words: "they said (41)", added: [{ say: "a line from the batch", seqs: [41] }], lanes: ["t-1"] }),
        );
        expect(await workLedger.get("h1")).toBeUndefined();
        expect(await workLedger.get("t-1")).toEqual({ kind: "lane", id: "t-1", title: "Fixing money", status: "going", files: [], asks: [], ...at });
        expect(await workLedger.get("a2")).toEqual(ask(2, { seq: 90, seqs: [90], seen: [{ from: 50, to: 89 }] }));
        // The re-worded ask no longer holds the window, so the same message is found nowhere again; and with nothing said, an ask goes.
        expect(await workLedger.eraseMessage(10, said)).toBe(0);
        await workLedger.put(ask(3, { seq: 41, seqs: [41], seen: window }), 2_000_000);
        expect(await workLedger.eraseMessage(11, saidNothing)).toBe(1);
        expect(await workLedger.get("a3")).toBeUndefined();
        // Deleting a message the ask names, and not only a window of, goes whole: nothing is left to re-word it from.
        expect(await workLedger.eraseMessage(41, said)).toBe(1);
        expect(await workLedger.get("a1")).toBeUndefined();
      });
    });
  });

  describe(`${name}: the receipts under your Sylo's replies`, () => {
    const receipt = (n: number, extra: Partial<KeptReceipt> = {}): KeptReceipt => ({
      kind: "note",
      target: String(n),
      change: "added",
      version: 1,
      at: 1_000_000 + n,
      turn: `turn-${n}`,
      ...extra,
    });

    it("gives the newest receipts back oldest first, with every member it was kept with", async () => {
      await withStore(async ({ receipts }) => {
        const now = 2_000_000;
        expect(await receipts.latest(10, 0)).toEqual([]);
        const page = receipt(3, { kind: "page", target: "AAECAwQFBgcICQoLDA0ODw", change: "written", thread: "side-1", seq: 7, held: 2 });
        await receipts.keep(receipt(1), now);
        await receipts.keep(receipt(2, { change: "forgot" }), now);
        await receipts.keep(page, now);
        expect(await receipts.count()).toBe(3);
        expect(await receipts.latest(10, 0)).toEqual([receipt(1), receipt(2, { change: "forgot" }), page]);
        expect(await receipts.latest(2, 0)).toEqual([receipt(2, { change: "forgot" }), page]);
        // Kept at or after a time only.
        expect(await receipts.latest(10, 1_000_002)).toEqual([receipt(2, { change: "forgot" }), page]);
        // Past an age, a receipt is let go whether or not another is kept after it.
        await receipts.expire(1_000_003);
        expect(await receipts.count()).toBe(1);
        expect(await receipts.latest(10, 0)).toEqual([page]);
      });
    });

    it("moves the newest receipt of a turn and its target on to a later version, and only a later one", async () => {
      await withStore(async ({ receipts }) => {
        const now = 2_000_000;
        await receipts.keep(receipt(1), now);
        await receipts.keep(receipt(2), now);
        expect(await receipts.moveOn("note", "1", "turn-1", "added", 2)).toBe(true);
        expect(await receipts.moveOn("note", "1", "turn-1", "added", 2)).toBe(false);
        expect(await receipts.moveOn("note", "1", "turn-1", "added", 1)).toBe(false);
        // Another turn's receipt for the same note, another note, another kind, another change: none to move.
        expect(await receipts.moveOn("note", "1", "turn-9", "added", 3)).toBe(false);
        expect(await receipts.moveOn("note", "9", "turn-1", "added", 3)).toBe(false);
        expect(await receipts.moveOn("page", "1", "turn-1", "added", 3)).toBe(false);
        expect(await receipts.moveOn("note", "1", "turn-1", "changed", 3)).toBe(false);
        expect(await receipts.latest(10, 0)).toEqual([receipt(1, { version: 2 }), receipt(2)]);
        expect(await receipts.count()).toBe(2);
      });
    });

    it("replaces the newest receipt of the same kind, target, change and turn when asked to, and no other", async () => {
      await withStore(async ({ receipts }) => {
        const now = 2_000_000;
        const list = (n: number, extra: Partial<KeptReceipt> = {}): KeptReceipt => ({
          kind: "todo",
          target: "list",
          change: "listed",
          at: 1_000_000 + n,
          turn: "turn-1",
          shown: { count: n },
          ...extra,
        });
        await receipts.keep(receipt(5), now);
        await receipts.keep(list(1), now, { replacing: true });
        await receipts.keep(list(2, { turn: "turn-2" }), now, { replacing: true });
        await receipts.keep(list(3), now, { replacing: true });
        await receipts.keep(list(4), now, { replacing: true });
        expect(await receipts.latest(10, 0)).toEqual([receipt(5), list(2, { turn: "turn-2" }), list(4)]);
        // kept as an ordinary receipt, it adds
        await receipts.keep(list(6), now);
        expect(await receipts.count()).toBe(4);
      });
    });

    it("lets go of a side thread's receipts when the thread is erased, and keeps the rest", async () => {
      await withStore(async ({ receipts }) => {
        const now = 2_000_000;
        await receipts.keep(receipt(1), now);
        await receipts.keep(receipt(2, { thread: "side-1" }), now);
        await receipts.keep(receipt(3, { thread: "side-2" }), now);
        await receipts.erasedThread("side-1");
        expect((await receipts.latest(10, 0)).map((each) => each.target)).toEqual(["1", "3"]);
      });
    });

    it("keeps a receipt for thirty days, dropping the older as the next is kept", async () => {
      await withStore(async ({ receipts }) => {
        const start = 10 * RECEIPT_AGE_MS;
        await receipts.keep(receipt(1, { at: start }), start);
        const later = start + RECEIPT_AGE_MS + 500;
        await receipts.keep(receipt(2, { at: later }), later);
        expect((await receipts.latest(10, 0)).map((each) => each.target)).toEqual(["2"]);
      });
    });

    it("keeps at most 200, the oldest dropped first", { timeout: 120_000 }, async () => {
      await withStore(async ({ receipts }) => {
        const now = 2_000_000;
        for (let n = 1; n <= MAX_RECEIPTS_KEPT + 3; n += 1) {
          await receipts.keep(receipt(n), now);
        }
        expect(await receipts.count()).toBe(MAX_RECEIPTS_KEPT);
        const kept = await receipts.latest(MAX_RECEIPTS_KEPT + 10, 0);
        expect(kept[0]?.target).toBe("4");
        expect(kept.at(-1)?.target).toBe(String(MAX_RECEIPTS_KEPT + 3));
      });
    });
  });

  describe(`${name}: checkpoints`, () => {
    it("keeps each key's bytes exactly, replaced by the next put", async () => {
      await withStore(async ({ checkpoints }) => {
        const bytes = Uint8Array.from({ length: 256 }, (_, index) => index);
        await checkpoints.put("run-1", bytes);
        bytes[0] = 255;
        expect(await checkpoints.get("run-1")).toEqual(Uint8Array.from({ length: 256 }, (_, index) => index));
        await checkpoints.put("run-1", new Uint8Array([7]));
        await checkpoints.put("turn", new Uint8Array());
        expect(await checkpoints.get("run-1")).toEqual(new Uint8Array([7]));
        expect(await checkpoints.get("turn")).toEqual(new Uint8Array());
        expect(await checkpoints.get("run-2")).toBeUndefined();
        await checkpoints.delete("run-1");
        await checkpoints.delete("run-1");
        expect(await checkpoints.get("run-1")).toBeUndefined();
      });
    });
  });

  describe(`${name}: the hold on messages put back`, () => {
    it("keeps the held seqs of every chat under one record, rewritten as chats are let go, and drops it with the last", async () => {
      await withStore(async ({ checkpoints }) => {
        const record = (seqs: readonly number[]): Uint8Array => new TextEncoder().encode(JSON.stringify({ seqs }));
        const read = async (): Promise<unknown> => {
          const stored = await checkpoints.get("held-messages");
          return stored === undefined ? undefined : JSON.parse(new TextDecoder().decode(stored));
        };
        expect(await read()).toBeUndefined();
        await checkpoints.put("held-messages", record([2, 5]));
        expect(await read()).toEqual({ seqs: [2, 5] });
        await checkpoints.put("held-messages", record([5]));
        expect(await read()).toEqual({ seqs: [5] });
        await checkpoints.delete("held-messages");
        expect(await read()).toBeUndefined();
      });
    });
  });

  describe(`${name}: the feed`, () => {
    it("has no state until one is written, starts from the starting brief, and keeps what it is given", async () => {
      await withStore(async ({ feed }) => {
        expect(await feed.state()).toBeUndefined();
        const started = await feed.updateState((state) => ({ ...state, refreshesToday: 1 }), "2026-10-01T07:00:00.000Z");
        expect(started).toMatchObject({ v: 1, refreshesToday: 1, brief: { edited: false, updatedAt: "2026-10-01T07:00:00.000Z" }, taste: [] });
        expect(await feed.state()).toEqual(started);
        expect(await feed.updateState(() => undefined, "2026-10-01T08:00:00.000Z")).toEqual(started);
        const edited = await feed.updateState((state) => ({ ...state, brief: { text: "More F1", edited: true, updatedAt: "2026-10-01T09:00:00.000Z" } }), "x");
        expect(edited.brief.text).toBe("More F1");
      });
    });

    it("refuses a state or a post the schema doesn't accept, and writes nothing", async () => {
      await withStore(async ({ feed }) => {
        await expect(feed.updateState((state) => ({ ...state, refreshesToday: -1 }), "2026-10-01T07:00:00.000Z")).rejects.toThrow(FeedRefused);
        expect(await feed.state()).toBeUndefined();
        await expect(feed.put(feedPost(1, { title: "" }))).rejects.toThrow(FeedRefused);
        await expect(feed.put(feedPost(1, { sources: [] }))).rejects.toThrow(FeedRefused);
        expect(await feed.count()).toBe(0);
      });
    });

    it("lists posts newest first, pages them by a cursor, and keeps a deleted post out of the list and the count until asked", async () => {
      await withStore(async ({ feed }) => {
        for (const n of [1, 2, 3, 4]) {
          await feed.put(feedPost(n));
        }
        expect((await feed.list({ limit: 10 })).map((post) => post.title)).toEqual(["Headline 4", "Headline 3", "Headline 2", "Headline 1"]);
        const first = await feed.list({ limit: 2 });
        const last = first.at(-1);
        const next = await feed.list({ limit: 2, before: { at: Date.parse(last?.createdAt ?? ""), id: last?.id ?? "" } });
        expect(next.map((post) => post.title)).toEqual(["Headline 2", "Headline 1"]);
        const gone = await feed.update(feedPost(3).id, (post) => ({ ...post, deletedAt: "2026-10-01T10:00:00.000Z" }));
        expect(gone?.deletedAt).toBe("2026-10-01T10:00:00.000Z");
        expect(await feed.count()).toBe(3);
        expect((await feed.list({ limit: 10 })).map((post) => post.title)).toEqual(["Headline 4", "Headline 2", "Headline 1"]);
        expect((await feed.list({ limit: 10, withDeleted: true })).map((post) => post.title)).toEqual(["Headline 4", "Headline 3", "Headline 2", "Headline 1"]);
        // Undo: the tombstone is lifted.
        await feed.update(feedPost(3).id, ({ deletedAt: _, ...post }) => post);
        expect(await feed.count()).toBe(4);
      });
    });

    it("changes a post in place, leaves one it can't find, and refuses a change that renames it", async () => {
      await withStore(async ({ feed }) => {
        await feed.put(feedPost(1));
        expect(await feed.update("00000000000000000000000099", (post) => post)).toBeUndefined();
        expect((await feed.update(feedPost(1).id, (post) => ({ ...post, discussedAt: "2026-10-01T12:00:00.000Z" })))?.discussedAt).toBe(
          "2026-10-01T12:00:00.000Z",
        );
        expect((await feed.get(feedPost(1).id))?.discussedAt).toBe("2026-10-01T12:00:00.000Z");
        expect(await feed.update(feedPost(1).id, () => undefined)).toMatchObject({ title: "Headline 1" });
        await expect(feed.update(feedPost(1).id, (post) => ({ ...post, id: feedPost(2).id }))).rejects.toThrow(FeedRefused);
        expect(await feed.get(feedPost(2).id)).toBeUndefined();
        expect(await feed.count()).toBe(1);
      });
    });

    it("lets go of a tombstone after 30 days, a post after 90, and all but the newest 300", async () => {
      await withStore(async ({ feed }) => {
        const day = 24 * 60 * 60_000;
        const now = Date.UTC(2026, 9, 1, 12);
        await feed.put(feedPost(1, { createdAt: new Date(now - 100 * day).toISOString() }));
        await feed.put(feedPost(2, { createdAt: new Date(now - 10 * day).toISOString() }));
        await feed.put(feedPost(3, { createdAt: new Date(now - 10 * day).toISOString(), deletedAt: new Date(now - 31 * day).toISOString() }));
        await feed.put(feedPost(4, { createdAt: new Date(now - 10 * day).toISOString(), deletedAt: new Date(now - 29 * day).toISOString() }));
        expect(await feed.prune(now)).toBe(2);
        expect((await feed.list({ limit: 10, withDeleted: true })).map((post) => post.title)).toEqual(["Headline 4", "Headline 2"]);
      });
    });

    it("moves a post up, down and to the top, among those not deleted, and pages on from a post's own place", async () => {
      await withStore(async ({ feed }) => {
        for (const n of [1, 2, 3, 4]) {
          await feed.put(feedPost(n));
        }
        const titles = async (extra: { order?: "place" | "time" } = {}) =>
          (await feed.list({ limit: 10, ...extra })).map((post) => post.title.replace("Headline ", ""));
        expect(await titles()).toEqual(["4", "3", "2", "1"]);
        expect(await feed.move(feedPost(2).id, "up")).toEqual({ outcome: "moved", posts: [feedPost(2).id, feedPost(3).id] });
        expect(await titles()).toEqual(["4", "2", "3", "1"]);
        // The oldest order is unmoved for a client that knows no places.
        expect(await titles({ order: "time" })).toEqual(["4", "3", "2", "1"]);
        expect(await feed.move(feedPost(2).id, "down")).toMatchObject({ outcome: "moved" });
        expect(await titles()).toEqual(["4", "3", "2", "1"]);
        expect(await feed.move(feedPost(4).id, "up")).toEqual({ outcome: "unchanged" });
        expect(await feed.move(feedPost(1).id, "down")).toEqual({ outcome: "unchanged" });
        expect(await feed.move(feedPost(4).id, "top")).toEqual({ outcome: "unchanged" });
        expect(await feed.move(feedPost(1).id, "top")).toEqual({ outcome: "moved", posts: [feedPost(1).id] });
        expect(await titles()).toEqual(["1", "4", "3", "2"]);
        // A deleted post is passed over, and cannot be moved.
        await feed.update(feedPost(3).id, (post) => ({ ...post, deletedAt: "2026-10-01T10:00:00.000Z" }));
        expect(await feed.move(feedPost(3).id, "up")).toEqual({ outcome: "missing" });
        expect(await feed.move("00000000000000000000000099", "up")).toEqual({ outcome: "missing" });
        expect(await feed.move(feedPost(2).id, "up")).toMatchObject({ outcome: "moved", posts: [feedPost(2).id, feedPost(4).id] });
        expect(await titles()).toEqual(["1", "2", "4"]);
        // It is back at its own place when it is put back, which is now between the two that swapped.
        await feed.update(feedPost(3).id, ({ deletedAt: _, ...post }) => post);
        expect(await titles()).toEqual(["1", "2", "3", "4"]);
        // A page goes on from the last post's own place, whatever the cursor says of its time.
        const first = await feed.list({ limit: 2 });
        const last = first.at(-1);
        expect((await feed.list({ limit: 2, before: { at: 0, id: last?.id ?? "" } })).map((post) => post.title)).toEqual(["Headline 3", "Headline 4"]);
        // A post that is no longer kept: the cursor's own place and id, so the posts at that place with a lower id come after it.
        expect((await feed.list({ limit: 2, before: { at: last?.place ?? 0, id: "00000000000000000000000098" } })).map((post) => post.title)).toEqual([
          "Headline 2",
          "Headline 3",
        ]);
      });
    });

    it("keeps places unique: a post written at the same time as another goes just above it, and a kept post keeps its place", async () => {
      await withStore(async ({ feed }) => {
        const same = "2026-10-01T07:00:00.000Z";
        await feed.put(feedPost(1, { createdAt: same }));
        await feed.put(feedPost(2, { createdAt: same }));
        const [two, one] = await feed.list({ limit: 10 });
        expect([two?.title, one?.title]).toEqual(["Headline 2", "Headline 1"]);
        expect(two?.place).toBe((one?.place ?? 0) + 1);
        expect(await feed.move(feedPost(2).id, "down")).toMatchObject({ outcome: "moved" });
        // Written again as it was, it stays where the person put it.
        await feed.put(feedPost(2, { createdAt: same, title: "Headline 2" }));
        expect((await feed.list({ limit: 10 })).map((post) => post.title)).toEqual(["Headline 1", "Headline 2"]);
      });
    });

    it("reads a post kept as version 1 as one with no pictures and no card, and keeps it as version 2", async () => {
      await withStore(async ({ feed }) => {
        const { media: _media, card: _card, ...rest } = feedPost(1);
        await feed.put({ ...rest, v: 1, media: [], topic: { label: "Football", icon: "football" } } as unknown as FeedPost);
        expect(await feed.get(feedPost(1).id)).toMatchObject({ v: 2, media: [], title: "Headline 1" });
      });
    });
  });

  describe(`${name}: the journal`, () => {
    const Day = "2026-10-16";
    const at = (minute: number) => Date.UTC(2026, 9, 16, 9, minute);
    const entry = (minute: number, extra: Partial<NewJournalEntry> = {}): NewJournalEntry => ({
      at: at(minute),
      day: Day,
      kind: "task.finished",
      ref: { run: `run-${minute}` },
      p: { title: `Task ${minute}` },
      ...extra,
    });

    it("numbers entries from 1 and never gives a number twice, and reads them back newest first", async () => {
      await withStore(async ({ journal }) => {
        expect(await journal.isEmpty()).toBe(true);
        const first = await journal.append(entry(1));
        const second = await journal.append(entry(2, { kind: "memory.recalled", ref: { note: 4 }, p: { subject: "Maya", n: 2 } }));
        expect(first).toMatchObject({ outcome: "written", entry: { id: "j1", kind: "task.finished", p: { title: "Task 1" } } });
        expect(second).toMatchObject({ outcome: "written", entry: { id: "j2" } });
        expect(await journal.isEmpty()).toBe(false);
        const page = await journal.entries(Day, undefined);
        expect(page.more).toBe(false);
        expect(page.entries.map((one) => one.id)).toEqual(["j2", "j1"]);
        expect(page.entries[1]).toEqual({ id: "j1", at: at(1), day: Day, kind: "task.finished", ref: { run: "run-1" }, p: { title: "Task 1" } });
      });
    });

    it("counts a day from what is in the clear, and says which entries are notable", async () => {
      await withStore(async ({ journal }) => {
        await journal.append(entry(1));
        await journal.append(entry(2, { kind: "memory.missed", p: { query: "dentist" } }));
        await journal.append(entry(3, { day: "2026-10-15", at: Date.UTC(2026, 9, 15, 20) }));
        expect(await journal.counts(Day)).toEqual({ count: 2, notable: 1, newestAt: at(2) });
        expect(await journal.counts("2026-10-14")).toEqual({ count: 0, notable: 0 });
        expect(await journal.days(undefined, 7)).toEqual([
          { day: Day, count: 2, notable: 1, newestNotable: 1 },
          { day: "2026-10-15", count: 1, notable: 1, newestNotable: 3 },
        ]);
        expect(await journal.days(Day, 7)).toEqual([{ day: "2026-10-15", count: 1, notable: 1, newestNotable: 3 }]);
        expect(await journal.days(undefined, 1)).toEqual([{ day: Day, count: 2, notable: 1, newestNotable: 1 }]);
      });
    });

    it("reads a day a page at a time, newest first, from below an entry", async () => {
      await withStore(async ({ journal }) => {
        for (let minute = 1; minute <= 5; minute += 1) {
          await journal.append(entry(minute));
        }
        const first = await journal.entries(Day, undefined, 2);
        expect(first.entries.map((one) => one.id)).toEqual(["j5", "j4"]);
        expect(first.more).toBe(true);
        const next = await journal.entries(Day, 4, 2);
        expect(next.entries.map((one) => one.id)).toEqual(["j3", "j2"]);
        expect(next.more).toBe(true);
        const last = await journal.entries(Day, 2, 2);
        expect(last).toEqual({ entries: [expect.objectContaining({ id: "j1" })], more: false });
      });
    });

    it("keeps a page within 100 entries and 16,000 characters of params, and says when more remain", async () => {
      await withStore(async ({ journal }) => {
        const wide = { title: "a".repeat(120), subject: "b".repeat(120), topic: "c".repeat(120), query: "d".repeat(120) };
        for (let minute = 1; minute <= 40; minute += 1) {
          await journal.append(entry(minute % 60, { p: wide, at: at(0) + minute }));
        }
        const page = await journal.entries(Day, undefined);
        expect(page.entries).toHaveLength(33);
        expect(page.more).toBe(true);
      });
    });

    it("writes a recall only while the day holds fewer than 200, and nothing past 300", async () => {
      await withStore(async ({ journal }) => {
        for (let n = 0; n < 200; n += 1) {
          expect((await journal.append(entry(1, { kind: "memory.recalled", p: { subject: "Maya" } }))).outcome).toBe("written");
        }
        expect((await journal.append(entry(1, { kind: "memory.recalled", p: { subject: "Maya" } }))).outcome).toBe("full");
        for (let n = 0; n < 100; n += 1) {
          expect((await journal.append(entry(2))).outcome).toBe("written");
        }
        expect((await journal.append(entry(2))).outcome).toBe("full");
        expect(await journal.counts(Day)).toMatchObject({ count: 300, notable: 100 });
        expect((await journal.append(entry(2, { day: "2026-10-17" }))).outcome).toBe("written");
      });
    });

    it("refuses what isn't an entry, writing nothing", async () => {
      await withStore(async ({ journal }) => {
        await expect(journal.append(entry(1, { day: "2026-02-30" }))).rejects.toThrow(TypeError);
        await expect(journal.append({ ...entry(1), kind: "task.paused" as never })).rejects.toThrow(TypeError);
        await expect(journal.append(entry(1, { p: { title: "one\ntwo" } }))).rejects.toThrow(TypeError);
        expect(await journal.isEmpty()).toBe(true);
      });
    });

    it("keeps a day's summary, and counts what was written since it was made", async () => {
      await withStore(async ({ journal }) => {
        await journal.append(entry(1));
        await journal.append(entry(2));
        expect(await journal.notableSince(Day)).toBe(2);
        expect(await journal.summary(Day)).toBeUndefined();
        await journal.setSummary({ day: Day, summary: "Today I finished two things.", at: at(5), through: 2 });
        expect(await journal.summary(Day)).toEqual({ day: Day, summary: "Today I finished two things.", at: at(5), through: 2 });
        expect(await journal.notableSince(Day)).toBe(0);
        await journal.append(entry(6));
        await journal.append(entry(7, { kind: "memory.recalled" }));
        expect(await journal.notableSince(Day)).toBe(1);
        expect(await journal.counts(Day)).toMatchObject({ count: 4, summaryAt: at(5) });
        await journal.setSummary({ day: Day, summary: "Today I finished three things.", at: at(9), through: 4 });
        expect((await journal.summary(Day))?.summary).toBe("Today I finished three things.");
        expect(await journal.days(undefined, 1)).toEqual([{ day: Day, count: 4, notable: 3, newestNotable: 3, summarizedSeq: 4, summarizedAt: at(9) }]);
      });
    });

    it("keeps a summary only while every entry it was made from is still held", async () => {
      await withStore(async ({ journal }) => {
        await journal.append(entry(1));
        await journal.append(entry(2));
        expect(await journal.setSummary({ day: Day, summary: "Today I finished two things.", at: at(5), through: 2 }, [1, 2])).toBe(true);
        expect(await journal.setSummary({ day: Day, summary: "Today I finished more.", at: at(6), through: 2 }, [1, 2, 9])).toBe(false);
        expect(await journal.setSummary({ day: Day, summary: "Today I finished more.", at: at(6), through: 2 }, [1, 2, 3])).toBe(false);
        expect((await journal.summary(Day))?.summary).toBe("Today I finished two things.");
        expect(await journal.setSummary({ day: Day, summary: "Today I finished two more things.", at: at(7), through: 2 })).toBe(true);
      });
    });

    it("reads the notable entries of a day oldest first", async () => {
      await withStore(async ({ journal }) => {
        await journal.append(entry(1));
        await journal.append(entry(2, { kind: "memory.recalled" }));
        await journal.append(entry(3));
        expect((await journal.notableEntries(Day, 10)).map((one) => one.id)).toEqual(["j1", "j3"]);
        expect((await journal.notableEntries(Day, 1)).map((one) => one.id)).toEqual(["j1"]);
      });
    });

    it("lets go of entries after 400 days, and of a day's summary with the last of them", async () => {
      await withStore(async ({ journal }) => {
        const now = Date.UTC(2026, 9, 16, 12);
        const old = new Date(now - 401 * 86_400_000);
        const kept = new Date(now - 399 * 86_400_000);
        const dayOf = (date: Date) => date.toISOString().slice(0, 10);
        await journal.append(entry(1, { day: dayOf(old), at: old.getTime() }));
        await journal.append(entry(2, { day: dayOf(kept), at: kept.getTime() }));
        await journal.setSummary({ day: dayOf(old), summary: "I did a thing.", at: old.getTime(), through: 1 });
        await journal.setSummary({ day: dayOf(kept), summary: "I did another.", at: kept.getTime(), through: 2 });
        expect(await journal.prune(now)).toBe(1);
        expect((await journal.days(undefined, 10)).map((line) => line.day)).toEqual([dayOf(kept)]);
        expect(await journal.summary(dayOf(old))).toBeUndefined();
        expect(await journal.summary(dayOf(kept))).toMatchObject({ summary: "I did another." });
        expect(await journal.prune(now)).toBe(0);
        const again = await journal.append(entry(3));
        expect(again).toMatchObject({ outcome: "written", entry: { id: "j3" } });
      });
    });

    it("never gives the sequence number of an entry that went again, though it was the newest", async () => {
      await withStore(async ({ journal, transcript }) => {
        await transcript.admit(person(1, { thread: "side-1" }), 1000);
        await journal.append(entry(1));
        await journal.append(entry(2, { thread: "side-1" }));
        await transcript.erase("side-1", 5000);
        expect(await journal.append(entry(3))).toMatchObject({ outcome: "written", entry: { id: "j3" } });
      });
    });

    it("takes a thread's entries with the thread, in the same step, and writes none for it afterwards", async () => {
      await withStore(async ({ journal, transcript }) => {
        await transcript.admit(person(1, { thread: "side-1" }), 1000);
        await journal.append(entry(1, { thread: "side-1" }));
        await journal.append(entry(2, { thread: "side-2" }));
        await journal.append(entry(3));
        await transcript.erase("side-1", 5000);
        expect((await journal.entries(Day, undefined)).entries.map((one) => one.id)).toEqual(["j3", "j2"]);
        expect(await journal.counts(Day)).toMatchObject({ count: 2 });
        expect((await journal.append(entry(4, { thread: "side-1" }))).outcome).toBe("full");
        expect((await journal.append(entry(4, { thread: "side-2" }))).outcome).toBe("written");
      });
    });

    it("takes the entries of a thread with no message left, when it is erased", async () => {
      await withStore(async ({ journal, transcript }) => {
        await journal.append(entry(1, { thread: "side-3" }));
        const erased = await transcript.erase("side-3", 5000);
        expect(erased.created).toBe(true);
        expect(await journal.isEmpty()).toBe(true);
      });
    });
  });

  describe(`${name}: the journal's items and periods`, () => {
    const Day = "2026-10-16";
    const Monday = "2026-10-12";
    const at = (minute: number, day = 16) => Date.UTC(2026, 9, day, 9, minute);
    const item = (n: number, extra: Partial<NewItem> = {}): NewItem => ({
      unit: `thread:main:${n}`,
      day: Day,
      at: at(n),
      ask: `Book the dentist ${n}`,
      state: "done",
      n: 1,
      scope: "unit",
      ...extra,
    });
    const summary = (kind: PeriodKind, key: string, made: number): PeriodRecord => ({
      kind,
      key,
      headline: `A ${kind} of work`,
      bullets: ["Booked the dentist"],
      stillOpen: [],
      at: made,
    });
    const written = (added: ItemAdded): JournalItem => {
      if (added.outcome !== "written") {
        throw new Error("the item was not written");
      }
      return added.item;
    };

    it("numbers items from 1, never gives a number twice, and reads one back with its unit and words", async () => {
      await withStore(async ({ journalItems }) => {
        expect(await journalItems.isEmpty()).toBe(true);
        const first = written(
          await journalItems.add(item(1, { label: "Work", done: "Booked for Tuesday", source: { app: "tasks", by: "sylo", run: "run-1" } })),
        );
        const second = written(await journalItems.add(item(2)));
        expect([first.id, second.id]).toEqual(["i1", "i2"]);
        expect(first).toEqual({
          id: "i1",
          unit: "thread:main:1",
          day: Day,
          at: at(1),
          updatedAt: at(1),
          label: "Work",
          ask: "Book the dentist 1",
          done: "Booked for Tuesday",
          state: "done",
          n: 1,
          source: { app: "tasks", by: "sylo", run: "run-1" },
          scope: "unit",
        });
        expect(await journalItems.get("i1")).toEqual(first);
        expect(await journalItems.get("i9")).toBeUndefined();
        expect(await journalItems.get("not-an-id")).toBeUndefined();
        expect(await journalItems.isEmpty()).toBe(false);
      });
    });

    it("reads a day's items oldest first, in pages after the number the last page ended at", async () => {
      await withStore(async ({ journalItems }) => {
        for (const minute of [1, 2, 3, 4, 5]) {
          await journalItems.add(item(minute));
        }
        await journalItems.add(item(6, { day: "2026-10-17", at: at(6, 17) }));
        const first = await journalItems.forDay(Day, undefined, 2);
        expect(first.items.map((one) => one.id)).toEqual(["i1", "i2"]);
        expect(first.more).toBe(true);
        const next = await journalItems.forDay(Day, 2, 2);
        expect(next.items.map((one) => one.id)).toEqual(["i3", "i4"]);
        expect(next.more).toBe(true);
        const last = await journalItems.forDay(Day, 4, 2);
        expect(last.items.map((one) => one.id)).toEqual(["i5"]);
        expect(last.more).toBe(false);
        expect((await journalItems.forDay("2026-10-18")).items).toEqual([]);
      });
    });

    it("updates an item's words in place: its unit, day, time and source stay, and when it last changed moves forward only", async () => {
      await withStore(async ({ journalItems }) => {
        const first = written(
          await journalItems.add(item(1, { ask: "Water the plants", state: "in_progress", source: { app: "routine", by: "sylo", routine: "r-1" } })),
        );
        const updated = await journalItems.update(first.id, { ask: "Water the plants", done: "Done in the kitchen", state: "done", n: 2 }, at(30));
        expect(updated).toEqual({ ...first, done: "Done in the kitchen", state: "done", n: 2, updatedAt: at(30) });
        expect(await journalItems.get(first.id)).toEqual(updated);
        const earlier = await journalItems.update(first.id, { ask: "Water the plants", state: "failed", n: 2 }, at(10));
        expect(earlier).toMatchObject({ updatedAt: at(30), state: "failed", at: at(1), unit: first.unit });
        expect(earlier?.done).toBeUndefined();
        expect(await journalItems.update("i9", { ask: "Nothing", state: "done", n: 1 }, at(5))).toBeUndefined();
        expect((await journalItems.forDay(Day)).items).toHaveLength(1);
        expect(await journalItems.newestChange(Day, Day)).toBe(at(30));
      });
    });

    it("counts a day's items in all and by the group they came from, and says the newest change in a range, without reading a word", async () => {
      await withStore(async ({ journalItems }) => {
        await journalItems.add(item(1));
        await journalItems.add(item(2, { source: { app: "tasks", by: "sylo", run: "run-2" } }));
        await journalItems.add(item(3, { source: { app: "a-recipes", by: "app", session: "call-1", action: "save" } }));
        await journalItems.add(item(4, { source: { app: "tasks", by: "sylo", run: "run-4" } }));
        await journalItems.add(item(6, { at: at(2), source: { app: "a-recipes", by: "app", session: "call-2", action: "save" } }));
        await journalItems.add(item(7, { at: at(3), source: { app: "a-notes", by: "app", session: "call-3", action: "save" } }));
        await journalItems.add(item(5, { day: "2026-10-18", at: at(5, 18), source: { app: "remote", by: "app", computer: "c-1", session: "s-1" } }));
        expect(await journalItems.counts("2026-10-01", "2026-10-31")).toEqual([
          { day: Day, count: 6, groups: { chat: 1, tasks: 2, app: 3 }, apps: { "a-recipes": 2, "a-notes": 1 } },
          { day: "2026-10-18", count: 1, groups: { remote: 1 } },
        ]);
        expect(await journalItems.counts("2026-10-17", "2026-10-17")).toEqual([]);
        expect(await journalItems.counts(Day, Day)).toHaveLength(1);
        expect(await journalItems.newestChange("2026-10-01", "2026-10-31")).toBe(at(5, 18));
        expect(await journalItems.newestChange("2026-10-01", "2026-10-17")).toBe(at(4));
        expect(await journalItems.newestChange("2026-09-01", "2026-09-30")).toBeUndefined();
      });
    });

    it("holds a day to as many items as the protocol allows, and then says full", async () => {
      await withStore(async ({ journalItems }) => {
        for (let n = 1; n <= MAX_DAY_ITEMS; n++) {
          expect((await journalItems.add(item(n % 60, { unit: `task:${n}`, at: at(0) + n }))).outcome).toBe("written");
        }
        expect((await journalItems.add(item(1, { unit: "task:more" }))).outcome).toBe("full");
        expect((await journalItems.add(item(1, { unit: "task:more", day: "2026-10-17", at: at(1, 17) }))).outcome).toBe("written");
        expect(await journalItems.counts(Day, Day)).toEqual([{ day: Day, count: MAX_DAY_ITEMS, groups: { chat: MAX_DAY_ITEMS } }]);
      });
    });

    it("replaces a full day in one step: the removals free their room for the adds after them, and the summary is kept with them", async () => {
      await withStore(async ({ journalItems }) => {
        const ids: string[] = [];
        for (let n = 1; n <= MAX_DAY_ITEMS; n++) {
          ids.push(written(await journalItems.add(item(n % 60, { unit: `task:${n}`, at: at(0) + n }))).id);
        }
        const ops: ItemOp[] = [
          { op: "remove", ids },
          ...Array.from({ length: 15 }, (_, n): ItemOp => ({ op: "add", item: item(n, { unit: `day:${n}`, ask: `A theme of the day ${n}` }) })),
          { op: "period", record: summary("day", Day, at(59)), coveredThrough: at(59) },
        ];
        const results = await journalItems.batch(ops, { all: true });
        expect(results === "stale" ? [] : results?.map((result) => result.op)).toEqual(["remove", ...Array.from({ length: 15 }, () => "add"), "period"]);
        expect(results === "stale" ? undefined : results?.[0]).toEqual({ op: "remove", gone: MAX_DAY_ITEMS });
        expect(await journalItems.counts(Day, Day)).toEqual([{ day: Day, count: 15, groups: { chat: 15 } }]);
        expect((await journalItems.forDay(Day)).items.map((each) => each.ask)).toEqual(Array.from({ length: 15 }, (_, n) => `A theme of the day ${n}`));
        expect((await journalItems.periodLines("day", Day, Day)).map((line) => line.stale)).toEqual([false]);
      });
    });

    it("writes none of a batch that asked for all of it and would not get all of it, and never half of one that throws", async () => {
      await withStore(async ({ journalItems }) => {
        for (let n = 1; n <= MAX_DAY_ITEMS; n++) {
          await journalItems.add(item(n % 60, { unit: `task:${n}`, at: at(0) + n }));
        }
        const before = (await journalItems.forDay(Day)).items;
        // no room for the second add: the first is not kept either, and the removal that came after is not made
        expect(
          await journalItems.batch(
            [
              { op: "add", item: item(1, { day: "2026-10-17", at: at(1, 17) }) },
              { op: "add", item: item(2, { unit: "task:more" }) },
              { op: "remove", ids: ["i1"] },
            ],
            { all: true },
          ),
        ).toBeUndefined();
        expect(await journalItems.counts("2026-10-17", "2026-10-17")).toEqual([]);
        expect((await journalItems.forDay(Day)).items).toEqual(before);
        // a change that is not one fails before any is written
        await expect(
          journalItems.batch([
            { op: "remove", ids: ["i1"] },
            { op: "add", item: item(3, { day: "2026-10-17", at: at(1, 17) }) },
            { op: "add", item: item(4, { ask: "" }) },
          ]),
        ).rejects.toThrow(TypeError);
        expect(await journalItems.counts("2026-10-17", "2026-10-17")).toEqual([]);
        expect((await journalItems.forDay(Day)).items).toEqual(before);
        // an update of an item that is gone refuses a batch that asked for all
        expect(await journalItems.batch([{ op: "update", id: "i900", words: { ask: "Gone", state: "done", n: 1 }, at: at(5) }], { all: true })).toBeUndefined();
      });
    });

    it("makes the rest of a batch that did not ask for all of it, as each change is alone", async () => {
      await withStore(async ({ journalItems }) => {
        for (let n = 1; n <= MAX_DAY_ITEMS; n++) {
          await journalItems.add(item(n % 60, { unit: `task:${n}`, at: at(0) + n }));
        }
        const results = await journalItems.batch([
          { op: "add", item: item(1, { unit: "task:more" }) },
          { op: "add", item: item(1, { unit: "task:next", day: "2026-10-17", at: at(1, 17) }) },
          { op: "update", id: "i2", words: { ask: "Booked it again", state: "done", n: 3 }, at: at(40) },
          { op: "update", id: "i900", words: { ask: "Gone", state: "done", n: 1 }, at: at(40) },
        ]);
        const said = (result: ItemOpResult): string | undefined => {
          if (result.op === "add") {
            return result.added.outcome;
          }
          return result.op === "update" ? result.item?.id : result.op;
        };
        expect(results === "stale" ? [] : results?.map(said)).toEqual(["full", "written", "i2", undefined]);
        expect((await journalItems.get("i2"))?.ask).toBe("Booked it again");
      });
    });

    it("refuses an item that is not one", async () => {
      await withStore(async ({ journalItems }) => {
        await expect(journalItems.add(item(1, { day: "2026-02-30" }))).rejects.toThrow(TypeError);
        await expect(journalItems.add(item(1, { ask: "one\ntwo" }))).rejects.toThrow(TypeError);
        await expect(journalItems.add(item(1, { ask: "" }))).rejects.toThrow(TypeError);
        await expect(journalItems.add(item(1, { n: 0 }))).rejects.toThrow(TypeError);
        await expect(journalItems.add({ ...item(1), state: "paused" as never })).rejects.toThrow(TypeError);
        await expect(journalItems.add(item(1, { unit: "has a space" }))).rejects.toThrow(TypeError);
        await expect(journalItems.add(item(1, { source: { app: "nowhere" } as never }))).rejects.toThrow(TypeError);
        // an item rests on something: no scope, a day's without its window, a unit's on two conversations, or on more sources than an item holds, is no item
        await expect(journalItems.add({ ...item(1), scope: undefined as never })).rejects.toThrow(TypeError);
        await expect(journalItems.add(item(1, { scope: "day" }))).rejects.toThrow(TypeError);
        await expect(journalItems.add(item(1, { scope: "unit", threads: ["side-1", "side-2"] }))).rejects.toThrow(TypeError);
        await expect(journalItems.add(item(1, { scope: "own", thread: "side-1", threads: ["side-2"] }))).rejects.toThrow(TypeError);
        await expect(journalItems.add(item(1, { scope: "own", window: { from: 1, to: 2 } }))).rejects.toThrow(TypeError);
        await expect(journalItems.update("i1", { ask: "two\nlines", state: "done", n: 1 }, at(1))).rejects.toThrow(TypeError);
        expect(await journalItems.isEmpty()).toBe(true);
      });
    });

    it("keeps a period's summary by kind and key, and lists the kept ones by key in a range", async () => {
      await withStore(async ({ journalItems }) => {
        expect(await journalItems.period("day", Day)).toBeUndefined();
        await journalItems.add(item(1));
        await journalItems.setPeriod(summary("day", Day, at(20)), at(1));
        await journalItems.setPeriod(summary("week", Monday, at(21)), at(1));
        await journalItems.setPeriod(summary("day", "2026-10-15", at(22, 15)), 0);
        expect(await journalItems.period("day", Day)).toEqual(summary("day", Day, at(20)));
        expect(await journalItems.period("week", Monday)).toEqual(summary("week", Monday, at(21)));
        expect(await journalItems.period("month", "2026-10")).toBeUndefined();
        expect(await journalItems.periodLines("day", "2026-10-01", "2026-10-31")).toEqual([
          { kind: "day", key: "2026-10-15", at: at(22, 15), stale: false },
          { kind: "day", key: Day, at: at(20), stale: false },
        ]);
        expect(await journalItems.periodLines("day", Day, Day)).toHaveLength(1);
        expect(await journalItems.periodLines("week", "2026-10-01", "2026-10-31")).toEqual([{ kind: "week", key: Monday, at: at(21), stale: false }]);
        await journalItems.setPeriod({ ...summary("day", Day, at(40)), headline: "A better day" }, at(1));
        expect(await journalItems.period("day", Day)).toMatchObject({ headline: "A better day", at: at(40) });
        await expect(journalItems.setPeriod(summary("week", Day, at(1)), 0)).rejects.toThrow(TypeError);
        await expect(journalItems.setPeriod({ ...summary("day", Day, at(1)), headline: "" }, 0)).rejects.toThrow(TypeError);
      });
    });

    it("clears a summary's stale mark only when no item in its span changed after what it was made from, checked as it is written", async () => {
      await withStore(async ({ journalItems }) => {
        const first = written(await journalItems.add(item(1)));
        await journalItems.add(item(2, { day: "2026-10-14", at: at(2, 14) }));
        // The week's newest change is the item of the 16th: a summary made from changes through it has missed nothing, one made before it has.
        await journalItems.setPeriod(summary("week", Monday, at(50)), at(1));
        expect((await journalItems.periodLines("week", Monday, Monday))[0]?.stale).toBe(false);
        await journalItems.setPeriod(summary("week", Monday, at(51)), at(1) - 1);
        expect((await journalItems.periodLines("week", Monday, Monday))[0]?.stale).toBe(true);
        // A change made while the summary was being made is seen at the write.
        await journalItems.update(first.id, { ask: "Book the dentist 1", state: "done", n: 3 }, at(55));
        await journalItems.setPeriod(summary("day", Day, at(56)), at(1));
        expect((await journalItems.periodLines("day", Day, Day))[0]?.stale).toBe(true);
        await journalItems.setPeriod(summary("day", Day, at(57)), at(55));
        expect((await journalItems.periodLines("day", Day, Day))[0]?.stale).toBe(false);
        // A period with no item in it is never stale.
        await journalItems.setPeriod(summary("month", "2026-09", at(1)), 0);
        expect((await journalItems.periodLines("month", "2026-09", "2026-09"))[0]?.stale).toBe(false);
      });
    });

    it("marks the summaries of the day and of the week, month and year it falls in stale when an item is added or updated, and no others", async () => {
      await withStore(async ({ journalItems }) => {
        const first = written(await journalItems.add(item(1)));
        const nextWeek = "2026-10-19";
        await journalItems.setPeriod(summary("day", Day, at(10)), at(1));
        await journalItems.setPeriod(summary("week", Monday, at(10)), at(1));
        await journalItems.setPeriod(summary("month", "2026-10", at(10)), at(1));
        await journalItems.setPeriod(summary("year", "2026", at(10)), at(1));
        await journalItems.setPeriod(summary("day", "2026-10-15", at(10, 15)), 0);
        await journalItems.setPeriod(summary("week", nextWeek, at(10, 19)), 0);
        await journalItems.setPeriod(summary("month", "2026-09", at(10)), 0);
        const stale = async () =>
          (await Promise.all((["day", "week", "month", "year"] as const).map((kind) => journalItems.periodLines(kind, "2025-01-01", "2027-12-31"))))
            .flat()
            .filter((line) => line.stale)
            .map((line) => `${line.kind}:${line.key}`);
        expect(await stale()).toEqual([]);
        await journalItems.add(item(2, { at: at(2) }));
        expect(await stale()).toEqual(["day:2026-10-16", "week:2026-10-12", "month:2026-10", "year:2026"]);
        for (const [kind, key] of [
          ["day", Day],
          ["week", Monday],
          ["month", "2026-10"],
          ["year", "2026"],
        ] as const) {
          await journalItems.setPeriod(summary(kind, key, at(20)), at(2));
        }
        expect(await stale()).toEqual([]);
        await journalItems.update(first.id, { ask: "Book the dentist 1", state: "failed", n: 1 }, at(30));
        expect(await stale()).toEqual(["day:2026-10-16", "week:2026-10-12", "month:2026-10", "year:2026"]);
      });
    });

    it("marks the covering summaries stale on request, and says which it marked", async () => {
      await withStore(async ({ journalItems }) => {
        await journalItems.setPeriod(summary("day", Day, at(10)), 0);
        await journalItems.setPeriod(summary("year", "2026", at(10)), 0);
        await journalItems.setPeriod(summary("month", "2026-09", at(10)), 0);
        const marked = await journalItems.markStale(Day);
        expect(marked.map((line) => `${line.kind}:${line.key}`).sort()).toEqual(["day:2026-10-16", "year:2026"]);
        expect(marked.every((line) => line.stale)).toBe(true);
        expect(await journalItems.markStale("2027-03-03")).toEqual([]);
        expect(await journalItems.periodLines("month", "2026-09", "2026-09")).toEqual([{ kind: "month", key: "2026-09", at: at(10), stale: false }]);
      });
    });

    it("takes a thread's items with the thread, and the summaries made from them, and writes none for it afterwards", async () => {
      await withStore(async ({ journalItems, transcript }) => {
        await transcript.admit(person(1, { thread: "side-1" }), 1000);
        await journalItems.add(item(1, { thread: "side-1" }));
        await journalItems.add(item(2, { thread: "side-2" }));
        await journalItems.add(item(3));
        await journalItems.add(item(4, { day: "2026-03-03", at: at(4, 3) }));
        await journalItems.setPeriod(summary("day", Day, at(10)), at(3));
        await journalItems.setPeriod(summary("week", Monday, at(10)), at(3));
        await journalItems.setPeriod(summary("month", "2026-10", at(10)), at(3));
        await journalItems.setPeriod(summary("year", "2026", at(10)), at(3));
        await journalItems.setPeriod(summary("day", "2026-03-03", at(10, 3)), 0);
        await journalItems.setPeriod(summary("month", "2026-03", at(10, 3)), 0);
        await transcript.erase("side-1", 5000);
        expect((await journalItems.forDay(Day)).items.map((one) => one.id)).toEqual(["i2", "i3"]);
        expect(await journalItems.get("i1")).toBeUndefined();
        expect(await journalItems.counts(Day, Day)).toEqual([{ day: Day, count: 2, groups: { chat: 2 } }]);
        // Every summary that covers the erased item's day went, so its words are in none; the other days' stay.
        expect(await journalItems.period("day", Day)).toBeUndefined();
        expect(await journalItems.period("week", Monday)).toBeUndefined();
        expect(await journalItems.period("month", "2026-10")).toBeUndefined();
        expect(await journalItems.period("year", "2026")).toBeUndefined();
        expect(await journalItems.period("day", "2026-03-03")).toMatchObject({ key: "2026-03-03" });
        expect(await journalItems.period("month", "2026-03")).toMatchObject({ key: "2026-03" });
        expect((await journalItems.add(item(5, { thread: "side-1" }))).outcome).toBe("full");
        expect(written(await journalItems.add(item(5, { thread: "side-2" }))).id).toBe("i5");
        expect(await journalItems.update("i1", { ask: "Gone", state: "done", n: 1 }, at(6))).toBeUndefined();
      });
    });

    it("keeps the units an item was read from and whether a pass may replace it, sealed with it, and leaves both as they are when it is updated", async () => {
      await withStore(async ({ journalItems }) => {
        const first = written(await journalItems.add(item(1, { from: ["thread:main:7", "task:abc"], keep: true })));
        expect(first).toMatchObject({ from: ["thread:main:7", "task:abc"], keep: true });
        const plain = written(await journalItems.add(item(2)));
        expect(plain.from).toBeUndefined();
        expect(plain.keep).toBeUndefined();
        const updated = await journalItems.update(first.id, { ask: "Book the dentist 1", state: "failed", n: 2 }, at(30));
        expect(updated).toMatchObject({ from: ["thread:main:7", "task:abc"], keep: true, state: "failed" });
        expect(await journalItems.get(first.id)).toEqual(updated);
        expect((await journalItems.forDay(Day)).items.map((one) => [one.id, one.keep, one.from?.length])).toEqual([
          ["i1", true, 2],
          ["i2", undefined, undefined],
        ]);
        await expect(journalItems.add(item(3, { from: Array.from({ length: 13 }, (_, n) => `u${n}`) }))).rejects.toThrow(TypeError);
        await expect(journalItems.add(item(3, { from: ["x".repeat(81)] }))).rejects.toThrow(TypeError);
        await expect(journalItems.add(item(3, { from: [""] }))).rejects.toThrow(TypeError);
        await expect(journalItems.add(item(3, { keep: false as never }))).rejects.toThrow(TypeError);
        expect(
          written(await journalItems.add(item(3, { from: Array.from({ length: 12 }, (_, n) => "y".repeat(80) + n).map((key) => key.slice(0, 80)) }))).from,
        ).toHaveLength(12);
      });
    });

    it("removes the items it is given, marks the summaries of their days stale, and says how many went", async () => {
      await withStore(async ({ journalItems }) => {
        await journalItems.add(item(1));
        await journalItems.add(item(2));
        await journalItems.add(item(3, { day: "2026-10-17", at: at(3, 17) }));
        await journalItems.add(item(4, { day: "2026-03-03", at: at(4, 3) }));
        await journalItems.setPeriod(summary("day", Day, at(10)), at(3));
        await journalItems.setPeriod(summary("week", Monday, at(10)), at(3, 17));
        await journalItems.setPeriod(summary("month", "2026-10", at(10)), at(3, 17));
        await journalItems.setPeriod(summary("day", "2026-10-17", at(10, 17)), at(3, 17));
        await journalItems.setPeriod(summary("day", "2026-03-03", at(10, 3)), at(4, 3));
        expect(await journalItems.remove(["i1", "i2", "i9", "i2", "not-an-id"])).toBe(2);
        expect((await journalItems.forDay(Day)).items).toEqual([]);
        expect((await journalItems.forDay("2026-10-17")).items.map((one) => one.id)).toEqual(["i3"]);
        const stale = async (kind: PeriodKind) =>
          (await journalItems.periodLines(kind, "2026-01-01", "2026-12-31")).filter((line) => line.stale).map((line) => line.key);
        expect(await stale("day")).toEqual([Day]);
        expect(await stale("week")).toEqual([Monday]);
        expect(await stale("month")).toEqual(["2026-10"]);
        expect(await journalItems.remove(["i1"])).toBe(0);
        expect(await journalItems.remove([])).toBe(0);
        expect(await journalItems.counts("2026-01-01", "2026-12-31")).toEqual([
          { day: "2026-03-03", count: 1, groups: { chat: 1 } },
          { day: "2026-10-17", count: 1, groups: { chat: 1 } },
        ]);
        // A number is never given again.
        expect(written(await journalItems.add(item(5))).id).toBe("i5");
      });
    });

    it("keeps every unit and thread an item was read from, and takes the item with any of those threads, saying which days were merged with other work", async () => {
      await withStore(async ({ journalItems, transcript }) => {
        const merged = written(
          await journalItems.add(
            item(1, {
              scope: "day",
              window: { from: at(0), to: at(23) },
              threads: ["side-1", "side-2"],
              reads: [
                { unit: "chat:side-1", thread: "side-1", lo: 3, hi: 9 },
                { unit: "chat:side-2", thread: "side-2", lo: 12, hi: 12 },
                { unit: "chat:main", lo: 20, hi: 31 },
              ],
            }),
          ),
        );
        expect(merged.reads).toEqual([
          { unit: "chat:side-1", thread: "side-1", lo: 3, hi: 9 },
          { unit: "chat:side-2", thread: "side-2", lo: 12, hi: 12 },
          { unit: "chat:main", lo: 20, hi: 31 },
        ]);
        // an update widens what it rests on, by unit and thread
        const grown = await journalItems.update(merged.id, { ask: "Book the dentist 1", state: "done", n: 1 }, at(30), [
          { unit: "chat:side-1", thread: "side-1", lo: 10, hi: 14 },
        ]);
        expect(grown?.reads?.find((read) => read.unit === "chat:side-1")).toEqual({ unit: "chat:side-1", thread: "side-1", lo: 3, hi: 14 });
        expect(await journalItems.get(merged.id)).toEqual(grown);
        await journalItems.add(item(2, { unit: "chat:side-3", thread: "side-3", reads: [{ unit: "chat:side-3", thread: "side-3", lo: 1, hi: 4 }] }));
        await journalItems.add(item(3, { day: "2026-10-17", at: at(3, 17), reads: [{ unit: "chat:main", lo: 40, hi: 41 }] }));
        await journalItems.setPeriod(summary("day", Day, at(10)), at(3));
        await journalItems.setPeriod(summary("day", "2026-10-17", at(10, 17)), at(3, 17));
        // the second thread of a merged item takes it, though its own thread is another; the day it fell in is read again, being merged with other work
        const second = await transcript.erase("side-2", 5000);
        expect(second.journalDays).toEqual([Day]);
        expect(await journalItems.get(merged.id)).toBeUndefined();
        // and the day is owed one pass again, a day's: nothing else is owed
        expect(await journalItems.rebuilds()).toEqual([{ day: Day, unit: "" }]);
        expect(await journalItems.period("day", Day)).toBeUndefined();
        expect(await journalItems.period("day", "2026-10-17")).toBeDefined();
        // an item that rested on that thread alone leaves its day pass nothing to read of it, but the day lost an item
        const third = await transcript.erase("side-3", 6000);
        expect(third.journalDays).toEqual([Day]);
        expect((await journalItems.forDay(Day)).items).toEqual([]);
        // and nothing is written that rests on an erased thread, whichever of its reads it is
        expect((await journalItems.add(item(4, { reads: [{ unit: "chat:side-2", thread: "side-2", lo: 1, hi: 1 }] }))).outcome).toBe("full");
        await expect(journalItems.add(item(4, { reads: [{ unit: "chat:main", lo: 5, hi: 2 }] }))).rejects.toThrow(TypeError);
        await expect(journalItems.add(item(4, { reads: [{ unit: "", lo: 1, hi: 2 }] }))).rejects.toThrow(TypeError);
        await expect(journalItems.add(item(4, { reads: [{ unit: "chat:x", thread: "bad thread", lo: 1, hi: 2 }] }))).rejects.toThrow(TypeError);
      });
    });

    it("takes the items that rest on a conversation the log of erasures names, and the summaries over their days, as older code's erasure leaves them", async () => {
      await withStore(async ({ journalItems, eraseUnseen }) => {
        if (eraseUnseen === undefined) {
          throw new Error("this store's opener cannot log an erasure of older code");
        }
        const side = { unit: "chat:side-1", lo: 1, hi: 3 };
        await journalItems.add(item(1));
        await journalItems.add(item(2, { unit: "chat:side-1", thread: "side-1", reads: [side] }));
        await journalItems.add(
          item(3, {
            scope: "day",
            window: { from: at(0, 17), to: at(23, 17) },
            day: "2026-10-17",
            at: at(3, 17),
            threads: ["side-1", "main"],
            reads: [side, { unit: "chat:main", lo: 5, hi: 9 }],
          }),
        );
        await journalItems.add(item(4, { day: "2026-10-18", at: at(4, 18) }));
        for (const [kind, key, day] of [
          ["day", Day, 16],
          ["day", "2026-10-17", 17],
          ["day", "2026-10-18", 18],
          ["week", Monday, 18],
          ["month", "2026-10", 18],
        ] as const) {
          await journalItems.setPeriod(summary(kind, key, at(10, day)), at(4, day));
        }
        // nothing is taken while the log says nothing
        expect(await journalItems.eraseOrphans()).toEqual({ days: [] });
        expect(await journalItems.seqs()).toEqual([1, 2, 3, 4]);
        eraseUnseen("side-1", at(30, 18));
        const taken = await journalItems.eraseOrphans();
        expect([...taken.days].sort()).toEqual([Day, "2026-10-17"]);
        // the day that also rested on the main conversation is owed a day pass again; the erased conversation's own unit is owed nothing, so it is not written again
        const owed = await journalItems.rebuilds();
        expect(owed.map((row) => `${row.day}:${row.unit}`)).toEqual(["2026-10-17:"]);
        expect((await journalItems.forDay(Day)).items.map((one) => one.ask)).toEqual(["Book the dentist 1"]);
        expect((await journalItems.forDay("2026-10-17")).items).toEqual([]);
        expect((await journalItems.forDay("2026-10-18")).items).toHaveLength(1);
        // the summaries over the days that lost items go, the others stay
        for (const [kind, key] of [
          ["day", Day],
          ["day", "2026-10-17"],
          ["week", Monday],
          ["month", "2026-10"],
        ] as const) {
          expect(await journalItems.period(kind, key)).toBeUndefined();
        }
        expect(await journalItems.period("day", "2026-10-18")).toBeDefined();
        expect(await journalItems.eraseOrphans()).toEqual({ days: [] });
        // and what the log names is not written again
        expect((await journalItems.add(item(5, { unit: "chat:side-1", thread: "side-1", reads: [side] }))).outcome).toBe("full");
      });
    });

    it("withdraws what rests on a deleted message in the step that deletes it, with no pass to ask, and owes the conversation from where the item began", async () => {
      await withStore(async ({ journalItems, transcript }) => {
        await transcript.admit(person(1), at(1));
        await transcript.commit(sylo(1), at(2));
        await transcript.admit(person(2), at(3));
        await transcript.admit(person(3, { thread: "side-1" }), at(4));
        await journalItems.add(item(1, { unit: "chat:main", reads: [{ unit: "chat:main", lo: 1, hi: 2 }] }));
        await journalItems.add(item(2, { unit: "chat:main", reads: [{ unit: "chat:main", lo: 3, hi: 3 }] }));
        // the same numbers in another conversation: the message is not theirs
        await journalItems.add(item(3, { unit: "chat:side-1", thread: "side-1", reads: [{ unit: "chat:side-1", thread: "side-1", lo: 1, hi: 2 }] }));
        await journalItems.setPeriod(summary("day", Day, at(10)), at(3));
        const deleted = await transcript.deleteMessage(2, at(5));
        expect(deleted).toMatchObject({ created: true, journalDays: [Day] });
        expect((await journalItems.forDay(Day)).items.map((one) => one.id)).toEqual(["i2", "i3"]);
        expect(await journalItems.period("day", Day)).toBeUndefined();
        expect(await journalItems.rebuilds()).toEqual([{ day: Day, unit: "chat:main", after: 0 }]);
        // a repeat finds nothing more to take
        expect(await transcript.deleteMessage(2, at(6))).toMatchObject({ created: false });
        expect((await journalItems.forDay(Day)).items.map((one) => one.id)).toEqual(["i2", "i3"]);
      });
    });

    it("settles only the rebuild row it drained: one a later withdrawal put again with a smaller start is still owed", async () => {
      await withStore(async ({ journalItems, transcript }) => {
        await transcript.admit(person(1), at(1));
        await transcript.admit(person(2), at(2));
        await transcript.admit(person(3), at(3));
        await journalItems.add(item(1, { unit: "chat:main", reads: [{ unit: "chat:main", lo: 1, hi: 1 }] }));
        await journalItems.add(item(2, { unit: "chat:main", reads: [{ unit: "chat:main", lo: 3, hi: 3 }] }));
        await transcript.deleteMessage(3, at(5));
        const drained = await journalItems.rebuilds();
        expect(drained).toEqual([{ day: Day, unit: "chat:main", after: 2 }]);
        // while the drain is between reading the rows and settling them
        await transcript.deleteMessage(1, at(6));
        await journalItems.settleRebuilds(drained, []);
        expect(await journalItems.rebuilds()).toEqual([{ day: Day, unit: "chat:main", after: 0 }]);
        // the row as drained is settled
        await journalItems.settleRebuilds(await journalItems.rebuilds(), []);
        expect(await journalItems.rebuilds()).toEqual([]);
      });
    });

    it("deletes the message and withdraws its items as one: a withdrawal that fails leaves both", async () => {
      await withStore(async ({ journalItems, transcript }) => {
        await transcript.admit(person(1), at(1));
        await journalItems.add(item(1, { unit: "chat:main", reads: [{ unit: "chat:main", lo: 1, hi: 1 }] }));
        const held = transcript as unknown as { items: { withdrawNow: (...given: unknown[]) => unknown } };
        const real = held.items.withdrawNow;
        held.items.withdrawNow = () => {
          throw new Error("the withdrawal failed");
        };
        try {
          await expect((async () => transcript.deleteMessage(1, at(5)))()).rejects.toThrow("the withdrawal failed");
        } finally {
          held.items.withdrawNow = real;
        }
        expect((await transcript.latest(0, 10)).map((message) => message.seq)).toEqual([1]);
        expect((await journalItems.forDay(Day)).items.map((one) => one.id)).toEqual(["i1"]);
        expect(await journalItems.rebuilds()).toEqual([]);
        expect(await transcript.deletions(0)).toEqual([]);
      });
    });

    it("refuses an item that rests on more than twelve reads, or on two conversations as a unit's, and writes nothing", async () => {
      await withStore(async ({ journalItems }) => {
        const reads = Array.from({ length: 13 }, (_, k) => ({ unit: `run:r${k}`, lo: 1, hi: 1 }));
        await expect(journalItems.add(item(1, { unit: "routine:r:1", reads }))).rejects.toThrow(TypeError);
        const twelve = reads.slice(0, 12);
        const kept = written(await journalItems.add(item(1, { unit: "routine:r:1", reads: twelve })));
        await expect(
          journalItems.update(kept.id, { ask: "Book the dentist 1", state: "done", n: 2 }, at(9), [{ unit: "run:other", lo: 1, hi: 1 }]),
        ).rejects.toThrow(TypeError);
        expect((await journalItems.get(kept.id))?.reads).toHaveLength(12);
        expect((await journalItems.get(kept.id))?.n).toBe(1);
        await expect(
          journalItems.add(
            item(2, {
              reads: [
                { unit: "chat:side-1", thread: "side-1", lo: 1, hi: 1 },
                { unit: "chat:side-2", thread: "side-2", lo: 1, hi: 1 },
              ],
            }),
          ),
        ).rejects.toThrow(TypeError);
        await expect(journalItems.add({ ...item(3), scope: undefined } as unknown as NewItem)).rejects.toThrow(TypeError);
        expect((await journalItems.forDay(Day)).items.map((one) => one.id)).toEqual([kept.id]);
      });
    });

    it("withdraws items as an erasure takes them: the items go and so do the summaries over their days, not only marked stale", async () => {
      await withStore(async ({ journalItems }) => {
        await journalItems.add(item(1));
        await journalItems.add(item(2));
        await journalItems.add(item(3, { day: "2026-03-03", at: at(4, 3) }));
        await journalItems.setPeriod(summary("day", Day, at(10)), at(3));
        await journalItems.setPeriod(summary("week", Monday, at(10)), at(3));
        await journalItems.setPeriod(summary("month", "2026-10", at(10)), at(3));
        await journalItems.setPeriod(summary("year", "2026", at(10)), at(3));
        await journalItems.setPeriod(summary("day", "2026-03-03", at(10, 3)), at(4, 3));
        expect(await journalItems.withdraw({ kind: "items", ids: ["i1", "i9", "i1", "nope"] })).toEqual({ gone: 1, days: [Day] });
        expect((await journalItems.forDay(Day)).items.map((one) => one.id)).toEqual(["i2"]);
        for (const [kind, key] of [
          ["day", Day],
          ["week", Monday],
          ["month", "2026-10"],
          ["year", "2026"],
        ] as const) {
          expect(await journalItems.period(kind, key)).toBeUndefined();
        }
        expect(await journalItems.period("day", "2026-03-03")).toBeDefined();
        expect((await journalItems.withdraw({ kind: "items", ids: [] })).gone).toBe(0);
      });
    });

    it("takes the items of a thread with no message left, when it is erased", async () => {
      await withStore(async ({ journalItems, transcript }) => {
        await journalItems.add(item(1, { thread: "side-3" }));
        const erased = await transcript.erase("side-3", 5000);
        expect(erased.created).toBe(true);
        expect(await journalItems.isEmpty()).toBe(true);
        expect((await transcript.erase("side-3", 6000)).created).toBe(false);
      });
    });

    it("lets go of items after 400 days, and of a summary once its whole span is past that", async () => {
      await withStore(async ({ journalItems }) => {
        const now = Date.UTC(2026, 9, 16, 12);
        const dayOf = (days: number) => new Date(now - days * 86_400_000).toISOString().slice(0, 10);
        const old = dayOf(401);
        const kept = dayOf(399);
        await journalItems.add(item(1, { day: old, at: now - 401 * 86_400_000 }));
        await journalItems.add(item(2, { day: kept, at: now - 399 * 86_400_000 }));
        await journalItems.setPeriod(summary("day", old, 1), 0);
        await journalItems.setPeriod(summary("day", kept, 2), 0);
        await journalItems.setPeriod(summary("year", "2024", 3), 0);
        await journalItems.setPeriod(summary("year", "2026", 4), 0);
        expect(await journalItems.prune(now)).toBe(1);
        expect((await journalItems.forDay(old)).items).toEqual([]);
        expect((await journalItems.forDay(kept)).items).toHaveLength(1);
        expect(await journalItems.period("day", old)).toBeUndefined();
        expect(await journalItems.period("day", kept)).toBeDefined();
        expect(await journalItems.period("year", "2024")).toBeUndefined();
        expect(await journalItems.period("year", "2026")).toBeDefined();
        expect(await journalItems.prune(now)).toBe(0);
        expect(written(await journalItems.add(item(3))).id).toBe("i3");
      });
    });
  });

  describe(`${name}: the feed's pictures`, () => {
    const day = 24 * 60 * 60_000;
    const now = Date.UTC(2026, 9, 1, 12);

    it("keeps a post's pictures by id and by post, oldest first, and counts those kept since a time", async () => {
      await withStore(async ({ feed }) => {
        await feed.put(feedPost(1));
        await feed.put(feedPost(2));
        await feed.putMedia(feedMedia(1, 2));
        await feed.putMedia(feedMedia(1, 1));
        await feed.putMedia(feedMedia(2, 1));
        expect((await feed.getMedia(feedMedia(1, 1).id))?.bytes).toEqual(feedMedia(1, 1).bytes);
        expect(await feed.getMedia(feedMedia(1, 1).id)).toEqual(feedMedia(1, 1));
        expect((await feed.listMedia(feedPost(1).id)).map((each) => each.id)).toEqual([feedMedia(1, 1).id, feedMedia(1, 2).id]);
        expect((await feed.listMedia(feedPost(2).id)).map((each) => each.id)).toEqual([feedMedia(2, 1).id]);
        expect(await feed.getMedia(feedMedia(9, 9).id)).toBeUndefined();
        expect(await feed.listMedia(feedPost(9).id)).toEqual([]);
        expect(await feed.countMedia(Date.UTC(2026, 9, 1, 7, 0))).toBe(3);
        expect(await feed.countMedia(Date.UTC(2026, 9, 1, 7, 2))).toBe(1);
        expect(await feed.countMedia(Date.UTC(2026, 9, 2))).toBe(0);
        // Kept again under its id, it is the one picture.
        await feed.putMedia(feedMedia(1, 1, {}, 3500));
        expect((await feed.listMedia(feedPost(1).id)).map((each) => each.bytes.length)).toEqual([3500, 3000]);
      });
    });

    it("removes the pictures of one post and no other's", async () => {
      await withStore(async ({ feed }) => {
        await feed.put(feedPost(1));
        await feed.put(feedPost(2));
        await feed.putMedia(feedMedia(1, 1));
        await feed.putMedia(feedMedia(1, 2));
        await feed.putMedia(feedMedia(2, 1));
        expect(await feed.removeMedia(feedPost(1).id)).toBe(2);
        expect(await feed.removeMedia(feedPost(1).id)).toBe(0);
        expect(await feed.listMedia(feedPost(1).id)).toEqual([]);
        expect(await feed.listMedia(feedPost(2).id)).toHaveLength(1);
        expect(await feed.getMedia(feedMedia(1, 1).id)).toBeUndefined();
      });
    });

    it("refuses a picture that is not a ulid-named WebP of at most 160 KiB, and keeps nothing of it", async () => {
      await withStore(async ({ feed }) => {
        const good = feedMedia(1, 1);
        const refused: FeedMedia[] = [
          { ...good, id: "not-a-ulid" },
          { ...good, post: "x" },
          { ...good, type: "image/png" as "image/webp" },
          { ...good, v: 2 as 1 },
          { ...good, bytes: new Uint8Array(0) },
          { ...good, bytes: feedMedia(1, 1, {}, 160 * 1024 + 1).bytes },
          { ...good, bytes: new TextEncoder().encode("<svg xmlns='http://www.w3.org/2000/svg'></svg>") },
          { ...good, at: "yesterday" },
        ];
        for (const media of refused) {
          await expect(feed.putMedia(media)).rejects.toThrow(FeedRefused);
        }
        expect(await feed.countMedia(0)).toBe(0);
        await feed.putMedia(feedMedia(1, 1, {}, 160 * 1024));
        expect(await feed.countMedia(0)).toBe(1);
      });
    });

    it("lets a post's pictures go with the post when it expires, is trimmed or its tombstone ends, and not before", async () => {
      await withStore(async ({ feed }) => {
        await feed.put(feedPost(1, { createdAt: new Date(now - 100 * day).toISOString() }));
        await feed.put(feedPost(2, { createdAt: new Date(now - 10 * day).toISOString() }));
        await feed.put(feedPost(3, { createdAt: new Date(now - 10 * day).toISOString(), deletedAt: new Date(now - 31 * day).toISOString() }));
        await feed.put(feedPost(4, { createdAt: new Date(now - 10 * day).toISOString(), deletedAt: new Date(now - 29 * day).toISOString() }));
        const recent = new Date(now - 2 * day).toISOString();
        for (const post of [1, 2, 3, 4]) {
          await feed.putMedia(feedMedia(post, 1, { at: recent }));
        }
        expect(await feed.prune(now)).toBe(2);
        // The expired post and the ended tombstone are gone with their pictures; a live post keeps its own; a tombstone still within its days
        // keeps its post's pictures, so an Undo brings them back.
        expect((await feed.listMedia(feedPost(1).id)).length).toBe(0);
        expect((await feed.listMedia(feedPost(2).id)).length).toBe(1);
        expect((await feed.listMedia(feedPost(3).id)).length).toBe(0);
        expect((await feed.listMedia(feedPost(4).id)).length).toBe(1);
      });
    });

    it("lets a tombstone's pictures go at 30 days, though the tombstone stays: whichever comes first, 30 days or the post", async () => {
      await withStore(async ({ feed }) => {
        await feed.put(feedPost(5, { createdAt: new Date(now - 35 * day).toISOString(), deletedAt: new Date(now - 5 * day).toISOString() }));
        await feed.putMedia(feedMedia(5, 1, { at: new Date(now - 35 * day).toISOString() }));
        await feed.putMedia(feedMedia(5, 2, { at: new Date(now - 10 * day).toISOString() }));
        await feed.prune(now);
        expect((await feed.listMedia(feedPost(5).id)).map((each) => each.id)).toEqual([feedMedia(5, 2).id]);
        expect((await feed.get(feedPost(5).id))?.deletedAt).toBeDefined();
      });
    });

    it("lets a picture go 30 days after it was kept, though its post stays", async () => {
      await withStore(async ({ feed }) => {
        await feed.put(feedPost(2, { createdAt: new Date(now - 40 * day).toISOString() }));
        await feed.putMedia(feedMedia(2, 1, { at: new Date(now - 30 * day).toISOString() }));
        await feed.putMedia(feedMedia(2, 2, { at: new Date(now - 30 * day + 1).toISOString() }));
        expect(await feed.prune(now)).toBe(0);
        expect((await feed.listMedia(feedPost(2).id)).map((each) => each.id)).toEqual([feedMedia(2, 2).id]);
        expect((await feed.get(feedPost(2).id))?.title).toBe("Headline 2");
      });
    });

    it("lets go of a picture whose post is not kept", async () => {
      await withStore(async ({ feed }) => {
        await feed.put(feedPost(2));
        await feed.putMedia(feedMedia(2, 1, { at: new Date(now).toISOString() }));
        await feed.putMedia(feedMedia(7, 1, { at: new Date(now).toISOString() }));
        await feed.prune(now);
        expect((await feed.listMedia(feedPost(2).id)).length).toBe(1);
        expect(await feed.getMedia(feedMedia(7, 1).id)).toBeUndefined();
      });
    });

    it("lets a picture go when its post falls outside the newest 300", async () => {
      await withStore(async ({ feed }) => {
        // 301 posts, the first the oldest: 300 are kept.
        for (let n = 1; n <= 301; n++) {
          await feed.put(feedPost(1, { createdAt: new Date(now - 1000 * (400 - n)).toISOString(), id: String(n).padStart(26, "0") }));
        }
        const oldest = String(1).padStart(26, "0");
        const newest = String(301).padStart(26, "0");
        await feed.putMedia({ ...feedMedia(1, 1), post: oldest, at: new Date(now).toISOString() });
        await feed.putMedia({ ...feedMedia(1, 2), post: newest, at: new Date(now).toISOString() });
        expect(await feed.prune(now)).toBe(1);
        expect(await feed.listMedia(oldest)).toEqual([]);
        expect(await feed.listMedia(newest)).toHaveLength(1);
      });
    });
  });

  describe(`${name}: the documents your Sylo writes`, () => {
    const docId = (n: number) => `D${String(n).padStart(21, "0")}`;
    const at = Date.UTC(2026, 9, 16, 9);
    const make = (n: number, extra: Partial<Parameters<ArtifactStore["create"]>[0]> = {}) => ({
      id: docId(n),
      title: `Report ${n}`,
      text: `# Report ${n}\n\nThe **short** answer is [here](https://example.com/${n}).\n`,
      state: "ready" as const,
      now: at + n * 1000,
      outside: false,
      ...extra,
    });

    it("keeps a document with its body apart, and answers its reference and its body", async () => {
      await withStore(async ({ artifacts }) => {
        const ref = await artifacts.create(make(1, { runId: "run-1", thread: "side-1" }));
        expect(ref).toEqual({
          id: docId(1),
          kind: "document",
          format: "md",
          title: "Report 1",
          version: 1,
          state: "ready",
          excerpt: "# Report 1\n\nThe **short** answer is [here](https://example.com/1).",
          bytes: make(1).text.length,
          at: new Date(at + 1000).toISOString(),
          changedAt: new Date(at + 1000).toISOString(),
          kept: false,
          runId: "run-1",
          thread: "side-1",
        });
        expect(await artifacts.get(docId(1))).toEqual({ ref, text: make(1).text });
        expect(await artifacts.get(docId(2))).toBeUndefined();
        expect(await artifacts.usage()).toEqual({ count: 1, bytes: make(1).text.length });
        await expect(artifacts.create(make(1))).rejects.toMatchObject({ code: "invalid" });
      });
    });

    it("keeps a picture as an item of its own kind, its size for an excerpt, through a change of state and a keep", async () => {
      await withStore(async ({ artifacts }) => {
        const body = btoa("webp bytes");
        const ref = await artifacts.create(make(1, { title: "A hedgehog", text: body, picture: { width: 1024, height: 768 } }));
        expect(ref).toMatchObject({
          id: docId(1),
          kind: "picture",
          format: "webp",
          title: "A hedgehog",
          excerpt: "1024x768",
          bytes: body.length,
          state: "ready",
        });
        expect((await artifacts.get(docId(1)))?.text).toBe(body);
        const kept = await artifacts.keep(docId(1), true);
        expect(kept).toMatchObject({ kind: "picture", format: "webp", kept: true });
        const renamed = await artifacts.revise(docId(1), { title: "A hedgehog at night" }, 1, at + 9000);
        expect(renamed).toMatchObject({ kind: "picture", format: "webp", title: "A hedgehog at night", excerpt: "1024x768", version: 2 });
        expect((await artifacts.list({ limit: 5 })).map((each) => each.kind)).toEqual(["picture"]);
        const document = await artifacts.create(make(2));
        expect(document).toMatchObject({ kind: "document", format: "md" });
      });
    });

    it("turns a line break into a line feed, and refuses a body or title the checks refuse", async () => {
      await withStore(async ({ artifacts }) => {
        const ref = await artifacts.create(make(1, { text: "one\r\ntwo\r" }));
        expect((await artifacts.get(ref.id))?.text).toBe("one\ntwo\n");
        await expect(artifacts.create(make(2, { text: "bell \u0007" }))).rejects.toMatchObject({ code: "invalid" });
        await expect(artifacts.create(make(3, { text: "lone \ud800" }))).rejects.toMatchObject({ code: "invalid" });
        await expect(artifacts.create(make(4, { title: " \n " }))).rejects.toMatchObject({ code: "invalid" });
        await expect(artifacts.create(make(5, { text: "x".repeat(MAX_ARTIFACT_BYTES + 1) }))).rejects.toMatchObject({ code: "too_large" });
        expect((await artifacts.create(make(6, { text: "x".repeat(MAX_ARTIFACT_BYTES) }))).bytes).toBe(MAX_ARTIFACT_BYTES);
        expect((await artifacts.create(make(7, { title: `  a\n b ${"c".repeat(200)} ` }))).title).toBe(`a b ${"c".repeat(115)}…`);
        expect((await artifacts.usage()).count).toBe(3);
      });
    });

    it("raises the version with each change of title, body or state, and not with a change of none", async () => {
      await withStore(async ({ artifacts }) => {
        await artifacts.create(make(1, { state: "writing" }));
        const grown = await artifacts.revise(docId(1), { text: "# Longer\n\nMore words." }, 1, at + 5000);
        expect(grown).toMatchObject({
          version: 2,
          state: "writing",
          bytes: 21,
          excerpt: "# Longer\n\nMore words.",
          changedAt: new Date(at + 5000).toISOString(),
        });
        expect(await artifacts.revise(docId(1), { text: "# Longer\n\nMore words." }, 2, at + 6000)).toMatchObject({ version: 2 });
        expect(await artifacts.revise(docId(1), { state: "ready" }, 2, at + 7000)).toMatchObject({
          version: 3,
          state: "ready",
          excerpt: "# Longer\n\nMore words.",
        });
        expect(await artifacts.revise(docId(1), { title: "Renamed" }, 3, at + 8000)).toMatchObject({ version: 4, title: "Renamed" });
        expect((await artifacts.get(docId(1)))?.text).toBe("# Longer\n\nMore words.");
        await expect(artifacts.revise(docId(1), { text: "x" }, 1, at + 9000)).rejects.toMatchObject({ code: "stale" });
        await expect(artifacts.revise(docId(1), { title: "\n" }, 4, at + 9000)).rejects.toBeInstanceOf(ArtifactRefused);
        expect(await artifacts.revise(docId(9), { text: "x" }, 1, at)).toBeUndefined();
        expect((await artifacts.get(docId(1)))?.ref.version).toBe(4);
      });
    });

    it("lists newest change first, a page at a time", async () => {
      await withStore(async ({ artifacts }) => {
        for (const n of [1, 2, 3, 4]) {
          await artifacts.create(make(n));
        }
        await artifacts.revise(docId(1), { title: "Touched" }, 1, at + 60_000);
        const page = await artifacts.list({ limit: 3 });
        expect(page.map((ref) => ref.id)).toEqual([docId(1), docId(4), docId(3)]);
        const last = page[2] as (typeof page)[number];
        const next = await artifacts.list({ limit: 3, before: { changedAt: Date.parse(last.changedAt), id: last.id } });
        expect(next.map((ref) => ref.id)).toEqual([docId(2)]);
      });
    });

    it("hangs a document under one message, once, and finds the documents of messages", async () => {
      await withStore(async ({ artifacts }) => {
        await artifacts.create(make(1));
        await artifacts.create(make(2));
        await artifacts.create(make(3));
        expect((await artifacts.attach([docId(1), docId(2)], 7)).map((ref) => ref.seq)).toEqual([7, 7]);
        expect(await artifacts.attach([docId(1), docId(3), docId(8)], 9)).toMatchObject([{ id: docId(3), seq: 9 }]);
        const found = await artifacts.forMessages([7, 8, 9]);
        expect([...found.keys()]).toEqual([7, 9]);
        expect((found.get(7) ?? []).map((ref) => ref.id)).toEqual([docId(2), docId(1)]);
      });
    });

    it("keeps a document apart from the rest, and lets none go for its age", async () => {
      await withStore(async ({ artifacts }) => {
        await artifacts.create(make(1));
        await artifacts.create(make(2));
        await artifacts.create(make(3, { state: "writing" }));
        expect(await artifacts.keep(docId(2), true)).toMatchObject({ kept: true, version: 1 });
        expect(await artifacts.keep(docId(8), true)).toBeUndefined();
        expect((await artifacts.list({ limit: 10 })).map((ref) => ref.id)).toEqual([docId(3), docId(2), docId(1)]);
        expect((await artifacts.refs([docId(1)]))[0]).toMatchObject({ kept: false });
        expect(await artifacts.keep(docId(2), false)).toMatchObject({ kept: false });
      });
    });

    it("finds the documents left writing before a time, however many newer ones there are", async () => {
      await withStore(async ({ artifacts }) => {
        await artifacts.create(make(1, { state: "writing" }));
        await artifacts.create(make(2, { state: "writing" }));
        await artifacts.create(make(3));
        for (let n = 4; n < 44; n += 1) {
          await artifacts.create(make(n));
        }
        expect((await artifacts.writingSince(at + 1000, 10)).map((ref) => ref.id)).toEqual([docId(1)]);
        expect((await artifacts.writingSince(at + 5000, 10)).map((ref) => ref.id)).toEqual([docId(1), docId(2)]);
        expect((await artifacts.writingSince(at + 5000, 1)).map((ref) => ref.id)).toEqual([docId(1)]);
        await artifacts.revise(docId(1), { state: "failed" }, 1, at + 9000);
        expect((await artifacts.writingSince(at + 5000, 10)).map((ref) => ref.id)).toEqual([docId(2)]);
      });
    });

    it("removes a document with its body", async () => {
      await withStore(async ({ artifacts }) => {
        await artifacts.create(make(1));
        expect(await artifacts.remove(docId(1))).toBe(true);
        expect(await artifacts.remove(docId(1))).toBe(false);
        expect(await artifacts.get(docId(1))).toBeUndefined();
        expect(await artifacts.usage()).toEqual({ count: 0, bytes: 0 });
      });
    });

    it("holds at most 600 documents and pictures and 256 MiB of body together, and says beforehand whether more would fit", async () => {
      await withStore(async ({ artifacts }) => {
        for (let n = 1; n <= MAX_ARTIFACTS; n++) {
          await artifacts.create(make(n, { text: "a" }));
        }
        await expect(artifacts.create(make(MAX_ARTIFACTS + 1))).rejects.toMatchObject({ code: "full" });
        expect(await artifacts.room(1, 1)).toBe(false);
        expect(await artifacts.remove(docId(1))).toBe(true);
        expect(await artifacts.room(1, 1)).toBe(true);
        expect(await artifacts.room(2, 2)).toBe(false);
        expect((await artifacts.create(make(MAX_ARTIFACTS + 1))).version).toBe(1);
      });
      await withStore(async ({ artifacts }) => {
        const big = "b".repeat(MAX_ARTIFACT_BYTES);
        const fits = MAX_ARTIFACTS_TOTAL_BYTES / MAX_ARTIFACT_BYTES;
        for (let n = 1; n <= fits; n++) {
          await artifacts.create(make(n, { text: big }));
        }
        await expect(artifacts.create(make(fits + 1, { text: "c" }))).rejects.toMatchObject({ code: "full" });
        expect(await artifacts.room(1, 1)).toBe(false);
        // Replacing a body with a smaller one gives room back; a larger one in a full store is refused.
        await expect(artifacts.revise(docId(1), { text: `${big}` }, 1, at)).resolves.toMatchObject({ version: 1 });
        await artifacts.revise(docId(1), { text: "short" }, 1, at + 1);
        expect((await artifacts.create(make(fits + 1, { text: "c" }))).version).toBe(1);
      });
    }, 120_000);

    it("takes a document's thread with an erased side thread, and says which", async () => {
      await withStore(async ({ artifacts, transcript }) => {
        await transcript.admit(person(1, { thread: "side-1" }), 1000);
        await artifacts.create(make(1, { thread: "side-1" }));
        await artifacts.create(make(2, { thread: "side-2" }));
        await artifacts.create(make(3));
        const erased = await transcript.erase("side-1", 5000);
        expect(erased.artifacts).toEqual([docId(1)]);
        expect((await artifacts.list({ limit: 10 })).map((ref) => ref.id)).toEqual([docId(3), docId(2)]);
        expect(await artifacts.get(docId(1))).toBeUndefined();
        // A thread with documents and no messages is erased the first time, and not again.
        await artifacts.create(make(4, { thread: "side-3" }));
        expect((await transcript.erase("side-3", 6000)).created).toBe(true);
        expect((await transcript.erase("side-3", 7000)).created).toBe(false);
      });
    });

    it("moves a document to Trash and back: out of the list and the cards while there, its version, change and body kept (doc_trash)", async () => {
      await withStore(async ({ artifacts }) => {
        await artifacts.create(make(1));
        await artifacts.create(make(2));
        const before = await artifacts.create(make(3));
        await artifacts.attach([docId(1), docId(3)], 7);
        const trashed = await artifacts.trash(docId(3), at + 50_000);
        expect(trashed).toEqual({ ...before, seq: 7, trashed: at + 50_000 });
        await artifacts.trash(docId(1), at + 60_000);
        expect((await artifacts.list({ limit: 10 })).map((ref) => ref.id)).toEqual([docId(2)]);
        expect(await artifacts.forMessages([7])).toEqual(new Map());
        expect((await artifacts.inTrash(10)).map((ref) => [ref.id, ref.trashed])).toEqual([
          [docId(1), at + 60_000],
          [docId(3), at + 50_000],
        ]);
        expect((await artifacts.refs([docId(3)]))[0]?.trashed).toBe(at + 50_000);
        expect((await artifacts.get(docId(3)))?.text).toBe(make(3).text);
        expect(await artifacts.trashedBy(at + 55_000, 10)).toEqual([docId(3)]);
        expect(await artifacts.trashHeld()).toEqual({ count: 2, bytes: make(1).text.length + make(3).text.length, first: at + 50_000 });
        expect((await artifacts.usage()).count).toBe(3);
        const restored = await artifacts.trash(docId(3), undefined);
        expect(restored).toEqual({ ...before, seq: 7 });
        expect((await artifacts.list({ limit: 10 })).map((ref) => ref.id)).toEqual([docId(3), docId(2)]);
        expect((await artifacts.forMessages([7])).get(7)?.map((ref) => ref.id)).toEqual([docId(3)]);
        expect(await artifacts.trash(docId(9), at)).toBeUndefined();
        expect(await artifacts.remove(docId(1))).toBe(true);
        expect(await artifacts.trashHeld()).toEqual({ count: 0, bytes: 0, first: undefined });
      });
    });
  });

  describe(`${name}: where the words of a note, a page and a document came from`, () => {
    const docId = (n: number) => `P${String(n).padStart(21, "0")}`;
    const at = Date.UTC(2026, 9, 31, 9);
    const doc = (n: number, outside: boolean) => ({
      id: docId(n),
      title: `Doc ${n}`,
      text: `# Doc ${n}\n\nWords.`,
      state: "ready" as const,
      now: at + n * 1000,
      outside,
    });
    const ana: NoteSubject = { name: "Ana Lima", kind: "person" };

    it("marks a note in the step that keeps it, and a note kept clean or by an import as each is", async () => {
      await withStore(async ({ notes }) => {
        expect((await notes.add("Clean words", 1000, { outside: false })).outside).toBeUndefined();
        expect((await notes.add("From a web read", 1100, { outside: true })).outside).toBe(true);
        expect((await notes.add("Said clean", 1200, { outside: false })).outside).toBeUndefined();
        const imported = await notes.importLines("batch-1", "paste", ["Brought in"], 1300);
        expect(imported).toMatchObject({ outcome: "done", notes: [{ outside: true }] });
        expect((await notes.list({ limit: 10 })).map((note) => note.outside === true)).toEqual([true, false, true, false]);
        expect((await notes.search("web read", 10)).map((note) => note.outside)).toEqual([true]);
      });
    });

    it("keeps where the work that wrote a note's words came from, takes the new work's with new words, and keeps it through a topic alone (client protocol, rule 1032)", async () => {
      await withStore(async ({ notes }) => {
        const asked = { app: "chat", by: "person", thread: "side-1", seq: 4 } as const;
        const task = { app: "chat", by: "person", seq: 6, run: "run-1" } as const;
        await notes.add("Ana likes tea", 1000, { outside: false, source: asked });
        await notes.add("Ben likes coffee", 1100, { outside: false });
        expect((await notes.list({ limit: 10 })).map((note) => note.source)).toEqual([undefined, asked]);
        expect(await notes.edit(1, 1, { topic: "tea", source: task }, 2000, "sylo")).toMatchObject({ outcome: "done", note: { source: asked, version: 2 } });
        expect(await notes.edit(1, 2, { text: "Ana likes green tea", source: task }, 3000, "sylo")).toMatchObject({
          outcome: "done",
          note: { source: task, version: 3 },
        });
        expect((await notes.search("green tea", 5))[0]?.source).toEqual(task);
        expect(await notes.edit(2, 1, { text: "Ben likes decaf" }, 3100, "you")).toMatchObject({ outcome: "done" });
        expect((await notes.list({ limit: 10 })).find((note) => note.id === 2)).not.toHaveProperty("source");
      });
    });

    it("sets the mark of a note when new words are written with outside words in view, and never lifts it", async () => {
      await withStore(async ({ notes }) => {
        await notes.add("Ana likes tea", 1000, { outside: false, about: [ana] });
        // A topic, a subject or a fading leaves the words as they were: no mark, whatever the work had in view.
        expect(await notes.edit(1, 1, { topic: "tea", outside: true }, 2000, "sylo")).toMatchObject({ outcome: "done", note: { version: 2 } });
        expect((await notes.search("Ana likes", 5))[0]?.outside).toBeUndefined();
        const worded = await notes.edit(1, 2, { text: "Ana likes green tea", outside: true }, 3000, "sylo");
        expect(worded).toMatchObject({ outcome: "done", note: { outside: true, version: 3 } });
        // Words written by a clean work after it are still the mark's: a later edit cannot lift it.
        const later = await notes.edit(1, 3, { text: "Ana likes oolong tea", outside: false }, 4000, "you");
        expect(later).toMatchObject({ outcome: "done", note: { outside: true, version: 4 } });
        expect((await notes.search("oolong", 5))[0]?.outside).toBe(true);
      });
    });

    it("keeps the mark of a note put back, and leaves none for one that is gone", async () => {
      await withStore(async ({ notes }) => {
        await notes.add("From a mail", 1000, { outside: true });
        const [removed] = await notes.remove({ ids: [1] }, 2000);
        expect(removed?.id).toBe(1);
        expect(await notes.list({ limit: 10 })).toEqual([]);
        const back = await notes.restore(1, { text: "From a mail" }, 3000);
        expect(back).toMatchObject({ outcome: "done", note: { id: 1, outside: true } });
      });
    });

    it("marks a page by its writer, by a note it cites, and keeps the mark through a write that has neither", async () => {
      await withStore(async ({ notes, pages }) => {
        await notes.add("Ana is a designer", 1000, { outside: false, about: [ana] });
        await notes.add("Ana moved to Porto", 1100, { about: [ana], outside: true });
        const clean = await pages.write({ subject: ana }, "Ana is a designer.[^n1]", 0, { by: "sylo", outside: false }, 2000);
        expect(clean).toMatchObject({ outcome: "done" });
        const page = (clean as { readonly page: Page }).page;
        expect(page.outside).toBeUndefined();
        // The same page written again citing the outside note is outside, whoever writes it.
        const cited = await pages.write({ id: page.id }, "Ana is a designer.[^n1] She moved to Porto.[^n2]", 1, { by: "you", outside: false }, 3000);
        expect(cited).toMatchObject({ outcome: "done", page: { outside: true, version: 2 } });
        // A write without that note, by a clean work, does not lift it.
        const trimmed = await pages.write({ id: page.id }, "Ana is a designer.[^n1]", 2, { by: "you", outside: false }, 4000);
        expect(trimmed).toMatchObject({ outcome: "done", page: { outside: true, version: 3 } });
        expect(await pages.get({ id: page.id })).toMatchObject({ outside: true });
        expect((await pages.list({ limit: 5 }))[0]?.outside).toBe(true);
      });
    });

    it("marks a page whose writer had outside words in view, though every note it cites is clean", async () => {
      await withStore(async ({ notes, pages }) => {
        await notes.add("Ana is a designer", 1000, { outside: false, about: [ana] });
        const written = await pages.write({ subject: ana }, "Ana is a designer.[^n1]", 0, { by: "sylo", outside: true }, 2000);
        expect(written).toMatchObject({ outcome: "done", page: { outside: true } });
      });
    });

    it("keeps a document's mark with it: true or false as written, true once true, and none once the document is gone", async () => {
      await withStore(async ({ artifacts }) => {
        await artifacts.create(doc(1, false));
        await artifacts.create(doc(2, true));
        expect(await artifacts.outside([docId(1), docId(2), docId(3)])).toEqual(
          new Map([
            [docId(1), false],
            [docId(2), true],
          ]),
        );
        // New words written with outside words in view mark it; a title alone does not; nothing lifts it.
        await artifacts.revise(docId(1), { title: "Renamed", outside: true }, 1, at + 5000);
        expect((await artifacts.outside([docId(1)])).get(docId(1))).toBe(false);
        await artifacts.revise(docId(1), { text: "# New\n\nFrom a page.", outside: true }, 2, at + 6000);
        expect((await artifacts.outside([docId(1)])).get(docId(1))).toBe(true);
        await artifacts.revise(docId(1), { text: "# Mine\n\nTyped.", outside: false }, 3, at + 7000);
        expect((await artifacts.outside([docId(1)])).get(docId(1))).toBe(true);
        expect(await artifacts.remove(docId(1))).toBe(true);
        expect(await artifacts.outside([docId(1)])).toEqual(new Map());
      });
    });
  });

  describe(`${name}: the pictures and files a person attaches`, () => {
    const at = Date.UTC(2026, 9, 19, 9);
    const picture = (n: number, extra: Partial<NewAttachment> = {}): NewAttachment => ({
      ref: { id: `pic-${n}`, kind: "image", name: `photo ${n}.jpg`, mime: "image/webp", size: 4 + n, w: 640, h: 480 },
      main: new Uint8Array([1, 2, 3, n]),
      thumb: new Uint8Array([9, n]),
      at: at + n,
      ...extra,
    });
    const file = (n: number, text: string, extra: Partial<NewAttachment> = {}): NewAttachment => ({
      ref: { id: `file-${n}`, kind: "file", name: `report ${n}.pdf`, mime: "application/pdf", size: 100, pages: 3 },
      main: new TextEncoder().encode(`%PDF-${n}`),
      text,
      at: at + n,
      ...extra,
    });

    it("keeps a picture with its thumbnail and a file with its words, and answers each part back whole", async () => {
      await withStore(async ({ attachments }) => {
        await attachments.put(picture(1));
        await attachments.put(file(2, "Revenue grew. \u{1F600}"));
        expect(await attachments.part("pic-1", "main")).toEqual(new Uint8Array([1, 2, 3, 1]));
        expect(await attachments.part("pic-1", "thumb")).toEqual(new Uint8Array([9, 1]));
        expect(await attachments.part("pic-1", "text")).toBeUndefined();
        expect(await attachments.part("file-2", "text")).toBe("Revenue grew. \u{1F600}");
        expect(await attachments.part("file-2", "thumb")).toBeUndefined();
        expect(await attachments.part("nope", "main")).toBeUndefined();
        expect(await attachments.refs(["file-2", "gone", "pic-1"])).toEqual([file(2, "").ref, picture(1).ref]);
        expect(await attachments.usage()).toEqual({ count: 2, bytes: 4 + 2 + 6 + new TextEncoder().encode("Revenue grew. \u{1F600}").length });
      });
    });

    it("chunks a part that is larger than a chunk and puts it back together", async () => {
      await withStore(async ({ attachments }) => {
        const big = new Uint8Array(ATTACH_CHUNK_BYTES * 2 + 17).map((_, index) => index % 251);
        const words = "word ".repeat(ATTACH_CHUNK_BYTES / 4);
        await attachments.put(file(1, words, { main: big }));
        // compared byte by byte here, not with toEqual: its deep equality walks a megabyte one element at a time and took seconds on a
        // loaded runner, past the test's 5 s
        const main = await attachments.part("file-1", "main");
        expect(main).toBeInstanceOf(Uint8Array);
        expect(firstDifference(main as Uint8Array, big), "the first byte that differs").toBe(-1);
        expect(await attachments.part("file-1", "text")).toBe(words);
      });
    });

    it("refuses an id kept twice, a reference that is not one, parts that do not fit their kind and a person's room that is full", async () => {
      await withStore(async ({ attachments }) => {
        await attachments.put(picture(1));
        await expect(attachments.put(picture(1))).rejects.toMatchObject({ code: "duplicate" });
        await expect(attachments.put({ ref: picture(2).ref, main: new Uint8Array([1]), at })).rejects.toMatchObject({ code: "invalid" });
        await expect(attachments.put(file(3, "x", { thumb: new Uint8Array([1]) }))).rejects.toMatchObject({ code: "invalid" });
        await expect(attachments.put(picture(4, { text: "words" }))).rejects.toMatchObject({ code: "invalid" });
        await expect(attachments.put(picture(5, { main: new Uint8Array(0) }))).rejects.toBeInstanceOf(AttachmentRefused);
        await expect(attachments.put(file(6, "x", { ref: { ...file(6, "").ref, id: "bad id" } }))).rejects.toMatchObject({ code: "invalid" });
        await expect(attachments.put(file(7, "lone \ud800"))).rejects.toMatchObject({ code: "invalid" });
        expect((await attachments.usage()).count).toBe(1);
      });
    });

    it("names attachments as a message's all or none, the same again being a repeat and another message's being refused", async () => {
      await withStore(async ({ attachments }) => {
        await attachments.put(picture(1));
        await attachments.put(file(2, "words"));
        expect(await attachments.claim(["pic-1", "gone"], "m-1")).toBeUndefined();
        // a refusal names none of them
        expect(await attachments.claim(["pic-1", "file-2"], "m-2")).toEqual([picture(1).ref, file(2, "").ref]);
        expect(await attachments.claim(["pic-1", "file-2"], "m-2")).toEqual([picture(1).ref, file(2, "").ref]);
        expect(await attachments.claim(["pic-1"], "m-3")).toBeUndefined();
        expect(await attachments.claim([], "m-4")).toEqual([]);
      });
    });

    it("tells which attachments it holds by their rows alone, in the order asked, or all of them", async () => {
      await withStore(async ({ attachments }) => {
        await attachments.put(picture(1));
        await attachments.put(file(2, "words"));
        expect(await attachments.held(["file-2", "gone", "pic-1"])).toEqual(["file-2", "pic-1"]);
        expect(await attachments.held([])).toEqual([]);
        expect([...(await attachments.held())].sort()).toEqual(["file-2", "pic-1"]);
        await attachments.remove(["pic-1"]);
        expect(await attachments.held(["pic-1", "file-2"])).toEqual(["file-2"]);
        expect(await attachments.held()).toEqual(["file-2"]);
      });
    });

    it("lets go of those no message named within a day, and of those removed, with their parts", async () => {
      await withStore(async ({ attachments }) => {
        await attachments.put(picture(1));
        await attachments.put(picture(2));
        await attachments.put(file(3, "words"));
        await attachments.claim(["pic-1"], "m-1");
        const day = 24 * 60 * 60_000;
        expect(await attachments.prune(at + day / 2, day)).toEqual([]);
        expect([...(await attachments.prune(at + day + 10, day))].sort()).toEqual(["file-3", "pic-2"]);
        expect(await attachments.part("pic-2", "main")).toBeUndefined();
        expect(await attachments.part("file-3", "text")).toBeUndefined();
        expect(await attachments.part("pic-1", "main")).toBeDefined();
        expect(await attachments.remove(["pic-1", "never"])).toBe(1);
        expect(await attachments.usage()).toEqual({ count: 0, bytes: 0 });
      });
    });

    it("keeps a person message's references with it, and lets the attachments go when the message does", async () => {
      await withStore(async ({ attachments, transcript }) => {
        await attachments.put(picture(1));
        await attachments.put(file(2, "words"));
        const refs = (await attachments.claim(["pic-1", "file-2"], "m-1")) as readonly AttachmentRef[];
        const sent = await transcript.admit({ from: "person", text: "", clientMessageId: "m-1", thread: "side-1", attachments: refs }, at + 1000);
        expect(sent.message).toMatchObject({ from: "person", text: "", attachments: refs });
        expect((await transcript.latest(0, 10)).find((each) => each.seq === sent.message.seq)).toMatchObject({ attachments: refs });
        await transcript.erase("side-1", at + 2000);
        expect(await attachments.usage()).toEqual({ count: 0, bytes: 0 });
        expect(await attachments.part("pic-1", "main")).toBeUndefined();
      });
    });
  });

  describe(`${name}: the ideas`, () => {
    const at = (day: number, minute = 0) => Date.UTC(2026, 9, day, 8, minute);

    it("keeps the round's state once, changes it in one step and refuses what the schema doesn't accept", async () => {
      await withStore(async ({ ideas }) => {
        expect(await ideas.state()).toBeUndefined();
        const started = await ideas.updateState((state) => ({ ...state, roundsToday: 1, day: "2026-10-01", lastStartedAt: "2026-10-01T07:00:00.000Z" }));
        expect(started).toMatchObject({ v: 1, roundsToday: 1, newToday: 0, taste: [] });
        expect(await ideas.state()).toEqual(started);
        expect(await ideas.updateState(() => undefined)).toEqual(started);
        await expect(ideas.updateState((state) => ({ ...state, roundsToday: -1 }))).rejects.toThrow(IdeaRefused);
        expect(await ideas.state()).toEqual(started);
      });
    });

    it("keeps an idea whole, refuses one the schema doesn't accept, and changes one in one step", async () => {
      await withStore(async ({ ideas }) => {
        await expect(ideas.put(idea(1, { title: "" }))).rejects.toThrow(IdeaRefused);
        await expect(ideas.put(idea(1, { title: "See https://example.com/x" }))).rejects.toThrow(IdeaRefused);
        await expect(ideas.put(idea(1, { basis: [] }))).rejects.toThrow(IdeaRefused);
        await expect(ideas.put(idea(1, { expiresAt: idea(1).createdAt }))).rejects.toThrow(IdeaRefused);
        expect(await ideas.list({ limit: 10 })).toEqual([]);
        await ideas.put(idea(1));
        expect(await ideas.get(idea(1).id)).toEqual(idea(1));
        expect(await ideas.get(idea(9).id)).toBeUndefined();
        const rated = await ideas.update(idea(1).id, (held) => ({ ...held, rating: "up" }));
        expect(rated).toMatchObject({ rating: "up", state: "open" });
        expect(await ideas.update(idea(1).id, () => undefined)).toEqual(rated);
        expect(await ideas.update(idea(9).id, (held) => held)).toBeUndefined();
        await expect(ideas.update(idea(1).id, (held) => ({ ...held, id: idea(2).id }))).rejects.toThrow(IdeaRefused);
        await expect(ideas.update(idea(1).id, (held) => ({ ...held, title: "" }))).rejects.toThrow(IdeaRefused);
        expect(await ideas.get(idea(1).id)).toEqual(rated);
      });
    });

    it("removes the ideas it is told to, whatever their state, and counts only those that were there", async () => {
      await withStore(async ({ ideas }) => {
        for (const n of [1, 2, 3]) {
          await ideas.put(idea(n));
        }
        await ideas.update(idea(2).id, (held) => ({ ...held, state: "dismissed", stateAt: "2026-10-01T09:00:00.000Z" }));
        expect(await ideas.remove([idea(2).id, idea(3).id, idea(9).id])).toBe(2);
        expect((await ideas.list({ limit: 10 })).map((each) => each.id)).toEqual([idea(1).id]);
        expect(await ideas.get(idea(2).id)).toBeUndefined();
        expect(await ideas.remove([])).toBe(0);
      });
    });

    it("lists newest first, and only the ones on offer when asked: open and not lapsed", async () => {
      await withStore(async ({ ideas }) => {
        for (const n of [1, 2, 3, 4]) {
          await ideas.put(idea(n));
        }
        await ideas.update(idea(2).id, (held) => ({ ...held, state: "chatted", stateAt: "2026-10-01T09:00:00.000Z" }));
        await ideas.update(idea(3).id, (held) => ({ ...held, state: "dismissed", stateAt: "2026-10-01T09:00:00.000Z" }));
        expect((await ideas.list({ limit: 10 })).map((each) => each.id)).toEqual([4, 3, 2, 1].map((n) => idea(n).id));
        expect((await ideas.list({ limit: 10, liveAt: at(2) })).map((each) => each.id)).toEqual([4, 1].map((n) => idea(n).id));
        expect((await ideas.list({ limit: 1 })).map((each) => each.id)).toEqual([idea(4).id]);
        // lapsed: past its expiry, no longer on offer, though still kept
        expect(await ideas.list({ limit: 10, liveAt: Date.parse(idea(4).expiresAt) })).toEqual([]);
        expect((await ideas.list({ limit: 10 })).length).toBe(4);
        await ideas.update(idea(3).id, (held) => ({ ...held, state: "open" }));
        expect((await ideas.list({ limit: 10, liveAt: at(2) })).map((each) => each.id)).toEqual([4, 3, 1].map((n) => idea(n).id));
      });
    });

    it("lets go of an idea after the days ideas are kept, and of the oldest past the most kept", async () => {
      await withStore(async ({ ideas }) => {
        await ideas.put(idea(1));
        await ideas.put(idea(2, { createdAt: new Date(Date.UTC(2026, 9, 20)).toISOString(), expiresAt: new Date(Date.UTC(2026, 9, 30)).toISOString() }));
        expect(await ideas.prune(Date.UTC(2026, 9, 2))).toBe(0);
        expect(await ideas.prune(Date.UTC(2026, 11, 1))).toBe(1);
        expect((await ideas.list({ limit: 10 })).map((each) => each.id)).toEqual([idea(2).id]);
      });
    });
  });

  describe(`${name}: the record of changes (K2)`, () => {
    /** What a note is to the record: its version, whether it is archived, and the sources it cites, as a list shows it. */
    interface Seen {
      readonly version: number;
      readonly faded: boolean;
      readonly cited: readonly string[];
    }
    /** The methods of the classes that keep the notes (`SqlNotes`, `SealedNotes`), by what they do to a listed note. A new method is red until it is put in one. */
    const readers = [
      "list",
      "search",
      "count",
      "keptAmong",
      "subjects",
      "live",
      "named",
      "refs",
      "namedSources",
      "unsourced",
      "unsourcedIds",
      "holds",
      "ownerWords",
    ] as const;
    /** Each writes or removes listed notes, and has a case here that must reach it (`give`: `describeBackfillChanges`, which needs a store from before sources). */
    const mutators = ["add", "edit", "remove", "merge", "removeSeen", "restore", "importLines", "removeForGood", "trim", "give", "stripQuotes"] as const;
    /** `changes` drains the record; the rest move no listed note (gone rows, the outbox, what is held in memory, a new marker). */
    const notListed = ["changes", "noPutBack", "readBack", "resettle", "forget", "tokeniseKept"] as const;
    /** Methods only the sealed class has. */
    const sealedOnly = ["holds", "unsourcedIds", "readBack", "resettle", "forget", "tokeniseKept", "ownerWords"] as const;
    const reached = new Set<string>();
    const snapshot = async (notes: NoteStore): Promise<ReadonlyMap<number, Seen>> =>
      new Map(
        (await notes.list({ limit: 200 })).map((note) => [
          note.id,
          { version: note.version, faded: note.faded === true, cited: [...new Set((note.sources ?? []).map((ref) => ref.source))].toSorted() },
        ]),
      );

    /**
     * Runs `act`, and holds the store to what it says of the step: `changes()` names exactly the notes that appeared, vanished or moved (a version, an archive or a citation),
     * each with the sources it cited before and after as a list shows them, `target` for `targets` and `side` for every other; a second drain is empty. `uses` names the
     * store methods the step must have reached, so a case cannot pass without exercising the method it stands for.
     */
    const expectChanges = async (
      store: Store,
      uses: readonly string[],
      targets: readonly number[],
      act: () => Promise<unknown>,
      quiet = false,
    ): Promise<void> => {
      store.notes.changes();
      const before = await snapshot(store.notes);
      const calls = await countingCalls(store.notes, act);
      for (const [method, count] of calls) {
        expect(uses.includes(method) ? count : 1, `the step reached ${method}`).toBeGreaterThan(0);
        if (count > 0) {
          reached.add(method);
        }
      }
      const after = await snapshot(store.notes);
      const changes = store.notes.changes();
      // A step that was to change something does: an empty record is only right where the case says nothing moves.
      expect(changes.length > 0 || quiet, "the step changed notes").toBe(true);
      expect(changes.length === 0 || !quiet, "the step changed no notes").toBe(true);
      expectRecord(changes, before, after, targets);
      expect(store.notes.changes(), "a second drain").toEqual([]);
    };
    /** The record names the notes that moved and no other, each with the sources it cited before and after, and `target` exactly for the targets. */
    const expectRecord = (
      changes: readonly ChangedNote[],
      before: ReadonlyMap<number, Seen>,
      after: ReadonlyMap<number, Seen>,
      targets: readonly number[],
    ): void => {
      expect(
        changes.map((change) => change.id),
        "the notes the record names",
      ).toEqual(movedBetween(before, after));
      for (const change of changes) {
        expect(change.before.toSorted(), `note ${change.id} cited before`).toEqual(before.get(change.id)?.cited ?? []);
        expect(change.after.toSorted(), `note ${change.id} cited after`).toEqual(after.get(change.id)?.cited ?? []);
        expect(change.how, `how note ${change.id} was told`).toBe(targets.includes(change.id) ? "target" : "side");
      }
    };
    /** Runs `act`, and says how often each mutator of the notes class was called while it ran, however it was reached (a source store reaches them through the same class). */
    const countingCalls = async (notes: NoteStore, act: () => Promise<unknown>): Promise<ReadonlyMap<string, number>> => {
      const proto = Object.getPrototypeOf(notes) as Record<string, (...args: never[]) => unknown>;
      const spies = new Map(mutators.map((method) => [method, vi.spyOn(proto, method)] as const));
      try {
        await act();
        return new Map([...spies].map(([method, spy]) => [method, spy.mock.calls.length] as const));
      } finally {
        for (const spy of spies.values()) {
          spy.mockRestore();
        }
      }
    };
    /** The ids that appeared, vanished or moved (a version, an archive, a citation) between two snapshots, in order. */
    const movedBetween = (before: ReadonlyMap<number, Seen>, after: ReadonlyMap<number, Seen>): number[] =>
      [...new Set([...before.keys(), ...after.keys()])]
        .filter((id) => {
          const [was, now] = [before.get(id), after.get(id)];
          return was === undefined || now === undefined || was.version !== now.version || was.faded !== now.faded || was.cited.join() !== now.cited.join();
        })
        .toSorted((one, other) => one - other);

    const sourceOf = async (store: Store, key: string): Promise<string> => {
      const found = (await store.sources.list({ limit: 100 })).find((each) => each.key === key);
      if (found === undefined) {
        throw new Error(`no source ${key}`);
      }
      return found.source;
    };
    /** A fact resting on a source of its own: a document named `key`. */
    const own = (store: Store, text: string, at: number, key: string, extra: { readonly day?: string; readonly importance?: number } = {}) =>
      store.notes.add(text, at, { outside: false, sourceOrigin: { kind: "document", key }, ...extra });
    /** A fact an import brought, citing the import `batch`. */
    const imported = (store: Store, text: string, at: number, batch: string, extra: { readonly day?: string } = {}) =>
      store.notes.add(text, at, {
        outside: true,
        by: "import",
        from: "chatgpt",
        batch,
        sourceOrigin: { kind: "import", batch, from: "chatgpt" },
        quote: text,
        importance: 0.5,
        confidence: 0.9,
        ...extra,
      });
    const importOf = async (store: Store, batch: string): Promise<string> =>
      (await store.sources.sourceFor({ kind: "import", batch, from: "chatgpt" }, 900)).source;
    const versionOf = async (store: Store, id: number): Promise<number> => {
      const found = (await store.notes.list({ limit: 200 })).find((note) => note.id === id);
      if (found === undefined) {
        throw new Error(`note ${id} is not kept`);
      }
      return found.version;
    };
    /** A plan over `shown`, each at the version it has now. */
    const planOf = async (
      store: Store,
      shown: readonly number[],
      same: number[][] = [],
      newer: number[][] = [],
      into: { from: number[]; text: string }[] = [],
    ) => ({ shown: await Promise.all(shown.map(async (id) => ({ id, version: await versionOf(store, id) }))), same, newer, into });
    /** X's fact 1 replaced by Y's fact 2, archived `changed` behind it (provenance); a bystander, 3, cites a document. */
    const replaced = async (store: Store): Promise<void> => {
      await imported(store, "Teaches chemistry at Hollis Park", 1000, "x", { day: "2024-03-01" });
      await imported(store, "Taught chemistry until October", 1100, "y", { day: "2024-10-01" });
      await own(store, "Likes oat milk", 1200, "doc-z");
      expect(await store.notes.merge(await planOf(store, [1, 2], [], [[2, 1]]), 2000)).toMatchObject({ outcome: "done", archived: 1 });
    };
    /** Three facts about one laptop on three documents (1, 2, 3), the third also citing the first's; folded into a combined fact, 4, behind which they are archived. */
    const combined = async (store: Store, sharing = false): Promise<void> => {
      await own(store, "Has a MacBook Pro with an M1 Pro", 1000, "doc-a");
      await own(store, "Has a 16-inch 2022 MacBook Pro", 1100, "doc-b");
      await own(store, "Bought the laptop in Berlin", 1200, "doc-c");
      if (sharing) {
        expect((await store.notes.edit(3, 1, { sources: [{ source: await sourceOf(store, "doc-a") }] }, 1300, "sylo")).outcome).toBe("done");
      }
      const text = "Has a 16-inch 2022 MacBook Pro with an M1 Pro, bought in Berlin";
      expect(await store.notes.merge(await planOf(store, [1, 2, 3], [], [], [{ from: [1, 2, 3], text }]), 5000)).toMatchObject({
        outcome: "done",
        combined: 1,
      });
    };

    it("add and importLines: the notes made are the targets, citing the source made for them, none before", async () => {
      await openStore(async (store) => {
        await own(store, "Gate code is 4417", 1000, "doc-a");
        await expectChanges(store, ["add"], [2], () => own(store, "Likes window seats", 1100, "doc-b"));
        await expectChanges(store, ["importLines"], [3, 4], () => store.notes.importLines("batch-1", "chatgpt", ["Vegetarian", "Shoe size 42"], 1200));
        // lines kept already add nothing
        await expectChanges(store, ["importLines"], [], () => store.notes.importLines("batch-1", "chatgpt", ["Vegetarian"], 1300), true);
      });
    });

    it("edit: words, a fade and its undo, and a citation are the target; an edit that changed nothing records nothing", async () => {
      await openStore(async (store) => {
        await own(store, "Gate code is 4417", 1000, "doc-a");
        await own(store, "Likes window seats", 1100, "doc-b");
        await expectChanges(store, ["edit"], [1], async () => store.notes.edit(1, 1, { text: "Gate code is 4418" }, 2000, "you"));
        await expectChanges(store, ["edit"], [1], async () => store.notes.edit(1, 2, { faded: true }, 2100, "you"));
        await expectChanges(store, ["edit"], [1], async () => store.notes.edit(1, 3, { faded: false }, 2200, "you"));
        await expectChanges(store, ["edit"], [2], async () => store.notes.edit(2, 1, { sources: [{ source: await sourceOf(store, "doc-a") }] }, 2300, "sylo"));
        await expectChanges(store, ["edit"], [], async () => store.notes.edit(1, await versionOf(store, 1), { text: "Gate code is 4418" }, 2400, "you"), true);
        // a refused edit (the note changed meanwhile) records nothing
        await expectChanges(
          store,
          ["edit"],
          [],
          async () => expect((await store.notes.edit(1, 1, { text: "Stale" }, 2500, "you")).outcome).toBe("changed"),
          true,
        );
      });
    });

    it("remove by id, by batch and up to an id: each note removed is the target, with the sources it cited and none after", async () => {
      await openStore(async (store) => {
        await own(store, "Gate code is 4417", 1000, "doc-a");
        await store.notes.importLines("b1", "chatgpt", ["Vegetarian", "Shoe size 42"], 1100);
        await own(store, "Likes window seats", 1300, "doc-b");
        await expectChanges(store, ["remove"], [1], () => store.notes.remove({ ids: [1] }, 2000));
        await expectChanges(store, ["remove"], [2, 3], () => store.notes.remove({ batch: "b1" }, 2100));
        await expectChanges(store, ["remove"], [4], () => store.notes.remove({ through: 4 }, 2200));
        // nothing left to remove
        await expectChanges(store, ["remove"], [], () => store.notes.remove({ through: 4 }, 2300), true);
      });
    });

    it("remove and removeSeen of a fact another import changed: the fact is the target, and the one archived behind it that came back current is a side", async () => {
      await openStore(async (store) => {
        await replaced(store);
        await expectChanges(store, ["remove"], [2], () => store.notes.remove({ ids: [2] }, 3000));
      });
      await openStore(async (store) => {
        await replaced(store);
        await expectChanges(store, ["removeSeen"], [2], async () =>
          expect((await store.notes.removeSeen([{ id: 2, version: await versionOf(store, 2) }], 3000)).outcome).toBe("done"),
        );
      });
      // a removal for good of the replacing fact brings the one behind it back as well
      await openStore(async (store) => {
        await replaced(store);
        await expectChanges(store, ["remove"], [2], () => store.notes.remove({ batch: "y" }, 3000));
      });
    });

    it("removeSeen of a combined fact: its parents, removed for good beyond what was asked, are sides", async () => {
      await openStore(async (store) => {
        await combined(store);
        await expectChanges(store, ["removeSeen"], [4], async () =>
          expect((await store.notes.removeSeen([{ id: 4, version: await versionOf(store, 4) }], 6000)).outcome).toBe("done"),
        );
        expect((await store.notes.list({ limit: 10 })).map((note) => note.id)).toEqual([]);
      });
    });

    it("removeSeen of a stale version removes and records nothing", async () => {
      await openStore(async (store) => {
        await own(store, "Gate code is 4417", 1000, "doc-a");
        await expectChanges(
          store,
          ["removeSeen"],
          [],
          async () => expect((await store.notes.removeSeen([{ id: 1, version: 9 }], 2000)).outcome).toBe("changed"),
          true,
        );
      });
    });

    it("restore: the note put back is the target, citing again what it cited; a note archived behind a fact gone meanwhile is read again in the same step", async () => {
      await openStore(async (store) => {
        await own(store, "Gate code is 4417", 1000, "doc-a");
        await store.notes.remove({ ids: [1] }, 2000);
        await expectChanges(store, ["restore"], [1], async () =>
          expect(await store.notes.restore(1, { text: "Gate code is 4417" }, 2100)).toMatchObject({ outcome: "done" }),
        );
        // restoring a note that is kept changes nothing
        await expectChanges(store, ["restore"], [], () => store.notes.restore(1, { text: "Gate code is 4417" }, 2200), true);
      });
      await openStore(async (store) => {
        await replaced(store);
        // 1 is archived behind 2; both are removed, then 1 is put back with its replacement gone: read as current again, still the target
        await store.notes.remove({ ids: [1] }, 3000);
        await store.notes.remove({ ids: [2] }, 3100);
        await expectChanges(store, ["restore"], [1], async () =>
          expect(await store.notes.restore(1, { text: "Teaches chemistry at Hollis Park" }, 3200)).toMatchObject({ outcome: "done" }),
        );
      });
    });

    it("merge same, newer and into: every note it writes is a side, the combined fact new beside its parents; one refused part way records nothing", async () => {
      await openStore(async (store) => {
        await own(store, "Keeps replies short", 1000, "doc-a");
        await own(store, "Wants short replies", 1100, "doc-b");
        await own(store, "Likes short replies", 1200, "doc-c");
        await own(store, "Lives in Washington", 1300, "doc-d", { day: "2024-05-01" });
        await own(store, "Lives in San Francisco", 1400, "doc-e", { day: "2026-05-14" });
        await expectChanges(store, ["merge"], [], async () => store.notes.merge(await planOf(store, [1, 2, 3, 4, 5], [[1, 2, 3]], [[5, 4]]), 2000));
      });
      await openStore(async (store) => {
        await own(store, "Has a MacBook Pro with an M1 Pro", 1000, "doc-a");
        await own(store, "Has a 16-inch 2022 MacBook Pro", 1100, "doc-b");
        await own(store, "Bought the laptop in Berlin", 1200, "doc-c");
        await expectChanges(store, ["merge"], [], async () =>
          store.notes.merge(
            await planOf(store, [1, 2, 3], [], [], [{ from: [1, 2, 3], text: "Has a 16-inch 2022 MacBook Pro with an M1 Pro, bought in Berlin" }]),
            5000,
          ),
        );
      });
      // a combined fact that would cite fewer sources than its parents' union is refused after it was kept: the step is rolled back, and so is the record
      await openStore(async (store) => {
        const nine: number[] = [];
        for (let n = 1; n <= 9; n += 1) {
          await own(store, `Has laptop part ${n}`, 1000 + n, `doc-${n}`);
          nine.push(n);
        }
        await expectChanges(
          store,
          [],
          [],
          async () =>
            expect(store.notes.merge(await planOf(store, nine, [], [], [{ from: nine, text: "Has a laptop with nine parts" }]), 5000)).rejects.toMatchObject({
              code: "merge_not_allowed",
            }),
          true,
        );
      });
    });

    it("forgetting a source: the facts only it cited are targets, a fact that cites others too is trimmed (a target); a fact that came back, a combined fact removed whole and the parents that came back are sides", async () => {
      // removed whole and trimmed
      await openStore(async (store) => {
        await own(store, "Gate code is 4417", 1000, "doc-a");
        await own(store, "Likes window seats", 1100, "doc-b");
        await store.notes.edit(2, 1, { sources: [{ source: await sourceOf(store, "doc-a") }] }, 1200, "sylo");
        const forgotten = await sourceOf(store, "doc-a");
        await expectChanges(store, ["removeForGood", "trim"], [1, 2], async () =>
          expect(await store.sources.forgetFacts(forgotten, 3000)).toMatchObject({ outcome: "done", removed: [1], trimmed: [2] }),
        );
      });
      // the fact archived behind a forgotten one comes back current
      await openStore(async (store) => {
        await replaced(store);
        const forgotten = await importOf(store, "y");
        await expectChanges(store, ["removeForGood"], [2], async () =>
          expect(await store.sources.forgetFacts(forgotten, 3000)).toMatchObject({ outcome: "done", removed: [2] }),
        );
      });
      // a combined fact citing other sources too is removed whole, which a device only trims: a side, as are the parents that came back
      await openStore(async (store) => {
        await combined(store, true);
        const forgotten = await sourceOf(store, "doc-a");
        await expectChanges(store, ["removeForGood"], [1], async () =>
          expect(await store.sources.forgetFacts(forgotten, 6000)).toMatchObject({ outcome: "done", removed: [1, 4] }),
        );
      });
    });

    it("a recitation cuts a note's citations: the note is the target, citing what the plan says", async () => {
      await openStore(async (store) => {
        await own(store, "Gate code is 4417", 1000, "doc-a");
        await own(store, "Likes window seats", 1100, "doc-b");
        await store.notes.edit(2, 1, { sources: [{ source: await sourceOf(store, "doc-a") }] }, 1200, "sylo");
        const docB = await sourceOf(store, "doc-b");
        await expectChanges(store, ["trim"], [2], () =>
          store.sources.recite({ sources: [], refs: [{ id: 2, sources: [{ source: docB }] }], shared: [] }, 2000),
        );
      });
    });

    it("erasing a thread cuts the quotes a fact kept of its messages: the fact moves a version, citing the same sources, a side", async () => {
      await openStore(async (store) => {
        await store.transcript.admit({ from: "person", text: "Main message", clientMessageId: "c-1" }, 1000);
        const side = await store.transcript.admit({ from: "person", text: "Rex is a dog", clientMessageId: "c-2", thread: "side-1" }, 1100);
        await store.notes.add("Rex is a dog", 1200, { outside: false, seq: side.message.seq, quote: "Rex is a dog" });
        await own(store, "Gate code is 4417", 1300, "doc-a");
        await expectChanges(store, ["stripQuotes"], [], () => store.transcript.erase("side-1", 2000));
      });
    });

    it("forgetting a source whose only fact was removed a moment ago (its put-back is cut, no note is listed) records nothing", async () => {
      await openStore(async (store) => {
        await own(store, "Gate code is 4417", 1000, "doc-a");
        const forgotten = await sourceOf(store, "doc-a");
        await store.notes.remove({ ids: [1] }, 2000);
        await expectChanges(
          store,
          [],
          [],
          async () => expect(await store.sources.forgetFacts(forgotten, 2100)).toMatchObject({ outcome: "done", removed: [] }),
          true,
        );
        expect(await store.notes.restore(1, { text: "Gate code is 4417" }, 2200)).toEqual({ outcome: "gone" });
      });
    });

    it("the census: every method of the notes class is a reader, a mutator or one that moves no listed note, and every mutator has a case above", async () => {
      await openStore(async (store) => {
        const proto = Object.getPrototypeOf(store.notes) as object;
        const members = Object.getOwnPropertyNames(proto)
          .filter((member) => member !== "constructor")
          .toSorted();
        const classified: readonly string[] = [...readers, ...mutators, ...notListed];
        expect(new Set(classified).size, "a method in two tables").toBe(classified.length);
        expect(
          members.filter((member) => !classified.includes(member)),
          "methods in no table",
        ).toEqual([]);
        expect(
          classified.filter((member) => !members.includes(member) && !(sealedOnly as readonly string[]).includes(member)),
          "methods in a table that the class no longer has",
        ).toEqual([]);
        // The cases above ran in order: unless this one was run alone, each mutator was reached by one of them.
        if (reached.size > 0) {
          expect(
            mutators.filter((method) => method !== "give" && !reached.has(method)),
            "mutators with no case",
          ).toEqual([]);
        }
      });
    });
  });
}

/**
 * The plans of the reads of one thread's messages (a thread's newest page, the messages around one, an erasure's count): each must search the
 * transcript through `transcript_by_thread`, not walk it. `plan` runs `EXPLAIN QUERY PLAN` on the storage the store was opened on.
 */
export function transcriptThreadPlans(sql: SqlStorage): {
  readonly newest: string;
  readonly main: string;
  readonly before: string;
  readonly after: string;
  readonly erase: string;
} {
  const plan = (query: string, ...bindings: (string | number | null)[]): string =>
    sql
      .exec(`EXPLAIN QUERY PLAN ${query}`, ...bindings)
      .toArray()
      .map((row) => String(row.detail))
      .join(" | ");
  return {
    newest: plan("SELECT seq FROM transcript WHERE thread IS ? ORDER BY seq DESC LIMIT ?", "side-1", 21),
    main: plan("SELECT seq FROM transcript WHERE thread IS ? ORDER BY seq DESC LIMIT ?", null, 21),
    before: plan("SELECT seq FROM transcript WHERE seq < ? AND thread IS ? ORDER BY seq DESC LIMIT ?", 500, "side-1", 21),
    after: plan("SELECT seq FROM transcript WHERE seq > ? AND thread IS ? ORDER BY seq LIMIT ?", 500, "side-1", 21),
    erase: plan("SELECT count(*) FROM transcript WHERE thread = ?", "side-1"),
  };
}

/** Runs `use` against a fresh, empty store made with `totals` as its place gives them, beside the SQL storage it keeps its clear columns in. */
export type WithTotals = (
  totals: Service<KeptTotals>,
  use: (store: { readonly artifacts: ArtifactStore; readonly attachments: AttachmentStore; readonly sql: SqlStorage }) => Promise<void>,
) => Promise<void>;

/**
 * What a store holds a person to in all, by its place's word (`Services.keptTotals`): the client protocol's totals in the cloud, and none at a home, where
 * the disk is the limit. Hundreds of MiB are the store's own clear column of bytes, set as that many bodies would leave it, so no test writes them.
 */
export function describeKeptTotals(name: string, openStore: WithTotals): void {
  describe(`${name}: what a person keeps in all`, () => {
    const at = Date.UTC(2026, 10, 6, 9);
    const docId = (n: number) => `T${String(n).padStart(21, "0")}`;
    const doc = (n: number, text = "a") => ({ id: docId(n), title: `Report ${n}`, text, state: "ready" as const, now: at + n, outside: false });
    const file = (id: string): NewAttachment => ({
      ref: { id, kind: "file", name: `${id}.txt`, mime: "text/plain", size: 5 },
      main: new TextEncoder().encode("words"),
      at,
    });

    it("keeps more than 600 documents and pictures where its place has no totals", async () => {
      await openStore(notHere("home"), async ({ artifacts }) => {
        for (let n = 1; n <= MAX_ARTIFACTS + 1; n++) {
          await artifacts.create(doc(n));
        }
        expect((await artifacts.usage()).count).toBe(MAX_ARTIFACTS + 1);
        expect(await artifacts.room(MAX_ARTIFACT_BYTES, 5)).toBe(true);
      });
    }, 120_000);

    it("keeps past 256 MiB of body and 250 MiB of attachments with no totals, and refuses both under the protocol's", async () => {
      for (const [totals, keeps] of [
        [notHere("home"), true],
        [KEPT_TOTALS, false],
      ] as const) {
        await openStore(totals, async ({ artifacts, attachments, sql }) => {
          await artifacts.create(doc(1));
          await artifacts.create(doc(2));
          await attachments.put(file("A1"));
          sql.exec("UPDATE artifacts SET bytes = ? WHERE id = ?", MAX_ARTIFACTS_TOTAL_BYTES, docId(2));
          sql.exec("UPDATE attachments SET bytes = ?", ATTACH_LIMITS.perPersonBytes);
          if (keeps) {
            expect(await artifacts.room(1, 1)).toBe(true);
            expect((await artifacts.create(doc(3))).version).toBe(1);
            expect(await artifacts.revise(docId(1), { text: "a longer body" }, 1, at + 9)).toMatchObject({ version: 2 });
            await attachments.put(file("A2"));
            expect((await attachments.usage()).bytes).toBeGreaterThan(ATTACH_LIMITS.perPersonBytes);
          } else {
            expect(await artifacts.room(1, 1)).toBe(false);
            await expect(artifacts.create(doc(3))).rejects.toMatchObject({ code: "full" });
            await expect(artifacts.revise(docId(1), { text: "a longer body" }, 1, at + 9)).rejects.toMatchObject({ code: "full" });
            await expect(attachments.put(file("A2"))).rejects.toMatchObject({ code: "quota" });
          }
        });
      }
    });
  });
}

/**
 * The record of changes for the one mutator that needs notes from before sources (K2): the backfill gives each its citations and weights, and the record names every one,
 * a side, with none cited before.
 */
export function describeBackfillChanges(name: string, withLegacy: WithLegacy): void {
  describe(`${name}: the record of changes (K2), the backfill`, () => {
    it("names every note the backfill gave its citations, a side, citing nothing before", async () => {
      await withLegacy(async (world) => {
        await legacyNotes(world);
        const store = await world.unsource();
        store.notes.changes();
        const proto = Object.getPrototypeOf(store.notes) as Record<string, (...args: never[]) => unknown>;
        const give = vi.spyOn(proto, "give");
        let gave = 0;
        try {
          expect(await store.sources.backfill(9000)).toEqual({ notes: 7, sources: 5 });
          gave = give.mock.calls.length;
        } finally {
          give.mockRestore();
        }
        expect(gave).toBe(7);
        const after = new Map(
          (await store.notes.list({ limit: 100 })).map((note) => [note.id, [...new Set((note.sources ?? []).map((ref) => ref.source))].toSorted()]),
        );
        const changes = store.notes.changes();
        expect(changes.map((change) => change.id)).toEqual([1, 2, 3, 4, 5, 6, 7]);
        for (const change of changes) {
          expect({ ...change, after: change.after.toSorted() }).toEqual({ id: change.id, before: [], after: after.get(change.id), how: "side" });
        }
        expect(store.notes.changes()).toEqual([]);
      });
    });
  });
}
