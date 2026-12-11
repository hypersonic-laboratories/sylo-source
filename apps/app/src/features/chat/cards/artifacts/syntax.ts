/**
 * A tiny per-language tokenizer for the code and diff cards: enough to colour keywords, strings,
 * numbers, comments and punctuation the way an editor would, with nothing to download (no grammar
 * files, no WASM) and the same result on iOS, Android and the web.
 *
 *   tokenizeLines('def go():\n    return 1', 'python')
 *   // [[{ t: 'keyword', s: 'def' }, { t: 'plain', s: ' go' }, { t: 'punct', s: '():' }], [...]]
 *
 * - One pass over the whole text with sticky regexes, first rule wins; anything no rule claims is
 *   plain. Then tokens are split at newlines, so a block comment or a triple-quoted string keeps its
 *   colour across the lines it spans.
 * - The palette is semantic (tokenColor): keywords accent.text, strings successText, numbers
 *   warningText, comments tertiary italic, punctuation secondary, the rest primary. WCAG 2 ratios,
 *   measured on the code well (bg.sunken), lowest first:
 *     light  number 4.68 · comment 4.71 · string 4.73 · keyword 5.50 · punct 5.81 · plain 16.72
 *     dark   comment 5.65 · string 7.45 · punct 7.88 · keyword 8.34 · number 8.99 · plain 15.59
 *   and on the diff's rows (bg.surface; DiffCard has the tinted-row numbers): every pair ≥ 4.5:1.
 * - It's a highlighter, not a parser: a regex literal or a nested template reads as plain or as a
 *   string, never as anything misleading.
 */
import type { Colors } from "@/design";
import type { CodeLanguage } from "@/mock/cards/types";

export type TokenType = "keyword" | "string" | "number" | "comment" | "punct" | "plain";
export type Token = { t: TokenType; s: string };

type Rule = { t: TokenType | "word"; re: RegExp; after?: (prev: string) => boolean };

const words = (list: string) => new Set(list.split(/\s+/).filter(Boolean));

const PY_KEYWORDS = words(`False None True and as assert async await break class continue def del elif else except finally for from
  global if import in is lambda nonlocal not or pass raise return try while with yield match case self`);
const TS_KEYWORDS = words(`break case catch class const continue debugger default delete do else enum export extends false finally for
  function if import in instanceof new null return super switch this throw true try typeof var void while with yield let static
  implements interface private protected public await async as from of type keyof readonly declare namespace abstract satisfies
  infer is never unknown any undefined number string boolean`);
const SWIFT_KEYWORDS = words(`associatedtype class deinit enum extension fileprivate func import init inout internal let open operator
  private protocol public rethrows static struct subscript typealias var break case continue default defer do else fallthrough for
  guard if in repeat return switch where while as Any catch false is nil super self Self throw throws true try async await some any
  actor`);
const BASH_KEYWORDS = words(`if then else elif fi for while until do done case esac in function return local export readonly declare set
  unset shift exit break continue select trap source alias`);
const SQL_KEYWORDS = words(`select from where and or not null is in join left right inner outer full on as group by order having limit
  offset insert into values update set delete create table index primary key foreign references drop alter add column distinct count
  sum avg min max case when then else end union all exists between like ilike desc asc with returning default true false`);
const JSON_KEYWORDS = words("true false null");

const NUMBER = /(?:0x[\da-fA-F_]+|0b[01_]+|0o[0-7_]+|\d[\d_]*(?:\.\d[\d_]*)?(?:[eE][+-]?\d+)?)/y;
const PUNCT = /[{}()[\];,.:<>=+\-*/%!&|^~?@\\]+/y;
const WORD = /[A-Za-z_$][\w$]*/y;
const SPACE = /\s+/y;
const DQ = /"(?:\\.|[^"\\\n])*"?/y;
const SQ = /'(?:\\.|[^'\\\n])*'?/y;
const LINE_SLASH = /\/\/[^\n]*/y;
const BLOCK = /\/\*[\s\S]*?(?:\*\/|$)/y;

