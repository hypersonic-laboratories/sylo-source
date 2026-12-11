// The copy rule that Sylo's words never carry an em dash, kept at one place so every path a message of Sylo's takes to the person can hold to it:
// the reply writer's stream, and the store's commit that every message of Sylo's goes through (a reply, a task's note or answer, a side chat,
// a line said outside any turn). The model's words are also made free of the en dash (`PlainDashesOptions.en`, `DashStream`), where they are written.

/**
 * What `plainDashes` leaves as it is: a code fence (to its close, or the end), inline code, a link's address, and the quote a reply opens with
 * (its first lines, each opened with `> `, which `withQuote` writes: they are the person's words, written as they were).
 */
const KEPT_AS_WRITTEN = /^(?:>[^\n]*(?:\n|$))+|```[^\n]*(?:\n[\s\S]*?)?(?:```|$)|`[^`\n]*`|(?:https?:\/\/|www\.)[^\s)>\]"']+/gu;
const EM_RUN = /([ \t]*)\u2014([ \t]*)/gu;
const ANY_RUN = /([ \t]*)[\u2013\u2014]([ \t]*)/gu;
const DASH_CHARS = /[\u2013\u2014]/gu;
const HAS_DASH = /[\u2013\u2014]/u;
const QUOTED = /"(?:[^"\\\n]|\\.)*"/gu;
const UI_FENCE = /^```sylo-ui\b/u;
/** What an unspaced en dash may sit between to read as a range: "SFO to LIS", "66.7 to 68.4", "9am to 5pm", "$5 to $10", "10% to 20%". */
const RANGE_LEFT = /[\p{L}\p{N}%]/u;
const RANGE_RIGHT = /[\p{L}\p{N}$£¥€]/u;
const SENTENCE_END = /[.,;:!?]/u;

export interface PlainDashesOptions {
  /** True: an en dash is made plain too (the model's own words, where they are written). Absent: only the em dash is (the commit every message goes through). */
  readonly en?: true;
}

/**
 * A plain word for each dash in `whole` between `from` and `to`. An em dash is a hyphen: spaced between words, bare at the edge of a line or alone in a quoted
 * cell. With `en`, an en dash is plain too: " to " between two words or numbers with no space, a comma between clauses (a space after a full stop), a hyphen when
 * it opens a line, nothing when it ends one.
 */
function hyphens(whole: string, from: number, to: number, en: boolean): string {
  return whole.slice(from, to).replace(en ? ANY_RUN : EM_RUN, (match, _before: string, _after: string, at: number) => {
    const before = whole[from + at - 1];
    const after = whole[from + at + match.length];
    const left = before === undefined || before === "\n" || before === '"';
    const right = after === undefined || after === "\n" || after === '"';
    if (!match.includes("\u2013")) {
      return `${left ? "" : " "}-${right ? "" : " "}`;
    }
    return enDash(match.length === 1, before, after, left, right);
  });
}

/** What an en dash is written as: "-" alone in a cell, "- " opening a line, nothing ending one, " to " in a range, otherwise a comma (a space after a full stop). */
function enDash(bare: boolean, before: string | undefined, after: string | undefined, left: boolean, right: boolean): string {
  if (left && right) {
    return "-";
  }
  if (left || right) {
    return left ? "- " : "";
  }
  if (bare && before !== undefined && after !== undefined && RANGE_LEFT.test(before) && RANGE_RIGHT.test(after)) {
    return " to ";
  }
  return before !== undefined && SENTENCE_END.test(before) ? " " : ", ";
}

/** A `sylo-ui` block with the dashes in its words made plain: only inside a string, and never one that holds an address. */
function blockHyphens(block: string, en: boolean): string {
  return block.replace(QUOTED, (quoted) => (quoted.includes("://") ? quoted : hyphens(quoted, 0, quoted.length, en)));
}

/**
 * `text` with each em dash in its words written as a plain hyphen (Sylo's words never carry one, as the copy rules ask: the model writes some
 * anyway, in its prose and in a block's strings). Code is data, so it stays as written: a fenced block other than `sylo-ui`, inline code, and
 * every address. A dash between words takes a space either side, as a spaced hyphen reads.
 */
export function plainDashes(text: string, options?: PlainDashesOptions): string {
  const en = options?.en === true;
  let from = 0;
  const out: string[] = [];
  for (const match of text.matchAll(KEPT_AS_WRITTEN)) {
    out.push(hyphens(text, from, match.index, en), UI_FENCE.test(match[0]) ? blockHyphens(match[0], en) : match[0]);
    from = match.index + match[0].length;
  }
  out.push(hyphens(text, from, text.length, en));
  return out.join("");
}

