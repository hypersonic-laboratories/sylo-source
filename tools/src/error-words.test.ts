// The words of an error the model reads, checked against the format that carries them. A hint past the limit is refused by `formatError`, and the model then
// reads only "The command failed unexpectedly": no test of a handler sees it, as they read the error object. This found four, one of them in the cloud's
// everyday path. A hint built at run time isn't here, so it stays well inside the limit by hand.
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { MAX_ERROR_HINT, MAX_ERROR_MESSAGE } from "@sylo/cli/output";
import { describe, expect, it } from "vitest";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const SEARCHED = ["apps/edge/src", "packages/cli/src", "packages/loop/src"];
const STRING = String.raw`"(?:[^"\\]|\\.)*"|\x60(?:[^\x60\\]|\\.)*\x60`;

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      return entry.name === "node_modules" ? [] : sources(path);
    }
    return entry.name.endsWith(".ts") && !/\.test\.|\.d\.ts$/.test(entry.name) ? [path] : [];
  });
}

/** Written words, without the quotes. A template's `${...}` stays as its source, close enough to what it adds, and far from what a long name could. */
const wordsOf = (literal: string): number => Array.from(literal).length - 2;

interface Source {
  readonly name: string;
  readonly text: string;
}

/** The constants an error may name for its words, by name: each one's literal. */
function constantsOf(texts: readonly Source[]): ReadonlyMap<string, string> {
  const pattern = new RegExp(String.raw`\bconst ([A-Z][A-Z0-9_]+)(?:: string)?\s*=\s*(${STRING})`, "g");
  return new Map(texts.flatMap(({ text }) => [...text.matchAll(pattern)].map((match): [string, string] => [match[1] ?? "", match[2] ?? ""])));
}

function tooLong(): string[] {
  const texts = SEARCHED.flatMap((dir) => sources(join(ROOT, dir))).map((path) => ({
    name: relative(ROOT, path).split(sep).join("/"),
    text: readFileSync(path, "utf8"),
  }));
  const constants = constantsOf(texts);
  const pattern = new RegExp(String.raw`\b(hint|message):\s*(?:(${STRING})|([A-Z][A-Z0-9_]+)\b)`, "g");
  return texts.flatMap(({ name, text }) =>
    [...text.matchAll(pattern)].flatMap((match) => {
      const count = wordsOf(match[2] ?? constants.get(match[3] ?? "") ?? '""');
      const limit = match[1] === "hint" ? MAX_ERROR_HINT : MAX_ERROR_MESSAGE;
      return count > limit ? [`${name}: a ${match[1]} of ${count}, over ${limit}`] : [];
    }),
  );
}

describe("the words of an error the model reads", () => {
  it("fit the format, so none turns into 'The command failed unexpectedly'", () => {
    expect(tooLong()).toEqual([]);
  });
});
