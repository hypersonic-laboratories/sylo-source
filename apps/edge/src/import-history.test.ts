// biome-ignore-all lint/security/noSecrets: ids and copy written out, which only look random.
// A deep import as a source (client protocol, change `history_import`), end to end in workerd: a history body is taken whole in its own limits (a paste's 1 MiB
// does not cut it), refused whole when it is not a body as the format holds it, kept as a source whose reading is the replay's, whose words no device reads back;
// a paste with no `history` still goes to the pasted import's reading, unchanged; and Carry on is refused for anything that is not a stopped deep import.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { CAPS_MINOR } from "@sylo/protocol/client/caps";
import type { SourceFrame, SourceImportFrame, SourceImportResultFrame } from "@sylo/protocol/client/frames";
import { buildHistory, type HistoryMessage } from "@sylo/protocol/client/history";
import { splitHistory } from "@sylo/protocol/client/imports";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PlainStore } from "./plain-store.ts";
import { syloStub } from "./sylo.ts";
import { connect, type Device } from "./test-device.ts";

// No model: the deep import's replay finds none and waits, and a test ends it by deleting the words.
vi.mock("./turn-host.ts", () => ({ turnModel: () => undefined, labelModel: () => undefined }));

void env;

interface Open {
  readonly device: Device;
  readonly store: string;
}

const opened = new Map<string, Device>();

async function setUp(user: string, caps: readonly string[] = ["history_import"]): Promise<Open> {
  const device = await connect(user);
  opened.set(user, device);
  device.send({ type: "hello", minor: CAPS_MINOR, afterSeq: 0, client: "test/1.0", caps: caps as never });
  const sync = await device.drain();
  const named = sync.find((frame) => frame.type === "notes");
  return { device, store: named?.type === "notes" ? named.store : "" };
}

const DAY = 24 * 60 * 60_000;
const START = Date.UTC(2023, 0, 5, 10, 0, 0);
// The two histories over 1 MiB go through the socket whole: under a second here, but over five seconds on a CI runner busy with other parts, so they get their own time.
const BIG_MS = 20_000;

/** A history of `count` messages over about three years, each `width` characters of words, in `conversations` conversations. */
function history(count: number, width = 60, years = 3): { readonly text: string; readonly days: number; readonly first: string; readonly last: string } {
  const messages: HistoryMessage[] = Array.from({ length: count }, (_, each) => ({
    conversation: each % 40,
    at: START + Math.floor((each * years * 365 * DAY) / count),
    t: `I enjoy thing number ${each}. ${"x".repeat(Math.max(0, width - 30))}`,
  }));
  const built = buildHistory("chatgpt", messages);
  if (built === undefined) {
    throw new Error("the test's history is not a body");
  }
  const days = new Set(messages.map((message) => new Date(message.at).toISOString().slice(0, 10)));
  return {
    text: built.text,
    days: days.size,
    first: new Date(built.firstAt).toISOString().slice(0, 10),
    last: new Date(built.lastAt).toISOString().slice(0, 10),
  };
}

function frames(text: string, importId: string, asHistory = true): SourceImportFrame[] {
  const cut = splitHistory(text) ?? [];
  const total = Array.from(text).length;
  return cut.map((part, at) => ({
    type: "source_import" as const,
    opId: `${importId}-${at + 1}`,
    import: importId,
    from: "chatgpt" as const,
    recognised: "sure" as const,
    total,
    part: at + 1,
    parts: cut.length,
    text: part,
    ...(asHistory ? { history: true as const } : {}),
  }));
}

async function sendAll(device: Device, list: readonly SourceImportFrame[]): Promise<SourceImportResultFrame> {
  // In batches the socket can carry; the last part's answer says whether the body was taken.
  for (let at = 0; at < list.length; at += 50) {
    device.send(...list.slice(at, at + 50));
  }
  const last = list.at(-1);
  const arrival = await device.until((frame) => frame.type === "source_import_result" && frame.opId === last?.opId, 60_000);
  return arrival.frame as SourceImportResultFrame;
}

