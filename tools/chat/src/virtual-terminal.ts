// A terminal for this client's tests, with its own idea of character widths, so a test shows what a person would see.
import { PassThrough, Writable } from "node:stream";

const ESCAPE = "\u001b";
// The second cell of a wide character, and the cell a wide character skips when it doesn't fit in a row's last column.
const WIDE_TAIL = "";
const PAD = "\u0000";
const TAB_STOP = 8;

interface Row {
  cells: string[];
  /** The row's text runs on into the next row: it wrapped there, rather than ending with a line break. */
  isWrapped: boolean;
}

interface Glyph {
  readonly text: string;
  readonly width: 1 | 2;
}

/**
 * Enough of a terminal to replay what readline and the screen write: text that wraps at `columns`, with the pending wrap a real terminal keeps after
 * the last column; wide characters in two cells, wrapping early when only the last column is left; combining and joining characters on the cell
 * before them; CR; LF as CR LF, as a TTY's output processing makes it; tabs; the cursor and erase sequences; a viewport the cursor can't leave upwards;
 * and `resize`, which reflows wrapped lines as Windows Terminal and VTE do. Colours are ignored.
 */
export class VirtualTerminal extends Writable {
  // biome-ignore lint/style/useNamingConvention: Node's name for it, which readline and the chat look for.
  readonly isTTY = true;
  readonly rows: number;
  columns: number;
  readonly #buffer: Row[] = [{ cells: [], isWrapped: false }];
  #top: number = 0;
  #row: number = 0;
  #column: number = 0;
  #isWrapPending: boolean = false;
  #saved: readonly [number, number] = [0, 0];

  constructor(columns: number, rows = 24) {
    super({ decodeStrings: false });
    this.columns = columns;
    this.rows = rows;
  }

  override _write(chunk: Buffer | string, _encoding: BufferEncoding, callback: () => void): void {
    this.#feed(typeof chunk === "string" ? chunk : chunk.toString("utf8"));
    callback();
  }

  /** Every row, scrolled away or not, with trailing spaces and trailing empty rows dropped. */
  get screen(): string[] {
    const rows = this.#buffer.map((row) => rowText(row.cells));
    while (rows.at(-1) === "") {
      rows.pop();
    }
    return rows;
  }

  /** The lines as written, each wrapped row joined to the next: what survives any width. */
  get lines(): string[] {
    const lines: string[] = [];
    let line = "";
    for (const row of this.#buffer) {
      line += row.isWrapped ? row.cells.filter((cell) => cell !== PAD).join("") : rowText(row.cells);
      if (!row.isWrapped) {
        lines.push(line);
        line = "";
      }
    }
    while (lines.at(-1) === "") {
      lines.pop();
    }
    return lines;
  }

