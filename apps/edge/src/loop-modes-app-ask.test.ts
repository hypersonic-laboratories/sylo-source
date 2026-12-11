// A task's app ask is the Runs' own decision, made once at its start: the loop hands Runs the predicate, and the first message's line is firm only for an ask so decided.
import type { RunsHost, RunsOptions } from "@sylo/loop/runs";
import { describe, expect, it, vi } from "vitest";
import { APP_ASK_LINE, loopRuns } from "./loop-wiring.ts";

const seen = vi.hoisted(() => ({ host: undefined as RunsHost<unknown> | undefined, options: undefined as RunsOptions | undefined }));
vi.mock("@sylo/loop/runs", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@sylo/loop/runs")>()),
  // biome-ignore lint/style/useNamingConvention: the module's own export name
  Runs: class {
    constructor(host: RunsHost<unknown>, options: RunsOptions) {
      seen.host = host;
      seen.options = options;
    }
  },
}));

const built = () => loopRuns(async () => ({ skills: [], off: [] }), { skillHint: async () => undefined } as unknown as RunsHost<unknown>, {} as RunsOptions);

describe("a task's app ask", () => {
  it("is decided by the predicate the loop gives Runs", () => {
    built();
    expect(seen.options?.appAsk?.("make me an app called Dash for the tab bar")).toBe(true);
    expect(seen.options?.appAsk?.("what is the weather")).toBe(false);
  });

  it("is told firmly in the first message only when the Runs decided it, and as advice otherwise", async () => {
    built();
    const firm = await seen.host?.skillHint?.("r-1", "Build the Dash tab-bar thing", true);
    expect(firm).toContain(APP_ASK_LINE);
    expect(firm).not.toContain("advice");
    const other = await seen.host?.skillHint?.("r-1", "Build the Dash tab-bar thing", false);
    expect(other ?? "").not.toContain(APP_ASK_LINE);
  });
});
