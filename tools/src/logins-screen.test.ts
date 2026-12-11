import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// The Logins page is a list of logins with one separate way to add one, and nothing else on it: no combined "Vault" view, no second list
// of sites inside it. These hold the line in the app's source, as the other screens' tests do.
const APP = fileURLToPath(new URL("../../apps/app/src/", import.meta.url));
const source = (path: string): string => readFileSync(join(APP, path), "utf8");
const code = (path: string): string => source(path).replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, "");

describe("the Logins page", () => {
  it("is called Logins in the tab table, the Settings list, the stack and the soon page, and nowhere Secure store", () => {
    expect(code("features/settings/shell/tabs.ts")).toContain('title: "Logins"');
    expect(code("features/settings/SettingsScreen.tsx")).toContain("title={t`" + "Logins`}");
    expect(code("screens/settings/_layout.tsx")).toContain('name="logins" options={{ title: t`Logins` }}');
    expect(code("features/settings/soon.ts")).toContain("return t`Logins`;");
    for (const file of [
      "features/settings/shell/tabs.ts",
      "features/settings/SettingsScreen.tsx",
      "screens/settings/_layout.tsx",
      "features/settings/VaultTabs.tsx",
    ]) {
      expect(source(file), file).not.toMatch(/Secure store|secure-store/);
    }
    expect(existsSync(join(APP, "app/settings/logins.tsx"))).toBe(true);
    expect(existsSync(join(APP, "app/settings/secure-store.tsx"))).toBe(false);
  });

  it("has no combined Vault view: its route and its all-in-one part are gone", () => {
    expect(existsSync(join(APP, "app/settings/vault/index.tsx"))).toBe(false);
    expect(code("features/vault/VaultScreen.tsx")).not.toMatch(/"all"|export function VaultScreen/);
    expect(code("screens/settings/_layout.tsx")).not.toContain("vault/index");
  });

  it("adds a login from a command of its own, apart from the list, and keeps the never-signs-in sites off the page", () => {
    const page = code("features/vault/VaultScreen.tsx");
    // the Add row is the first row of the logins' card, drawn above the windowed rows so a long list never pushes it away
    expect(page).toMatch(/styles\.addTop[\s\S]*?<ActionRow title=\{t`Add a login`\}/);
    expect(page).not.toMatch(/NeverFillGroup/);
    expect(page).toContain('openSettingsPage("never-fill")');
    expect(code("features/settings/VaultTabs.tsx")).toMatch(/NeverFillScreen[\s\S]*<NeverFillGroup/);
  });
});