function sourceOf(device: Device, source: string): SourceFrame | undefined {
  return device.arrivals.flatMap(({ frame }) => (frame.type === "source" && frame.source === source ? [frame] : [])).at(-1);
}

async function bodyOf(user: string, source: string): Promise<string | undefined> {
  return runInDurableObject(syloStub(env, user), (_instance, state) => new PlainStore(state.storage, "local").sources.bodies.body(source));
}

async function sourcesOf(user: string): Promise<number> {
  return runInDurableObject(syloStub(env, user), (_instance, state) => new PlainStore(state.storage, "local").sources.count());
}

describe("a deep import as a source", () => {
  afterEach(async () => {
    // Each test ends its import by deleting the words, which stops a replay that waits for a model.
    for (const [user, device] of opened) {
      const made = device.arrivals.flatMap(({ frame }) => (frame.type === "source_import_result" && frame.source !== undefined ? [frame.source] : []));
      const store = device.arrivals.flatMap(({ frame }) => (frame.type === "notes" ? [frame.store] : [])).at(0) ?? "";
      for (const source of made) {
        device.send({ type: "source_delete", opId: `del-${source}`, store, source });
        await device.until((frame) => frame.type === "note_result" && frame.opId === `del-${source}`);
      }
      void user;
    }
    opened.clear();
  }, 20_000);

  it(
    "takes a history of 15,000 messages over three years whole, with the first day and the last in its progress (nothing cut to the newest slice)",
    async () => {
      const body = history(15_000, 70);
      expect(body.text.length).toBeGreaterThan(1_000_000);
      const { device } = await setUp("history-edge-whole");
      const result = await sendAll(device, frames(body.text, "HHHHHHHHHHHHHHHHHHHHA1"));
      expect(result).toMatchObject({ outcome: "done" });
      const source = result.source ?? "";
      expect(source).not.toBe("");
      // The body is kept whole and the replay's days run from the first message's day to the last's.
      expect(await bodyOf("history-edge-whole", source)).toBe(body.text);
      const listed = await vi.waitFor(() => {
        const found = sourceOf(device, source);
        if (found?.extraction?.history === undefined) {
          throw new Error("no progress yet");
        }
        return found;
      });
      expect(listed.extraction?.history).toMatchObject({ from: body.first, to: body.last, messages: 15_000 });
      expect(listed.extraction?.chunks).toBe(body.days + 1);
    },
    BIG_MS,
  );

  it(
    "takes a history of over 3 MiB whole, where a paste is cut at 1 MiB",
    async () => {
      const body = history(5000, 640);
      expect(new TextEncoder().encode(body.text).length).toBeGreaterThan(3 * 1024 * 1024);
      const { device } = await setUp("history-edge-big");
      const result = await sendAll(device, frames(body.text, "HHHHHHHHHHHHHHHHHHHHB1"));
      expect(result).toMatchObject({ outcome: "done" });
      expect(await bodyOf("history-edge-big", result.source ?? "")).toBe(body.text);
      // The same bytes as a paste are over the paste's limits: refused as too large, as ever.
      const { device: other } = await setUp("history-edge-big-paste");
      expect(() => other.send(...frames(body.text, "HHHHHHHHHHHHHHHHHHHHB2", false).slice(0, 1))).toThrow(/invalid_frame/u);
    },
    BIG_MS,
  );

  it("refuses a body with a line that is not as the format holds it, whole, and makes no source", async () => {
    const body = history(200);
    const lines = body.text.split("\n");
    lines[100] = "{not json";
    const { device } = await setUp("history-edge-bad");
    const result = await sendAll(device, frames(lines.join("\n"), "HHHHHHHHHHHHHHHHHHHHC1"));
    expect(result).toMatchObject({ outcome: "refused", code: "refused" });
    expect(await sourcesOf("history-edge-bad")).toBe(0);
  });

  it("answers no part of a deep import's words to a device that asks", async () => {
    const body = history(300);
    const { device, store } = await setUp("history-edge-private");
    const result = await sendAll(device, frames(body.text, "HHHHHHHHHHHHHHHHHHHHD1"));
    device.send({ type: "source_get", requestId: "get-1", source: result.source ?? "", store, part: 1 });
    const view = (await device.until((frame) => frame.type === "source_view" && frame.requestId === "get-1")).frame;
    expect(view).toMatchObject({ code: "gone" });
  });

  it("sends a paste with no history to the pasted import's reading, as ever", async () => {
    const { device } = await setUp("history-edge-paste");
    const paste = ["I enjoy tea.", "I enjoy jazz."].join("\n");
    const result = await sendAll(device, [
      {
        type: "source_import",
        opId: "paste-1",
        import: "HHHHHHHHHHHHHHHHHHHHE1",
        from: "chatgpt",
        recognised: "sure",
        total: Array.from(paste).length,
        part: 1,
        parts: 1,
        text: paste,
      },
    ]);
    expect(result).toMatchObject({ outcome: "done" });
    const kept = await runInDurableObject(syloStub(env, "history-edge-paste"), (_instance, state) => [
      state.storage.kv.get("imports.reading") !== undefined,
      state.storage.kv.get("imports.history") !== undefined,
    ]);
    expect(kept).toEqual([true, false]);
    expect(sourceOf(device, result.source ?? "")?.extraction?.history).toBeUndefined();
  });

  it("shuts the door on another import while a replay is kept, after its head is forgotten at 24 hours", async () => {
    const body = history(120);
    const { device } = await setUp("history-edge-one");
    try {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(Date.UTC(2026, 10, 7, 9, 0, 0));
      const first = await sendAll(device, frames(body.text, "HHHHHHHHHHHHHHHHHHHHG1"));
      expect(first).toMatchObject({ outcome: "done" });
      // A day and an hour on, the import's head is forgotten (rule 449); the replay, still waiting on its model, is not.
      vi.setSystemTime(Date.UTC(2026, 10, 8, 10, 0, 0));
      await runInDurableObject(syloStub(env, "history-edge-one"), (_instance, state) => {
        state.storage.sql.exec("DELETE FROM import_heads");
      });
      const again = await sendAll(device, frames(body.text, "HHHHHHHHHHHHHHHHHHHHG2"));
      expect(again).toMatchObject({ outcome: "refused", code: "too_many" });
      const paste = await sendAll(device, [
        {
          type: "source_import",
          opId: "g3-1",
          import: "HHHHHHHHHHHHHHHHHHHHG3",
          from: "chatgpt",
          recognised: "sure",
          total: 12,
          part: 1,
          parts: 1,
          text: "I enjoy tea.",
        },
      ]);
      expect(paste).toMatchObject({ outcome: "refused", code: "too_many" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("refuses Carry on for a source that is no stopped deep import", async () => {
    const body = history(100);
    const { device, store } = await setUp("history-edge-resume");
    const result = await sendAll(device, frames(body.text, "HHHHHHHHHHHHHHHHHHHHF1"));
    device.send({ type: "source_resume", opId: "res-1", store, source: result.source ?? "" });
    expect((await device.until((frame) => frame.type === "note_result" && frame.opId === "res-1")).frame).toMatchObject({ outcome: "refused", code: "gone" });
    device.send({ type: "source_resume", opId: "res-2", store, source: "AAAAAAAAAAAAAAAAAAAAAA" });
    expect((await device.until((frame) => frame.type === "note_result" && frame.opId === "res-2")).frame).toMatchObject({ outcome: "refused", code: "gone" });
    device.send({ type: "source_resume", opId: "res-3", store: "AAAAAAAAAAAAAAAAAAAAAA", source: result.source ?? "" });
    expect((await device.until((frame) => frame.type === "note_result" && frame.opId === "res-3")).frame).toMatchObject({ outcome: "refused", code: "stale" });
  });
});
