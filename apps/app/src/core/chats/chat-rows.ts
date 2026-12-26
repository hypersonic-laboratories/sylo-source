// What a screen draws of a chat's messages (./face.ts, `ChatRow`): each message as it stands on this phone (./messages.ts, `Shown`), the quiet lines of the
// chats spec's rule 23 where they belong, and one row for what the spec says once for several.
import { encodeBase64url } from "@sylo/protocol/base64url";
import type { Answered, ChatRow, PlaceRow, WordsRow } from "./face.ts";
import type { Shown } from "./messages.ts";
import type { ChatLine, ChatView } from "./open-chat.ts";

export interface DrawnRows {
  readonly rows: readonly ChatRow[];
  /** The message each row is of, or the last one of those it stands for: what the person saw once they saw the row. */
  readonly places: ReadonlyMap<string, number>;
}

type InPlace = Exclude<Shown["as"], "words" | "hidden" | "missing" | "gone">;
const PLACES: Readonly<Record<InPlace, PlaceRow["is"]>> = { later: "later", unchecked: "unchecked", unknown: "update", removed: "removed" };

/** The one row for everything a person whose account is deleted wrote and this phone doesn't have. */
const GONE_KEY = "missing:gone";

/**
 * The key of a row that stands in a message's place, by where it stands: the id that a message's row gives is nobody's word until its words were checked, and
 * a server could give two rows the same one.
 */
const placeKey = (seq: number): string => `seq:${seq}`;

/** Whether two values of a row's are the same, one within it too. */
function isSame(one: unknown, two: unknown): boolean {
  if (typeof one !== "object" || typeof two !== "object" || one === null || two === null) {
    return one === two;
  }
  const names = Object.keys(one);
  return names.length === Object.keys(two).length && names.every((name) => isSame(Reflect.get(one, name), Reflect.get(two, name)));
}

/** The rows of one drawing, as they are put one under another. */
class Drawing {
  readonly rows: ChatRow[] = [];
  readonly places = new Map<string, number>();
  /** The last row stands for messages of a line that isn't borne out here, and takes the next one of them in. */
  #isRun: boolean = false;

  add(row: ChatRow, seq: number, isRun = false): void {
    this.rows.push(row);
    this.places.set(row.key, seq);
    this.#isRun = isRun;
  }

  missing(mine: boolean, key: string, seq: number): void {
    const last = this.rows.at(-1);
    if (last?.is === "missing" && last.mine === mine) {
      this.places.set(last.key, seq);
    } else {
      this.add({ is: "missing", key: `missing:${key}`, mine }, seq);
    }
  }

  /** One of a deleted account's: the row for all of them stands at the last. */
  gone(mine: boolean, seq: number): void {
    const at = this.rows.findIndex(({ key }) => key === GONE_KEY);
    if (at !== -1) {
      this.rows.splice(at, 1);
    }
    this.add({ is: "missing", key: GONE_KEY, mine }, seq);
  }

  /** One whose person's line can't be borne out here: said once for all that follow one another. */
  unborne(row: PlaceRow, seq: number): void {
    const last = this.rows.at(-1);
    if (this.#isRun && last?.is === "unchecked" && last.mine === row.mine) {
      this.rows[this.rows.length - 1] = { ...last, many: true };
      this.places.set(last.key, seq);
    } else {
      this.add(row, seq, true);
    }
  }
}

export class ChatRows {
  /** The rows as they were last drawn: one that didn't change stays the same object. */
  #drawn: ReadonlyMap<string, ChatRow> = new Map();
  /** Where each message that was looked at stands, from `#searched` on: what an answer names is found by its id alone. */
  readonly #seqs = new Map<string, number>();
  #searched = Number.POSITIVE_INFINITY;

  /** The rows from the message `from` to the newest one. */
  of(view: ChatView, from: number): DrawnRows {
    const drawing = new Drawing();
    this.#searched = view.low > this.#searched ? from : Math.min(this.#searched, from);
    for (let seq = from; seq <= view.newest; seq += 1) {
      const line = view.line(seq);
      if (line !== undefined) {
        const key = encodeBase64url(line.id);
        this.#seqs.set(key, seq);
        this.#draw(drawing, view, line, key);
      }
    }
    const chained = drawing.rows.length;
    // what the chain doesn't hold yet comes after all it does, in the order it was written: the person's own, whatever it says
    for (const { id, words, reply, at, state } of view.waiting) {
      const key = encodeBase64url(id);
      if (!this.#seqs.has(key)) {
        // no place of the chain's: what the person did with it is done by its own id
        drawing.rows.push(this.#words(view, { is: "words", key, mine: true, at, words, state }, reply, view.newest + 1));
      }
    }
    // "sent" stands under the newest message of the person's own only while nothing of theirs comes after it
    const newestOwn = drawing.rows.length > chained ? -1 : drawing.rows.findLastIndex((row) => row.mine && row.is !== "missing" && row.is !== "differs");
    const rows = drawing.rows.map((row, at) => {
      const now: ChatRow = at === newestOwn && row.is === "words" ? { ...row, state: "sent" } : row;
      const was = this.#drawn.get(row.key);
      return was !== undefined && isSame(was, now) ? was : now;
    });
    this.#drawn = new Map(rows.map((row) => [row.key, row]));
    return { rows, places: drawing.places };
  }

  #draw(drawing: Drawing, view: ChatView, { seq, mine, at, shown }: ChatLine, key: string): void {
    switch (shown.as) {
      case "hidden":
        break;
      case "words":
        if (mine && view.removing.has(key)) {
          // taken back by the person on this phone: it stands so at once, before the chat's own word of it comes
          drawing.add({ is: "removed", key, mine, at }, seq);
          break;
        }
        if (shown.gap) {
          drawing.missing(mine, key, seq - 1);
        }
        drawing.add(this.#words(view, { is: "words", key, mine, at, words: shown.words }, shown.reply, seq), seq);
        if (shown.differs) {
          drawing.add({ is: "differs", key: `differs:${key}`, mine }, seq);
        }
        break;
      case "missing":
        drawing.missing(mine, placeKey(seq), seq);
        break;
      case "gone":
        drawing.gone(mine, seq);
        break;
      default: {
        const row: PlaceRow = { is: PLACES[shown.as], key: placeKey(seq), mine, at };
        if (shown.as === "unchecked" && shown.line) {
          drawing.unborne(row, seq);
        } else {
          drawing.add(row, seq);
        }
      }
    }
  }

  #words(view: ChatView, row: WordsRow, reply: Uint8Array | undefined, seq: number): WordsRow {
    if (reply === undefined) {
      return row;
    }
    const key = encodeBase64url(reply);
    const line = this.#find(view, key, seq);
    const answers: Answered = { key, mine: line?.mine ?? false, ...(line?.shown.as === "words" ? { words: line.shown.words } : {}) };
    return { ...row, answers };
  }

  /** The message an answer names, looked for among those before it. */
  #find(view: ChatView, key: string, before: number): ChatLine | undefined {
    for (let at = this.#searched - 1; at >= view.low && !this.#seqs.has(key); at -= 1) {
      const line = view.line(at);
      if (line !== undefined) {
        this.#seqs.set(encodeBase64url(line.id), at);
      }
      this.#searched = at;
    }
    const seq = this.#seqs.get(key);
    return seq === undefined || seq >= before ? undefined : view.line(seq);
  }
}
