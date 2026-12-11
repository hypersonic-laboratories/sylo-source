// A sub-agent's lines are shown once. The program writes a transcript with MANY more raw lines than a reader needs (a thinking-only message, an attachment, the
// request records, a tool's progress), and one message as several lines (its text, then each call); the host numbers the raw lines and describes some, so a count
// of the lines a screen holds is never a line number. A session showed "Now the briefs." six times and every Agent call over and over for a sub-agent whose
// transcript holds each once, because the task window asked for the next page by a COUNT of the lines held (not the host's cursor) and merged what came at that
// count. Every test here reads a transcript of that shape through a host that numbers it as the real one does (./transcript-host.ts).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { closeCache, openCache, WRITE_AFTER_MS } from "@/core/cache/cache";
import type { CacheSealer, CacheShelf } from "@/core/cache/sealed-cache";
import type { ChatItem } from "@/features/chat/store";

import { createFixture } from "./fixture";
import type { Session } from "./model";
import type { CodeSource } from "./source";
import { stampsFor, taskItems } from "./task-items";
import { type Record_, transcriptHost } from "./transcript-host";
import { entryKey, forgetTasks, keepTaskForTests, keptEntry, pull, pullEarlier, useTasks } from "./useTaskLines";

vi.mock("react-native-mmkv", () => ({ createMMKV: () => ({}) }));
vi.mock("@/core/platform/random", () => ({ newId: () => "id" }));

const TASK = "aa6a7cbdda848076c";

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

beforeEach(() => {
  vi.useFakeTimers();
  openCache(sealer, shelf());
});
afterEach(() => {
  forgetTasks();
  closeCache({ wipe: true });
  vi.useRealTimers();
});

// ---- a transcript of the real shape (Claude Code 2.1.x, a sub-agent's own file) ------------------------------------------------------------------

const assistant = (id: string, blocks: unknown[]): Record_ => ({ type: "assistant", isSidechain: true, message: { id, role: "assistant", content: blocks } });
const result = (call: string, content: string): Record_ => ({
  type: "user",
  isSidechain: true,
  message: { role: "user", content: [{ type: "tool_result", tool_use_id: call, content }] },
});
const call = (id: string, name: string, input: Record<string, unknown>) => ({ type: "tool_use", id, name, input });
/** The records the program writes around a request to the model, which say nothing a reader needs. */
const around = (): Record_[] => [
  { type: "attachment", isSidechain: true },
  { type: "attachment", isSidechain: true },
  { type: "api-request-shape" },
  { type: "api-request-blob", message: { content: [{ type: "text", text: "a copy of what was said" }] } },
  { type: "api-request-blob", message: { content: "a copy of the results" } },
  { type: "api-request" },
];

/** One turn of the sub-agent: a thinking-only message, its words, three Agent calls the way 2.1.x writes them (one line for each block, one message id), and what came back. */
function turn(n: number): Record_[] {
  const id = `msg_${n}`;
  return [
    assistant(id, [{ type: "thinking", thinking: "..." }]),
    assistant(id, [{ type: "text", text: `Now the briefs, round ${n}.` }]),
    assistant(id, [call(`a${n}1`, "Agent", { description: `Build PR-N ${n}` })]),
    assistant(id, [call(`a${n}2`, "Agent", { description: `Build PR-W ${n}` })]),
    assistant(id, [call(`a${n}3`, "Agent", { description: `Bisect S6 ${n}` })]),
    { type: "progress", isSidechain: true, data: { type: "agent_progress" } },
    result(`a${n}1`, `done N ${n}`),
    { type: "progress", isSidechain: true, data: { type: "agent_progress" } },
    result(`a${n}2`, `done W ${n}`),
    ...around(),
    result(`a${n}3`, `done S ${n}`),
    // an older program's way: the words and a call in ONE line
    assistant(`${id}b`, [{ type: "text", text: `Checked round ${n}.` }, call(`b${n}`, "Bash", { command: `ls ${n}` })]),
    result(`b${n}`, `listed ${n}`),
    ...around(),
  ];
}

const opening = (): Record_[] => [
  { type: "user", isSidechain: true, message: { role: "user", content: "Build the three PRs." } },
  { type: "user", isSidechain: true, message: { role: "user", content: [{ type: "text", text: "<system-reminder>x</system-reminder>" }] } },
  ...around(),
];

