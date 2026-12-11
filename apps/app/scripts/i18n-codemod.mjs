#!/usr/bin/env node
// biome-ignore-all lint/suspicious/noConsole: a command line tool that prints its report.
// biome-ignore-all lint/style/useBlockStatements: a walker over syntax nodes, one early exit per line.
// biome-ignore-all lint/complexity/noExcessiveCognitiveComplexity: one pass over the syntax tree, split by kind of node.
// biome-ignore-all lint/style/useNamingConvention: the macro's own names (Trans, t) are keys.
/**
 * The first pass of translating a screen: wraps the words a person reads in Lingui macros so `pnpm i18n:extract` finds them.
 *
 *   node scripts/i18n-codemod.mjs [--write] <file or folder>...     (dry run by default: prints the report and what it would change)
 *
 * It wraps
 *   - JSX text, together with the {names} and inline <b>-like elements in the same sentence, in <Trans>;
 *   - string literals in the props a screen's words travel in (title, label, placeholder, accessibilityLabel, ...) in the `t` macro, in a conditional's
 *     branches too, and in the same-named properties of objects made inside a function;
 * adds the imports, and adds `useLanguageUpdates()` to the component that now reads `t`, so it draws again when the language changes.
 *
 * It never guesses at what needs a person's eye. It leaves these alone and lists them (file:line, with the reason):
 *   template  a template string in a word prop, or JSX text with a call or an expression in the sentence: the placeholders are yours to name
 *   constant  a word in an object at module level (evaluated at import, before any language is chosen): make it a function that returns `t`...
 *   compared  a string that the file also compares against (=== or case): code depends on its English; keep the value and add a display twin
 *   outside   `t` placed where no component draws it: the screen that shows it needs `useLanguageUpdates()`
 * Run `pnpm format` afterwards (import order and wrapping), read the diff, then `pnpm i18n:extract`.
 */
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

/** The props the app's components read words from (Row, Button, Field, Sheet, Text's accessibility props, ...). */
export const WORD_PROPS = new Set([
  "title",
  "subtitle",
  "label",
  "placeholder",
  "accessibilityLabel",
  "accessibilityHint",
  "message",
  "description",
  "confirmLabel",
  "hint",
  "note",
  "detail",
  "eyebrow",
  "lede",
  "heading",
  "helper",
  "lead",
  "footer",
  "notNowLabel",
  "notNowHint",
  "backLabel",
]);

const HAS_LETTER = /\p{L}/u;
const FUNCTION_LIKE = new Set([
  ts.SyntaxKind.FunctionDeclaration,
  ts.SyntaxKind.FunctionExpression,
  ts.SyntaxKind.ArrowFunction,
  ts.SyntaxKind.MethodDeclaration,
]);

