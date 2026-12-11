// An import is known from its source record, never from a run id (SPEC-4, C4). The run that carries on after a stop is `import-<source>r1`; the old code cut the id
// at "import-" and asked your Sylo about "<source>r1", a source that does not exist (F3b). The hooks run here over a minimal hook runtime, with a run going and the
// ports of the readings asking, so the ids asked of the server are exactly the sources the app holds.
import { beforeEach, describe, expect, it, vi } from "vitest";

const SOURCE = "AAECAwQFBgcICQoLDA0ODw";
const going = vi.hoisted(() => ({ runs: [] as { runId: string; kind: string; progress?: number }[] }));

vi.mock("react", () => ({
  useEffect: (effect: () => unknown) => void effect(),
  useState: <T>(initial: T) => [initial, () => {}] as const,
  useSyncExternalStore: <T>(_subscribe: unknown, get: () => T) => get(),
  useMemo: <T>(make: () => T) => make(),
  useCallback: <T>(fn: T) => fn,
  useRef: <T>(current: T) => ({ current }),
}));
vi.mock("@/features/things/run-link", () => ({ useRuns: (pick: (state: unknown) => unknown) => pick({ book: { going: going.runs } }) }));
vi.mock("@/features/things/time", () => ({ clockNow: () => 1_000_000 }));
vi.mock("../noted/use-held", () => ({ useHeldLines: () => [] }));
vi.mock("../noted/use-noted", () => ({ useMepediaSource: () => ({ noted: undefined, pages: {}, sources: undefined }) }));
vi.mock("../pages/use-pages", () => ({ usePages: () => ({ pages: [] }) }));
vi.mock("../sources/use-sources", () => ({
  useWatchSources: () => {},
  useSourcesState: () => ({ sources: [], standing: new Map(), status: "ready", forgetting: undefined }),
}));
vi.mock("@/features/chat/paste/paste-link", async () => {
  const { ImportReadings } = await import("@/features/chat/paste/import-readings");
  const asked: { source: string }[] = [];
  const importReadings = new ImportReadings({
    store: () => "store-1",
    listed: () => [],
    ask: (_requestId, source) => {
      asked.push({ source });
      return true;
    },
    newId: () => "req",
  });
  const state = { imports: [] as unknown[] };
  const importDesk = { subscribe: () => () => {}, getState: () => state };
  return { importDesk, importReadings, __asked: asked };
});

import * as link from "@/features/chat/paste/paste-link";
import { runReadsSource } from "../../chat/paste/import-runs";
import { runOf } from "./run-progress";
import { useImportCandidate, useImportLive } from "./use-import-live";

const asked = (link as unknown as { __asked: { source: string }[] }).__asked;

describe("imports are known from source records, never run ids (C4)", () => {
  beforeEach(() => {
    asked.length = 0;
    going.runs = [];
  });

  it("asks no source of the server for a run going: not for the run that carries on (import-<source>r1), not for the first, not for any", () => {
    going.runs = [
      { runId: `import-${SOURCE}r1`, kind: "import", progress: 40 },
      { runId: `import-${SOURCE}`, kind: "import" },
      { runId: "import-batch-7", kind: "import" },
    ];
    expect(() => useImportCandidate()).not.toThrow();
    expect(() => useImportLive()).not.toThrow();
    expect(asked).toEqual([]);
  });

  it("asks after a source only by its own id, when a screen opens that source", () => {
    going.runs = [{ runId: `import-${SOURCE}r1`, kind: "import", progress: 40 }];
    expect(() => useImportLive(SOURCE)).not.toThrow();
    expect(asked.map((each) => each.source)).toEqual([SOURCE]);
  });
});

describe("the run of a source is matched to a source id the app already holds (F3b)", () => {
  const runs = [
    { runId: `import-${SOURCE}r1`, progress: 40 },
    { runId: "import-OTHER", progress: 10 },
  ];
  it("finds the first run, and the one that carries on, by comparing with the source id", () => {
    expect(runOf([{ runId: `import-${SOURCE}`, progress: 5 }], SOURCE)?.progress).toBe(5);
    expect(runOf(runs, SOURCE)?.progress).toBe(40);
    expect(runOf(runs, "OTHER")?.progress).toBe(10);
  });
  it("never takes a run of another source for it, nor a source that only starts the same", () => {
    expect(runOf(runs, "NOPE")).toBeUndefined();
    expect(runOf([{ runId: `import-${SOURCE}x`, progress: 1 }], SOURCE)).toBeUndefined();
  });
});

describe("the name of the run that carries on (F3b)", () => {
  const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
  const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: string | URL, encoding: "utf8"): string };
  const edge = (file: string): string => fs.readFileSync(new URL(`../../../../../edge/src/${file}`, import.meta.url), "utf8");

  it("is the base run, r and the count of resumes in the edge, which is the name runOf matches", () => {
    const dollar = "$";
    expect(edge("history-replay.ts")).toContain(`runId: \`${dollar}{cursor.baseRun}r${dollar}{cursor.resumes + 1}\``);
    expect(edge("import-desk.ts")).toContain(`const runId = \`import-${dollar}{source.source}\`;`);
  });

  it("is a run of a source the app holds, and of no other, for the chat's bubbles too", () => {
    expect(runReadsSource(`import-${SOURCE}`, [SOURCE])).toBe(true);
    expect(runReadsSource(`import-${SOURCE}r1`, [SOURCE])).toBe(true);
    expect(runReadsSource(`import-${SOURCE}r12`, ["OTHER", SOURCE])).toBe(true);
    expect(runReadsSource(`import-${SOURCE}r1`, ["OTHER"])).toBe(false);
    expect(runReadsSource(`import-${SOURCE}x`, [SOURCE])).toBe(false);
    expect(runReadsSource("import-batch-7", [SOURCE])).toBe(false);
  });
});
