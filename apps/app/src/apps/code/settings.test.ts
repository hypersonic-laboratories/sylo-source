import { beforeEach, describe, expect, it } from "vitest";
import { filePathOf } from "../../../test-support/file-path";
import { allows, DEFAULTS, readSwitches, setSwitch, useCodeSettings } from "./settings";

beforeEach(() => useCodeSettings.setState(DEFAULTS));

describe("Remote's switches", () => {
  it("start as the designs have them: the conversation alone, the Journal written but not read, the Vault and payments off", () => {
    expect(DEFAULTS).toEqual({
      tools: false,
      memory: true,
      journalWrite: true,
      journalRead: false,
      tasks: true,
      allTasks: false,
      browser: true,
      vault: false,
      pay: false,
      picturesInPanel: false,
    });
  });

  it("a switch changes alone", () => {
    setSwitch("tools", true);
    expect(useCodeSettings.getState()).toEqual({ ...DEFAULTS, tools: true });
  });

  it("reads what was kept, a switch added since takes its default, and what is not a switch is dropped", () => {
    expect(readSwitches({ tools: true, vault: "yes", nonsense: true })).toEqual({ ...DEFAULTS, tools: true });
    expect(readSwitches(undefined)).toEqual(DEFAULTS);
    expect(readSwitches(7)).toEqual(DEFAULTS);
  });

  it("all tasks is only on while tasks are", () => {
    setSwitch("allTasks", true);
    expect(allows("allTasks")).toBe(true);
    setSwitch("tasks", false);
    expect(allows("allTasks")).toBe(false);
    expect(allows("tasks")).toBe(false);
  });
});

// The capability switches are saved on this device and enforced by nothing yet: the `sylo` tool runs on the server, which cannot read a device's storage, so a
// switch that is drawn while only the device holds it would say "off" and change nothing. They are drawn once the account holds them and the server enforces
// them (#1948's side), and this holds the page to that.
const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: string, encoding: "utf8"): string; readdirSync(path: string): string[] };
const here = filePathOf(new URL("./", import.meta.url));
const source = (name: string) => fs.readFileSync(`${here}${name}`, "utf8");

describe("the capability switches while nothing enforces them", () => {
  it("are not drawn, and may be drawn only once they are no longer kept on the device alone", () => {
    const screen = source("SettingsScreen.tsx");
    expect(screen).toMatch(/const ENFORCED = (true|false);/);
    expect(screen).toMatch(/\{ENFORCED \? \(/);
    if (/const ENFORCED = true;/.test(screen)) {
      // drawn: then they must live where the server reads them, not in this device's storage
      expect(source("settingsKept.ts"), "the switches are drawn but only this device keeps them").not.toMatch(/\bkv\b/);
    } else {
      expect(screen).toContain("const ENFORCED = false;");
    }
  });

  it("are changed by nothing but the settings page", () => {
    const callers = fs
      .readdirSync(here)
      .filter((name) => /\.tsx?$/.test(name) && !name.includes(".test.") && !["settings.ts", "SettingsScreen.tsx", "journalSwitch.ts"].includes(name))
      .filter((name) => /\b(setSwitch|allows)\(/.test(source(name)));
    expect(callers).toEqual([]);
  });

  it("let the Journal's own switch follow the account, and no other, which the server enforces (rule 1076)", () => {
    const sets = [...source("journalSwitch.ts").matchAll(/setSwitch\(("[^"]+")/g)].map((match) => match[1]);
    expect(sets.length).toBeGreaterThan(0);
    expect(new Set(sets)).toEqual(new Set(['"journalWrite"']));
  });
});
