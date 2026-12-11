import { describe, expect, test } from "vitest";
import { MAX_COMMAND_LENGTH, quote, type SyntaxProblem, tokenize } from "./parse.ts";

function words(command: string): readonly string[] {
  const result = tokenize(command);
  if (!result.ok) {
    throw new Error(`refused: ${result.problem}`);
  }
  return result.words;
}

describe("tokenize reads", () => {
  test.for<[string, string[]]>([
    ["sylo web search --query x", ["sylo", "web", "search", "--query", "x"]],
    ["  sylo\tweb   search  ", ["sylo", "web", "search"]],
    ["\n\r\nsylo time now\n", ["sylo", "time", "now"]],
    ["sylo time now \r\n \t\n", ["sylo", "time", "now"]],
    ['sylo web search --query "opening hours"', ["sylo", "web", "search", "--query", "opening hours"]],
    ['--query="two words"', ["--query=two words"]],
    [`a"b"'c'd`, ["abcd"]],
    [`'' ""`, ["", ""]],
    [`'a $b \`c\` \\ "d" | ; & > * ~ #'`, ['a $b `c` \\ "d" | ; & > * ~ #']],
    [String.raw`"a \"b\" \\ \$ \` \n c"`, ['a "b" \\ $ ` \\n c']],
    ['"line one\nline two"', ["line one\nline two"]],
    ['"joined\\\nhere"', ["joinedhere"]],
    ["'tab\there'", ["tab\there"]],
    [String.raw`a\ b \'q\' \|`, ["a b", "'q'", "|"]],
    [String.raw`'It'\''s'`, ["It's"]],
    [String.raw`\#tag \~`, ["#tag", "~"]],
    ["https://example.com/a#b", ["https://example.com/a#b"]],
    ["ana@example.com 100% a=b x,y a:b +1 -2 ! ] ^", ["ana@example.com", "100%", "a=b", "x,y", "a:b", "+1", "-2", "!", "]", "^"]],
    ["café 🦔 a\u00a0b “quoted”", ["café", "🦔", "a\u00a0b", "“quoted”"]],
    ["\\🦔", ["🦔"]],
    ["", []],
    ["   ", []],
  ])("%j", ([command, expected]) => {
    expect(words(command)).toEqual(expected);
  });
});

describe("tokenize refuses", () => {
  test.for<[string, SyntaxProblem]>([
    ["sylo a | b", "pipe"],
    ["sylo a|b", "pipe"],
    ["sylo a || b", "and_or"],
    ["sylo a && b", "and_or"],
    ["sylo a & b", "background"],
    ["sylo a; b", "separator"],
    ["sylo a > out", "redirect"],
    ["sylo a < in", "redirect"],
    ["sylo a &> out", "redirect"],
    ["sylo a 2>&1", "redirect"],
    ["sylo (a)", "subshell"],
    ["sylo $(cat x)", "substitution"],
    ["sylo $((1+1))", "substitution"],
    ['sylo "$(cat x)"', "substitution"],
    ["sylo `cat x`", "backtick"],
    ['sylo "`cat x`"', "backtick"],
    ["sylo $HOME", "variable"],
    [`sylo \${HOME}`, "variable"],
    ['sylo "a $b"', "variable"],
    ["sylo $", "variable"],
    ["sylo *.txt", "glob"],
    ["sylo a?b", "glob"],
    ["sylo [ab]", "glob"],
    ["sylo {a,b}", "braces"],
    ["sylo a}", "braces"],
    ["sylo ~/notes", "tilde"],
    ["sylo a~b", "tilde"],
    ["sylo #comment", "comment"],
    ["sylo a #comment", "comment"],
    ["sylo a\nsylo b", "line_break"],
    ["sylo a\rb", "line_break"],
    ["sylo a \\\nb", "line_break"],
    ["sylo a\u0007", "control_character"],
    ["sylo a\u0085", "control_character"],
    ["sylo 'a\u0000b'", "control_character"],
    ['sylo "a\u0000b"', "control_character"],
    ["sylo \\\u0000", "control_character"],
    ["sylo 'open", "unclosed_quote"],
    ['sylo "open', "unclosed_quote"],
    ['sylo "open\\"', "unclosed_quote"],
    ["sylo --text 'Ana's birthday'", "unclosed_quote"],
    ["sylo a\\", "trailing_escape"],
    ["sylo a\ud800", "malformed"],
    [`sylo ${"a".repeat(MAX_COMMAND_LENGTH)}`, "too_long"],
  ])("%j as %s", ([command, problem]) => {
    expect(tokenize(command)).toEqual({ ok: false, problem });
  });

  test.for<[string, readonly string[]]>([
    ['sylo web search --query "tables tonight', ["sylo", "web", "search", "--query", "tables tonight"]],
    ["sylo web search --query 'tables tonight", ["sylo", "web", "search", "--query", "tables tonight"]],
    ['sylo --text "open\\"', ["sylo", "--text", 'open"']],
    ['sylo --text "', ["sylo", "--text", ""]],
  ])("closes a quote left open at the end of %j when asked to", ([command, expected]) => {
    expect(tokenize(command, true)).toEqual({ ok: true, words: expected });
  });

  test("closing a quote at the end of the line is no way round the other rules", () => {
    expect(tokenize('sylo a "b $c', true)).toEqual({ ok: false, problem: "variable" });
    expect(tokenize("sylo a; 'b", true)).toEqual({ ok: false, problem: "separator" });
    expect(tokenize('sylo a "b `c', true)).toEqual({ ok: false, problem: "backtick" });
    expect(tokenize("sylo a 'b\u0000", true)).toEqual({ ok: false, problem: "control_character" });
  });

  test("the first problem from the left", () => {
    expect(tokenize("sylo a; b | c")).toEqual({ ok: false, problem: "separator" });
  });

  test("a command exactly at the length limit is read", () => {
    const command = `sylo ${"a".repeat(MAX_COMMAND_LENGTH - 5)}`;
    expect(command.length).toBe(MAX_COMMAND_LENGTH);
    expect(tokenize(command).ok).toBe(true);
  });
});

