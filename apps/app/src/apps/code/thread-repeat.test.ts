// The chat thread of a session is shown once as well: the lines the cache painted are carried on from the host's cursor, never laid over by a number. The host numbers a
// transcript's RAW lines (a thinking-only message, an attachment, a request record are numbers with no line), so the count of lines held is not a line number, and a
// newest page laid over the lines held at a count showed rounds twice (the same shape as the task's window, ./task-repeat.test.ts).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { closeCache, openCache, WRITE_AFTER_MS } from "@/core/cache/cache";
import type { CacheSealer, CacheShelf } from "@/core/cache/sealed-cache";

import { createFixture } from "./fixture";
import { keepIndex } from "./kept";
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
const around = (): Record_[] => [{ type: "attachment" }, { type: "api-request-shape" }, { type: "api-request-blob" }, { type: "api-request" }];
/** One round: a thinking-only message, its words and a call (one line each, one message id), what the call returned, and the records around a request. */
const round = (n: number): Record_[] => [
  assistant(`m${n}`, [{ type: "thinking" }]),
  assistant(`m${n}`, [{ type: "text", text: `round ${n}` }]),
  assistant(`m${n}`, [{ type: "tool_use", id: `t${n}`, name: "Bash", input: { command: `ls ${n}` } }]),
  { type: "user", message: { content: [{ type: "tool_result", tool_use_id: `t${n}`, content: `ok ${n}` }] } },
  ...around(),
];

const attachments = (count: number): Record_[] => Array.from({ length: count }, () => ({ type: "attachment" }));
/** A round with records between its lines, as the program writes them around a request: 8 raw lines for 3 described, and the 3 are not neighbours. */
const spacedRound = (n: number): Record_[] => {
  const [thinking, text, call, result] = round(n) as [Record_, Record_, Record_, Record_];
  return [thinking, text, ...attachments(2), call, ...attachments(2), result];
};
/** A round with a great many records after it: 18 raw lines for 3 described. */
const bulkyRound = (n: number): Record_[] => [...round(n).slice(0, 4), ...attachments(14)];

/** A Mac over `records`, which the test keeps adding to, for the thread's two ways of reading. */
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

async function visit(
  records: Record_[],
  then: () => void,
): Promise<{ readonly key: string; readonly everything: () => readonly string[]; readonly asked: unknown[] }> {
  const { source, key, everything, asked } = mac(records);
  useCode.getState().attach(source());
  useCode.getState().open(key);
  await vi.advanceTimersByTimeAsync(20);
  await vi.advanceTimersByTimeAsync(WRITE_AFTER_MS + 50);
  resetCode();
  then();
  useCode.getState().attach(source());
  useCode.getState().open(key);
  await vi.advanceTimersByTimeAsync(20);
  await vi.advanceTimersByTimeAsync(5000);
  return { key, everything, asked };
}

