// "WHAT THE PERSON SAID" has one reading, and the compiler holds it (`packages/loop/src/person-record.ts`, the commands spec, rule 169). A message of the person's may be a label some message of your Sylo's
// wrote that they tapped (and a page or a mail may have steered it), a card's answer, a paste or an unedited draft, and only what they typed or dictated is something they said. The type a reader holds
// of a person's message (`PersonMessage`) has no `text`, `tapped`, `cardId`, `importSource` or `voice`; its words come out through `theirWords` and `isTheirs`, and where they came from through `originOf`.
// A line that reads either another way does not compile (`tsc -b`), whatever the member is called and however it is spelled: `message.text`, a destructure, a bracket, a rest, a callback's parameter.
//
// What the compiler cannot see is two things, and this file holds both:
//
//   1. WHO CAN TURN A MESSAGE BACK INTO ITS RECORD. `recordOf`, `recordedWords`, `withWords` and `tapOnOutside` (the hatches of person-record.ts) hand over the words and the marks. They are for the stores that keep
//      them, the arrival that decides where a message came from, and the work that hears it. A file that imports one and is not listed below fails here.
//   2. A READER THAT DECLARES ITS OWN SHAPE. A type written in the file (`(m: { tapped?: string; text: string }) => ...`) never names a message, so the compiler has nothing to refuse. The marks that exist only to
//      say where a person's words came from (`tapped`, `importSource`) are named nowhere outside the files below, in any spelling (access, bracket, destructure, `in`, a declared member); `cardId` and `voice` are
//      too common to ban, so they are refused only on a receiver named like a message. This is a backstop for a shape the type system cannot see, never the way a reader is held to the rule.
//
// The fix for a failure is to read the message with `theirWords`/`isTheirs`, never to add the file to a list.

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const ROOT = join(import.meta.dirname, "..", "..");
const SOURCES = ["apps/edge/src", "apps/api/src", "packages", "tools"];

/** The files that may import a hatch of person-record.ts, each for the reason it must. */
const MAY_OPEN: Readonly<Record<string, string>> = {
  "packages/loop/src/store.ts": "re-exports the reading (`theirWords`, `isTheirs`, `originOf`) and the record shape, and nothing that opens a record",
  // biome-ignore lint/security/noSecrets: a reason in words, not a secret.
  "packages/loop/src/turns.ts": "says which words a turn heard and whether a tap on an outside offer limits it (`tapOnOutside`)",
  "packages/loop/src/runs.ts": "says which words a task heard and whether a tap on an outside offer limits it",
  "packages/loop/src/history.ts":
    "shows a paste to a model as its fixed line (rule 454) and cuts a long message, which is how it reads a message, not whose words it is",
  "packages/loop/src/testing.ts": "the in-memory transcript the tests stand on",
  "apps/edge/src/plain-store.ts": "keeps the origin with the message (the transcript's rows)",
  "apps/edge/src/sealed-store.ts": "keeps the origin with the message (the sealed payload)",
  "apps/edge/src/sylo.ts": "decides the origin as a message arrives, and tells a device the words and never the mark",
  "apps/edge/src/own-acts-host.ts": "reads the person's own words of a message to check that an act's words are theirs, and says nothing of the mark",
  "apps/edge/src/messages-around.ts": "builds a device's frame of a card's answer",
  "apps/edge/src/messages-search.ts": "hands a device the words of the messages a search found, as the transcript holds them",
  "apps/edge/src/store-contract.ts": "the contract every store is held to",
};

/** Files besides those that name the marks: the wire that carries them, and a record of the helper's own that is not a message. */
const MAY_NAME: Readonly<Record<string, string>> = {
  ...MAY_OPEN,
  "packages/loop/src/person-record.ts": "defines the record and the one reading of it",
  "packages/protocol/src/client/session.ts": "the wire: a `send` says what it tapped (client protocol, rule 269)",
  "packages/protocol/src/client/codec.ts": "the wire: reads and writes the `tapped` member of a `send`",
  "apps/edge/src/voice.ts": "writes the record of a spoken message (its clip) before the store keeps it",
  "tools/chat/src/render.ts": "draws the frame a device is sent for a card's answer",
};

