// The scanner behind tools/src/no-word-gates.test.ts: finds the places where code reads the words of a text and lets them decide what happens.
// It parses with the TypeScript compiler API and no type checker, and flags a definition (a regex, a word list, a literal sink), never a use.
import ts from "typescript";

export type Rule = "R1" | "R2" | "R3" | "R4";
export const ALL_RULES: readonly Rule[] = ["R1", "R2", "R3", "R4"];

export interface Finding {
  rule: Rule;
  symbol: string;
  /** The reduced text the rule judged, for the allowlist author and the failure message. */
  sample: string;
}

/** Where the guard looks: product code that reads a person's words. */
export const SCOPE: readonly string[] = ["packages/loop/src/", "packages/cli/src/", "apps/edge/src/", "apps/app/src/features/chat/"];

/** Format words a pattern may name without reading anybody's meaning. */
const SYNTAX_TOKENS = new Set(["http", "https", "www", "mailto", "sylo", "json", "utf", "base", "data"]);

/** A receiver whose last name is one of these holds a structured value, so a literal test on it is a syntax check. */
const STRUCTURAL = ["url", "href", "host", "path", "mime", "type", "id", "code", "slug", "key", "header", "scheme", "ext", "kind", "route", "state", "flag"];

const WORD_LIST_NAME = /WORDS|PHRASES|CUES?|ASKS|ASSENT|DECLIN|FILLER|STOP|VERBS|PLEASANTR|GREETING|CHATTER/;
const QUESTION_MARKS = new Set(["?", "？", "؟", "!"]);
const SINKS = new Set(["includes", "startsWith", "endsWith", "indexOf"]);

/** The source files the guard reads: not tests, declarations, fixtures or generated output. */
export function inScope(path: string): boolean {
  return (
    SCOPE.some((prefix) => path.startsWith(prefix)) &&
    /\.tsx?$/.test(path) &&
    !/\.(?:test|spec|fixtures?|canary|d)\.tsx?$/.test(path) &&
    !/(?:^|\/)(?:fake|test)-[^/]*$/.test(path) &&
    !/(?:^|\/)(?:__tests__|__mocks__|node_modules|dist)\//.test(path)
  );
}

/** Drops escapes, classes, quantifiers and group syntax from a pattern, leaving the literal characters it names. */
// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: a character scanner for regex syntax; one switch on the next character, split any further it reads worse.
export function reduce(pattern: string): string {
  let out = "";
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i];
    if (ch === "\\") {
      const next = pattern[i + 1] ?? "";
      if ((next === "p" || next === "P") && pattern[i + 2] === "{") {
        i = pattern.indexOf("}", i) < 0 ? pattern.length : pattern.indexOf("}", i);
      } else if (next === "u" && pattern[i + 2] === "{") {
        i = pattern.indexOf("}", i) < 0 ? pattern.length : pattern.indexOf("}", i);
      } else if (next === "u") {
        i += 5;
      } else if (next === "x") {
        i += 3;
      } else if (next === "k" && pattern[i + 2] === "<") {
        i = pattern.indexOf(">", i) < 0 ? pattern.length : pattern.indexOf(">", i);
      } else if (/[^\p{L}\p{N}]/u.test(next)) {
        // An escaped punctuation mark is a literal one; it is never a letter.
        out += next;
        i += 1;
      } else {
        i += 1;
      }
      out += " ";
    } else if (ch === "[") {
      let j = i + 1;
      while (j < pattern.length && pattern[j] !== "]") {
        j += pattern[j] === "\\" ? 2 : 1;
      }
      i = j;
      out += " ";
    } else if (ch === "{" && /^\{\d+(?:,\d*)?\}/.test(pattern.slice(i))) {
      i += (pattern.slice(i).match(/^\{\d+(?:,\d*)?\}/)?.[0].length ?? 1) - 1;
    } else if (ch === "(" && pattern[i + 1] === "?") {
      const group = pattern.slice(i).match(/^\(\?(?:<[=!]|=|!|:|<[A-Za-z_$][\w$]*>)/);
      i += (group?.[0].length ?? 2) - 1;
      out += " ";
    } else if ("^$.*+?()|{}".includes(ch ?? "")) {
      out += " ";
    } else {
      out += ch;
    }
  }
  return out.replace(/\s+/g, " ").trim();
}

function wordsOf(reduced: string): string[] {
  return (reduced.match(/\p{L}{3,}/gu) ?? []).filter((word) => !SYNTAX_TOKENS.has(word.toLowerCase()));
}

