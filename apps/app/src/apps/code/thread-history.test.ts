// A long session is paged up to its first line through the store's own paging (`showEarlier`), over the reference host's numbering (./transcript-host.ts): the
// raw lines of a real transcript (a coordinator's: attachments, request records, tool outputs of thousands of characters, relayed words) with the described ones
// a fraction of them. Whatever the thread holds after paging is the host's own words, once and in order, from the first line to the last.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { closeCache, openCache, WRITE_AFTER_MS } from "@/core/cache/cache";
import type { CacheSealer, CacheShelf } from "@/core/cache/sealed-cache";
import type { UserItem } from "@/features/chat/store";

import { createFixture } from "./fixture";
import { createStamps, itemsOf } from "./items";
import { keepIndex } from "./kept";
import { foldLines } from "./model";
import type { CodeSource, ReadAnswer } from "./source";
import { forgetStartKey, resetCode, useCode } from "./store";
import { type Record_, transcriptHost } from "./transcript-host";

vi.mock("react-native-mmkv", () => ({ createMMKV: () => ({}) }));
vi.mock("@/core/platform/random", () => ({ newId: () => "id" }));

function shelf(): CacheShelf {
  const entries = new Map<string, Uint8Array | string>();
  return {
    getBytes: (key) => {
      const value = entries.get(key);
      return value instanceof Uint8Array ? value : undefined;
    },
    setBytes: (key, value) => void entries.set(key, value),
    getText: (key) => {
      const value = entries.get(key);
      return typeof value === "string" ? value : undefined;
    },
    setText: (key, value) => void entries.set(key, value),
    remove: (key) => void entries.delete(key),
    clear: () => entries.clear(),
  };
}
const sealer: CacheSealer = {
  owner: "a.d1",
  seal: (_slot, plain) => plain.map((byte) => byte ^ 0x5a),
  open: (_slot, envelope) => envelope.map((byte) => byte ^ 0x5a),
};

let stopIndex: () => void;
beforeEach(() => {
  vi.useFakeTimers();
  stopIndex = keepIndex();
  openCache(sealer, shelf());
});
afterEach(() => {
  resetCode();
  forgetStartKey();
  stopIndex();
  closeCache({ wipe: true });
  vi.useRealTimers();
});

const assistant = (id: string, blocks: unknown[]): Record_ => ({ type: "assistant", message: { id, content: blocks } });
const around = (): Record_[] => [{ type: "attachment" }, { type: "queue-operation" }, { type: "api-request-blob" }, { type: "api-request" }];

/** One round of a coordinator: the person's words (every few rounds), a thinking-only record, its words, two calls and what they returned (one of them long). */
function round(n: number): Record_[] {
  return [
    ...(n % 5 === 0 ? [{ type: "user", message: { content: `question ${n}` } }] : []),
    ...around(),
    assistant(`m${n}`, [{ type: "thinking" }]),
    assistant(`m${n}`, [{ type: "text", text: `round ${n}` }]),
    assistant(`m${n}`, [{ type: "tool_use", id: `t${n}`, name: "Bash", input: { command: `ls ${n}` } }]),
    { type: "user", message: { content: [{ type: "tool_result", tool_use_id: `t${n}`, content: `out ${n} ${"x".repeat(n % 7 === 0 ? 20_000 : 80)}` }] } },
    ...around(),
  ];
}

function mac(records: Record_[]): {
  readonly source: () => CodeSource;
  readonly key: string;
  readonly everything: () => readonly string[];
  readonly asked: unknown[];
} {
  const host = transcriptHost(records);
  const fixture = createFixture("big", { hold: true });
  const asked: unknown[] = [];
  const source = (): CodeSource => ({
    ...fixture,
    readTail: (_session, place) => {
      asked.push(place);
      return Promise.resolve({ ...host.read(place) } as ReadAnswer);
    },
    read: (_session, after) => {
      asked.push({ after });
      return Promise.resolve({ ...host.read({ after }) } as ReadAnswer);
    },
  });
  return { source, key: fixture.focus ?? "", everything: host.everything, asked };
}

describe("a long session paged up to its first line", () => {
  it("brings every earlier line, once and in order, until the session's start, however long the transcript and its tool outputs", async () => {
    const records: Record_[] = Array.from({ length: 4000 }, (_, i) => round(i + 1)).flat();
    const { source, key, everything, asked } = mac(records);
    useCode.getState().attach(source());
    useCode.getState().open(key);
    await vi.advanceTimersByTimeAsync(50);
    let pages = 0;
    while ((useCode.getState().threads[key]?.hasEarlier ?? false) && pages < 5000) {
      const before = useCode.getState().threads[key]?.lines.length ?? 0;
      const added = await useCode.getState().showEarlier();
      await vi.advanceTimersByTimeAsync(5);
      if (!added) break;
      expect(useCode.getState().threads[key]?.lines.length ?? 0).toBeGreaterThan(before);
      pages += 1;
    }
    const thread = useCode.getState().threads[key];
    expect(thread?.hasEarlier).toBe(false);
    expect(thread?.lines).toEqual(everything());
    expect(pages).toBeGreaterThan(100);
    expect(asked.length).toBeGreaterThan(pages);
  });
});