describe("quote", () => {
  test.for<[string, string]>([
    ["plain", "plain"],
    ["ana@example.com", "ana@example.com"],
    ["https://example.com/a-b_c.d", "https://example.com/a-b_c.d"],
    ["two words", "'two words'"],
    ["", "''"],
    ["It's", String.raw`'It'\''s'`],
    ["#tag", "'#tag'"],
    ["~", "'~'"],
    ["$20", "'$20'"],
    ["café", "'café'"],
  ])("%j as %s", ([value, quoted]) => {
    expect(quote(value)).toBe(quoted);
    expect(words(quote(value))).toEqual([value]);
  });
});

describe("a dollar sign in double quotes", () => {
  test("followed by a digit, a space or a tab is text, so a price in a query or a title reads as written", () => {
    for (const [line, read] of [
      ['sylo web search --query "e-bikes under $2000"', "e-bikes under $2000"],
      ['sylo web search --query "price $ sale"', "price $ sale"],
      ['sylo web search --query "$5 and $10,000"', "$5 and $10,000"],
      ['sylo a "costs $5"', "costs $5"],
      ['sylo a "$1"', "$1"],
      ['sylo a "$0"', "$0"],
      ['sylo a "$\tx"', "$\tx"],
      ['sylo a "$ (whoami)"', "$ (whoami)"],
      ['sylo a "$9{x}"', "$9{x}"],
      ['sylo a "\\\\$5"', "\\$5"],
      ['sylo a "cost \\$5"', "cost $5"],
    ] as const) {
      expect(words(line).at(-1), line).toBe(read);
    }
  });

  test("a line cut short in the middle of the price still reads when the end closes it", () => {
    expect(tokenize('sylo web search --query "laptops under $500', true)).toEqual({
      ok: true,
      words: ["sylo", "web", "search", "--query", "laptops under $500"],
    });
    expect(tokenize('sylo web search --query "laptops under $500').ok).toBe(false);
  });

  test("anything else after it is still refused, as a variable or a substitution", () => {
    for (const [line, problem] of [
      ['sylo a "$HOME"', "variable"],
      ['sylo a "$"', "variable"],
      ['sylo a "end $"', "variable"],
      ['sylo a "a $', "variable"],
      [`sylo a "\${HOME}"`, "variable"],
      ["sylo a $5", "variable"],
      ['sylo a "x" $5 "y"', "variable"],
      ['sylo a "$5$HOME"', "variable"],
      ['sylo a "$5 $HOME"', "variable"],
      ['sylo a "$"$(whoami)', "variable"],
      ['sylo a "$5"$(id)', "substitution"],
      ['sylo a "$((1+1))"', "substitution"],
      ['sylo a "$1$(id)"', "substitution"],
      ['sylo a "$(whoami)"', "substitution"],
      ['sylo a \\"$5"', "variable"],
      ['sylo a "a\\\\" $5 "x"', "variable"],
      ["sylo a \"$'x'\"", "variable"],
      ["sylo a $'x'", "variable"],
    ] as const) {
      expect(tokenize(line), line).toEqual({ ok: false, problem });
      expect(tokenize(line, true), `${line} (closed at the end)`).toMatchObject({ ok: false });
    }
  });

  test("in single quotes nothing is touched, and a quote left open there keeps the dollar signs after it as text", () => {
    expect(words("sylo a '$5 $ x'").at(-1)).toBe("$5 $ x");
    expect(words(`sylo a '"$5"'`).at(-1)).toBe('"$5"');
    expect(words(`sylo a "'$5'"`).at(-1)).toBe("'$5'");
    expect(tokenize(`sylo a 'it"$5" x`, true)).toEqual({ ok: true, words: ["sylo", "a", `it"$5" x`] });
  });
});