function rig(records: Record_[]): {
  readonly source: CodeSource;
  readonly session: Session;
  readonly host: ReturnType<typeof transcriptHost>;
  readonly asked: unknown[];
} {
  const fixture = createFixture("backgroundlong", { hold: true });
  const session = fixture.snapshot().sessions.find((s) => s.key === fixture.focus);
  if (!session) throw new Error("no session");
  const host = transcriptHost(records);
  const asked: unknown[] = [];
  const source: CodeSource = {
    ...fixture,
    readTask: (_s, _t, place) => {
      asked.push(place);
      return Promise.resolve(host.read(place));
    },
  };
  return { source, session, host, asked };
}

const entryOf = (session: Session) => useTasks.getState().entries[entryKey(session, TASK)];

/** Every text and every tool row the rows show, as strings. */
function shown(session: Session): string[] {
  const entry = entryOf(session);
  if (entry?.window === undefined) return [];
  const all: ChatItem[] = taskItems({ window: entry.window, brief: entry.brief, harness: "claude", going: false, stamps: stampsFor(1_000_000) });
  return all.flatMap((item) => {
    if (item.kind === "user") return [`you: ${item.text}`];
    if (item.kind !== "assistant") return [];
    return [...(item.text === "" ? [] : [`says: ${item.text}`]), ...item.steps.map((step) => `step: ${step.label}`)];
  });
}

const count = (rows: readonly string[], row: string): number => rows.filter((each) => each === row).length;

