// A direct visit to /code/settings draws the settings page's own bones from its first frame (it once drew the "Remote" tab title over an empty
// body and then a list's rows for ~300 ms before the page). The bones are kept in the first chunk (./fallback), so they are read here from the sources they stand in for.
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { filePathOf } from "../../test-support/file-path";

function read(relative: string): string {
  return ts.sys.readFile(filePathOf(new URL(relative, import.meta.url))) ?? "";
}

describe("Code settings' first frame", () => {
  const wait = read("./SettingsWait.tsx");
  const page = read("../apps/code/SettingsScreen.tsx");
  const bar = read("../apps/code/Parts.tsx");

  it("is the page's own title and bar, in the bar's own place", () => {
    expect(page).toContain("<Bar title={t`Code settings`} />");
    expect(wait).toMatch(/<Trans>Code settings<\/Trans>/);
    // the same padding, minimum height and side room as Parts' Bar, so the page's title does not move when it comes
    for (const same of ["paddingHorizontal: 12, paddingBottom: 8, gap: 8, minHeight: 56", "minWidth: layout.hit * 2 + 8"]) {
      expect(bar, same).toContain(same);
      expect(wait, same).toContain(same);
    }
    expect(wait).toMatch(/paddingTop: insets\.top \+ 6/);
  });

  it("holds the bones of each section the page always draws, drawn from the first frame (no delay) and cut when the page comes", () => {
    for (const heading of ["Conversation", "Where sessions run", "Journal"]) expect(page, heading).toContain(`<Group title={t\`${heading}\`}`);
    expect(wait).toContain("const SECTIONS = [2, 1, 3] as const;");
    expect(wait).toMatch(/delay=\{0\}/);
    expect(wait).toContain('exit="cut"');
  });

  it("is what both steps before the page draw: the layout's chunk on the way (at this address) and the page's own screen on the way", () => {
    const fallback = read("./fallback.tsx");
    expect(fallback).toMatch(/if \(key === REMOTE_SETTINGS\) return createElement\(SettingsWait\)/);
    expect(fallback).toMatch(/layoutOpensThread\(pathname\) \? RemoteWait : SettingsWait/);
    expect(fallback).not.toMatch(/RemoteWait : TabFallback/);
  });
});
