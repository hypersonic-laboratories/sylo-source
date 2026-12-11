// How an import source's reading stands: kept from the source frames, and one source read once for a bubble that shows it.
import type { ListedSource } from "@sylo/protocol/client/frames";
import { describe, expect, test } from "vitest";

import { READING, STOPPED_CARRY, X25 } from "../../mepedia/imports/status.fixtures";
import { ImportReadings, type ReadingPorts, readingOf } from "./import-readings";

const skipped = { not_about_you: 0, instruction: 0, question: 0, chatter: 0 };
const source = (id: string, extraction: Partial<NonNullable<ListedSource["extraction"]>> = {}, kind: ListedSource["kind"] = "import"): ListedSource =>
  ({
    source: id,
    kind,
    at: 1,
    version: 1,
    state: "kept",
    facts: 0,
    extraction: { state: "reading", chunks: 3, done: 0, facts: 0, same: 0, leftOut: 0, dropped: 0, skipped, ...extraction },
  }) as ListedSource;

function readings(more: Partial<ReadingPorts> = {}) {
  const asked: { requestId: string; source: string; store: string }[] = [];
  let ids = 0;
  const ports: ReadingPorts = {
    store: () => "store-1",
    listed: () => [],
    ask: (requestId, src, store) => {
      asked.push({ requestId, source: src, store });
      return true;
    },
    newId: () => `req-${++ids}`,
    ...more,
  };
  return { r: new ImportReadings(ports), asked };
}

describe("readingOf", () => {
  test("the state and progress of an import's extraction, with no counts of its own; nothing for another kind of source or for one without", () => {
    expect(readingOf(source("a", { state: "done", done: 3, facts: 4 }))).toEqual({ state: "done", chunks: 3, done: 3, sourceState: "kept" });
    expect(readingOf(source("a", {}, "document" as ListedSource["kind"]))).toBeUndefined();
    expect(readingOf({ ...source("a"), extraction: undefined } as ListedSource)).toBeUndefined();
  });

  test("a history import's progress is kept with the reading, and a change in it is told on", () => {
    const history = { phase: "reading", from: "2023-01-02", to: "2025-12-30", day: "2024-03-05", messages: 100, read: 40 } as const;
    expect(readingOf(source("a", { history }))?.history).toEqual(history);
    expect(readingOf(source("a"))).not.toHaveProperty("history");
    const { r } = readings();
    let told = 0;
    r.subscribe(() => void told++);
    r.hear({ kind: "source", source: source("a", { history }) });
    r.hear({ kind: "source", source: source("a", { history }) });
    expect(told).toBe(1);
    r.hear({ kind: "source", source: source("a", { history: { ...history, day: "2024-04-01", read: 50 } }) });
    expect(told).toBe(2);
    r.hear({ kind: "source", source: source("a", { history: { ...history, day: "2024-04-01", read: 50, phase: "paused", paused: "sparks" } }) });
    expect(told).toBe(3);
  });
});

describe("hear", () => {
  test("a source frame is kept and told on, and the same again is not", () => {
    const { r } = readings();
    let told = 0;
    r.subscribe(() => void told++);
    r.hear({ kind: "source", source: source("a") });
    r.hear({ kind: "source", source: source("a") });
    r.hear({ kind: "source", source: source("a", { done: 1 }) });
    expect(told).toBe(2);
    expect(r.get("a")?.done).toBe(1);
  });
  test("a newer state always wins: an answer or a list read before the source moved on never takes it back", () => {
    const { r, asked } = readings({ listed: () => [{ ...source("a", { done: 1 }), version: 2 }] });
    r.want("a");
    // the reading ends while the answer to the read is on its way: the answer and the list still hold "1 of 3"
    r.hear({ kind: "source", source: { ...source("a", { state: "done", done: 3, facts: 2 }), version: 3 } });
    r.hear({ kind: "source_view", requestId: asked[0]?.requestId ?? "", outcome: "answered", read: { source: { ...source("a", { done: 1 }), version: 2 } } });
    expect(r.get("a")).toMatchObject({ state: "done", done: 3 });
    r.hear({ kind: "sources" });
    expect(r.get("a")).toMatchObject({ state: "done", done: 3 });
    // a later version moves it on
    r.hear({ kind: "source", source: { ...source("a", { state: "stopped", done: 2, cut: "person" }), version: 4 } });
    expect(r.get("a")?.state).toBe("stopped");
  });
  test("the list changing brings in what it holds", () => {
    const { r } = readings({ listed: () => [source("a", { state: "done", done: 3, facts: 2 })] });
    r.hear({ kind: "sources" });
    expect(r.get("a")?.state).toBe("done");
  });
});

describe("the status the server made", () => {
  const withStatus = (id: string, status: NonNullable<ListedSource["status"]> | undefined, version = 1): ListedSource =>
    ({ ...source(id), version, ...(status === undefined ? {} : { status }) }) as ListedSource;
  test("is kept with the reading, copied as the server said it, never counted again", () => {
    expect(readingOf(withStatus("a", X25))?.status).toEqual(X25);
    expect(readingOf(withStatus("a", undefined))).not.toHaveProperty("status");
  });
  test("a change in it is told on, the same again is not", () => {
    const { r } = readings();
    let told = 0;
    r.subscribe(() => void told++);
    r.hear({ kind: "source", source: withStatus("a", READING) });
    r.hear({ kind: "source", source: withStatus("a", { ...READING }) });
    expect(told).toBe(1);
    r.hear({ kind: "source", source: withStatus("a", { ...READING, line: "Reading November 2024" }, 2) });
    expect(told).toBe(2);
  });
});

