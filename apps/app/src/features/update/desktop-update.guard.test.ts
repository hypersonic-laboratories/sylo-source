import { describe, expect, it } from "vitest";

// the app's tests have no Node types: the one call this makes, typed here
const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: URL, encoding: "utf8"): string };
const read = (rel: string) => fs.readFileSync(new URL(rel, import.meta.url), "utf8");

/**
 * The desktop app has to find out about a new build on its own, say so over the window, mark it in the sidebar, and install it when nobody is there. A
 * report: the apps never updated themselves and never showed a new version; they asked the feed every six hours (so were always a build behind),
 * and a window left in front never counted as idle (so nothing went in by itself). Each guard fails if its piece is taken out.
 */
describe("the desktop app's update, by itself", () => {
  const updates = read("../../../../desktop/src-tauri/src/updates/mod.rs");
  const agent = read("../../../../desktop/src-tauri/src/home/update/mod.rs");
  const minutes = (source: string, name: string) => Number(new RegExp(`const ${name}: Duration = Duration::from_secs\\((\\d+) \\* 60\\)`).exec(source)?.[1]);
  // The window's updater keeps its timings in `Cadence` (production's and staging's, a field in each): the longest of a field's, in minutes.
  const cadence = (source: string, field: string) =>
    Math.max(...[...source.matchAll(new RegExp(`\\b${field}: Duration::from_secs\\((\\d+) \\* 60\\)`, "g"))].map((found) => Number(found[1])));

  it("asks its feed at least every half hour, in the window's updater and in a hosting Mac's agent", () => {
    expect(cadence(updates, "every")).toBeLessThanOrEqual(30);
    expect(minutes(agent, "CHECK_EVERY")).toBeLessThanOrEqual(30);
  });

  it("asks again when the window comes to the front after ten minutes", () => {
    expect(cadence(updates, "focus_stale")).toBeLessThanOrEqual(10);
    expect(updates).toMatch(/updates\.check_if_stale\(updates\.cadence\.focus_stale\)/);
  });

  it("counts a window left in front with nobody at the Mac as idle, so a ready build goes in", () => {
    expect(updates).toMatch(/activity\.idle\(input\)/);
    expect(updates).toMatch(/hid_idle_ms\(\)/);
  });

  it("shows the update over the window and on the sidebar's button", () => {
    expect(read("../../app/_layout.tsx")).toMatch(/<DesktopUpdateFrame>/);
    expect(read("../../nav/sylonav/useBar.ts")).toMatch(/dot: unread \|\| asks \|\| updating/);
    expect(read("./use-update-waiting.ts")).toMatch(/updateWaiting\(useAppUpdate\(\)\)/);
  });
});
