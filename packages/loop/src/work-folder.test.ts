import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { describe, expect, test } from "vitest";
import type { CheckpointStore } from "./store.ts";
import { textOf, usage } from "./testing.ts";
import {
  FILE_CUT_LINE,
  folderKey,
  isFileId,
  MAX_FILE_CHARS,
  MAX_FILES,
  MAX_FOLDER_CHARS,
  renderTranscript,
  resultId,
  taskFileId,
  WorkFolder,
} from "./work-folder.ts";

function memory(): CheckpointStore & { readonly held: Map<string, Uint8Array> } {
  const held = new Map<string, Uint8Array>();
  return {
    held,
    put: async (key, bytes) => void held.set(key, bytes),
    get: async (key) => held.get(key),
    delete: async (key) => void held.delete(key),
  };
}

function folderOver(store = memory()): { readonly folder: WorkFolder; readonly store: ReturnType<typeof memory>; readonly tick: () => number } {
  let now = 1_000;
  let drawn = 0;
  const folder = new WorkFolder(store, {
    now: () => (now += 10),
    newId: () => {
      drawn += 1;
      return `${String(drawn).padStart(9, "0")}-aaaa`;
    },
  });
  return { folder, store, tick: () => now };
}

describe("ids", () => {
  test("a result's id is w and nine characters of a random id, and a task's is task- and its run", () => {
    expect(resultId("1b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bed")).toBe("w1b9d6bcdb");
    expect(isFileId(resultId("ZZZ"))).toBe(true);
    expect(isFileId(taskFileId("run-1"))).toBe(true);
    for (const bad of ["", "w123", "work/w123456789", "../w123456789", "task-", "task-a/b", "W123456789"]) {
      expect(isFileId(bad)).toBe(false);
    }
  });
});

describe("keeping and reading", () => {
  test("keeps a text whole under a fresh id and reads it back with the work that wrote it", async () => {
    const { folder } = folderOver();
    const id = await folder.keep("t1", "turn-1", "the whole page", "result", { floorAt: 7, title: "A page" });
    expect(id).toMatch(/^w[a-z0-9]{9}$/u);
    expect(await folder.read("t1", id ?? "")).toEqual({ text: "the whole page", work: "turn-1", kind: "result", time: 1_010, floorAt: 7 });
    expect(await folder.list("t1")).toEqual([{ id, kind: "result", work: "turn-1", chars: 14, time: 1_010, floorAt: 7, title: "A page" }]);
  });

  test("a thread reads only its own files: another thread's id, and the main thread's, are absent", async () => {
    const { folder } = folderOver();
    const id = (await folder.keep("t1", "turn-1", "mine", "result")) ?? "";
    expect(await folder.read("t2", id)).toBeUndefined();
    expect(await folder.read(undefined, id)).toBeUndefined();
    const main = (await folder.keep(undefined, "turn-2", "main", "result")) ?? "";
    expect((await folder.read(undefined, main))?.text).toBe("main");
    expect(await folder.read("t1", main)).toBeUndefined();
  });

  test("reads nothing for an id that is not one, whatever the store holds", async () => {
    const { folder, store } = folderOver();
    store.held.set("folder/t1/../secret", new TextEncoder().encode("x"));
    expect(await folder.read("t1", "../secret")).toBeUndefined();
    expect(await folder.read("t1", "w123456789")).toBeUndefined();
  });

  test("a task's transcript is kept under its own id and replaced when kept again", async () => {
    const { folder } = folderOver();
    await folder.keep("t1", "run-1", "first", "task", { id: taskFileId("run-1") });
    await folder.keep("t1", "run-1", "second", "task", { id: taskFileId("run-1") });
    expect((await folder.read("t1", "task-run-1"))?.text).toBe("second");
    expect(await folder.list("t1")).toHaveLength(1);
  });

  test("cuts a text past the file size, with a line that says so, never in the middle of a character", async () => {
    const { folder } = folderOver();
    const id = (await folder.keep("t1", "turn-1", "😀".repeat(MAX_FILE_CHARS + 5), "result")) ?? "";
    const kept = (await folder.read("t1", id))?.text ?? "";
    expect(kept.endsWith(`\n${FILE_CUT_LINE}`)).toBe(true);
    expect(Array.from(kept).length).toBe(MAX_FILE_CHARS + Array.from(`\n${FILE_CUT_LINE}`).length);
    expect(kept).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/u);
  });
});

describe("the bounds", () => {
  test("keeps at most 200 files in a thread, the oldest going first, bodies and all", async () => {
    const { folder, store } = folderOver();
    const ids: string[] = [];
    for (let at = 0; at < MAX_FILES + 3; at += 1) {
      ids.push((await folder.keep("t1", `turn-${at}`, `text ${at}`, "result")) ?? "");
    }
    expect(await folder.list("t1")).toHaveLength(MAX_FILES);
    expect(await folder.read("t1", ids[0] ?? "")).toBeUndefined();
    expect(store.held.has(`${folderKey("t1")}/${ids[0]}`)).toBe(false);
    expect((await folder.read("t1", ids[3] ?? ""))?.text).toBe("text 3");
    expect((await folder.read("t1", ids.at(-1) ?? ""))?.text).toBe(`text ${MAX_FILES + 2}`);
  });

  test("keeps at most 4,000,000 characters in a thread, the oldest going first, and always the newest", async () => {
    const { folder } = folderOver();
    const ids: string[] = [];
    for (let at = 0; at < 11; at += 1) {
      ids.push((await folder.keep("t1", `turn-${at}`, "x".repeat(MAX_FILE_CHARS), "result")) ?? "");
    }
    const held = await folder.list("t1");
    expect(held.reduce((total, file) => total + file.chars, 0)).toBeLessThanOrEqual(MAX_FOLDER_CHARS);
    expect(held.map((file) => file.id)).toEqual(ids.slice(-10));
  });
});