describe("line breaks before and after the command", () => {
  test("are read in one pass: a line of nearly the most breaks there may be reads at once, as the command after them", () => {
    const command = `${"\n".repeat(MAX_COMMAND_LENGTH - 20)}sylo help`;
    const started = performance.now();
    const read = tokenize(command);
    const took = performance.now() - started;
    expect(read).toEqual({ ok: true, words: ["sylo", "help"] });
    expect(took).toBeLessThan(500);
    // the same with breaks of every kind, spaces and tabs among them
    const mixed = `${"\r\n \t\n".repeat((MAX_COMMAND_LENGTH - 40) / 5)}sylo time now${" \n".repeat(10)}`;
    const again = performance.now();
    expect(tokenize(mixed)).toEqual({ ok: true, words: ["sylo", "time", "now"] });
    expect(performance.now() - again).toBeLessThan(500);
  });

  test("read every line as the reader before them did", () => {
    const pieces = [
      " ",
      "\t",
      "\n",
      "\r",
      "\r\n",
      "\n\n",
      "a",
      "sylo",
      "--x",
      "'",
      '"',
      "\\",
      "$",
      "$1",
      "`",
      "|",
      "&",
      ";",
      "(",
      "#",
      "=",
      "*",
      "~",
      "\0",
      "\ud800",
    ];
    let seed = 7;
    const next = (to: number): number => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed % to;
    };
    for (let at = 0; at < 20_000; at++) {
      const lead = ["", "\n", "\n\n \t\r\n", " \n"][next(4)] ?? "";
      const line = lead + Array.from({ length: next(14) }, () => pieces[next(pieces.length)]).join("");
      for (const closeAtEnd of [false, true]) {
        expect(tokenize(line, closeAtEnd), JSON.stringify(line)).toEqual(pastTokenize(line, closeAtEnd));
      }
    }
  });
});

// The reader as it was before it read line breaks in one pass, kept here only to check that every line still reads as it did.
function pastTokenize(command: string, closeAtEnd = false): ReturnType<typeof tokenize> {
  if (command.length > MAX_COMMAND_LENGTH) {
    return { ok: false, problem: "too_long" };
  }
  if (!command.isWellFormed()) {
    return { ok: false, problem: "malformed" };
  }
  const lexer = new PastLexer(command, closeAtEnd);
  const problem = lexer.read();
  return problem === undefined ? { ok: true, words: lexer.words } : { ok: false, problem };
}

class PastLexer {
  readonly words: string[] = [];
  readonly #text: string;
  readonly #closeAtEnd: boolean;
  #at = 0;
  #word: string | undefined;

  constructor(text: string, closeAtEnd: boolean) {
    this.#text = text;
    this.#closeAtEnd = closeAtEnd;
  }

  read(): SyntaxProblem | undefined {
    while (this.#at < this.#text.length) {
      const problem = this.#step();
      if (problem !== undefined) {
        return problem;
      }
    }
    this.#endWord();
    return undefined;
  }

