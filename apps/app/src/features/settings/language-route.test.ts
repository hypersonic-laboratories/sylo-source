// The Language row opens its own screen (not Appearance), and Appearance no longer lists the languages. Read as source, like the AI & your data test:
// the screens pull in React Native, the routes do not need it.
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { filePathOf } from "../../../test-support/file-path";

const read = (rel: string) => ts.sys.readFile(filePathOf(new URL(rel, import.meta.url))) ?? "";
const settings = read("./SettingsScreen.tsx");
const appearance = read("./AppearanceScreen.tsx");
const language = read("./LanguageScreen.tsx");
const tabs = read("./shell/tabs.ts");

describe("Settings > Language", () => {
  it("is opened by the Language row of the list and of the General tab", () => {
    const rows = settings.split("\n").filter((l) => l.includes("<Row") && l.includes("icon={LANGUAGE}"));
    expect(rows).toHaveLength(2);
    for (const row of rows) expect(row).toContain('href={"/settings/language" as Href}');
    expect(settings).not.toMatch(/LANGUAGE[^\n]*\/settings\/appearance/);
  });

  it("lists System, English, 한국어 and Español with the current one checked, and applies at once", () => {
    expect(language).toContain("LANGUAGE_CHOICES.map");
    expect(language).toContain("selected={language === choice}");
    expect(language).toContain("set({ language: choice })");
  });

  it("is gone from Appearance", () => {
    expect(appearance).not.toMatch(/LANGUAGE_CHOICES|language/i);
  });

  it("belongs to the General tab", () => {
    expect(tabs).toMatch(/language: "general"/);
  });
});
