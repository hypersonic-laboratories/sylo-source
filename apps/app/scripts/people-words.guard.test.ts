import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";

import { people } from "../lingui.config.ts";
// @ts-expect-error the codemod is a plain .mjs script
import { WORD_PROPS } from "./i18n-codemod.mjs";

// Every word another person's screens show goes through Lingui. The catalog test (src/i18n/i18n.test.ts) reads only the files that already import a macro, so
// a new screen with hard-coded English would pass it and ship English to a Korean or Spanish reader. In the people area's folders (lingui.config.ts `people`),
// a file that draws JSX imports a macro, and no text a person reads is bare: JSX text, a string child or a word prop's string (the codemod's WORD_PROPS) sits in
// `<Trans>` or `t`. This reads the app's source.

const SRC = join(dirname(fileURLToPath(import.meta.url)), "..", "src");
const MACRO = /from\s+["']@lingui\/(?:core|react)\/macro["']/;
const HAS_LETTER = /\p{L}/u;
/** Files that draw something with no words of their own (none, or a words file's), so they have no macro to import. Bare words are still looked for in them. */
const WORDLESS = new Set([
  "features/people/PersonDisc.tsx",
  "features/people/ReportItems.tsx",
  "features/people/requests/RequestCard.tsx",
  "features/people/requests/RequestInTasks.tsx",
  "features/people/requests/RequestMenu.tsx",
  "features/people/requests/RequestSheets.tsx",
  "features/people/requests/RowRequests.tsx",
  "features/people-chats/GroupFaces.tsx",
  "features/people-chats/PersonRow.tsx",
  "features/people-chats/ReachedRow.tsx",
]);

const isSource = (name: string) => /\.tsx?$/.test(name) && !/\.test\./.test(name);

/** The source files under a folder, as lingui.config.ts reads them: no tests, `dev/` or `mock/`. An entry may be a single file, as chat lists `app/call.tsx`. */
export function sources(path: string): string[] {
  if (!statSync(path).isDirectory()) {
    return isSource(basename(path)) ? [path] : [];
  }
  return readdirSync(path, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() && (entry.name === "dev" || entry.name === "mock") ? [] : sources(join(path, entry.name)),
  );
}

const hasWords = (text: string) => HAS_LETTER.test(text);
const FALLBACKS = new Set([ts.SyntaxKind.QuestionQuestionToken, ts.SyntaxKind.BarBarToken, ts.SyntaxKind.AmpersandAmpersandToken]);

/** The words an expression can show as they are: a string, either branch of `a ? b : c`, either side of `a ?? b`, `a || b` or `a && b`, and a template's own text
 * (`Block ${name}?`, named as "Block {name}?"). A call, a tagged template (t`...`) or a value is not walked: its words are its own business. */
function shown(node: ts.Expression | undefined): string[] {
  if (!node) {
    return [];
  }
  if (ts.isParenthesizedExpression(node)) {
    return shown(node.expression);
  }
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
    return hasWords(node.text) ? [node.text] : [];
  }
  if (ts.isTemplateExpression(node)) {
    return [node.head, ...node.templateSpans.map((span) => span.literal)].some((part) => hasWords(part.text))
      ? [node.getText().slice(1, -1).replaceAll("${", "{")]
      : [];
  }
  if (ts.isConditionalExpression(node)) {
    return [...shown(node.whenTrue), ...shown(node.whenFalse)];
  }
  if (ts.isBinaryExpression(node) && FALLBACKS.has(node.operatorToken.kind)) {
    return [...shown(node.left), ...shown(node.right)];
  }
  return [];
}

const isTrans = (node: ts.Node) => ts.isJsxElement(node) && node.openingElement.tagName.getText() === "Trans";
const drawsJsx = (node: ts.Node) => ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node) || ts.isJsxFragment(node);

/** The words a node shows bare: JSX text or a string child outside `<Trans>` (`inTrans`), or a word prop set to a string. */
function bareAt(node: ts.Node, inTrans: boolean): string[] {
  if (!inTrans && ts.isJsxText(node) && hasWords(node.text)) {
    return [`bare text "${node.text.trim()}"`];
  }
  if (!inTrans && ts.isJsxExpression(node) && !ts.isJsxAttribute(node.parent)) {
    return shown(node.expression).map((words) => `bare text "${words}"`);
  }
  if (!(ts.isJsxAttribute(node) && WORD_PROPS.has(node.name.getText()))) {
    return [];
  }
  const name = node.name.getText();
  const value = node.initializer && ts.isJsxExpression(node.initializer) ? node.initializer.expression : node.initializer;
  return shown(value).map((words) => `bare ${name} "${words}"`);
}

/** What a file shows a person without Lingui, as `name:line what`; empty when every word is translated. */
export function bareWords(name: string, text: string): string[] {
  const source = ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true, name.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const found: string[] = [];
  let draws = false;
  const visit = (node: ts.Node, inTrans: boolean) => {
    draws ||= drawsJsx(node);
    for (const bare of bareAt(node, inTrans)) {
      found.push(`${name}:${source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1} ${bare}`);
    }
    ts.forEachChild(node, (child) => visit(child, inTrans || isTrans(node)));
  };
  visit(source, false);
  if (draws && !MACRO.test(text) && !WORDLESS.has(name)) {
    found.unshift(`${name} draws JSX with no Lingui macro import`);
  }
  return found;
}

