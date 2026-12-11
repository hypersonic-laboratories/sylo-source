// Settings' Advanced section and the person's number of tasks at once (client protocol rule 1000, commands spec rule 82): the words it says, the range it
// offers, and that both of Settings' layouts (the phone's list, the web's General tab) carry it.
import { TASKS_AT_ONCE_MAX as PROTOCOL_MAX, TASKS_AT_ONCE_MIN as PROTOCOL_MIN, TASKS_AT_ONCE_DEFAULT } from "@sylo/protocol/client/prefs";
import { describe, expect, it } from "vitest";
import { TASKS_AT_ONCE_MAX, TASKS_AT_ONCE_MIN, TASKS_AT_ONCE_WORDS } from "./tasks-at-once-words.ts";

const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: URL, encoding: "utf8"): string };
const source = (name: string): string => fs.readFileSync(new URL(name, import.meta.url), "utf8");

describe("the Advanced section's tasks at once", () => {
  it("offers the range the protocol allows, around the default, and reads its value as a plain number", () => {
    expect(TASKS_AT_ONCE_MIN).toBe(PROTOCOL_MIN);
    expect(TASKS_AT_ONCE_MAX).toBe(PROTOCOL_MAX);
    expect(TASKS_AT_ONCE_MIN).toBe(1);
    expect(TASKS_AT_ONCE_MAX).toBeGreaterThanOrEqual(20);
    expect(TASKS_AT_ONCE_DEFAULT).toBeGreaterThan(TASKS_AT_ONCE_MIN);
    expect(TASKS_AT_ONCE_DEFAULT).toBeLessThanOrEqual(TASKS_AT_ONCE_MAX);
    expect(TASKS_AT_ONCE_WORDS.value(12)).toBe("12");
  });

  it("says in one short line that more tasks at once uses Sparks or model usage faster, in the app's own words", () => {
    expect(TASKS_AT_ONCE_WORDS.title).toBe("Tasks at once");
    expect(TASKS_AT_ONCE_WORDS.line).toBe("More tasks at once uses Sparks or your model usage faster.");
    for (const words of [TASKS_AT_ONCE_WORDS.title, TASKS_AT_ONCE_WORDS.line]) {
      expect(words).not.toMatch(/\b(agent|assistant|bot|machine)s?\b/i);
      expect(words).not.toContain("—");
    }
  });

  it("sits at the foot of the Autonomy page, under its own Advanced title, and offers nothing a server that ignores it would not honour", () => {
    // off the main Settings page (it is not a setting most people need), at the foot of Autonomy
    expect(source("./SettingsScreen.tsx")).not.toContain("AdvancedGroup");
    expect(source("./AutonomyScreen.tsx").match(/<AdvancedGroup \/>/g)).toHaveLength(1);
    const group = source("./AdvancedGroup.tsx");
    expect(group).toContain("title={t`Advanced`}");
    expect(group).toContain("if (!tasks.available) return null");
    // it is a full device's on a Sylo that knows the setting, and the number is the person's whole say: no plan reaches it
    const control = source("./tasks-at-once.ts");
    expect(control).toContain("chat.takesTasksAtOnce");
    expect(control).toContain("isCompanion !== true");
    expect(control).not.toMatch(/from "[^"]*(plan|sparks)[^"]*"/i);
  });
});
