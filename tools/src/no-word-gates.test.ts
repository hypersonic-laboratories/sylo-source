// Nothing is decided by the wording of a message. This guard finds the code that matches natural-language text against words fixed in code
// (vocabulary regexes, phrase lists, question-mark detectors, literal sinks) and fails on a new one. A site that is not a wording gate is
// allowlisted with its class and a reason; a site that still reads meaning sits in its slice's pending file until that slice removes it.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { ALL_RULES, inScope, keysOf, type Rule, SCOPE, scanText } from "./no-word-gates.ts";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const DIR = fileURLToPath(new URL("./no-word-gates/", import.meta.url));

/** The classes an allowlist entry may name: section "Definition" of the no-word-gates design. There is none for "meaning read by code". */
const CLASSES = ["syntax", "date-number", "own-line", "model-struct", "secret", "copy", "display", "mock", "retrieval", "value-compare"] as const;
const SLICES = ["A", "B", "C", "D", "E", "F", "G"] as const;

/** Slices whose work is finished: their pending file must be gone. A slice adds its letter here in the PR that deletes its file. */
const DONE: readonly string[] = [];

/** Pending entries per slice only go down: a slice removes code, it never adds to its file. */
const PENDING_PIN: Readonly<Record<(typeof SLICES)[number], number>> = { A: 23, B: 91, C: 54, D: 103, E: 276, F: 163, G: 5 };

interface Entry {
  file: string;
  symbol: string;
  class?: string;
  why?: string;
}

function readEntries(path: string): Entry[] {
  return JSON.parse(readFileSync(path, "utf8")) as Entry[];
}

function walk(dir: string, into: string[]): void {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === "dist") {
      continue;
    }
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      walk(path, into);
    } else {
      into.push(relative(ROOT, path));
    }
  }
}

function scanTree(): Map<string, string> {
  const files: string[] = [];
  for (const dir of SCOPE) {
    if (existsSync(join(ROOT, dir))) {
      walk(join(ROOT, dir), files);
    }
  }
  const found = new Map<string, string>();
  for (const file of files.filter(inScope)) {
    for (const [key, findings] of keysOf(file, readFileSync(join(ROOT, file), "utf8"))) {
      found.set(key, findings.map((finding) => `${finding.rule} ${finding.sample}`).join("; "));
    }
  }
  return found;
}

const keyOf = (entry: Entry) => `${entry.file}::${entry.symbol}`;

describe("no wording gates", () => {
  const found = scanTree();
  const allow = readEntries(join(DIR, "allow.json"));
  const pendingFiles = existsSync(join(DIR, "pending")) ? readdirSync(join(DIR, "pending")).filter((name) => name.endsWith(".json")) : [];
  const pending = pendingFiles.flatMap((name) => readEntries(join(DIR, "pending", name)).map((entry) => ({ ...entry, slice: name.replace(".json", "") })));

  it("finds no site that is neither allowlisted nor pending", () => {
    const known = new Set([...allow.map(keyOf), ...pending.map(keyOf)]);
    const loose = [...found].filter(([key]) => !known.has(key)).map(([key, sample]) => `${key}  (${sample})`);
    expect(
      loose,
      "A word list, a vocabulary regex, a question-mark test or a literal-word sink was added. Nothing is decided by the wording of a message: let the plan or a model read it. If it is not a wording gate, add an entry to tools/src/no-word-gates/allow.json with its class and why.",
    ).toEqual([]);
  });

  it("has no stale entry", () => {
    const stale = [...allow, ...pending].filter((entry) => !found.has(keyOf(entry))).map(keyOf);
    expect(stale, "These allowlist or pending entries match nothing any more: delete them.").toEqual([]);
  });

  it("holds each site once", () => {
    const keys = [...allow, ...pending].map(keyOf);
    expect(keys.filter((key, at) => keys.indexOf(key) !== at)).toEqual([]);
  });

  it("gives every allowlist entry a known class and a reason", () => {
    const bad = allow.filter((entry) => !CLASSES.includes(entry.class as never) || (entry.why ?? "").trim().length < 12).map(keyOf);
    expect(bad, `An entry needs one of: ${CLASSES.join(", ")}, and a sentence saying why it is not a wording gate.`).toEqual([]);
  });

  it("gives every pending entry a reason and an existing slice", () => {
    expect(pending.filter((entry) => !SLICES.includes(entry.slice as never) || (entry.why ?? "").trim().length < 12).map(keyOf)).toEqual([]);
    expect(pending.filter((entry) => entry.class !== undefined).map(keyOf), "A pending entry has no class: it is code that still reads meaning.").toEqual([]);
  });

  it("lets each slice's pending file only shrink", () => {
    for (const slice of SLICES) {
      expect(pending.filter((entry) => entry.slice === slice).length, `pending/${slice}.json gained an entry`).toBeLessThanOrEqual(PENDING_PIN[slice]);
    }
  });

  it("holds no pending file for a finished slice", () => {
    expect(pendingFiles.filter((name) => DONE.includes(name.replace(".json", "")))).toEqual([]);
  });
});