describe("the people area's words all go through Lingui", () => {
  it("reads folders that exist (a scan of nothing proves nothing)", () => {
    expect(people.length).toBeGreaterThan(0);
    for (const folder of people) {
      expect(existsSync(join(SRC, folder)), folder).toBe(true);
    }
  });

  it("lets a file with no words go without a macro, and still finds a bare word in it", () => {
    for (const name of WORDLESS) {
      expect(existsSync(join(SRC, name)), name).toBe(true);
      expect(bareWords(name, "export const A = () => <Text>{initials}</Text>;")).toEqual([]);
      expect(bareWords(name, "export const A = () => <Text>Sam</Text>;")).toEqual([`${name}:1 bare text "Sam"`]);
    }
  });

  it("finds no bare words in the people folders", () => {
    const files = people.flatMap((folder) => sources(join(SRC, folder)));
    expect(files.flatMap((path) => bareWords(relative(SRC, path), readFileSync(path, "utf8")))).toEqual([]);
  });

  it("names a screen that writes English as bare JSX text", () => {
    const screen = `import { Text } from "react-native";
export function BlockSheet() {
  return <Text>Block this person?</Text>;
}`;
    expect(bareWords("Block.tsx", screen)).toEqual(["Block.tsx draws JSX with no Lingui macro import", 'Block.tsx:3 bare text "Block this person?"']);
    // importing a macro is not enough: the words themselves must be in it
    expect(bareWords("Block.tsx", `import { Trans } from "@lingui/react/macro";\n${screen}`)).toEqual(['Block.tsx:4 bare text "Block this person?"']);
  });

  it("names a string child, a word prop's string and bare text in any language", () => {
    const screen = `import { t } from "@lingui/core/macro";
export const A = () => <Row title="Mute" accessibilityLabel={"Report"} subtitle={\`Invite\`}>{"Contact"}</Row>;
export const B = () => <Text>차단</Text>;`;
    expect(bareWords("A.tsx", screen)).toEqual([
      'A.tsx:2 bare title "Mute"',
      'A.tsx:2 bare accessibilityLabel "Report"',
      'A.tsx:2 bare subtitle "Invite"',
      'A.tsx:2 bare text "Contact"',
      'A.tsx:3 bare text "차단"',
    ]);
  });

  it("names words a template, a conditional or a fallback shows bare", () => {
    const screen = `import { t } from "@lingui/core/macro";
export const A = ({ name, label, muted }: { name: string; label?: string; muted: boolean }) => (
  <Row title={muted ? "Unmute" : "Mute"} accessibilityLabel={label || \`Contact \${name}\`}>
    <Text>{\`Block \${name}?\`}</Text>
    <Text>{label ?? "Contact"}</Text>
  </Row>
);`;
    expect(bareWords("A.tsx", screen)).toEqual([
      'A.tsx:3 bare title "Unmute"',
      'A.tsx:3 bare title "Mute"',
      'A.tsx:3 bare accessibilityLabel "Contact {name}"',
      'A.tsx:4 bare text "Block {name}?"',
      'A.tsx:5 bare text "Contact"',
    ]);
  });

  it("passes words in Trans or t, values, and text without letters", () => {
    const screen = `import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
export const A = ({ name, n }: { name: string; n: number }) => (
  <View accessibilityLabel={t\`Blocked people\`} testID="people-list" onPress={() => go("/settings")}>
    <Text><Trans>Block {name}? They <Bold>won't</Bold> be told.</Trans></Text>
    <Text>{name}</Text>
    <Text>{n} · {n + 1}</Text>
    <Row title={t\`Report\`} accessibilityLabel={n > 1 ? t\`Mute all\` : t\`Mute\`} subtitle={\`\${n} · \${name}\`} />
    <Text>{name ?? t\`Contact\`}</Text>
  </View>
);`;
    expect(bareWords("A.tsx", screen)).toEqual([]);
    // a file that draws nothing needs no macro
    expect(bareWords("store.ts", "export const MUTE_KEY = 'people.mute';")).toEqual([]);
  });

  it("reads a folder or a single file, as the areas list both", () => {
    const root = mkdtempSync(join(tmpdir(), "people-words-"));
    try {
      mkdirSync(join(root, "people", "mock"), { recursive: true });
      writeFileSync(join(root, "person.tsx"), "");
      writeFileSync(join(root, "people", "Sheet.tsx"), "");
      writeFileSync(join(root, "people", "Sheet.test.tsx"), "");
      writeFileSync(join(root, "people", "mock", "people.ts"), "");
      expect(sources(join(root, "person.tsx")).map((path) => relative(root, path))).toEqual(["person.tsx"]);
      expect(sources(join(root, "people")).map((path) => relative(root, path))).toEqual([join("people", "Sheet.tsx")]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