const escapeTemplate = (text) => text.replace(/[\\`]/g, "\\$&").replace(/\$\{/g, "\\${");

function isSimpleName(expression) {
  if (ts.isIdentifier(expression)) return true;
  return ts.isPropertyAccessExpression(expression) && isSimpleName(expression.expression);
}

/** The name a function is known by (declaration name, or the variable it is assigned to), for telling a component from a plain function. */
function functionName(fn) {
  if (fn.name && ts.isIdentifier(fn.name)) return fn.name.text;
  const parent = fn.parent;
  if (parent && ts.isVariableDeclaration(parent) && ts.isIdentifier(parent.name)) return parent.name.text;
  return undefined;
}

/**
 * Transforms one file's source. Returns { code, changed, report }, where report is a list of { line, kind, text }.
 * Pure: no files are read or written, which is what the tests use.
 */
export function transform(source, fileName = "file.tsx") {
  const sf = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, fileName.endsWith(".ts") ? ts.ScriptKind.TS : ts.ScriptKind.TSX);
  const edits = []; // { pos, end, text }
  const report = [];
  const components = new Map(); // body block -> true: components that now read `t`
  let usesT = false;
  let usesTrans = false;

  const lineOf = (node) => sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
  const note = (node, kind, text) => report.push({ line: lineOf(node), kind, text: text.replace(/\s+/g, " ").trim().slice(0, 90) });

  // strings the file compares against: their English is a value code depends on
  const compared = new Set();
  (function collect(node) {
    if (
      ts.isBinaryExpression(node) &&
      [
        ts.SyntaxKind.EqualsEqualsEqualsToken,
        ts.SyntaxKind.ExclamationEqualsEqualsToken,
        ts.SyntaxKind.EqualsEqualsToken,
        ts.SyntaxKind.ExclamationEqualsToken,
      ].includes(node.operatorToken.kind)
    ) {
      for (const side of [node.left, node.right]) if (ts.isStringLiteralLike(side)) compared.add(side.text);
    }
    if (ts.isCaseClause(node) && ts.isStringLiteralLike(node.expression)) compared.add(node.expression.text);
    ts.forEachChild(node, collect);
  })(sf);

  function enclosingFunctions(node) {
    const out = [];
    for (let p = node.parent; p; p = p.parent) if (FUNCTION_LIKE.has(p.kind)) out.push(p);
    return out;
  }

  /** Marks the component that draws `node`, or reports that none does. */
  function needLanguageUpdates(node) {
    const component = enclosingFunctions(node).find((fn) => /^[A-Z]/.test(functionName(fn) ?? "") && fn.body && ts.isBlock(fn.body));
    if (component) components.set(component.body, true);
    else note(node, "outside", "t is read outside a named component: the screen that shows it needs useLanguageUpdates()");
  }

  /** `t` for one string literal in a word position; `node` is the literal. Returns the replacement text, or null when left alone. */
  function wrapString(node) {
    const text = node.text;
    if (!HAS_LETTER.test(text)) return null;
    if (compared.has(text)) {
      note(node, "compared", `"${text}" is also compared in this file: keep it English and add a translated display twin`);
      return null;
    }
    usesT = true;
    needLanguageUpdates(node);
    return `t\`${escapeTemplate(text)}\``;
  }

  /** A word prop's value: a string, a template, or a conditional of those. Replaces in place. */
  function wrapValue(expr, inJsxAttribute) {
    if (ts.isStringLiteral(expr) || ts.isNoSubstitutionTemplateLiteral(expr)) {
      const replaced = wrapString(expr);
      if (replaced) edits.push({ pos: expr.getStart(sf), end: expr.getEnd(), text: replaced });
    } else if (ts.isTemplateExpression(expr)) {
      note(expr, "template", expr.getText(sf));
    } else if (ts.isConditionalExpression(expr)) {
      wrapValue(expr.whenTrue, inJsxAttribute);
      wrapValue(expr.whenFalse, inJsxAttribute);
    } else if (ts.isParenthesizedExpression(expr)) {
      wrapValue(expr.expression, inJsxAttribute);
    }
  }

  function jsxAttribute(node) {
    if (!ts.isIdentifier(node.name) || !WORD_PROPS.has(node.name.text) || !node.initializer) return;
    const init = node.initializer;
    if (ts.isStringLiteral(init)) {
      const replaced = wrapString(init);
      if (replaced) edits.push({ pos: init.getStart(sf), end: init.getEnd(), text: `{${replaced}}` });
    } else if (ts.isJsxExpression(init) && init.expression) {
      wrapValue(init.expression, true);
    }
  }

  function objectProperty(node) {
    if (!(ts.isIdentifier(node.name) || ts.isStringLiteral(node.name)) || !WORD_PROPS.has(node.name.text)) return;
    const init = node.initializer;
    const isWord = ts.isStringLiteral(init) || ts.isNoSubstitutionTemplateLiteral(init) || ts.isTemplateExpression(init) || ts.isConditionalExpression(init);
    if (!isWord) return;
    if ((ts.isStringLiteral(init) || ts.isNoSubstitutionTemplateLiteral(init)) && !HAS_LETTER.test(init.text)) return;
    if (enclosingFunctions(node).length === 0) {
      note(node, "constant", `${node.name.text}: ${init.getText(sf)} (module level: evaluated at import; make it a function returning t\`...\`)`);
      return;
    }
    wrapValue(init, false);
  }

  /** The children of a JSX element, in regions that read as one sentence: text, {expressions} and inline elements that hold only text. */
  function jsxChildren(children) {
    const isInline = (child) =>
      ts.isJsxText(child) ||
      ts.isJsxExpression(child) ||
      (ts.isJsxElement(child) &&
        child.children.length > 0 &&
        child.children.every((c) => ts.isJsxText(c)) &&
        child.openingElement.tagName.getText(sf) !== "Trans");
    let i = 0;
    while (i < children.length) {
      if (!isInline(children[i])) {
        visit(children[i++]);
        continue;
      }
      let j = i;
      while (j < children.length && isInline(children[j])) j++;
      const region = children.slice(i, j);
      i = j;
      if (!region.some((c) => ts.isJsxText(c) && HAS_LETTER.test(c.text))) {
        for (const c of region) visit(c);
        continue;
      }
      // an expression that is not a plain name (a call, a ternary, a string) belongs to the sentence but a macro cannot name it
      const hard = region.find((c) => ts.isJsxExpression(c) && (!c.expression || !isSimpleName(c.expression)));
      if (hard) {
        note(hard, "template", `JSX text with ${hard.getText(sf)} in the sentence: name it in a variable and wrap with <Trans> yourself`);
        for (const c of region) visit(c);
        continue;
      }
      const blank = (c) => ts.isJsxText(c) && c.text.trim() === "";
      let first = 0;
      while (blank(region[first])) first++;
      let last = region.length - 1;
      while (blank(region[last])) last--;
      const a = region[first];
      const b = region[last];
      const start = ts.isJsxText(a) ? a.pos + (a.text.length - a.text.trimStart().length) : a.getStart(sf);
      const end = ts.isJsxText(b) ? b.getEnd() - (b.text.length - b.text.trimEnd().length) : b.getEnd();
      usesTrans = true;
      edits.push({ pos: start, end: start, text: "<Trans>" }, { pos: end, end, text: "</Trans>" });
    }
  }

  function visit(node) {
    if (ts.isJsxElement(node)) {
      const tag = node.openingElement.tagName.getText(sf);
      ts.forEachChild(node.openingElement, visit);
      if (tag !== "Trans") jsxChildren(node.children);
      return;
    }
    if (ts.isJsxFragment(node)) return jsxChildren(node.children);
    if (ts.isJsxAttribute(node)) return jsxAttribute(node);
    if (ts.isPropertyAssignment(node)) objectProperty(node);
    ts.forEachChild(node, visit);
  }
  visit(sf);

  // useLanguageUpdates() at the top of each component that reads `t`
  let usesUpdates = false;
  for (const body of components.keys()) {
    if (/useLanguageUpdates\(|useLingui\(/.test(body.getText(sf))) continue;
    usesUpdates = true;
    edits.push({ pos: body.getStart(sf) + 1, end: body.getStart(sf) + 1, text: "\n  useLanguageUpdates();" });
  }

  if (edits.length) edits.push(...importEdits(sf, { t: usesT, Trans: usesTrans, useLanguageUpdates: usesUpdates }));

  let code = source;
  // later positions first, so earlier ones stay valid; two inserts at the same position keep their order
  for (const edit of edits.map((e, order) => ({ ...e, order })).sort((x, y) => y.pos - x.pos || y.order - x.order)) {
    code = code.slice(0, edit.pos) + edit.text + code.slice(edit.end);
  }
  return { code, changed: code !== source, report };
}

/** The imports the new code needs: added to an existing import of the same module when there is one, else a new line after the last import. */
function importEdits(sf, needs) {
  const wanted = [
    [needs.t, "@lingui/core/macro", "t"],
    [needs.Trans, "@lingui/react/macro", "Trans"],
    [needs.useLanguageUpdates, "@/i18n/Provider", "useLanguageUpdates"],
  ].filter(([need]) => need);
  const imports = sf.statements.filter(ts.isImportDeclaration);
  const out = [];
  const fresh = [];
  for (const [, module, name] of wanted) {
    const existing = imports.find((d) => d.moduleSpecifier.text === module && !d.importClause?.isTypeOnly);
    const named = existing?.importClause?.namedBindings;
    if (named && ts.isNamedImports(named)) {
      if (named.elements.some((e) => e.name.text === name)) continue;
      const end = named.elements.length ? named.elements[named.elements.length - 1].getEnd() : named.getStart(sf) + 1;
      out.push({ pos: end, end, text: named.elements.length ? `, ${name}` : ` ${name} ` });
    } else {
      fresh.push(`import { ${name} } from "${module}";\n`);
    }
  }
  if (fresh.length) {
    const at = imports.length ? imports[imports.length - 1].getEnd() : 0;
    out.push({ pos: at, end: at, text: (imports.length ? "\n" : "") + fresh.join("").replace(/\n$/, imports.length ? "" : "\n") });
  }
  return out;
}

function* files(path) {
  if (statSync(path).isDirectory()) {
    for (const entry of readdirSync(path, { withFileTypes: true })) {
      if (entry.name === "node_modules" || entry.name === "locales") continue;
      yield* files(join(path, entry.name));
    }
  } else if ([".tsx", ".ts"].includes(extname(path)) && !/\.(?:test|d)\.tsx?$/.test(path)) {
    yield path;
  }
}

function main(argv) {
  const write = argv.includes("--write");
  const paths = argv.filter((a) => !a.startsWith("--"));
  if (!paths.length) {
    console.error("usage: node scripts/i18n-codemod.mjs [--write] <file or folder>...");
    return 2;
  }
  const totals = { files: 0, changed: 0, skipped: {} };
  for (const path of paths) {
    for (const file of files(path)) {
      totals.files++;
      const source = readFileSync(file, "utf8");
      const { code, changed, report } = transform(source, file);
      if (changed) {
        totals.changed++;
        if (write) writeFileSync(file, code);
        console.log(`${write ? "wrote" : "would change"} ${file}`);
      }
      for (const item of report) {
        totals.skipped[item.kind] = (totals.skipped[item.kind] ?? 0) + 1;
        console.log(`  skipped ${file}:${item.line} [${item.kind}] ${item.text}`);
      }
    }
  }
  console.log(`\n${totals.files} files read, ${totals.changed} ${write ? "changed" : "to change (add --write)"}; skipped: ${JSON.stringify(totals.skipped)}`);
  return 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2));
