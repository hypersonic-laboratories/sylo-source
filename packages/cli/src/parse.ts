// Reads one command line into words. The grammar is a strict subset of bash's: every line read here means the same to bash (save the one departure below), and anything bash
// would expand, chain, redirect or glob is refused, so the model can't mistake this for a shell and a shell could later wrap it unchanged.
//
// - Words are separated by spaces and tabs. A line break outside quotes ends the line; anything after it is refused as a second command.
// - '...' holds every character literally. "..." does too, except that \" \\ \$ and \` stand for the character and a backslash before a line
//   break removes both; an unescaped ` inside it is refused, and so is a $ unless a digit, a space or a tab follows it. That is the one departure
//   from bash: "$5" is text here (a price), where bash would empty it as a positional parameter. It holds only because no shell ever reads the
//   line; a host that wrapped a line in a shell would have to revisit it. Outside quotes a backslash makes the next character literal.
// - Outside quotes these are refused: | & ; < > ( ) $ ` * ? [ { } ~, # at the start of a word, and control characters.

/** The longest command line read, in UTF-16 code units; it bounds the work done before anything else is checked. */
export const MAX_COMMAND_LENGTH = 100_000;

export const SYNTAX_PROBLEMS = [
  "too_long",
  "malformed",
  "control_character",
  "line_break",
  "unclosed_quote",
  "trailing_escape",
  "pipe",
  "and_or",
  "separator",
  "background",
  "redirect",
  "subshell",
  "substitution",
  "backtick",
  "variable",
  "glob",
  "braces",
  "tilde",
  "comment",
] as const;
export type SyntaxProblem = (typeof SYNTAX_PROBLEMS)[number];

export type Tokenized = { readonly ok: true; readonly words: readonly string[] } | { readonly ok: false; readonly problem: SyntaxProblem };

/**
 * Reads `command` into words. With `closeAtEnd`, a quote left open takes the rest of the line and ends there, as if its closing quote had been
 * written last: for a model whose output stops one character short. The caller decides which commands may be read so.
 */
export function tokenize(command: string, closeAtEnd = false): Tokenized {
  if (command.length > MAX_COMMAND_LENGTH) {
    return { ok: false, problem: "too_long" };
  }
  if (!command.isWellFormed()) {
    return { ok: false, problem: "malformed" };
  }
  const lexer = new Lexer(command, closeAtEnd);
  const problem = lexer.read();
  return problem === undefined ? { ok: true, words: lexer.words } : { ok: false, problem };
}

/** Where a line `tokenize` refuses stops reading (`stoppedAt`). */
export interface Stopped {
  /** The words read whole before the one the line stops in. */
  readonly before: readonly string[];
  /** That word as far as it was read; undefined when the line stops between words. */
  readonly word: string | undefined;
  /**
   * Where the reader was when it stopped: at the character that stopped it (a line break, an escape, a character refused outside quotes, a lone surrogate),
   * or at the quote that opens the quoted part it stopped in.
   */
  readonly at: number;
}

/**
 * Where `command` stops reading, for a refusal that says which part of the line to mend: the words before the one it stops in, and that one as far
 * as it was read. A line that is not well-formed stops at its first lone surrogate. Undefined for a line that reads, and for one too long to read.
 */
export function stoppedAt(command: string): Stopped | undefined {
  if (command.length > MAX_COMMAND_LENGTH) {
    return undefined;
  }
  const lone = command.search(/\p{Cs}/u);
  // Read up to the lone surrogate, a quote open there closed at the cut: the word the cut falls in is the one that holds it.
  const lexer = new Lexer(lone === -1 ? command : command.slice(0, lone), lone !== -1);
  const problem = lexer.readTo();
  if (problem === undefined && lone === -1) {
    return undefined;
  }
  return { before: lexer.words, word: lexer.partial, at: problem === undefined ? lone : lexer.at };
}

// Words made only of these read the same bare, here and in bash; anything else is single-quoted.
const BARE = /^[A-Za-z0-9@%+=:,./_-]+$/;

/** Writes `value` as one word that `tokenize` reads back exactly. A value holding U+0000 can't be written. */
export function quote(value: string): string {
  return BARE.test(value) ? value : `'${value.replaceAll("'", `'\\''`)}'`;
}

class Lexer {
  readonly words: string[] = [];
  readonly #text: string;
  readonly #closeAtEnd: boolean;
  #at = 0;
  // The word being read: undefined between words, so that '' still makes an (empty) word.
  #word: string | undefined;

  constructor(text: string, closeAtEnd: boolean) {
    this.#text = text;
    this.#closeAtEnd = closeAtEnd;
  }

  read(): SyntaxProblem | undefined {
    const problem = this.readTo();
    if (problem === undefined) {
      this.#endWord();
    }
    return problem;
  }

  /** Reads to the end of the text or to its first problem, and leaves the word it was reading as it was (`partial`). */
  readTo(): SyntaxProblem | undefined {
    while (this.#at < this.#text.length) {
      const problem = this.#step();
      if (problem !== undefined) {
        return problem;
      }
    }
    return undefined;
  }

  /** The word being read, as far as it was read; undefined between words. */
  get partial(): string | undefined {
    return this.#word;
  }

  /** Where the reader is in the text. */
  get at(): number {
    return this.#at;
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

  // Line breaks before the command and after it are blank lines; one between two words would start a second command. The blank run is read
  // once, to its end: read again from each of its line breaks, a line of many was read in time that grew with their square.
  #lineBreak(): SyntaxProblem | undefined {
    const end = blankEnd(this.#text, this.#at);
    if (end === this.#text.length || (this.#word === undefined && this.words.length === 0)) {
      this.#at = end;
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
      // A price ("$20") or a lone dollar sign is the text the model meant; bash would read `$5` as a positional parameter and empty it, so this
      // is the one place the line departs from bash. No shell reads it (the header says why that holds).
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

  // Bash's rule inside double quotes: a backslash escapes only " \ $ ` and a line break, and stays put before anything else.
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
    const problem = unquotedProblem(char, this.#text.charAt(this.#at + 1), this.#word === undefined);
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

/** Where the run of spaces, tabs and line breaks at `at` ends: the first other character, or the end of the text. */
function blankEnd(text: string, at: number): number {
  let end = at;
  while (end < text.length) {
    const char = text.charCodeAt(end);
    if (char !== 0x20 && char !== 0x09 && char !== 0x0a && char !== 0x0d) {
      break;
    }
    end++;
  }
  return end;
}

function unquotedProblem(char: string, next: string, atWordStart: boolean): SyntaxProblem | undefined {
  switch (char) {
    case "|":
      return next === "|" ? "and_or" : "pipe";
    case "&":
      return ampersandProblem(next);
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

function ampersandProblem(next: string): SyntaxProblem {
  if (next === "&") {
    return "and_or";
  }
  return next === ">" ? "redirect" : "background";
}
