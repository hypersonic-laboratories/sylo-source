// Settings' root lists every row the same way: a plate with an icon at its start (parts.tsx Row and ToggleRow draw it). A row added without one fails here.
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { filePathOf } from "../../../test-support/file-path";

/** The screens whose list rows are all plated: the root and the pages under it that open another page. */
const SCREENS = [
  "SettingsScreen.tsx",
  "NotificationsRow.tsx",
  "LegalScreen.tsx",
  "AiDataScreen.tsx",
  "PlanScreen.tsx",
  "SparksMeter.tsx",
  "data/DataControls.tsx",
  // Data controls: the real build's page and the sample build's, each with the "AI & your data" row (the same plate as under Legal info)
  "DeleteAccountScreen.tsx",
  "DataScreen.tsx",
];
const read = (name: string): string => ts.sys.readFile(filePathOf(new URL(`./${name}`, import.meta.url))) ?? "";
const source = read("SettingsScreen.tsx");

/** The opening tag of each `<Row` and `<ToggleRow` in the file (to its closing `>`, past any `{...}` in its props). */
function tags(text: string): { tag: string; line: number }[] {
  const found: { tag: string; line: number }[] = [];
  for (const match of text.matchAll(/<(Row|ToggleRow)\b/g)) {
    let depth = 0;
    let end = match.index;
    for (; end < text.length; end++) {
      const c = text[end];
      if (c === "{") depth++;
      else if (c === "}") depth--;
      else if (c === ">" && depth === 0 && text[end - 1] !== "=") break;
    }
    found.push({ tag: text.slice(match.index, end + 1), line: text.slice(0, match.index).split("\n").length });
  }
  return found;
}

describe("Settings' rows", () => {
  it("each has an icon, so the lists keep one column of plates", () => {
    expect(source).not.toBe("");
    const rows = tags(source);
    expect(rows.length).toBeGreaterThan(15);
    const bare = rows.filter(({ tag }) => !/\bicon=/.test(tag) && !/\bleading=/.test(tag));
    expect(bare.map(({ line }) => `SettingsScreen.tsx:${line}`)).toEqual([]);
  });

  it("so does each `Row` of the pages under it (their switches are settings, not links)", () => {
    for (const name of SCREENS) {
      // a file renamed or moved reads as nothing, which would pass for a screen with no bare row
      expect(read(name), name).not.toBe("");
      const bare = tags(read(name)).filter(({ tag }) => tag.startsWith("<Row") && !/\bicon=/.test(tag) && !/\bleading=/.test(tag));
      expect(bare.map(({ line }) => `${name}:${line}`)).toEqual([]);
    }
  });

  it('the "Your pod is yours" banner\'s shield is the same 40 pt plate as the rows under it, not a smaller disc', () => {
    const data = read("DataScreen.tsx");
    expect(data).toMatch(/<GlyphPlate icon=\{\{ ios: "lock\.shield"/);
    expect(data).not.toMatch(/privacyGlyph|width: 32/);
  });

  it("none is the old big row", () => {
    expect(source).not.toMatch(/<Row\s[^>]*\bbig\b/);
    expect(source).not.toMatch(/BIG_INSET/);
  });
});