  #step(): SyntaxProblem | undefined {
    const char = this.#text.charAt(this.#at);
    switch (char) {
      case " ":
      case "\t":
        this.#endWord();
        this.#at++;
        return undefined;
      case "\n":
      case "\r":
        return this.#lineBreak();
      case "'":
        return this.#singleQuoted();
      case '"':
        return this.#doubleQuoted();
      case "\\":
        return this.#escaped();
      default:
        return this.#plain(char);
    }
  }

  #lineBreak(): SyntaxProblem | undefined {
    const rest = this.#text.slice(this.#at);
    if (/^[ \t\r\n]*$/.test(rest)) {
      this.#at = this.#text.length;
      return undefined;
    }
    if (this.#word === undefined && this.words.length === 0) {
      this.#at++;
      return undefined;
    }
    return "line_break";
  }

  #singleQuoted(): SyntaxProblem | undefined {
    const found = this.#text.indexOf("'", this.#at + 1);
    if (found < 0 && !this.#closeAtEnd) {
      return "unclosed_quote";
    }
    const end = found < 0 ? this.#text.length : found;
    const literal = this.#text.slice(this.#at + 1, end);
    if (literal.includes("\0")) {
      return "control_character";
    }
    this.#append(literal);
    this.#at = Math.min(end + 1, this.#text.length);
    return undefined;
  }

  #doubleQuoted(): SyntaxProblem | undefined {
    this.#append("");
    let at = this.#at + 1;
    while (at < this.#text.length) {
      const char = this.#text.charAt(at);
      const next = this.#text.charAt(at + 1);
      if (char === '"') {
        this.#at = at + 1;
        return undefined;
      }
      if (char === "$" && !/[0-9 \t]/u.test(next)) {
        return next === "(" ? "substitution" : "variable";
      }
      if (char === "`") {
        return "backtick";
      }
      if (char === "\0") {
        return "control_character";
      }
      at = this.#doubleQuotedChar(char, next, at);
    }
    if (!this.#closeAtEnd) {
      return "unclosed_quote";
    }
    this.#at = this.#text.length;
    return undefined;
  }

  #doubleQuotedChar(char: string, next: string, at: number): number {
    if (char !== "\\") {
      this.#append(char);
      return at + 1;
    }
    if (next === '"' || next === "\\" || next === "$" || next === "`") {
      this.#append(next);
      return at + 2;
    }
    if (next === "\n") {
      return at + 2;
    }
    this.#append("\\");
    return at + 1;
  }

  #escaped(): SyntaxProblem | undefined {
    const next = this.#text.codePointAt(this.#at + 1);
    if (next === undefined) {
      return "trailing_escape";
    }
    if (next === 0x0a || next === 0x0d) {
      return "line_break";
    }
    if (next === 0) {
      return "control_character";
    }
    const char = String.fromCodePoint(next);
    this.#append(char);
    this.#at += 1 + char.length;
    return undefined;
  }

  #plain(char: string): SyntaxProblem | undefined {
    const problem = pastUnquotedProblem(char, this.#text.charAt(this.#at + 1), this.#word === undefined);
    if (problem !== undefined) {
      return problem;
    }
    this.#append(char);
    this.#at++;
    return undefined;
  }

  #append(part: string): void {
    this.#word = (this.#word ?? "") + part;
  }

  #endWord(): void {
    if (this.#word !== undefined) {
      this.words.push(this.#word);
      this.#word = undefined;
    }
  }
}

function pastUnquotedProblem(char: string, next: string, atWordStart: boolean): SyntaxProblem | undefined {
  switch (char) {
    case "|":
      return next === "|" ? "and_or" : "pipe";
    case "&":
      return pastAmpersandProblem(next);
    case ";":
      return "separator";
    case "<":
    case ">":
      return "redirect";
    case "(":
    case ")":
      return "subshell";
    case "$":
      return next === "(" ? "substitution" : "variable";
    case "`":
      return "backtick";
    case "*":
    case "?":
    case "[":
      return "glob";
    case "{":
    case "}":
      return "braces";
    case "~":
      return "tilde";
    case "#":
      return atWordStart ? "comment" : undefined;
    default:
      return /^\p{Cc}$/u.test(char) ? "control_character" : undefined;
  }
}

function pastAmpersandProblem(next: string): SyntaxProblem {
  if (next === "&") {
    return "and_or";
  }
  return next === ">" ? "redirect" : "background";
}
