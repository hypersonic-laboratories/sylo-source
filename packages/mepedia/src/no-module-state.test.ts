// Mepedia keeps no person data at module level. An isolate serves many Durable Objects, so anything a function here remembers between calls in a
// variable of the module is one person's names or notes held after their Sylo has sealed, and read by the next. A cache lives in the store that
// owns it (and goes with its keys) or is not kept: `touch` once held the ways each subject's name is written in a map, the import labels the line
// last read, the page election the selves last settled, and `subjectKey` the names it had keyed. This reads the sources that read a person's
// notes and fails on any binding at the top of a module that can hold something between calls, so the next cache cannot arrive unnoticed.

import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { subjectKey } from "@sylo/protocol/client/keeping";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { anyTouchesPerson, isEntityOf, ownedOrgs, touchesPerson } from "./touch.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..", "..", "..");
const FOLDERS = ["packages/mepedia/src", "packages/loop/src", "apps/edge/src"];
/** Files of other packages that read a person's notes for these (the subject's key). */
const FILES = ["packages/protocol/src/client/keeping.ts"];
const everything = (): string[] => [...FOLDERS.flatMap((folder) => sources(folder)), ...FILES];

/**
 * Module-level bindings that hold nothing a person said: each is named with the reason. A new one is added here only when it cannot hold a name,
 * a note's words or an id tied to a person, past the call that made it.
 */
const ALLOWED: ReadonlyMap<string, string> = new Map([
  ["packages/mepedia/src/touch.ts:READ", "weakly keyed by the note object: an entry goes with the note, which the store drops with its keys"],
  ["packages/mepedia/src/touch.ts:ANSWERED", "weakly keyed by the owned set and then by the note: an entry for a note goes with the note"],
  ["packages/loop/src/keep.ts:made", "weakly keyed by the fact object `keepFact` made: an entry goes with the fact, which the store drops with its keys"],
  ["packages/mepedia/src/forget.ts:NOTHING", "an empty set, typed read-only and never written"],
  ["packages/loop/src/feed-curate.ts:STOP", "a table of stop words, built once from literals"],
  ["packages/loop/src/sensitive.ts:TOPIC_WORDS", "a table of topic words, built once from literals"],
  ["packages/loop/src/account-ids.ts:COMMON_WORDS", "a table of common words that are also names, built once from literals"],
  ["packages/loop/src/same-job.ts:PLAIN", "a table of filler words, built once from literals"],
  ["packages/loop/src/typed-secret.ts:TALK_WORDS", "a table of a sentence's ordinary words, built once from literals"],
  ["packages/loop/src/attachment-extract-pdf-text.ts:OPERATORS", "a table of the PDF operators, built once from literals"],
  ["packages/loop/src/attachment-extract-office.ts:WORD_RULES", "a table of document rules, built once from literals"],
  ["packages/loop/src/attachment-extract-office.ts:STRINGS_RULES", "a table of document rules, built once from literals"],
  ["packages/loop/src/attachment-extract-office.ts:SHEET_RULES", "a table of document rules, built once from literals"],
  ["packages/loop/src/attachment-extract-office.ts:SLIDE_RULES", "a table of document rules, built once from literals"],
  ["packages/loop/src/attachment-extract-office.ts:OPEN_DOCUMENT_RULES", "a table of document rules, built once from literals"],
  ["packages/mepedia/src/person-voice.ts:ADVERBS", "a table of adverbs, built once from literals"],
  ["packages/mepedia/src/person-voice.ts:SAME_FORM", "a table of verb forms, built once from literals"],
  ["packages/mepedia/src/person-voice.ts:NOT_A_VERB", "a table of function words, built once from literals"],
  ["packages/mepedia/src/person-voice.ts:PRESENT_AFTER_I", "a table of present-tense verbs, built once from literals"],
  [
    "packages/loop/src/prompt-measure.ts:largestChromes",
    "the measure's worst browser names for each room, made on first use from generated names: it holds nothing of a person",
  ],
  ["packages/loop/src/steps.ts:built", "the command catalogue, made once on first use from the action definitions: it holds nothing of a person"],
  ["apps/edge/src/skills/hub-live.ts:caches", "the public signed Hub head and its blobs, the same for every person: it holds nothing of a person"],
  ["packages/protocol/src/client/keeping.ts:standsAlone", "an expression made once on first use, from constants: it holds no text"],
  [
    "apps/edge/src/at-home/main.ts:hosting",
    "the account a home's front door hands the hands to, one per computer: an account id from a notice whose secret its object checked, never a note",
  ],
]);