const HATCHES = new Set(["recordOf", "recordedWords", "withWords", "tapOnOutside"]);
const MARKS = new Set(["tapped", "importSource"]);
const SHARED_MARKS = new Set(["cardId", "voice"]);
/** A receiver named like a message of the person's: the only reading of `cardId` and `voice` the backstop refuses, since cards and the phone's voice are everywhere. */
const MESSAGE_LIKE = /^(?:message|msg|m|first|gone|answered|found|head|letter|person|theirs)$/u;

function files(directory: string): string[] {
  return readdirSync(join(ROOT, directory), { withFileTypes: true }).flatMap((entry) => {
    const path = `${directory}/${entry.name}`;
    if (entry.isDirectory()) {
      return ["node_modules", "dist", ".wrangler"].includes(entry.name) ? [] : files(path);
    }
    return /\.tsx?$/u.test(entry.name) && !/\.(test|live\.test|eval)\.tsx?$/u.test(entry.name) ? [path] : [];
  });
}

const sources = SOURCES.flatMap((directory) => {
  try {
    return files(directory);
  } catch {
    return [];
  }
});
const parsed = (path: string) => ts.createSourceFile(path, readFileSync(join(ROOT, path), "utf8"), ts.ScriptTarget.Latest, true);

/** The hatches a file imports from, or re-exports out of, person-record.ts. */
export function opened(source: ts.SourceFile): string[] {
  return source.statements.flatMap((statement) => {
    if (
      !(ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement)) ||
      statement.moduleSpecifier === undefined ||
      !ts.isStringLiteral(statement.moduleSpecifier)
    ) {
      return [];
    }
    if (!/(?:^|\/)person-record(?:\.ts)?$/u.test(statement.moduleSpecifier.text)) {
      return [];
    }
    const bindings = ts.isImportDeclaration(statement) ? statement.importClause?.namedBindings : statement.exportClause;
    if (bindings === undefined) {
      return [];
    }
    if (!ts.isNamedImports(bindings) && !ts.isNamedExports(bindings)) {
      return ["*"];
    }
    return bindings.elements.map((element) => (element.propertyName ?? element.name).text).filter((name) => HATCHES.has(name));
  });
}

/** Whether `name` read off `receiver` is a mark of where a person's words came from: always for a mark only a message has, for `cardId` and `voice` only off a receiver named like a message. */
function isMark(name: string, receiver: ts.Node | undefined): boolean {
  if (MARKS.has(name)) {
    return true;
  }
  return SHARED_MARKS.has(name) && receiver !== undefined && ts.isIdentifier(receiver) && MESSAGE_LIKE.test(receiver.text);
}

/** What a destructured member is taken out of, when it is a variable's initializer. */
function boundFrom(element: ts.BindingElement): ts.Node | undefined {
  const declaration = ts.isObjectBindingPattern(element.parent) ? element.parent.parent : undefined;
  return declaration !== undefined && ts.isVariableDeclaration(declaration) ? declaration.initializer : undefined;
}

/** The mark a node names, in any spelling: `a.tapped`, `a["tapped"]`, `{ tapped }`, `"tapped" in a`, a declared `tapped?:`; undefined for any other node. */
function markOf(node: ts.Node): string | undefined {
  if (ts.isPropertyAccessExpression(node)) {
    return isMark(node.name.text, node.expression) ? node.name.text : undefined;
  }
  if (ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression)) {
    return isMark(node.argumentExpression.text, node.expression) ? node.argumentExpression.text : undefined;
  }
  if (ts.isBindingElement(node)) {
    const name = (node.propertyName ?? node.name).getText();
    return isMark(name, boundFrom(node)) ? name : undefined;
  }
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.InKeyword && ts.isStringLiteralLike(node.left)) {
    return isMark(node.left.text, node.right) ? node.left.text : undefined;
  }
  return declaredMark(node);
}

