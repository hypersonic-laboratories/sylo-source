import { clearScreenDown, createInterface, cursorTo, type Interface, moveCursor } from "node:readline";
import { Writable } from "node:stream";

/** Where the chat writes: lines that stay, your Sylo's messages as they stream, and a prompt under them. */
export interface Screen {
  /** Prints lines that stay. */
  print(lines: readonly string[]): void;
  /** Shows more of your Sylo's message `id` as it streams: `text` is what it grew by. */
  stream(id: string, text: string): void;
  /** Ends message `id`, which streamed in full, with `tail`. False when none of it is on screen, for the caller to print it whole. */
  endStream(id: string, tail: string): boolean;
  /** Ends message `id` where its stream got to, for the caller to print it whole. */
  dropStream(id: string): void;
  /** Forgets every stream: after a disconnect or a welcome, the sync streams again what's still being written. */
  dropStreams(): void;
  setPrompt(prompt: string): void;
}

/** A terminal's output: a TTY, or anything that draws escape sequences at a width. */
export type TerminalOutput = NodeJS.WritableStream & { readonly columns?: number; readonly rows?: number };

/** How a streamed message is laid out. */
export interface StreamStyle {
  /** Starts the message. */
  readonly head: string;
  /** Starts a line that carries on a message after something else was printed. */
  readonly continued: string;
  /** Starts each line after a line break in the message. */
  readonly indent: string;
}

/** For pipes and files: lines only; your Sylo's messages print whole, once committed. */
export class PlainScreen implements Screen {
  readonly #write: (text: string) => void;

  constructor(write: (text: string) => void) {
    this.#write = write;
  }

  print(lines: readonly string[]): void {
    if (lines.length > 0) {
      this.#write(`${lines.join("\n")}\n`);
    }
  }

  stream(): void {}

  endStream(): boolean {
    return false;
  }

  dropStream(): void {}

  dropStreams(): void {}

  setPrompt(): void {}
}

/** readline's way to the terminal, shut while the screen draws there itself: then readline keeps the person's text, but writes nothing. */
class Gate extends Writable {
  isOpen: boolean = false;
  readonly #output: TerminalOutput;

  constructor(output: TerminalOutput) {
    super({ decodeStrings: false });
    this.#output = output;
    output.on("resize", () => this.emit("resize"));
  }

  get columns(): number | undefined {
    return this.#output.columns;
  }

  get rows(): number | undefined {
    return this.#output.rows;
  }

  override _write(chunk: Buffer | string, _encoding: BufferEncoding, callback: () => void): void {
    if (this.isOpen) {
      this.#output.write(chunk);
    }
    callback();
  }
}

const MAX_TRACKED = 16;

/**
 * A terminal, written only at the end: lines and streamed text are never redrawn, so nothing depends on how wide the terminal draws a character, or
 * on its width staying put. The prompt and the person's half-typed text sit below, drawn by readline. A message that streams takes the prompt's place
 * and its text goes straight on at the cursor, until the message ends or the person types; then the prompt comes back with what they typed, and the
 * rest of the message waits until they send or clear it, or the message ends.
 */
export class TerminalScreen implements Screen {
  readonly readline: Interface;
  readonly #output: TerminalOutput;
  readonly #gate: Gate;
  readonly #style: StreamStyle;
  #prompt = "";
  #isPromptShown: boolean = false;
  /** The message whose text ends at the cursor: more of it is written straight on. */
  #holder: string | undefined;
  /** Messages with text on screen, so more of them starts a line with `continued`. */
  readonly #shown = new Set<string>();
  /** What streamed while the person had something typed. */
  readonly #held = new Map<string, string>();
  /** The row of the person's text the cursor was on when they pressed Enter, before readline moved it. */
  #enterRow: number | undefined;