describe("dropping", () => {
  test("drops the files of one work, and no other", async () => {
    const { folder, store } = folderOver();
    const a = (await folder.keep("t1", "turn-1", "a", "result")) ?? "";
    const b = (await folder.keep("t1", "turn-2", "b", "result")) ?? "";
    await folder.keep("t1", "turn-1", "c", "task", { id: "task-turn-1" });
    await folder.dropWork("t1", "turn-1");
    expect(await folder.read("t1", a)).toBeUndefined();
    expect(await folder.read("t1", "task-turn-1")).toBeUndefined();
    expect((await folder.read("t1", b))?.text).toBe("b");
    expect([...store.held.keys()].filter((key) => key.startsWith("folder/t1/"))).toEqual([`folder/t1/${b}`]);
  });

  test("forgets a thread whole: index and bodies, and nothing of another", async () => {
    const { folder, store } = folderOver();
    await folder.keep("t1", "turn-1", "a", "result");
    const other = (await folder.keep("t2", "turn-2", "b", "result")) ?? "";
    await folder.forget("t1");
    expect(await folder.list("t1")).toEqual([]);
    expect([...store.held.keys()].filter((key) => key.startsWith("folder/t1"))).toEqual([]);
    expect((await folder.read("t2", other))?.text).toBe("b");
  });

  test("a deleted message takes the files of its run and every file written at or after it, and keeps the earlier ones", async () => {
    const { folder, tick } = folderOver();
    const early = (await folder.keep("t1", "turn-1", "early", "result")) ?? "";
    const runs = (await folder.keep("t1", "run-9", "its run", "result")) ?? "";
    const at = tick() + 1;
    const late = (await folder.keep("t1", "turn-3", "late", "result")) ?? "";
    const otherThread = (await folder.keep("t2", "turn-4", "elsewhere", "result")) ?? "";
    await folder.forgetFrom("t1", at, "run-9");
    expect((await folder.read("t1", early))?.text).toBe("early");
    expect(await folder.read("t1", runs)).toBeUndefined();
    expect(await folder.read("t1", late)).toBeUndefined();
    expect((await folder.read("t2", otherThread))?.text).toBe("elsewhere");
  });

  test("writes nothing for work that began before the thread was forgotten", async () => {
    const { folder } = folderOver();
    const since = folder.forgotten("t1");
    await folder.forget("t1");
    expect(await folder.keep("t1", "turn-1", "late", "result", { since })).toBeUndefined();
    expect(await folder.list("t1")).toEqual([]);
    expect(await folder.keep("t1", "turn-2", "fresh", "result", { since: folder.forgotten("t1") })).toBeDefined();
  });

  test("changes made together all land: the index never loses a file to a race", async () => {
    const { folder } = folderOver();
    const ids = await Promise.all(Array.from({ length: 20 }, (_, at) => folder.keep("t1", `turn-${at}`, `text ${at}`, "result")));
    expect(new Set(ids).size).toBe(20);
    expect(await folder.list("t1")).toHaveLength(20);
  });
});

describe("renderTranscript", () => {
  const assistant = (content: AgentMessage extends { role: "assistant" } ? never : unknown): AgentMessage =>
    ({ role: "assistant", content, api: "t", provider: "t", model: "t", usage: usage(), stopReason: "toolUse", timestamp: 1 }) as unknown as AgentMessage;
  const result = (text: string): AgentMessage => ({
    role: "toolResult",
    toolCallId: "c",
    toolName: "sylo",
    content: [{ type: "text", text }],
    isError: false,
    timestamp: 1,
  });

  test("lays out the brief, the model's own words whole, each command it ran and each result as given", () => {
    const words = `I will look at ${"every page ".repeat(300)}first.`;
    const text = renderTranscript([
      { role: "user", content: "Find flights to Lisbon.", timestamp: 1 },
      assistant([
        { type: "text", text: words },
        { type: "toolCall", id: "c", name: "sylo", arguments: { command: "sylo web search --query lisbon" } },
      ]),
      result("[whole result kept as work/wabcdefghi, 9000 characters]\nresults\n(The rest is kept: sylo task read --id work/wabcdefghi --offset 600.)"),
      { role: "user", content: "Only after 10am.", timestamp: 2 },
      assistant([{ type: "text", text: "Done: wrote the doc." }]),
    ]);
    expect(text).toContain(words);
    expect(text).toBe(
      [
        "Brief:",
        "Find flights to Lisbon.",
        "",
        "Step 1",
        words,
        "$ sylo web search --query lisbon",
        "",
        "Result:",
        "[whole result kept as work/wabcdefghi, 9000 characters]\nresults\n(The rest is kept: sylo task read --id work/wabcdefghi --offset 600.)",
        "",
        "The person added:",
        "Only after 10am.",
        "",
        "Step 2",
        "Done: wrote the doc.",
      ].join("\n"),
    );
  });

  test("names a picture and drops a thinking part", () => {
    const text = renderTranscript([
      assistant([
        { type: "thinking", thinking: "secret plan" },
        { type: "toolCall", id: "c", name: "sylo", arguments: {} },
      ]),
      {
        role: "toolResult",
        toolCallId: "c",
        toolName: "sylo",
        content: [{ type: "image", data: "AAAA", mimeType: "image/png" }],
        isError: false,
        timestamp: 1,
      },
    ]);
    expect(text).not.toContain("secret plan");
    expect(text).toContain("$ sylo");
    expect(text).toContain("[a picture]");
    expect(textOf).toBeDefined();
  });
});
