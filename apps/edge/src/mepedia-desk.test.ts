// The Mepedia desk: one ledger for the pipeline's steps, one report, and the time of the night (the arithmetic is tested in mepedia-schedule.test.ts).
import { describe, expect, it } from "vitest";
import { MEPEDIA_STEPS, MepediaDesk } from "./mepedia-desk.ts";

const NOW = Date.UTC(2026, 10, 4, 4);

function desk(over: { queue?: () => { done: number; total: number; finished: boolean } | undefined; cards?: number } = {}) {
  const kv = new Map<string, unknown>();
  const clock = { at: NOW };
  const logs: { event: string; fields: Record<string, unknown> }[] = [];
  const mepedia = new MepediaDesk({
    storage: { kv: { get: <T>(key: string) => kv.get(key) as T | undefined, put: (key: string, value: unknown) => void kv.set(key, value) } },
    now: () => clock.at,
    zone: () => "UTC",
    ...(over.queue === undefined ? {} : { queue: over.queue }),
    cards: async () => over.cards ?? 0,
    log: (event, fields) => void logs.push({ event, fields }),
  });
  return { mepedia, clock, logs };
}

describe("the pipeline's steps", () => {
  it("runs in the order capture, filing, dreaming, rebuild, writing, links, indexing", () => {
    expect(MEPEDIA_STEPS).toEqual(["capture", "filing", "merging", "dreaming", "rebuild", "writing", "links", "indexing"]);
  });

  it("books a step's runs, time, spend and how it ended, and gives the result back", async () => {
    const { mepedia, clock } = desk();
    let spent = 0;
    const result = await mepedia.step(
      "filing",
      async () => {
        clock.at += 1500;
        spent += 0.04;
        return 7;
      },
      { spent: () => spent },
    );
    expect(result).toBe(7);
    await mepedia.step("filing", async () => undefined, { held: () => true });
    const status = await mepedia.status();
    expect(status.steps.find((line) => line.step === "filing")).toMatchObject({ runs: 2, ms: 1500, costUsd: 0.04, lastOutcome: "held" });
    expect(status.costUsd).toBeCloseTo(0.04);
  });

  it("books a step that throws as failed and lets the error through", async () => {
    const { mepedia } = desk();
    await expect(
      mepedia.step("writing", async () => {
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    expect((await mepedia.status()).steps.find((line) => line.step === "writing")).toMatchObject({ runs: 1, lastOutcome: "failed" });
  });

  it("starts a new ledger a day after the first run", async () => {
    const { mepedia, clock } = desk();
    await mepedia.step("capture", async () => undefined);
    clock.at += 25 * 60 * 60_000;
    await mepedia.step("indexing", async () => undefined);
    const status = await mepedia.status();
    expect(status.steps.find((line) => line.step === "capture")?.runs).toBeUndefined();
    expect(status.steps.find((line) => line.step === "indexing")?.runs).toBe(1);
  });
});

describe("the report", () => {
  it("lists every step in pipeline order, with the rebuild's queue, the cards waiting and the next night", async () => {
    const { mepedia } = desk({ queue: () => ({ done: 38, total: 120, finished: false }), cards: 2 });
    const status = await mepedia.status();
    expect(status.steps.map((line) => line.step)).toEqual([...MEPEDIA_STEPS]);
    expect(status).toMatchObject({ queue: { done: 38, total: 120, finished: false }, cards: 2, nextNight: Date.UTC(2026, 10, 5, 4) });
  });

  it("logs numbers and fixed words only when the writing half of the pipeline ran", async () => {
    const { mepedia, clock, logs } = desk({ cards: 1 });
    await mepedia.step("capture", async () => undefined);
    await mepedia.report(NOW);
    expect(logs).toEqual([]);
    clock.at += 10;
    await mepedia.step("writing", async () => undefined);
    await mepedia.report(NOW);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({ event: "mepedia.status", fields: { cards: 1, writing_runs: 1, writing_outcome: "done", capture_runs: 1 } });
    expect(Object.values(logs[0]?.fields ?? {}).every((value) => typeof value === "number" || ["done", "held", "failed"].includes(String(value)))).toBe(true);
  });
});