const MODEL_WORDS: PlainDashesOptions = Object.freeze({ en: true as const });

/**
 * Where, in the model's words so far (`raw`), the output of `plainDashes(raw, MODEL_WORDS)` can no longer change as more words follow, as an index into `raw`. A dash is
 * settled when what makes it plain is known: it is followed by a word on its line, it sits in code or an address that is already open (those stay as written),
 * and no inline code is open on its line that might yet close over it. A `sylo-ui` block's strings close on their own line. The words before the first unsettled
 * dash, less the spaces and dashes that run up to it, are final; with none unsettled, all but the trailing spaces (a dash may yet follow them).
 */
function settledEnd(raw: string): number {
  const kept = [...raw.matchAll(KEPT_AS_WRITTEN)];
  const open = openCode(raw, kept);
  for (const found of raw.matchAll(DASH_CHARS)) {
    if (unsettled(raw, found.index, kept, open)) {
      let start = found.index;
      while (start > 0 && " \t\u2013\u2014".includes(raw.charAt(start - 1))) {
        start -= 1;
      }
      return start;
    }
  }
  return withoutTrailingSpace(raw);
}

/** The length of `raw` less the spaces and tabs it ends with. */
function withoutTrailingSpace(raw: string): number {
  let end = raw.length;
  while (end > 0 && (raw[end - 1] === " " || raw[end - 1] === "\t")) {
    end -= 1;
  }
  return end;
}

/** The first backtick on the last line that no code, fence or address has taken: inline code may yet close from it and keep the dashes after it. */
function openCode(raw: string, kept: readonly RegExpExecArray[]): number {
  for (let at = raw.indexOf("`", raw.lastIndexOf("\n") + 1); at !== -1; at = raw.indexOf("`", at + 1)) {
    if (!kept.some((each) => each.index <= at && at < each.index + each[0].length)) {
      return at;
    }
  }
  return Number.POSITIVE_INFINITY;
}

/** Whether what the dash at `dash` becomes could still change as more words follow (see `settledEnd`). */
function unsettled(raw: string, dash: number, kept: readonly RegExpExecArray[], open: number): boolean {
  const inside = kept.find((each) => each.index <= dash && dash < each.index + each[0].length);
  if (inside === undefined) {
    return dash > open || /^[ \t]*$/u.test(raw.slice(dash + 1));
  }
  return UI_FENCE.test(inside[0]) && dash - inside.index > inside[0].lastIndexOf("\n");
}

/**
 * The model's words as they stream, made plain as `plainDashes(whole, { en: true })` makes the whole: whatever is pushed in whatever pieces, the pieces it returns
 * join to that, so the deltas, the message they build and the words a check or a report reads agree. It holds back only the words from the first dash whose
 * plain form is not yet known (`settledEnd`): a dash and the spaces about it until the next word on its line comes, which is one token in practice.
 */
export class DashStream {
  #raw = "";
  /** The plain form returned so far, once a dash has come (before it, `#sentTo`: the words returned are the first `#sentTo` characters of `#raw`). */
  #sent = "";
  #sentTo = 0;
  #dashed: boolean = false;

  /** The model's next words; the part of its plain form that is now final. */
  push(delta: string): string {
    if (!this.#dashed && !HAS_DASH.test(delta)) {
      // No dash so far: the plain form is the words as they are, less the spaces a dash may yet follow. This keeps a long reply linear.
      this.#raw += delta;
      const end = withoutTrailingSpace(this.#raw);
      const next = this.#raw.slice(this.#sentTo, end);
      this.#sentTo = Math.max(this.#sentTo, end);
      return next;
    }
    if (!this.#dashed) {
      this.#dashed = true;
      this.#sent = this.#raw.slice(0, this.#sentTo);
    }
    this.#raw += delta;
    return this.#through(settledEnd(this.#raw));
  }

  /** The model's reply is over: the rest of its plain form, and a stream begun again for the next reply. */
  flush(): string {
    const rest = this.#dashed ? this.#through(this.#raw.length, true) : this.#raw.slice(this.#sentTo);
    this.#raw = "";
    this.#sent = "";
    this.#sentTo = 0;
    this.#dashed = false;
    return rest;
  }

  /** The plain form of the first `end` characters of the words, less what was returned. Output only grows (the words never need taking back); `flush` ends the reply with whatever is left. */
  #through(end: number, last = false): string {
    const settled = this.#raw.slice(0, end);
    const plain = HAS_DASH.test(settled) ? plainDashes(settled, MODEL_WORDS) : settled;
    if (!last && !plain.startsWith(this.#sent)) {
      return "";
    }
    const next = plain.slice(this.#sent.length);
    this.#sent = plain;
    return next;
  }
}
