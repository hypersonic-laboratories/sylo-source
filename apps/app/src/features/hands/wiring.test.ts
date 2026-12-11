// Where Open at login is drawn and what the last page of setup is told: the two places a build or a page could quietly go back to promising
// a login item it has no switch for.
import { describe, expect, it } from "vitest";

// the app's tests have no Node types: the one call this makes, typed here
const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: URL, enc: "utf8"): string };
const read = (path: string) => fs.readFileSync(new URL(path, import.meta.url), "utf8");

describe("setup's last page", () => {
  it("is told Sylo opens at login only when the Mac says it does now", () => {
    const flow = read("./SetupFlow.tsx");
    expect(flow).toContain("SETUP.done.linked(login === true)");
    expect(flow).toContain("useLoginItem()");
  });

  it("closed part-way is later, not finished: closing() decides, so setup is not forced open at every launch", () => {
    expect(read("./SetupFlow.tsx")).toContain('if (closing(steps[at]) === "finished") keepSetupProgress("finished");');
  });
});

describe("apps", () => {
  it("have no section, no Add an app, no page and no setup step: any app will do once macOS allows it", () => {
    const page = read("./ComputerUseScreen.tsx");
    expect(page).not.toContain("Add an app");
    expect(page).not.toContain('title="Apps"');
    expect(page).not.toContain('hands.choose("app")');
    const flow = read("./SetupFlow.tsx");
    expect(flow).not.toContain("AppsStep");
    expect(flow).not.toContain("chooseApp");
    expect(read("./AppPolicyScreen.tsx")).not.toContain("removeApp");
  });
});

describe("Open at login in Settings", () => {
  it("is in general Settings, the list and its wide layout, which every desktop build has", () => {
    const settings = read("../settings/SettingsScreen.tsx");
    expect(settings.match(/<OpenAtLoginGroup\b/g)).toHaveLength(2);
  });

  it("is drawn on the app's own bridge, not Computer use's", () => {
    const row = read("./LoginRow.tsx");
    expect(row).toContain("export function OpenAtLoginGroup");
    expect(row).not.toContain("HANDS_HERE");
  });
});