  constructor(input: NodeJS.ReadableStream, output: TerminalOutput, style: StreamStyle) {
    this.#output = output;
    this.#gate = new Gate(output);
    this.#style = style;
    this.readline = createInterface({ input, output: this.#gate, terminal: true, historySize: 100, prompt: "" });
    // readline's own keypress listener runs between these two: one sees each key before readline takes it, the other after.
    input.prependListener("keypress", (_text: unknown, key: { readonly name?: string } | undefined) => this.#beforeKey(key?.name));
    input.on("keypress", () => this.#afterKey());
    this.readline.prependListener("line", () => this.#taken());
  }

  print(lines: readonly string[]): void {
    if (lines.length === 0) {
      return;
    }
    this.#makeRoom();
    this.#output.write(lines.map((line) => `${line}\n`).join(""));
    this.#showPrompt();
  }

  stream(id: string, text: string): void {
    if (this.readline.line !== "") {
      this.#yield();
      this.#held.set(id, `${this.#held.get(id) ?? ""}${text}`);
      trim(this.#held);
      return;
    }
    if (this.#holder === id) {
      this.#output.write(this.#indented(text));
      return;
    }
    this.#makeRoom();
    this.#output.write(`${this.#shown.has(id) ? this.#style.continued : this.#style.head}${this.#indented(`${this.#held.get(id) ?? ""}${text}`)}`);
    this.#holder = id;
    this.#held.delete(id);
    this.#shown.add(id);
    trim(this.#shown);
  }

  endStream(id: string, tail: string): boolean {
    const held = this.#held.get(id);
    const head = this.#shown.has(id) ? this.#style.continued : this.#style.head;
    const isShown = this.#shown.delete(id);
    this.#held.delete(id);
    if (this.#holder === id) {
      this.#holder = undefined;
      this.#output.write(`${tail}\n`);
      this.#showPrompt();
    } else if (held !== undefined) {
      this.print(`${head}${this.#indented(held)}${tail}`.split("\n"));
    } else if (isShown) {
      // Its words were followed by another message's, so the line they ended is closed: its tail (`#seq`) goes on a line of its own.
      this.print([`${this.#style.indent}${tail.trimStart()}`]);
    }
    return isShown || held !== undefined;
  }

  dropStream(id: string): void {
    this.#shown.delete(id);
    this.#held.delete(id);
    if (this.#holder === id) {
      this.#yield();
    }
  }

  dropStreams(): void {
    this.#shown.clear();
    this.#held.clear();
    this.#yield();
  }

  setPrompt(prompt: string): void {
    if (prompt === this.#prompt) {
      return;
    }
    this.#prompt = prompt;
    this.readline.setPrompt(prompt);
    if (this.#isPromptShown) {
      this.readline.prompt(true);
    }
  }

  /** Makes room at the cursor for something new: ends the line a message holds, or takes the prompt away. */
  #makeRoom(): void {
    if (this.#holder !== undefined) {
      this.#holder = undefined;
      this.#output.write("\n");
    } else if (this.#isPromptShown) {
      this.#erasePrompt(this.readline.getCursorPos().rows);
    }
  }

  /** Ends the line a message holds and brings the prompt back. */
  #yield(): void {
    if (this.#holder !== undefined) {
      this.#holder = undefined;
      this.#output.write("\n");
      this.#showPrompt();
    }
  }

  /** `row` is the row of the person's text the cursor is on, counted from the prompt's first. */
  #erasePrompt(row: number): void {
    moveCursor(this.#output, 0, -row);
    cursorTo(this.#output, 0);
    clearScreenDown(this.#output);
    this.#isPromptShown = false;
    this.#gate.isOpen = false;
  }

  #showPrompt(): void {
    this.#isPromptShown = true;
    this.#gate.isOpen = true;
    // readline's redraw first moves up the rows it believes the cursor sits below the prompt's first (`prevRows`), so that many blank rows leave
    // it on a new row; the redraw clears them.
    const rows = Reflect.get(this.readline, "prevRows");
    this.#output.write("\n".repeat(typeof rows === "number" ? rows : 0));
    this.readline.prompt(true);
  }

  #beforeKey(name: string | undefined): void {
    if (this.#isPromptShown && (name === "return" || name === "enter")) {
      // Taking the line, readline moves the cursor past the person's text and down a row. With the gate shut, the cursor stays in the text, on a
      // row readline can still tell.
      this.#enterRow = this.readline.getCursorPos().rows;
      this.#gate.isOpen = false;
    }
  }

  /** The person's line is taken: what they typed goes, and shows in the thread when committed. */
  #taken(): void {
    if (this.#isPromptShown) {
      this.#erasePrompt(this.#enterRow ?? this.readline.getCursorPos().rows);
    }
  }

  #afterKey(): void {
    this.#enterRow = undefined;
    if (this.#isPromptShown) {
      this.#gate.isOpen = true;
    } else if (this.#holder === undefined) {
      this.#showPrompt();
    } else if (this.readline.line !== "") {
      this.#yield();
    }
  }

  #indented(text: string): string {
    return text.replaceAll("\n", `\n${this.#style.indent}`);
  }
}

/** Keeps the newest entries, for a server that streams message after message without ever committing them. */
function trim(entries: Set<string> | Map<string, string>): void {
  for (const oldest of entries.keys()) {
    if (entries.size <= MAX_TRACKED) {
      return;
    }
    entries.delete(oldest);
  }
}