/** What a pattern asks "is this a question": nothing but question or exclamation marks, in classes or escaped. */
function asksQuestion(pattern: string): boolean {
  if (wordsOf(reduce(pattern)).length > 0) {
    return false;
  }
  const classes = [...pattern.matchAll(/\[((?:\\.|[^\]\\])*)\]/g)].map((match) => (match[1] ?? "").replace(/\\(.)/g, "$1"));
  const literal = pattern
    .replace(/\[(?:\\.|[^\]\\])*\]/g, "")
    .replace(/\\[sSbBdDwW]/g, "")
    .replace(/\\([?!])/g, "$1")
    .replace(/[\^$.*+()|{}\d,\s]/g, "");
  const chars = [...classes.flatMap((body) => [...body.replace(/\s/g, "")]), ...literal];
  return chars.length > 0 && chars.every((ch) => QUESTION_MARKS.has(ch));
}

function nameOf(node: ts.Node): string | undefined {
  if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)) {
    return node.name.text;
  }
  if (ts.isClassDeclaration(node) && node.name) {
    return node.name.text;
  }
  if (ts.isFunctionDeclaration(node) && node.name) {
    return node.name.text;
  }
  if ((ts.isMethodDeclaration(node) || ts.isPropertyAssignment(node) || ts.isPropertyDeclaration(node)) && node.name) {
    return ts.isIdentifier(node.name) || ts.isStringLiteral(node.name) || ts.isNoSubstitutionTemplateLiteral(node.name) ? node.name.text : undefined;
  }
  if (ts.isShorthandPropertyAssignment(node)) {
    return node.name.text;
  }
  return undefined;
}

/** The outermost constant or function around a node (`ACT_ASKS`), and a class's method (`Loop.compile`). Module level is `<module>`. */
function symbolOf(node: ts.Node): string {
  const chain: { name: string; isClass: boolean }[] = [];
  for (let current: ts.Node | undefined = node.parent; current; current = current.parent) {
    const name = nameOf(current);
    if (name !== undefined) {
      chain.unshift({ name, isClass: ts.isClassDeclaration(current) });
    }
  }
  const [outer, inner] = chain;
  if (outer === undefined) {
    return "<module>";
  }
  return inner !== undefined && outer.isClass ? `${outer.name}.${inner.name}` : outer.name;
}

/** The innermost constant or property name around a node, for the word-list name test. */
function innerName(node: ts.Node): string {
  for (let current: ts.Node | undefined = node.parent; current; current = current.parent) {
    const name = nameOf(current);
    if (name !== undefined) {
      return name;
    }
  }
  return "";
}

/** Top-level string and regex constants of a file, so a pattern built from them is read whole. */
function constantsOf(source: ts.SourceFile): Map<string, ts.Expression> {
  const found = new Map<string, ts.Expression>();
  for (const statement of source.statements) {
    if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        if (ts.isIdentifier(declaration.name) && declaration.initializer) {
          found.set(declaration.name.text, declaration.initializer);
        }
      }
    }
  }
  return found;
}

// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: one case per syntax node kind that can build a string.
function textOf(node: ts.Node, constants: Map<string, ts.Expression>, depth = 0): string | undefined {
  if (depth > 8) {
    return undefined;
  }
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
    return ts.isNoSubstitutionTemplateLiteral(node) && ts.isTaggedTemplateExpression(node.parent) ? node.getText().slice(1, -1) : node.text;
  }
  if (ts.isRegularExpressionLiteral(node)) {
    return node.text.slice(1, node.text.lastIndexOf("/"));
  }
  if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isNonNullExpression(node) || ts.isSatisfiesExpression(node)) {
    return textOf(node.expression, constants, depth + 1);
  }
  if (ts.isIdentifier(node)) {
    const value = constants.get(node.text);
    return value ? textOf(value, constants, depth + 1) : undefined;
  }
  if (ts.isPropertyAccessExpression(node) && node.name.text === "source") {
    return textOf(node.expression, constants, depth + 1);
  }
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    const left = textOf(node.left, constants, depth + 1);
    const right = textOf(node.right, constants, depth + 1);
    return left === undefined && right === undefined ? undefined : `${left ?? ""}${right ?? ""}`;
  }
  if (ts.isTemplateExpression(node)) {
    // String.raw keeps its escapes; a plain template is read as written, which is what a pattern's author wrote either way.
    const raw = ts.isTaggedTemplateExpression(node.parent);
    let out = raw ? node.head.getText().slice(1, -2) : node.head.text;
    for (const span of node.templateSpans) {
      out += `${textOf(span.expression, constants, depth + 1) ?? ""}${raw ? span.literal.getText().slice(1, span.literal.kind === ts.SyntaxKind.TemplateTail ? -1 : -2) : span.literal.text}`;
    }
    return out;
  }
  if (ts.isTaggedTemplateExpression(node)) {
    return textOf(node.template, constants, depth + 1);
  }
  return undefined;
}