const RULES: Record<CodeLanguage, Rule[]> = {
  python: [
    { t: "comment", re: /#[^\n]*/y },
    { t: "string", re: /[rRbBuUfF]{0,2}(?:"""[\s\S]*?(?:"""|$)|'''[\s\S]*?(?:'''|$))/y },
    { t: "string", re: /[rRbBuUfF]{0,2}(?:"(?:\\.|[^"\\\n])*"?|'(?:\\.|[^'\\\n])*'?)/y },
    { t: "keyword", re: /@[A-Za-z_][\w.]*/y },
  ],
  typescript: [
    { t: "comment", re: LINE_SLASH },
    { t: "comment", re: BLOCK },
    { t: "string", re: DQ },
    { t: "string", re: SQ },
    { t: "string", re: /`(?:\\.|[^`\\])*`?/y },
  ],
  javascript: [],
  swift: [
    { t: "comment", re: LINE_SLASH },
    { t: "comment", re: BLOCK },
    { t: "string", re: /"""[\s\S]*?(?:"""|$)/y },
    { t: "string", re: DQ },
    { t: "keyword", re: /@[A-Za-z_]\w*/y },
    { t: "keyword", re: /#[A-Za-z_]\w*/y },
  ],
  bash: [
    // why `after`: `#` starts a comment only at a word's start (never inside `${#list[@]}`)
    { t: "comment", re: /#[^\n]*/y, after: (prev) => prev === "" || /\s/.test(prev) },
    { t: "string", re: DQ },
    { t: "string", re: /'[^']*'?/y },
    { t: "keyword", re: /\$\{[^}\n]*\}?|\$[A-Za-z_]\w*|\$[@#?$!*0-9-]/y },
    { t: "plain", re: /--?[A-Za-z][\w-]*/y },
  ],
  sql: [
    { t: "comment", re: /--[^\n]*/y },
    { t: "comment", re: BLOCK },
    { t: "string", re: /'(?:''|[^'])*'?/y },
    { t: "plain", re: /"[^"\n]*"?/y },
  ],
  json: [
    // a key reads as a keyword, a value as a string: the shape of the object at a glance
    { t: "keyword", re: /"(?:\\.|[^"\\\n])*"(?=\s*:)/y },
    { t: "string", re: DQ },
    { t: "number", re: /-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/y },
  ],
  // rows of cells: a quoted cell is a string, a number is a number, the rest is plain
  csv: [
    { t: "string", re: DQ },
    { t: "number", re: /-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?(?=[,\t\r\n]|$)/y },
    { t: "plain", re: /[^,\t\r\n"]+/y },
  ],
  css: [
    { t: "comment", re: BLOCK },
    { t: "string", re: DQ },
    { t: "string", re: SQ },
    { t: "keyword", re: /@[\w-]+/y },
    { t: "number", re: /#[\da-fA-F]{3,8}\b/y },
    { t: "keyword", re: /[\w-]+(?=\s*:[^:])/y },
    { t: "number", re: /-?\d*\.?\d+(?:px|em|rem|%|vh|vw|s|ms|deg|fr)?/y },
  ],
  html: [
    { t: "comment", re: /<!--[\s\S]*?(?:-->|$)/y },
    { t: "keyword", re: /<\/?[A-Za-z][\w-]*/y },
    { t: "punct", re: /\/?>/y },
    { t: "string", re: DQ },
    { t: "string", re: SQ },
    { t: "plain", re: /[^<>"'\s]+/y },
  ],
};
RULES.javascript = RULES.typescript;

const KEYWORDS: Record<CodeLanguage, Set<string>> = {
  python: PY_KEYWORDS,
  typescript: TS_KEYWORDS,
  javascript: TS_KEYWORDS,
  swift: SWIFT_KEYWORDS,
  bash: BASH_KEYWORDS,
  sql: SQL_KEYWORDS,
  json: JSON_KEYWORDS,
  csv: words(""),
  css: words("important inherit initial unset none auto"),
  html: words(""),
};

function match(re: RegExp, text: string, at: number): string | null {
  re.lastIndex = at;
  const m = re.exec(text);
  return m && m[0].length ? m[0] : null;
}

/** The whole text as tokens (newlines live inside plain or multi-line tokens). */
export function tokenize(code: string, language: CodeLanguage): Token[] {
  const rules = RULES[language];
  const keywords = KEYWORDS[language];
  const caseless = language === "sql";
  const out: Token[] = [];
  const push = (t: TokenType, s: string) => {
    const last = out[out.length - 1];
    if (last && last.t === t) last.s += s;
    else out.push({ t, s });
  };
  let i = 0;
  while (i < code.length) {
    const space = match(SPACE, code, i);
    if (space) {
      push("plain", space);
      i += space.length;
      continue;
    }
    let hit: { t: TokenType | "word"; s: string } | null = null;
    for (const rule of rules) {
      if (rule.after && !rule.after(i ? code[i - 1] : "")) continue;
      const s = match(rule.re, code, i);
      if (s) {
        hit = { t: rule.t, s };
        break;
      }
    }
    if (!hit && language !== "html") {
      const word = match(WORD, code, i);
      if (word) hit = { t: "word", s: word };
      else {
        const num = match(NUMBER, code, i);
        if (num) hit = { t: "number", s: num };
        else {
          const punct = match(PUNCT, code, i);
          if (punct) hit = { t: "punct", s: punct };
        }
      }
    }
    if (!hit) hit = { t: "plain", s: code[i] };
    const t: TokenType = hit.t === "word" ? (keywords.has(caseless ? hit.s.toLowerCase() : hit.s) ? "keyword" : "plain") : hit.t;
    push(t, hit.s);
    i += hit.s.length;
  }
  return out;
}

/** The text as lines of tokens (a token that spans lines is cut at each newline, keeping its colour). */
export function tokenizeLines(code: string, language: CodeLanguage): Token[][] {
  const lines: Token[][] = [[]];
  for (const tok of tokenize(code, language)) {
    const parts = tok.s.split("\n");
    parts.forEach((part, k) => {
      if (k > 0) lines.push([]);
      if (part) lines[lines.length - 1].push({ t: tok.t, s: part });
    });
  }
  return lines;
}

/** Each token type's colour, from the theme (see the contrast note above). */
export function tokenColor(colors: Colors, t: TokenType): string {
  switch (t) {
    case "keyword":
      return colors.accent.text;
    case "string":
      return colors.status.successText;
    case "number":
      return colors.status.warningText;
    case "comment":
      return colors.text.tertiary;
    case "punct":
      return colors.text.secondary;
    default:
      return colors.text.primary;
  }
}

/** The language as people name it ("Python", "TypeScript"). */
export const LANGUAGE_NAME: Record<CodeLanguage, string> = {
  python: "Python",
  typescript: "TypeScript",
  javascript: "JavaScript",
  swift: "Swift",
  bash: "Shell",
  sql: "SQL",
  json: "JSON",
  csv: "CSV",
  css: "CSS",
  html: "HTML",
};