describe("a sub-agent's transcript with many raw lines for each line a reader needs", () => {
  it("opens on its newest page and holds each line the host described once, in order", async () => {
    const records = [...opening(), ...Array.from({ length: 30 }, (_, i) => turn(i + 1)).flat()];
    const { source, session, host } = rig(records);
    await pull(source, session, TASK, true);
    const win = entryOf(session)?.window;
    const all = host.everything();
    expect(win?.lines).toEqual(all.slice(all.length - (win?.lines.length ?? 0)));
    expect(new Set(win?.lines).size).toBe(win?.lines.length);
  });

  it("while it goes: every poll adds only what is new, and no text or call is shown twice", async () => {
    const records = [...opening()];
    const { source, session, host } = rig(records);
    for (let n = 1; n <= 25; n += 1) {
      records.push(...turn(n));
      await pull(source, session, TASK, true);
      const win = entryOf(session)?.window;
      const all = host.everything();
      expect(win?.lines, `after turn ${n}`).toEqual(all.slice(all.length - (win?.lines.length ?? 0)));
      // a poll with nothing new reads again and changes nothing
      const same = entryOf(session);
      await pull(source, session, TASK, true);
      expect(entryOf(session)).toBe(same);
    }
    const rows = shown(session);
    for (let n = 1; n <= 25; n += 1) {
      expect(count(rows, `says: Now the briefs, round ${n}.`), `round ${n}`).toBe(1);
      expect(count(rows, `step: Agent Build PR-N ${n}`)).toBe(1);
      expect(count(rows, `step: Agent Build PR-W ${n}`)).toBe(1);
      expect(count(rows, `step: Agent Bisect S6 ${n}`)).toBe(1);
    }
    expect(count(rows, "you: Build the three PRs.")).toBe(1);
  });

  it("catches up after being closed while the task went on, each page merged once", async () => {
    const records = [...opening(), ...turn(1)];
    const { source, session, host } = rig(records);
    await pull(source, session, TASK, true);
    for (let n = 2; n <= 40; n += 1) records.push(...turn(n));
    await pull(source, session, TASK, true);
    const win = entryOf(session)?.window;
    const all = host.everything();
    expect(win?.lines).toEqual(all.slice(all.length - (win?.lines.length ?? 0)));
    expect(win?.lines.length).toBe(all.length);
  });

  it("goes up page by page to the brief with every line once, and asks for each page above once", async () => {
    const records = [...opening(), ...Array.from({ length: 40 }, (_, i) => turn(i + 1)).flat()];
    const { source, session, host, asked } = rig(records);
    await pull(source, session, TASK, true);
    let guard = 0;
    while (entryOf(session)?.window?.hasEarlier && guard++ < 40) {
      const before = entryOf(session)?.window?.lines.length ?? 0;
      expect(await pullEarlier(source, session, TASK)).toBe(true);
      expect(entryOf(session)?.window?.lines.length).toBeGreaterThan(before);
    }
    const win = entryOf(session)?.window;
    expect(win?.lines).toEqual(host.everything());
    expect(win?.hasEarlier).toBe(false);
    const befores = asked.filter((p): p is { before: number } => typeof p === "object" && p !== null && "before" in p).map((p) => p.before);
    expect(new Set(befores).size).toBe(befores.length);
    const rows = shown(session);
    expect(count(rows, "you: Build the three PRs.")).toBe(1);
    for (let n = 1; n <= 40; n += 1) expect(count(rows, `says: Now the briefs, round ${n}.`)).toBe(1);
  });

  it("paging above while it goes, and polling between the pages, never repeats a line", async () => {
    const records = [...opening(), ...Array.from({ length: 12 }, (_, i) => turn(i + 1)).flat()];
    const { source, session, host } = rig(records);
    await pull(source, session, TASK, true);
    let next = 13;
    let guard = 0;
    while (entryOf(session)?.window?.hasEarlier && guard++ < 40) {
      await pullEarlier(source, session, TASK);
      records.push(...turn(next++));
      await pull(source, session, TASK, true);
    }
    expect(entryOf(session)?.window?.lines).toEqual(host.everything());
  });

  it("reopens from the device's kept copy, and what it reads behind the copy adds only what is new", async () => {
    const records = [...opening(), ...Array.from({ length: 30 }, (_, i) => turn(i + 1)).flat()];
    const { source, session, host } = rig(records);
    keepTaskForTests(session, TASK);
    await pull(source, session, TASK, true);
    await vi.advanceTimersByTimeAsync(WRITE_AFTER_MS + 50);
    forgetTasks();
    const kept = keptEntry(session, TASK);
    expect(kept?.window?.lines.length).toBeGreaterThan(0);
    useTasks.setState({ entries: { [entryKey(session, TASK)]: kept } });
    records.push(...turn(31), ...turn(32));
    await pull(source, session, TASK, true);
    const win = entryOf(session)?.window;
    const all = host.everything();
    expect(win?.lines).toEqual(all.slice(all.length - (win?.lines.length ?? 0)));
    expect(new Set(win?.lines).size).toBe(win?.lines.length);
  });

  it("reopens from a kept copy cut short to its newest pages, and the pages above it still lead up to the brief with nothing lost or repeated", async () => {
    // 90 turns are about 900 lines: the copy keeps the newest 400, from a page boundary
    const records = [...opening(), ...Array.from({ length: 90 }, (_, i) => turn(i + 1)).flat()];
    const { source, session, host } = rig(records);
    keepTaskForTests(session, TASK);
    await pull(source, session, TASK, true);
    // the window is the newest page, joined by the pages a catch-up after more lines reads
    let guard = 0;
    while (entryOf(session)?.window?.hasEarlier && (entryOf(session)?.window?.lines.length ?? 0) < 700 && guard++ < 40)
      await pullEarlier(source, session, TASK);
    expect(entryOf(session)?.window?.lines.length).toBeGreaterThan(400);
    await vi.advanceTimersByTimeAsync(WRITE_AFTER_MS + 50);
    forgetTasks();
    const kept = keptEntry(session, TASK);
    expect(kept?.window?.lines.length).toBeLessThanOrEqual(400);
    expect(kept?.window?.hasEarlier).toBe(true);
    useTasks.setState({ entries: { [entryKey(session, TASK)]: kept } });
    records.push(...turn(91));
    await pull(source, session, TASK, true);
    guard = 0;
    while (entryOf(session)?.window?.hasEarlier && guard++ < 60) await pullEarlier(source, session, TASK);
    expect(entryOf(session)?.window?.lines).toEqual(host.everything());
    const rows = shown(session);
    expect(count(rows, "you: Build the three PRs.")).toBe(1);
    for (let n = 1; n <= 91; n += 1) expect(count(rows, `says: Now the briefs, round ${n}.`)).toBe(1);
  });

  it("holds each line once when the raw lines far outnumber the lines described: a read after the cursor stops at the host's limit with more waiting", async () => {
    const dense = (n: number): Record_[] => [...turn(n), ...Array.from({ length: 40 }, () => ({ type: "api-request" }))];
    const records = [...opening()];
    const { source, session, host } = rig(records);
    await pull(source, session, TASK, true);
    for (let n = 1; n <= 12; n += 1) records.push(...dense(n));
    await pull(source, session, TASK, true);
    for (let n = 13; n <= 14; n += 1) records.push(...dense(n));
    await pull(source, session, TASK, true);
    expect(entryOf(session)?.window?.lines).toEqual(host.everything());
    // and up from the newest page of such a transcript to the brief
    forgetTasks();
    await pull(source, session, TASK, true);
    let again = 0;
    while (entryOf(session)?.window?.hasEarlier && again++ < 40) await pullEarlier(source, session, TASK);
    expect(entryOf(session)?.window?.lines).toEqual(host.everything());
    const rows = shown(session);
    for (let n = 1; n <= 14; n += 1) expect(count(rows, `says: Now the briefs, round ${n}.`)).toBe(1);
  });
});
