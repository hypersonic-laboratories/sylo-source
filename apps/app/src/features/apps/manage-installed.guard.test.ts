import { describe, expect, it } from "vitest";

// the app's tests have no Node types: the one call this makes, typed here
const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: URL, encoding: "utf8"): string };

describe("Manage apps moves any installed app", () => {
  const source = fs.readFileSync(new URL("./ManageApps.tsx", import.meta.url), "utf8");

  it("hands the rules the installed apps (useApps().apps), not the build's fixed tab list", () => {
    // the fixed list is `APPS` in nav/use-apps: with it, place() and dropAt() ignore Remote and every other app the person added
    expect(source).not.toMatch(/\bAPPS\b/);
    expect(source).toContain("const { placement, apps, set: setPlacement, ready } = useApps();");
    expect(source).toMatch(/place\(apps, placement, id, group\)/);
    expect(source).toMatch(/dropAt\(apps, placement, layout, id/);
  });

  it("lists only the three groups: no built-in skills, no installed skills or souls, and a link to the page that does", () => {
    expect(source).not.toMatch(/PodOthers|usePodBuiltins|usePodOthers|setPodBuiltin/);
    expect(source).toContain('"/settings/installed"');
    expect(source).toContain("manage-get-apps");
  });

  it("draws a row as its glyph and name alone: a pod app's glyph from the pack, never its drawn tile, and no source line", () => {
    const row = fs.readFileSync(new URL("./ManageRow.tsx", import.meta.url), "utf8");
    expect(row).not.toMatch(/PodTile|sourceLine|manage-source/);
    expect(row).toMatch(/<AppGlyph id=\{id\} selected=\{false\} size=\{24\} \/>/);
  });

  it("opens the app's own page from its row, and lets the menu shrink away before a pick moves anything", () => {
    const row = fs.readFileSync(new URL("./ManageRow.tsx", import.meta.url), "utf8");
    expect(row).toContain("onPress={() => onOpen(id)}");
    expect(source).toMatch(/const open = useCallback\(\(id: AppId\) => close\(\(\) => router\.push\(itemHref\(/);
    // the move waits for the menu's own closing time; a pick that committed at once unmounted the menu in the same render and its exit never played
    expect(source).toMatch(/setTimeout\(\(\) => move\(id, key\), reducedMotion \? 0 : ms\(CLOSE_MS\)\)/);
    expect(source).toContain("onPick={(key, app) => pick(key, app.id)}");
  });
});
