// Every way into a fact opens the one sheet (apps/app/src/features/mepedia/noted/FactDetail.tsx): the Facts list, a day's facts, Just learned, a
// page's notes and its "Also noted", a sentence's citation, the globe's panel, the Journal and a source's facts. This is how that stays true: the
// receipt, the step and the acts are drawn in that one file, the old per-list variants are gone, and no sheet refuses a change for want of a connection.
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const FEATURES = fileURLToPath(new URL("../../apps/app/src/features/", import.meta.url));

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      return sources(path);
    }
    return /\.tsx?$/.test(entry.name) && !/\.test\./.test(entry.name) ? [path] : [];
  });
}

const code = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
const files = sources(FEATURES).map((path) => ({ path: relative(FEATURES, path), text: readFileSync(path, "utf8") }));

describe("one sheet for every way into a fact", () => {
  it("is opened as FactDetail only, with nothing of the old per-list variants left", () => {
    const strays = files.filter(({ text }) => /\bFactSheet\b/.test(code(text)) || /canChange=\{|cant=\{/.test(code(text)));
    expect(strays.map((file) => file.path)).toEqual([]);
  });

  it("is the one place a fact's receipt, step and acts are drawn", () => {
    const users = files.filter(({ text }) => /<(FactCame|FactPages|FactWeight|FactFaded|SensitiveAct)\b/.test(code(text)));
    expect(users.map((file) => file.path)).toEqual(["mepedia/noted/FactDetail.tsx"]);
  });

  it("opens FactDetail from every list that draws a fact", () => {
    const opens = files.filter(({ text }) => /<FactDetail\b/.test(code(text)));
    expect(opens.map((file) => file.path).sort()).toEqual(["mepedia/noted/NotedRow.tsx", "mepedia/noted/PageNotes.tsx"]);
  });

  it("says nothing that refuses a change for want of a connection", () => {
    const words = files.filter(({ text }) => /can[’']t be changed or forgotten right now/.test(text));
    expect(words.map((file) => file.path)).toEqual([]);
  });
});