const PEER = { kind: "peer", from: "uds:/tmp/cc-socks/1.sock" };
/** A turn the person's words reach the session in through a peer (Sylo's relay): the program marks it `isMeta` and frames it as it frames any message of a peer. */
const relayed = (words: string): Record_ => ({
  type: "user",
  isMeta: true,
  origin: PEER,
  message: { content: `Another Claude session sent a message:\n${words}\n\nThis came from another Claude session. Reply with SendMessage.` },
});
/** A message another session sent: its envelope, never the person's words. */
const envelope = (from: string): Record_ => ({
  type: "user",
  isMeta: true,
  origin: PEER,
  message: { content: `Another Claude session sent a message:\n<agent-message from="${from}">\nDone: ${from}\n</agent-message>` },
});

describe("the person's words relayed to a session", () => {
  it("are the person's own messages in the thread, from the newest page to the session's first line, and another session's envelopes are not", async () => {
    const records: Record_[] = Array.from({ length: 900 }, (_, i) => [
      ...(i % 9 === 0 ? [relayed(`relayed question ${i}`)] : []),
      ...(i % 4 === 0 ? [envelope(`lane-${i}`)] : []),
      ...round(i + 1).filter((r) => !(r.type === "user" && typeof (r.message as { content: unknown }).content === "string")),
    ]).flat();
    const { source, key, everything } = mac(records);
    useCode.getState().attach(source());
    useCode.getState().open(key);
    await vi.advanceTimersByTimeAsync(50);
    while (useCode.getState().threads[key]?.hasEarlier ?? false) {
      if (!(await useCode.getState().showEarlier())) break;
      await vi.advanceTimersByTimeAsync(5);
    }
    const lines = useCode.getState().threads[key]?.lines ?? [];
    expect(lines).toEqual(everything());
    // what the screen draws: a user item for each relayed message, in the words the person said, and no envelope of another session anywhere
    const rows = foldLines(lines, {
      harness: "claude",
      working: false,
      busy: false,
      first: undefined,
      earlier: [],
      earlierFrom: 0,
      sent: [],
      markers: [],
      from: 0,
      bySylo: [],
      taken: [],
    });
    const items = itemsOf(rows, { state: "waiting", stamps: createStamps(() => 1_000, 0, 5) });
    const people = items.filter((item): item is UserItem => item.kind === "user").map((item) => item.text);
    expect(people).toEqual(Array.from({ length: 100 }, (_, i) => `relayed question ${i * 9}`));
    expect(lines.some((line) => line.includes("agent-message") || line.includes("Another Claude session"))).toBe(false);
  });
});

describe("a page above that is asked for while the newest page is read", () => {
  it("is let go of without leaving the thread unable to page again", async () => {
    // the cache's lines are painted at once; the newest page of the session comes only after the person has already scrolled to the top and asked for the page above
    {
      const records: Record_[] = Array.from({ length: 300 }, (_, i) => round(i + 1)).flat();
      const first = mac(records);
      useCode.getState().attach(first.source());
      useCode.getState().open(first.key);
      await vi.advanceTimersByTimeAsync(50);
      await vi.advanceTimersByTimeAsync(WRITE_AFTER_MS + 50);
      resetCode();
      forgetStartKey();
      // the second visit: the session has grown by more than a page, and the host answers its newest page late
      records.push(...Array.from({ length: 40 }, (_, i) => round(301 + i)).flat());
      const host = transcriptHost(records);
      const base = first.source();
      let release: () => void = () => {};
      const late = new Promise<void>((resolve) => {
        release = resolve;
      });
      let releaseAbove: () => void = () => {};
      const lateAbove = new Promise<void>((resolve) => {
        releaseAbove = resolve;
      });
      const source: CodeSource = {
        ...base,
        readTail: async (_session, place) => {
          if ("last" in place) await late;
          else if ("before" in place) await lateAbove;
          return { ...host.read(place) } as ReadAnswer;
        },
        read: async (_session, after) => ({ ...host.read({ after }) }) as ReadAnswer,
      };
      useCode.getState().attach(source);
      useCode.getState().open(first.key);
      await vi.advanceTimersByTimeAsync(20);
      expect(useCode.getState().threads[first.key]?.cached).toBe(true);
      const asking = useCode.getState().showEarlier();
      await vi.advanceTimersByTimeAsync(5);
      expect(useCode.getState().threads[first.key]?.paging).toBe(true);
      release();
      await vi.advanceTimersByTimeAsync(50);
      releaseAbove();
      await vi.advanceTimersByTimeAsync(50);
      await asking;
      await vi.advanceTimersByTimeAsync(50);
      expect(useCode.getState().threads[first.key]?.paging).toBe(false);
      // and the thread pages on to the first line
      let pages = 0;
      while ((useCode.getState().threads[first.key]?.hasEarlier ?? false) && pages < 2000) {
        if (!(await useCode.getState().showEarlier())) break;
        await vi.advanceTimersByTimeAsync(5);
        pages += 1;
      }
      expect(useCode.getState().threads[first.key]?.lines).toEqual(host.everything());
    }
  });
});