  /** The cursor's row, counted from the first row, and its column. */
  get cursor(): readonly [number, number] {
    return [this.#row, Math.min(this.#column, this.columns - 1)];
  }

  /** Changes the width, reflowing what's there as a person dragging the window's edge would see it, then tells the program. */
  resize(columns: number): void {
    const { glyphs, cursorLine, cursorGlyph, cursorExtra } = this.#logical();
    this.columns = columns;
    this.#buffer.length = 0;
    let cursor: readonly [number, number] = [0, 0];
    glyphs.forEach((line, index) => {
      this.#row = this.#buffer.length;
      this.#line(this.#row);
      this.#column = 0;
      this.#isWrapPending = false;
      line.forEach((glyph, position) => {
        this.#place(glyph);
        if (index === cursorLine && position === cursorGlyph) {
          cursor = [this.#row, this.#column - glyph.width];
        }
      });
      if (index === cursorLine && cursorGlyph >= line.length) {
        cursor = [this.#row, Math.min(columns, this.#column + cursorExtra)];
      }
    });
    [this.#row, this.#column] = cursor;
    this.#isWrapPending = this.#column >= columns;
    this.#top = Math.max(0, this.#row - this.rows + 1);
    this.emit("resize");
  }

  #feed(text: string): void {
    const characters = [...text];
    for (let index = 0; index < characters.length; index += 1) {
      const character = characters[index] ?? "";
      if (character === ESCAPE) {
        index = this.#escape(characters, index);
      } else if (character === "\r") {
        this.#column = 0;
        this.#isWrapPending = false;
      } else if (character === "\n") {
        this.#lineFeed();
        this.#column = 0;
      } else if (character === "\t") {
        this.#column = Math.min(this.columns - 1, (Math.floor(this.#column / TAB_STOP) + 1) * TAB_STOP);
        this.#isWrapPending = false;
      } else if (character >= " ") {
        this.#print(character);
      }
    }
  }

  /** Applies the escape sequence at `start` and returns the index of its last character. */
  #escape(characters: readonly string[], start: number): number {
    const next = characters[start + 1];
    if (next === "7") {
      this.#saved = [this.#row, this.#column];
      return start + 1;
    }
    if (next === "8") {
      [this.#row, this.#column] = this.#saved;
      this.#isWrapPending = false;
      return start + 1;
    }
    if (next !== "[") {
      return start + 1;
    }
    let end = start + 2;
    while (end < characters.length && !/^[@-~]$/.test(characters[end] ?? "")) {
      end += 1;
    }
    const parameters = characters.slice(start + 2, end).join("");
    if (!parameters.startsWith("?")) {
      this.#control(
        characters[end] ?? "",
        parameters.split(";").map((part) => (part === "" ? undefined : Number(part))),
      );
    }
    return end;
  }

  #control(command: string, parameters: readonly (number | undefined)[]): void {
    const [first] = parameters;
    const count = Math.max(1, first ?? 1);
    const column = Math.min(this.#column, this.columns - 1);
    this.#isWrapPending = false;
    switch (command) {
      case "A":
        this.#moveTo(Math.max(this.#top, this.#row - count), column);
        break;
      case "B":
        this.#moveTo(Math.min(this.#top + this.rows - 1, this.#row + count), column);
        break;
      case "C":
        this.#column = Math.min(this.columns - 1, column + count);
        break;
      case "D":
        this.#column = Math.max(0, column - count);
        break;
      case "G":
        this.#column = Math.min(this.columns - 1, count - 1);
        break;
      case "H":
        this.#moveTo(this.#top + count - 1, Math.min(this.columns - 1, Math.max(1, parameters[1] ?? 1) - 1));
        break;
      case "J":
        this.#eraseDisplay(first ?? 0);
        break;
      case "K":
        this.#eraseLine(this.#line(this.#row), first ?? 0);
        break;
      default:
        break;
    }
  }

  #eraseDisplay(mode: number): void {
    this.#eraseLine(this.#line(this.#row), mode);
    const below = mode === 0 || mode === 2;
    const above = mode === 1 || mode === 2;
    this.#buffer.forEach((row, index) => {
      if ((below && index > this.#row) || (above && index >= this.#top && index < this.#row)) {
        row.cells = [];
        row.isWrapped = false;
      }
    });
  }

  #eraseLine(row: Row, mode: number): void {
    const column = Math.min(this.#column, this.columns - 1);
    if (mode === 0) {
      row.cells.splice(column);
      row.isWrapped = false;
    } else if (mode === 1) {
      row.cells.fill(" ", 0, Math.min(row.cells.length, column + 1));
    } else {
      row.cells = [];
      row.isWrapped = false;
    }
  }

  #print(character: string): void {
    const width = widthOf(character);
    if (width === 0) {
      const row = this.#line(this.#row);
      const at = Math.min(this.#column, this.columns) - 1;
      const lead = row.cells[at] === WIDE_TAIL ? at - 1 : at;
      if (lead >= 0) {
        row.cells[lead] = `${row.cells[lead] ?? " "}${character}`;
      }
      return;
    }
    this.#place({ text: character, width });
  }

