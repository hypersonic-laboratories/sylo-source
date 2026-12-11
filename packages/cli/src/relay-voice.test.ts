// What a command answers for the model to say back is said to the person, so it must read right in the person's own chat. A tool sentence that talked
// about the person ("Their Tasks To Do now has 6 (... 2 things they added ...)") was pasted as written into 12 of 35 replies, which then called the
// person "they" (owner-asks-9). Two rules hold it in the source:
//   1. a line that tells the model to say or close with something as it is written has no "they", "their", "them" or "themselves" in it, anywhere in the CLI;
//   2. in the namespaces whose answers the model repeats most (todo and remind), no string the model reads as an answer or an error has one either.
// Instructions to the model ("Tell them it wasn't set") are another matter and stay as they are: they are in a `hint`, a `description` or a `summary`,
// which the model reads and never repeats.

import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, test } from "vitest";

const HERE = dirname(fileURLToPath(import.meta.url));
/** Stands for a `${...}` span in a template. */
const GAP = "\u0000";

/** Words that say the person in the third person. */
const THIRD_PERSON = /\b(they|their|theirs|them|themselves)\b/i;
/** A line that tells the model to repeat what it holds, as it is (not "word for word": page.ts uses it to tell the model how to cite, which is no line said to the person). */
const SAID_AS_WRITTEN = /\b(as (it is |it's )?written|verbatim|close your reply with|say it as)\b/i;
/** Properties whose words are for the model alone. */
const FOR_THE_MODEL = new Set(["description", "summary", "hint"]);
/** The namespaces held to rule 2. */
const ANSWERING = ["namespaces/todo.ts", "namespaces/remind.ts"];

interface Literal {
  readonly text: string;
  readonly line: number;
  readonly property?: string;
}

function sources(folder: string): string[] {
  return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const path = join(folder, entry.name);
    if (entry.isDirectory()) {
      return entry.name === "__snapshots__" ? [] : sources(path);
    }
    return /\.ts$/.test(entry.name) && !/\.(test|fixture)\.ts$/.test(entry.name) ? [path] : [];
  });
}

/** The name of the property a literal is the value of, however it is joined or wrapped on the way; undefined in a function body. */
function propertyOf(node: ts.Node): string | undefined {
  let parent: ts.Node | undefined = node.parent;
  while (parent !== undefined && !ts.isPropertyAssignment(parent) && !ts.isBlock(parent) && !ts.isSourceFile(parent)) {
    parent = parent.parent;
  }
  return parent !== undefined && ts.isPropertyAssignment(parent) && ts.isIdentifier(parent.name) ? parent.name.text : undefined;
}

function textOf(node: ts.StringLiteral | ts.NoSubstitutionTemplateLiteral | ts.TemplateExpression): string {
  return ts.isTemplateExpression(node) ? [node.head.text, ...node.templateSpans.map((span) => `${GAP}${span.literal.text}`)].join("") : node.text;
}

function isLiteral(node: ts.Node): node is ts.StringLiteral | ts.NoSubstitutionTemplateLiteral | ts.TemplateExpression {
  return ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateExpression(node);
}

/** Every string and template literal of a file, with each `${...}` span as a gap and the property it is the value of (if any). */
function literalsOf(file: string): Literal[] {
  const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
  const found: Literal[] = [];
  const visit = (node: ts.Node): void => {
    if (isLiteral(node)) {
      const property = propertyOf(node);
      found.push({ text: textOf(node), line: source.getLineAndCharacterOfPosition(node.getStart()).line + 1, ...(property === undefined ? {} : { property }) });
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

const forTheModel = (literal: Literal): boolean => literal.property !== undefined && FOR_THE_MODEL.has(literal.property);
const shown = (file: string, literal: Literal): string => `${relative(HERE, file)}:${literal.line}: ${literal.text.split(GAP).join("…").slice(0, 120)}`;

describe("the voice of what the model repeats", () => {
  test("no line that is said as written talks about the person as they, their or them", () => {
    const flagged = sources(HERE).flatMap((file) =>
      literalsOf(file)
        .filter((literal) => !forTheModel(literal) && SAID_AS_WRITTEN.test(literal.text) && THIRD_PERSON.test(literal.text))
        .map((literal) => shown(file, literal)),
    );
    expect(flagged, 'write the line in neutral nouns ("Tasks To Do: 12 (3 reminders, 5 added)"), never about "they" or "their" person').toEqual([]);
  });

  test("no answer or error of todo or remind says the person as they, their or them", () => {
    const flagged = ANSWERING.flatMap((name) => {
      const file = join(HERE, name);
      return literalsOf(file)
        .filter((literal) => !forTheModel(literal) && THIRD_PERSON.test(literal.text))
        .map((literal) => shown(file, literal));
    });
    expect(flagged, "an answer is repeated to the person: say it with nouns, and keep he/she/they for a hint or a description").toEqual([]);
  });

  test("no answer of todo asks the model to repeat a line as written: the card under the reply says the change and the count", () => {
    const file = join(HERE, "namespaces/todo.ts");
    const flagged = literalsOf(file)
      .filter((literal) => SAID_AS_WRITTEN.test(literal.text))
      .map((literal) => shown(file, literal));
    expect(flagged, "the person sees the change and the count on a card the server writes; the model repeats neither").toEqual([]);
  });

  test("the check can fail: it finds the sentence that was pasted in owner-asks-9", () => {
    const sample = " Their Tasks To Do now has 6 (1 reminder, 2 things they added). Close your reply with that count, as it is written here.";
    expect(SAID_AS_WRITTEN.test(sample) && THIRD_PERSON.test(sample)).toBe(true);
    const mended = "\nTasks To Do: 6 (1 reminder, 2 added). Close your reply with that count, as it is written here.";
    expect(SAID_AS_WRITTEN.test(mended) && THIRD_PERSON.test(mended)).toBe(false);
  });
});