describe("a session opened again from the cache's lines", () => {
  it("goes on from the host's cursor: the lines it grew by come after the painted ones, each once", async () => {
    const records: Record_[] = Array.from({ length: 40 }, (_, i) => round(i + 1)).flat();
    const seen = await visit(records, () => records.push(...round(41), ...round(42)));
    const thread = useCode.getState().threads[seen.key];
    const all = seen.everything();
    expect(thread?.lines).toEqual(all.slice(all.length - (thread?.lines.length ?? 0)));
    expect(thread?.lines.at(-1)).toBe("tool returned: ok 42");
    expect(thread?.lines.filter((each) => each === "says: round 41")).toHaveLength(1);
    expect(thread?.cached).toBeUndefined();
  });

  it("takes the newest page when more than a page lies behind the painted lines, and nothing it shows is twice", async () => {
    const records: Record_[] = Array.from({ length: 40 }, (_, i) => round(i + 1)).flat();
    const seen = await visit(records, () => records.push(...Array.from({ length: 60 }, (_, i) => round(41 + i)).flat()));
    const thread = useCode.getState().threads[seen.key];
    const all = seen.everything();
    expect(thread?.lines).toEqual(all.slice(all.length - (thread?.lines.length ?? 0)));
    expect(new Set(thread?.lines).size).toBe(thread?.lines.length);
  });

  it("changes nothing when the session has not grown, and says it is settled", async () => {
    const records: Record_[] = Array.from({ length: 40 }, (_, i) => round(i + 1)).flat();
    const seen = await visit(records, () => {});
    const thread = useCode.getState().threads[seen.key];
    const all = seen.everything();
    expect(thread?.lines).toEqual(all.slice(all.length - (thread?.lines.length ?? 0)));
    expect(thread?.cached).toBeUndefined();
    expect(thread?.settled).toBe(true);
  });

  it("never lays the newest page over lines it repeats, however many raw lines lie between the lines: a session that grew past the host's 240-line read", async () => {
    const records: Record_[] = Array.from({ length: 3 }, (_, i) => spacedRound(i + 1)).flat();
    // 18 rounds more: 324 raw lines, so the read after the painted lines stops at the host's limit of 240 with more waiting; 63 lines are described in all, one page and
    // three over, so the newest page begins at raw line 9, inside what is painted, and the lines painted from raw line 9 on are on it
    const seen = await visit(records, () => records.push(...Array.from({ length: 18 }, (_, i) => bulkyRound(4 + i)).flat()));
    const thread = useCode.getState().threads[seen.key];
    const all = seen.everything();
    expect(thread?.lines).toEqual(all.slice(all.length - (thread?.lines.length ?? 0)));
    expect(new Set(thread?.lines).size).toBe(thread?.lines.length);
    expect(thread?.lines.at(-1)).toBe("tool returned: ok 21");
  });
});

describe("a long session opened again from the cache's lines", () => {
  /** The thread's lines are the end of the transcript, whole: every line once, in order, none left out. */
  const endOfTranscript = (key: string, all: readonly string[]): void => {
    const lines = useCode.getState().threads[key]?.lines ?? [];
    expect(lines).toEqual(all.slice(all.length - lines.length));
  };

  it("pages above without a gap, whether or not the slot had to leave its oldest lines out", async () => {
    // 400 rounds: 1600 described lines, so the slot (the newest 600) leaves lines out
    const records: Record_[] = Array.from({ length: 400 }, (_, i) => round(i + 1)).flat();
    const { source, key, everything } = mac(records);
    const all = everything();
    useCode.getState().attach(source());
    useCode.getState().open(key);
    await vi.advanceTimersByTimeAsync(20);
    // the person scrolls up past the 600 the slot keeps
    for (let page = 0; page < 14; page += 1) {
      await useCode.getState().showEarlier();
      await vi.advanceTimersByTimeAsync(20);
    }
    expect(useCode.getState().threads[key]?.lines.length).toBeGreaterThan(700);
    endOfTranscript(key, all);
    await vi.advanceTimersByTimeAsync(WRITE_AFTER_MS + 50);
    resetCode();
    useCode.getState().attach(source());
    useCode.getState().open(key);
    await vi.advanceTimersByTimeAsync(20);
    await vi.advanceTimersByTimeAsync(5000);
    endOfTranscript(key, all);
    const reopened = useCode.getState().threads[key]?.lines.length ?? 0;
    // then up again, from the lines the slot gave back: each page joins exactly where the lines held begin
    for (let page = 0; page < 6; page += 1) {
      await useCode.getState().showEarlier();
      await vi.advanceTimersByTimeAsync(20);
      endOfTranscript(key, all);
    }
    const lines = useCode.getState().threads[key]?.lines ?? [];
    expect(new Set(lines).size).toBe(lines.length);
    // the pages did come: a thread that could not page above would pass the checks above with the lines it had
    expect(lines.length).toBeGreaterThan(reopened + 200);
  });
});