/** What a module-level `const` is made of that can fill up: a container made empty or from a call, an object or array literal, a wrapper that remembers. */
const CONTAINERS = new Set(["Map", "Set", "WeakMap", "WeakSet", "Array", "Object", "Uint8Array"]);
const REMEMBERERS = /^(?:memo|memoize|once|cached|lru)/iu;

function sources(folder: string): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(join(ROOT, folder), { withFileTypes: true })) {
    const path = join(folder, entry.name);
    if (entry.isDirectory()) {
      found.push(...sources(path));
    } else if (/\.tsx?$/u.test(entry.name) && !/\.(?:test|spec)\.tsx?$/u.test(entry.name) && !entry.name.endsWith(".d.ts")) {
      found.push(path);
    }
  }
  return found;
}

/** `node` without the parentheses and the type assertions around it. */
function unwrapped(node: ts.Expression): ts.Expression {
  let value = node;
  while (
    ts.isParenthesizedExpression(value) ||
    ts.isAsExpression(value) ||
    ts.isSatisfiesExpression(value) ||
    ts.isNonNullExpression(value) ||
    ts.isTypeAssertionExpression(value)
  ) {
    value = value.expression;
  }
  return value;
}

/** Whether `node` is a value a module-level `const` may hold without being able to fill up: a literal, a table made once from literals, a function. */
function canFill(node: ts.Expression, source: ts.SourceFile): boolean {
  const value = unwrapped(node);
  if (ts.isNewExpression(value)) {
    const name = value.expression.getText(source);
    // `new Set(["a", "b"])` is a table; `new Set()` and `new Map(someCall())` are a container
    return CONTAINERS.has(name) && (value.arguments === undefined || value.arguments.length === 0 || !value.arguments.every(isLiteralTable));
  }
  if (ts.isArrayLiteralExpression(value)) {
    return value.elements.length === 0;
  }
  if (ts.isObjectLiteralExpression(value)) {
    return value.properties.length === 0 || value.properties.some((each) => ts.isPropertyAssignment(each) && canFill(each.initializer, source));
  }
  if (ts.isCallExpression(value)) {
    const callee = value.expression;
    if (ts.isParenthesizedExpression(callee) || ts.isArrowFunction(callee) || ts.isFunctionExpression(callee)) {
      return true;
    }
    const text = callee.getText(source);
    return REMEMBERERS.test(text) || text === "Object.create";
  }
  return false;
}

/** An argument that is only literals, nested as they like: a table written out. */
function isLiteralTable(node: ts.Expression): boolean {
  const value = unwrapped(node);
  if (ts.isArrayLiteralExpression(value)) {
    return value.elements.length > 0 && value.elements.every((each) => ts.isExpression(each) && isLiteralTable(each));
  }
  if (ts.isCallExpression(value)) {
    // "a b c".split(" "), names.map((name) => ...) over a table: made once from what is written there
    return (
      ts.isPropertyAccessExpression(value.expression) &&
      isLiteralTable(value.expression.expression) &&
      value.arguments.every((each) => isLiteralTable(each) || ts.isArrowFunction(each))
    );
  }
  return ts.isStringLiteralLike(value) || ts.isNumericLiteral(value) || ts.isIdentifier(value) || ts.isTemplateExpression(value);
}

function hasModifier(member: ts.ClassElement, kind: ts.SyntaxKind): boolean {
  return ts.canHaveModifiers(member) && ts.getModifiers(member)?.some((each) => each.kind === kind) === true;
}

/** Whether a declaration can hold something between calls: a `let` or `var`, or a `const` that is a container or a remembering wrapper. */
function holds(each: ts.VariableDeclaration, flags: ts.NodeFlags, source: ts.SourceFile): boolean {
  if ((flags & ts.NodeFlags.Const) === 0) {
    return true;
  }
  // a table typed read-only (`ReadonlySet`, `ReadonlyMap`, `readonly string[]`) is one its type says is never written
  const readonly = each.type !== undefined && /^(?:Readonly|readonly\b)/u.test(each.type.getText(source));
  return !readonly && each.initializer !== undefined && canFill(each.initializer, source);
}

