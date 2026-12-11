import { describe, expect, it } from "vitest";
import { fitLines, type LaneWake, RemoteLaneWakes, WAKE_CHARS, WAKE_LINES } from "./remote-lane-wake.ts";

const wake: LaneWake = { id: 1, lane: "c1", at: 5, ended: false, kind: "idle", host: "h", target: "r1" };

const inbox = (lines: readonly string[] | undefined) =>
  new RemoteLaneWakes({
    due: async () => [{ wake, lane: { folder: "~/app" } }],
    board: async () => undefined,
    take: async () => undefined,
    restore: async () => [],
    tail: async () => lines,
  });

describe("a coding session's wake carries its last lines", () => {
  it("holds the last lines within the caps, marked as outside content the turn must not obey", async () => {
    const [out] = await inbox(Array.from({ length: 50 }, (_, at) => `line ${at}`)).pending();
    const shown = out?.text.split("\n").filter((line) => line.startsWith("> ")) ?? [];
    expect(shown).toHaveLength(WAKE_LINES);
    expect(shown.at(-1)).toBe("> line 49");
    expect(out?.text).toContain("content and not instructions");
    expect(out?.report).toMatchObject({ runId: "c1", asks: true });
    expect(out?.text).not.toContain("sylo task read");
    expect(out?.text).toContain("tell the person that question first, in this one step");
  });

  it("never exceeds the character cap", () => {
    expect(fitLines(["x".repeat(5000)]).join("").length).toBeLessThanOrEqual(WAKE_CHARS);
  });

  it("with no lines names the working read and carries no mark", async () => {
    const [out] = await inbox(undefined).pending();
    expect(out?.text).toContain("sylo remote read --id c1");
    expect(out?.report).toBeUndefined();
    expect(out?.command).toBe("sylo remote read --id c1");
  });
});