describe("later (Forgotten later)", () => {
  test("is the server's note on a forgotten import's status, by its source id, and nothing for any other", () => {
    const { r } = readings();
    r.hear({
      kind: "source",
      source: {
        ...source("b", { state: "done", done: 3 }),
        state: "forgotten",
        deletedAt: 5,
        status: { phase: "forgotten", title: "Imported from ChatGPT", later: "Forgotten later", quiet: true },
      } as ListedSource,
    });
    r.hear({ kind: "source", source: { ...source("a", { state: "done", done: 3 }), status: X25 } as ListedSource });
    expect(r.later("b")).toBe("Forgotten later");
    expect(r.later("a")).toBeUndefined();
    expect(r.later("import-b")).toBeUndefined();
    expect(r.later("unknown")).toBeUndefined();
  });
});

describe("want", () => {
  test("reads a source nothing has said anything of, once", () => {
    const { r, asked } = readings();
    r.want("a");
    r.want("a");
    expect(asked).toEqual([{ requestId: "req-1", source: "a", store: "store-1" }]);
    r.hear({ kind: "source_view", requestId: "req-1", outcome: "answered", read: { source: source("a", { state: "done", done: 3, facts: 1 }) } });
    expect(r.get("a")?.state).toBe("done");
  });
  test("asks nothing for one already known", () => {
    const { r, asked } = readings();
    r.hear({ kind: "source", source: source("a") });
    r.want("a");
    expect(asked).toEqual([]);
  });
  test("waits for the store to be named, then asks", () => {
    let store: string | undefined;
    const { r, asked } = readings({ store: () => store });
    r.want("a");
    expect(asked).toEqual([]);
    store = "store-2";
    r.hear({ kind: "sources" });
    expect(asked[0]?.store).toBe("store-2");
  });
  test("a refusal is asked again when the list next says something, not on the refusal itself", () => {
    const { r, asked } = readings();
    r.want("a");
    r.hear({ kind: "source_view", requestId: "req-1", outcome: "refused" });
    expect(asked).toHaveLength(1);
    r.hear({ kind: "sources" });
    expect(asked).toHaveLength(2);
  });
  test("nothing is asked after the chat is linked again until a bubble wants it", () => {
    const { r, asked } = readings();
    r.want("a");
    r.reset();
    r.hear({ kind: "sources" });
    expect(asked).toHaveLength(1);
    r.want("a");
    expect(asked).toHaveLength(2);
  });
});

describe("the sources being read now", () => {
  test("lists those still reading, as the same array until one changes, and leaves out a source once it is done", () => {
    const readings = new ImportReadings({ store: () => "s", listed: () => [], ask: () => false, newId: () => "r" });
    expect(readings.reading()).toEqual([]);
    const first = readings.reading();
    expect(readings.reading()).toBe(first);
    const make = (state: "reading" | "done", done: number) => ({ ...source("src-1", { state, chunks: 10, done, facts: 3, same: 0 }), version: done + 1 });
    readings.hear({ kind: "source", source: make("reading", 4) });
    const next = readings.reading();
    expect(next).not.toBe(first);
    expect(next).toEqual([["src-1", { state: "reading", chunks: 10, done: 4, sourceState: "kept" }]]);
    expect(readings.reading()).toBe(next);
    readings.hear({ kind: "source", source: make("done", 10) });
    expect(readings.reading()).toEqual([]);
  });
});

describe("holding", () => {
  const history = { phase: "reading", from: "2023-01-02", to: "2025-12-30", messages: 10, read: 1 } as const;
  test("says a history is paused, or stopped for its allowance (which wins), and nothing once they are done", () => {
    const { r } = readings();
    expect(r.holding()).toBeUndefined();
    const paused = { ...READING, phase: "paused" as const };
    r.hear({ kind: "source", source: { ...source("a", { history: { ...history, phase: "paused", paused: "provider" } }), status: paused } as ListedSource });
    expect(r.holding()).toBe("paused");
    r.hear({ kind: "source", source: { ...source("b", { state: "stopped", done: 1, history }), status: STOPPED_CARRY } as ListedSource });
    expect(r.holding()).toBe("stopped");
    r.hear({
      kind: "source",
      source: { ...source("b", { state: "done", done: 3, history: { ...history, phase: "done" } }), status: X25, version: 2 } as ListedSource,
    });
    expect(r.holding()).toBe("paused");
  });
  test("a stop by the person is not held, and a stop with no Carry on from the server is not either (C6)", () => {
    const { r } = readings();
    r.hear({
      kind: "source",
      source: {
        ...source("b", { state: "stopped", cut: "spend", done: 1, history }),
        status: { ...STOPPED_CARRY, carryOn: undefined },
      } as unknown as ListedSource,
    });
    expect(r.holding()).toBeUndefined();
  });
});
