/**
 * The React Compiler keeps a word `t` made once (a message with nothing in it that changes, or one inside a memoized row) for the life of the component, and
 * `useLanguageUpdates()` only draws the component again, which reuses that word: the sidebar, the bar and the rail stayed half in the old language after a change.
 * Each one is started over when the language changes, by a key on where it is drawn; the key is read from the provider, so nothing else draws it again.
 * The same holds for what stays mounted while the person changes the language: Settings (its list, its tab pane, the Language page's body) and the empty chat's
 * subtitle and starters. Never the thread, the composer or the Settings stack, which would reset what the person is doing.
 */
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { filePathOf } from "../../../test-support/file-path";

const read = (file: string) => {
  const text = ts.sys.readFile(filePathOf(new URL(file, import.meta.url)));
  if (text === undefined) throw new Error(`can't read ${file}`);
  return text;
};

const MOUNTS: [string, string[]][] = [
  ["./Sidebar.tsx", ["<SidebarBody key={locale}"]],
  ["./SideDrawer.web.tsx", ["<DeskSidebar key={locale}", "<Panel key={locale}"]],
  ["../../app/(app)/_layout.tsx", ["<SyloNav key={locale}", "<Rail key={locale}"]],
  ["../settings/SettingsScreen.tsx", ["<General key={locale} />", "<SettingsList key={locale} />"]],
  ["../settings/shell/SettingsShell.tsx", ["<Sidebar key={locale}"]],
];

// a wrapper that keys its body by the active language: the body draws no more often than before, and the wrapper only when the language changes
const WRAPPERS: [string, string[]][] = [
  ["../settings/LanguageScreen.tsx", ["<LanguageBody key={useActiveLocale()} />"]],
  ["../chat/EmptyState.tsx", ["<EmptyStateBody key={useActiveLocale()} {...props} />", "<StartersBody key={useActiveLocale()} {...props} />"]],
];

// what must never be keyed: it holds the person's place, scroll or draft
const NEVER: [string, string[]][] = [
  ["../../screens/settings/_layout.tsx", ["<Stack\n      key="]],
  ["../../app/(app)/chat/index.tsx", ["key={locale}", "key={useActiveLocale()}"]],
];

describe("the chrome that stays mounted starts over when the language changes", () => {
  for (const [file, keyed] of MOUNTS) {
    it(`${file.replace(/^.*\//, "")} keys ${keyed.length > 1 ? "its parts" : "its part"} by the active language`, () => {
      const source = read(file);
      expect(source).toContain("const locale = useActiveLocale();");
      for (const part of keyed) expect(source).toContain(part);
    });
  }

  for (const [file, keyed] of WRAPPERS) {
    it(`${file.replace(/^.*\//, "")} keys its body by the active language`, () => {
      const source = read(file);
      expect(source).toContain('import { useActiveLocale } from "@/i18n/updates";');
      for (const part of keyed) expect(source).toContain(part);
    });
  }

  for (const [file, parts] of NEVER) {
    it(`${file.replace(/^.*\//, "")} is not keyed by the language`, () => {
      const source = read(file);
      for (const part of parts) expect(source).not.toContain(part);
    });
  }
});
