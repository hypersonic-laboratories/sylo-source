// The model chip on a session started at the computer: shown with the model the host reported, read-only.
import { describe, expect, it } from "vitest";

const node = (globalThis as { process?: { getBuiltinModule?: (id: string) => unknown } }).process;
const fs = node?.getBuiltinModule?.("node:fs") as { readFileSync(path: URL, encoding: "utf8"): string };
const tools = fs.readFileSync(new URL("./ComposerTools.tsx", import.meta.url), "utf8");
const sheet = fs.readFileSync(new URL("./settingsSheet.ts", import.meta.url), "utf8");

describe("the model chip of a session the person started at the computer", () => {
  it("is read-only: a pick goes nowhere, the check follows the model the host reported, and the sheet says where to change it", () => {
    expect(tools).toContain("fixedOn?: string | undefined");
    expect(tools).toMatch(/if \(!fixed\) onPick\(id\)/);
    expect(sheet).toMatch(/const standing = fixed \? value : \(next \?\? value\)/);
    expect(sheet).toMatch(/note: fixedModelWords\(hostName\)/);
    expect(tools).toMatch(/note: fixedModelWords\(fixedOn\)/);
  });

  it("takes no model pick from the header's sheet either", () => {
    // the header's sheet presses through `applyChoice` (./settingsSheet.ts), which SessionSettings.test.ts runs
    expect(fs.readFileSync(new URL("./SessionSettings.tsx", import.meta.url), "utf8")).toContain("applyChoice(sessionKey, settings, models, id)");
    expect(sheet).toMatch(/if \(settings\.kind === "fixed" && settings\.forks !== true\) return;\s+(\/\/[^\n]*\s+)?if \(id === ""/);
  });

  it("is pickable under the capability alone, and then says the pick starts a new session", () => {
    expect(tools).toMatch(/continuesNew\?: boolean/);
    const composer = fs.readFileSync(new URL("./CodeComposer.tsx", import.meta.url), "utf8");
    // the list is read-only unless the connection can carry a session on, and the line over the composer names the model and the computer
    expect(sheet).toMatch(/const fixed = settings\.kind === "fixed" && settings\.forks !== true/);
    expect(composer).toMatch(/forkModelWords\(nameOfModel\(program, models, settings\.nextModel\), hostName\)/);
  });

  it("has no permission chip to leave out: Remote offers no modes", () => {
    expect(tools).not.toMatch(/ModeChip|modeRows/);
    expect(sheet).not.toMatch(/modeRows|heldWords/);
    // the new-session screen and the composer offer none either, and show no approval card
    const read = (name: string) => fs.readFileSync(new URL(name, import.meta.url), "utf8");
    expect(read("./NewThread.tsx")).not.toMatch(/ModeChip|modesFor|\bmode\b/);
    expect(read("./CodeComposer.tsx")).not.toMatch(/toolCard|Docked|useDockRoom/);
  });
});