// Fixtures are text, not files in the tree: each is code the guard must flag, written as it stood before it was fixed. Removing the rule that
// flags it turns the first assertion red, and the second proves the rule (and no other) is what catches it.
const MUST_FLAG: readonly { name: string; rule: Rule; code: string }[] = [
  {
    name: "ACT_ASKS.todo, the to-do trigger",
    rule: "R1",
    code: String.raw`export const ACT_ASKS = {
  todo: /(?:^|[^\p{L}\p{N}])(?:to-?dos?|to do(?=\s*:)|(?<!(?:^|[^\p{L}])(?:me|you|us|them)\s+)to do|tasks?|(?:my|the|our)\s+checklist|checklist(?=\s*:)|my list|the list)(?![\p{L}\p{N}])/iu,
} as const;`,
  },
  {
    name: "STOP_PHRASES, the typed-stop list",
    rule: "R3",
    code: `const STOP_PHRASES = ["stop", "cancel", "never mind", "nevermind", "nvm", "forget it", "hold on", "hang on", "wait", "abort", "scratch that"] as const;`,
  },
  {
    name: "KO_TODO, the Korean to-do table",
    rule: "R1",
    code: String.raw`const KO_TODO = /(?:할\s*일|해야\s*할\s*일|투두|체크\s*리스트|to-?do|todo|리스트|목록)[^.!?\n]{0,40}?(?:추가|넣어|넣고|적어|써\s*줘|올려|등록|만들|저장|기록)/u;`,
  },
  {
    name: "QUESTION_START, the question-opener list",
    rule: "R1",
    code: String.raw`const QUESTION_START = /^(?:what|which|when|where|who|why|how|is|are|can|could|should|do|does|did|will|would)\b/i;`,
  },
  { name: "message.includes('?'), the question detector", rule: "R2", code: `function asksSomething(message: string) { return message.includes("?"); }` },
  { name: "a question-mark regex", rule: "R2", code: String.raw`const QUESTION = /[?？؟]\s*$/;` },
  { name: "a literal word sink", rule: "R4", code: `function wantsMore(text: string) { return text.includes("in detail"); }` },
  {
    name: "a vocabulary built from constants with new RegExp",
    rule: "R1",
    code: ["const WORDS = String.raw`remind|todo`;", `const ASK = new RegExp(\`^(?:${"$"}{WORDS})\`, 'iu');`].join("\n"),
  },
];

const MUST_PASS: readonly { name: string; code: string }[] = [
  { name: "ID", code: `const ID = /^[A-Za-z0-9_-]{1,64}$/u;` },
  { name: "ACT_TIME", code: String.raw`const ACT_TIME = /^([01]\d|2[0-3]):([0-5]\d)$/u;` },
  { name: "HTTP", code: String.raw`const HTTP = /^https?:\/\/\S+$/u;` },
  { name: "a bare enum", code: `const KINDS = ["remind", "todo", "note"] as const;` },
  { name: "a structural receiver", code: `function ok(url: string) { return url.includes("example"); }` },
  { name: "a variable named each", code: `const each = [1, 2].map((each) => each + 1);` },
];

describe("the guard guards itself", () => {
  for (const fixture of MUST_FLAG) {
    it(`flags ${fixture.name}`, () => {
      expect(scanText("fixture.ts", fixture.code).map((finding) => finding.rule)).toContain(fixture.rule);
    });
    it(`flags ${fixture.name} only through ${fixture.rule}`, () => {
      const others = ALL_RULES.filter((rule) => rule !== fixture.rule);
      expect(scanText("fixture.ts", fixture.code, others), `${fixture.rule} is what catches this`).toEqual([]);
    });
  }
  for (const fixture of MUST_PASS) {
    it(`passes ${fixture.name}`, () => {
      expect(scanText("fixture.ts", fixture.code)).toEqual([]);
    });
  }
});