/** The bindings at the top of a module that can hold something between calls, as `name`. */
function stateOf(source: ts.SourceFile): string[] {
  const found: string[] = [];
  for (const statement of source.statements) {
    if (ts.isVariableStatement(statement)) {
      const { declarations, flags } = statement.declarationList;
      found.push(...declarations.filter((each) => holds(each, flags, source)).map((each) => each.name.getText(source)));
    } else if (ts.isClassDeclaration(statement)) {
      const mutable = statement.members.filter(
        (member): member is ts.PropertyDeclaration =>
          ts.isPropertyDeclaration(member) && hasModifier(member, ts.SyntaxKind.StaticKeyword) && !hasModifier(member, ts.SyntaxKind.ReadonlyKeyword),
      );
      found.push(...mutable.map((member) => `${statement.name?.text ?? "class"}.${member.name.getText(source)}`));
    }
  }
  return found;
}

/** The bindings at the top of the module at `path` that can hold something between calls, as `path:name`. */
function moduleState(path: string): string[] {
  const source = ts.createSourceFile(path, readFileSync(join(ROOT, path), "utf8"), ts.ScriptTarget.Latest, true);
  return stateOf(source).map((name) => `${path}:${name}`);
}

describe("Mepedia keeps no person data at module level", () => {
  it("has no binding at the top of a module that reads a person's notes and can hold something between calls, but the ones that hold nothing of theirs", () => {
    const held = everything().flatMap(moduleState);
    expect(held.filter((each) => !ALLOWED.has(each))).toEqual([]);
  });

  it("allows nothing that is no longer there", () => {
    const held = new Set(everything().flatMap(moduleState));
    expect([...ALLOWED.keys()].filter((each) => !held.has(each))).toEqual([]);
  });

  it("sees a cache whatever shape it is written in", () => {
    const shapes = [
      "let last: string | undefined;",
      "var seen = 0;",
      "const KEYS = new Map<string, string>();",
      "const KEYS: Map<string, (x: string) => void> = new Map();",
      "const KEYS =\n  new Set();",
      "const KEYS = new Map(Object.entries(table()));",
      "const KEYS = new Map<string, string>([]);",
      "const KEYS = Object.create(null);",
      "const KEYS: string[] = [];",
      "const KEYS = {};",
      "const G = { last: undefined as string | undefined, table: new Map() };",
      "const F = (() => { const m = new Map(); return (x: string) => m.get(x); })();",
      "const F = memoize((x: string) => x);",
      "class Held { static last: string | undefined; }",
    ];
    const tables = [
      'const A = new Set(["a", "b"]);',
      'const B: ReadonlyMap<string, string> = new Map([["a", "b"]]);',
      'const C = new Set("a b c".split(" "));',
      "const D = /x/u;",
      "const E = { a: 1, b: [1, 2] } as const;",
      "class Fixed { static readonly all = [1]; }",
    ];
    const read = (code: string): number => stateOf(ts.createSourceFile("shape.ts", code, ts.ScriptTarget.Latest, true)).length;
    expect(shapes.filter((code) => read(code) === 0)).toEqual([]);
    expect(tables.filter((code) => read(code) !== 0)).toEqual([]);
  });

  it("reads one person's notes the same whatever another person's were read before, in either order", () => {
    const ana = { name: "Ana Souza", kind: "person" };
    const mine = () => [
      { text: "Your friend Ana Souza works at Hollowmere Laboratories, which you founded.", about: [ana, { name: "Hollowmere Laboratories", kind: "org" }] },
    ];
    const yours = () => [{ text: "Ana Souza is a name on a poster in a shop window.", about: [ana] }];
    // notes made afresh for each read, so nothing is answered from what the notes themselves remember
    const mineThenYours = () => {
      const a = mine();
      const b = yours();
      return {
        mine: anyTouchesPerson(a, ana),
        yours: anyTouchesPerson(b, ana),
        owned: [...ownedOrgs(a)],
        entity: isEntityOf("Hollowmere Laboratories UK Ltd", ownedOrgs(a), a),
      };
    };
    const yoursThenMine = () => {
      const b = yours();
      const one = touchesPerson(b[0] as (typeof b)[number], ana);
      const a = mine();
      return {
        mine: anyTouchesPerson(a, ana),
        yours: anyTouchesPerson(b, ana) || one,
        owned: [...ownedOrgs(a)],
        entity: isEntityOf("Hollowmere Laboratories UK Ltd", ownedOrgs(a), a),
      };
    };
    const first = mineThenYours();
    expect(first).toEqual({ mine: true, yours: false, owned: [subjectKey("Hollowmere Laboratories")], entity: true });
    expect(yoursThenMine()).toEqual(first);
    expect(mineThenYours()).toEqual(first);
  });
});