function lastName(expression: ts.Expression): string {
  if (ts.isIdentifier(expression)) {
    return expression.text;
  }
  if (ts.isPropertyAccessExpression(expression)) {
    return expression.name.text;
  }
  if (ts.isCallExpression(expression)) {
    return lastName(expression.expression);
  }
  if (ts.isParenthesizedExpression(expression) || ts.isNonNullExpression(expression) || ts.isAsExpression(expression)) {
    return lastName(expression.expression);
  }
  return "";
}

function isStructural(name: string): boolean {
  const lower = name.toLowerCase();
  return STRUCTURAL.some((word) => {
    const cap = word[0]?.toUpperCase() + word.slice(1);
    return lower === word || new RegExp(`(?:[a-z0-9]${cap}|[_-]${word})s?$`).test(name) || lower === `${word}s`;
  });
}

/** Phrases: a word list is flagged when it holds a phrase, an apostrophe or a non-Latin word, or carries a name that says it is a vocabulary. */
function isWordList(items: string[], name: string): boolean {
  if (items.length < 4 || !items.every((item) => /^[\p{L}\p{M}' ’ ]+$/u.test(item) && /\p{L}/u.test(item))) {
    return false;
  }
  return items.some((item) => /[ '’]/.test(item) || /[^\p{Script=Latin}\s'’]/u.test(item)) || WORD_LIST_NAME.test(name);
}

/** Scans one file's text. `rules` lets a self-guard fixture prove each rule is what flags it. */
export function scanText(fileName: string, text: string, rules: readonly Rule[] = ALL_RULES): Finding[] {
  const source = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, fileName.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const constants = constantsOf(source);
  const on = new Set(rules);
  const found: Finding[] = [];
  const add = (rule: Rule, node: ts.Node, sample: string) => found.push({ rule, symbol: symbolOf(node), sample: sample.slice(0, 80) });

  const regex = (node: ts.Node, pattern: string) => {
    const words = wordsOf(reduce(pattern));
    if (on.has("R1") && words.length > 0) {
      add("R1", node, words.join(" "));
    } else if (on.has("R2") && asksQuestion(pattern)) {
      add("R2", node, pattern);
    }
  };

  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: one branch per rule, each a few lines.
  const visit = (node: ts.Node): void => {
    if (ts.isRegularExpressionLiteral(node)) {
      regex(node, node.text.slice(1, node.text.lastIndexOf("/")));
    } else if (
      (ts.isNewExpression(node) || ts.isCallExpression(node)) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === "RegExp" &&
      node.arguments?.[0]
    ) {
      const pattern = textOf(node.arguments[0], constants);
      if (pattern !== undefined) {
        regex(node, pattern);
      }
    } else if (ts.isArrayLiteralExpression(node) && on.has("R3")) {
      const items = node.elements.filter(
        (el): el is ts.StringLiteral | ts.NoSubstitutionTemplateLiteral => ts.isStringLiteral(el) || ts.isNoSubstitutionTemplateLiteral(el),
      );
      if (
        items.length === node.elements.length &&
        isWordList(
          items.map((el) => el.text),
          innerName(node),
        )
      ) {
        add("R3", node, items.map((el) => el.text).join("|"));
      }
    } else if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
      const method = node.expression.name.text;
      const arg = node.arguments[0];
      const literal = arg && (ts.isStringLiteral(arg) || ts.isNoSubstitutionTemplateLiteral(arg)) ? arg.text : undefined;
      if (
        method === "split" &&
        on.has("R3") &&
        literal === " " &&
        (ts.isStringLiteral(node.expression.expression) || ts.isNoSubstitutionTemplateLiteral(node.expression.expression))
      ) {
        const items = node.expression.expression.text.split(" ").filter((item) => item.length > 0);
        if (isWordList(items, innerName(node))) {
          add("R3", node, items.join("|"));
        }
      } else if (SINKS.has(method) && literal !== undefined) {
        if (on.has("R2") && QUESTION_MARKS.has(literal)) {
          add("R2", node, `${method}(${literal})`);
        } else if (on.has("R4") && /\p{L}{3,}/u.test(literal) && wordsOf(literal).length > 0 && !isStructural(lastName(node.expression.expression))) {
          add("R4", node, `${method}(${literal})`);
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

/** The set of `file::symbol` keys a file's findings fall under, with what flagged each. */
export function keysOf(file: string, text: string, rules: readonly Rule[] = ALL_RULES): Map<string, Finding[]> {
  const keys = new Map<string, Finding[]>();
  for (const finding of scanText(file, text, rules)) {
    const key = `${file}::${finding.symbol}`;
    keys.set(key, [...(keys.get(key) ?? []), finding]);
  }
  return keys;
}