  #place(glyph: Glyph): void {
    if (this.#isWrapPending || this.#column >= this.columns) {
      this.#wrap();
    }
    if (glyph.width === 2 && this.#column === this.columns - 1) {
      this.#setCell(this.#column, PAD);
      this.#wrap();
    }
    this.#setCell(this.#column, glyph.text);
    if (glyph.width === 2) {
      this.#setCell(this.#column + 1, WIDE_TAIL);
    }
    this.#column += glyph.width;
    this.#isWrapPending = this.#column >= this.columns;
  }

  #setCell(column: number, text: string): void {
    const cells = this.#line(this.#row).cells;
    while (cells.length < column) {
      cells.push(" ");
    }
    cells[column] = text;
  }

  #wrap(): void {
    this.#line(this.#row).isWrapped = true;
    this.#lineFeed();
    this.#column = 0;
  }

  #lineFeed(): void {
    this.#isWrapPending = false;
    this.#row += 1;
    this.#line(this.#row);
    if (this.#row >= this.#top + this.rows) {
      this.#top = this.#row - this.rows + 1;
    }
  }

  #moveTo(row: number, column: number): void {
    this.#row = row;
    this.#column = column;
    this.#line(row);
  }

  #line(index: number): Row {
    while (this.#buffer.length <= index) {
      this.#buffer.push({ cells: [], isWrapped: false });
    }
    const row = this.#buffer[index];
    if (row === undefined) {
      throw new Error("a row the terminal doesn't have");
    }
    return row;
  }

  /** The buffer as lines of glyphs, and where the cursor sits among them: its line, the glyph it's on, and any blank cells past the line's end. */
  #logical(): { glyphs: Glyph[][]; cursorLine: number; cursorGlyph: number; cursorExtra: number } {
    const glyphs: Glyph[][] = [];
    let line: Glyph[] = [];
    let cursorLine = 0;
    let cursorGlyph = 0;
    let cursorExtra = 0;
    this.#buffer.forEach((row, index) => {
      if (index === this.#row) {
        const before = row.cells.slice(0, this.#column).filter((cell) => cell !== WIDE_TAIL && cell !== PAD).length;
        cursorLine = glyphs.length;
        cursorGlyph = line.length + before;
        cursorExtra = Math.max(0, this.#column - row.cells.length);
      }
      row.cells.forEach((cell, column) => {
        if (cell !== WIDE_TAIL && cell !== PAD) {
          line.push({ text: cell, width: row.cells[column + 1] === WIDE_TAIL ? 2 : 1 });
        }
      });
      if (!row.isWrapped) {
        glyphs.push(line);
        line = [];
      }
    });
    if (line.length > 0) {
      glyphs.push(line);
    }
    return { glyphs, cursorLine, cursorGlyph, cursorExtra };
  }
}

/** The keys a person types into a terminal: a stream that says it's a TTY, as a terminal's input does. */
export function keyboard(): PassThrough {
  return Object.defineProperty(new PassThrough(), "isTTY", { value: true });
}

function rowText(cells: readonly string[]): string {
  return cells
    .map((cell) => (cell === PAD ? " " : cell))
    .join("")
    .trimEnd();
}

// East Asian wide and fullwidth ranges, and emoji that present as pictures: two cells, as terminals following wcwidth draw them.
const WIDE = /[ᄀ-ᅟ⺀-〾ぁ-㏿㐀-䶿一-鿿ꀀ-꓏가-힣豈-﫿︰-﹏＀-｠￠-￦\u{20000}-\u{3fffd}]|\p{Emoji_Presentation}/u;
const ZERO = /[\p{M}\p{Cf}]/u;

function widthOf(character: string): 0 | 1 | 2 {
  if (ZERO.test(character)) {
    return 0;
  }
  return WIDE.test(character) ? 2 : 1;
}