/** The mark a declared member names (`tapped?: string` in a type or a class), whatever its quotes. */
function declaredMark(node: ts.Node): string | undefined {
  if (!(ts.isPropertySignature(node) || ts.isPropertyDeclaration(node)) || node.name === undefined) {
    return undefined;
  }
  const name = node.name.getText().replaceAll(/["']/gu, "");
  return MARKS.has(name) ? name : undefined;
}

/** Where a file names a mark of where a person's words came from, in any spelling. */
export function marksNamed(source: ts.SourceFile): Array<{ line: number; name: string }> {
  const found: Array<{ line: number; name: string }> = [];
  const visit = (node: ts.Node): void => {
    const name = markOf(node);
    if (name !== undefined) {
      found.push({ line: source.getLineAndCharacterOfPosition(node.getStart()).line + 1, name });
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

// Each scan below parses every source file of the repository, so it gets a long timeout: a loaded CI runner took 9 s where a laptop takes 2 s.
const SCAN_MS = 30_000;

describe("who can open a person's message, and who can name where its words came from", () => {
  it(
    "is the stores, the arrival of a message and the work that hears it, and no other file, for the hatches of person-record.ts",
    () => {
      const found = sources
        .filter((path) => MAY_OPEN[path] === undefined && path !== "packages/loop/src/person-record.ts")
        .flatMap((path) => opened(parsed(path)).map((name) => `${path}: ${name}`));
      expect(found, "read the message with `theirWords` or `isTheirs` (packages/loop/src/store.ts); the hatches are for the files listed here").toEqual([]);
    },
    SCAN_MS,
  );

  it(
    "names the marks of where a person's words came from in no file but the stores, the arrival, the work that hears and the wire",
    () => {
      const found = sources
        .filter((path) => MAY_NAME[path] === undefined)
        .flatMap((path) => marksNamed(parsed(path)).map((mark) => `${path}:${mark.line}: ${mark.name}`));
      expect(found, "read the message with `theirWords` or `isTheirs`; a type written in the file does not make the message's marks yours to read").toEqual([]);
    },
    SCAN_MS,
  );

  it("lists only files that exist and still do what they are listed for (a file that stopped is taken off)", () => {
    for (const path of Object.keys(MAY_OPEN)) {
      const source = parsed(path);
      const reads = opened(source).length > 0 || marksNamed(source).length > 0 || path === "packages/loop/src/store.ts";
      expect(reads, `${path} imports a hatch or names a mark`).toBe(true);
    }
  });

  it("sees the shapes it is for (so a silent parser cannot pass the guard)", () => {
    const probe = (text: string) => marksNamed(ts.createSourceFile("probe.ts", text, ts.ScriptTarget.Latest, true)).map((mark) => mark.name);
    expect(probe("export const f = (m: { tapped?: string }) => m.tapped;")).toEqual(["tapped", "tapped"]);
    // biome-ignore lint/security/noSecrets: a probe source line, not a secret.
    expect(probe("export const f = (message: object) => message['importSource'];")).toEqual(["importSource"]);
    expect(probe("export const f = (message: object) => { const { tapped } = message as { tapped?: string }; return tapped; };")).toContain("tapped");
    expect(probe("export const f = ({ tapped, text }: { tapped?: string; text: string }) => (tapped === undefined ? text : undefined);")).toContain("tapped");
    expect(probe("export const f = (message: object) => 'tapped' in message;")).toEqual(["tapped"]);
    expect(probe("export const f = (message: { voice?: unknown }) => message.voice !== undefined;")).toEqual(["voice"]);
    expect(probe("export const f = (msg: { cardId?: string }) => msg.cardId === undefined;")).toEqual(["cardId"]);
    expect(probe("export const f = (card: { cardId: string }) => card.cardId;")).toEqual([]);
    expect(probe("export const f = (message: { tapped?: string }) => message\n  .tapped;")).toEqual(["tapped", "tapped"]);
    expect(opened(ts.createSourceFile("probe.ts", 'import { recordOf } from "@sylo/loop/person-record";', ts.ScriptTarget.Latest, true))).toEqual(["recordOf"]);
  });
});
