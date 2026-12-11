/**
 * Which `*`, `**` and `_` of a run of words are marks, and which are the character itself. CommonMark's left- and right-flanking rules, with the pairing
 * done over the whole run: a mark with no partner is the character (`find src -name '*.ts' | xargs wc -l` keeps its asterisk).
 *
 * Where CommonMark would still pair two asterisks that plainly are not marks, this reads them as asterisks: between two letters or digits (`2*3*4`), against a
 * full stop, slash or closing bracket inside quotes or brackets (`'*.ts' -o -name '*.tsx'`, `COUNT(*)`), and a path's two ends (`*.log and dist/*`). A bold
 * name in brackets is bold still (`(**.env**)`); italics never end between a quote and a stop, a slash or a quote (`cp *"$a"*"$b"`, `*"the best"*.`). Where its
 * rules fail a script written without spaces (a `"강조"` in bold with a particle after it), a neighbour of that script counts as the edge of a word.
 */

export type Mark = {
  kind: "*" | "**" | "_";
  /** The characters on either side of the whole run of the character. */
  before: string | undefined;
  after: string | undefined;
  /** How many of the character stand together. */
  run: number;
  /** Which line of the words it is on. */
  line: number;
};

/** What a mark does: opens its style, closes it, or is itself. */
export type Role = "open" | "close" | undefined;

type Kind = "space" | "punct" | "unspaced" | "word";

const UNSPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}ー]/u;

function kindOf(c: string | undefined): Kind {
  if (!c || /\s/.test(c)) return "space";
  // half of a pair (an emoji) stands beside a word as a symbol does
  if (/[\p{P}\p{S}\p{Cs}]/u.test(c)) return "punct";
  return UNSPACED.test(c) ? "unspaced" : "word";
}

const QUOTES = "'\"`’‘”“";
// With a mark between two marks of punctuation, what no emphasised words begin with, or end with.
const NEVER_FIRST = ".,;:!?/\\|)]}>=%*";
const NEVER_LAST = "/\\|([{<=*,";
// What no bold in brackets begins with. A stop or a slash it may (`(**.env**)`), where a word ends it: a glob's `**` (`(**/*.ts)`) has none there.
const NEVER_BOLD_FIRST = ")]},;|*";

/** `unsure`: opens only where the mark it pairs with bears it out (`pairMarks`). */
function sides({ kind, before, after }: Mark): { opens: boolean | "unsure"; closes: boolean; both: boolean } {
  const b = kindOf(before);
  const a = kindOf(after);
  const left = a !== "space" && (a !== "punct" || b !== "word");
  const right = b !== "space" && (b !== "punct" || a !== "word");
  if (!left || !right) return { opens: left, closes: right, both: false };
  if (b === "word" && a === "word") return { opens: false, closes: true, both: true };
  if (b !== "punct" || a !== "punct") return { opens: true, closes: true, both: true };
  const quoted = isIn(QUOTES, before);
  const quoting = isIn(QUOTES, after);
  const inBrackets = kind === "**" && before === "(" && !isIn(NEVER_BOLD_FIRST, after);
  return {
    opens: isIn(NEVER_FIRST, after) ? inBrackets && "unsure" : !(quoted && quoting),
    closes: !isIn(NEVER_LAST, before) && !(quoted && (quoting || after === "/" || after === ".")),
    both: true,
  };
}

/**
 * What each mark does, in order. `partial`: the words are still arriving (or were cut short), so a mark that opens on a word and has no partner yet styles
 * the rest, as it will read once its partner arrives; one that opens on anything else (`*.ts`) waits for it.
 */
export function pairMarks(marks: readonly Mark[], partial: boolean): Role[] {
  const roles: Role[] = marks.map(() => undefined);
  const waiting = new Map<Mark["kind"], { at: number; both: boolean; unsure: boolean }>();
  marks.forEach((mark, at) => {
    const { opens, closes, both } = sides(mark);
    const open = waiting.get(mark.kind);
    if (open !== undefined) {
      const opener = marks[open.at] as Mark;
      // a slash or a stop at its own start, and a slash here: a path's two ends
      const path = (opener.after === "." || opener.after === "/") && mark.before === "/";
      // bold closes on any side its words end at: a model writes `**Note:**read` as often as not
      const before = kindOf(mark.before);
      const ends = mark.kind === "**" ? before !== "space" && !(open.unsure && before === "punct") : closes && !(mark.kind === "_" && isLetter(mark.after));
      if (ends && !path && !((both || open.both) && mark.line !== opener.line)) {
        roles[open.at] = "open";
        roles[at] = "close";
        waiting.delete(mark.kind);
        return;
      }
    }
    // the nearest one opens: a lone mark further back is itself
    if (opens && !(mark.kind === "_" && (isLetter(mark.before) || mark.after === "_"))) waiting.set(mark.kind, { at, both, unsure: opens === "unsure" });
  });
  if (partial) {
    for (const { at } of waiting.values()) {
      const { after, run } = marks[at] as Mark;
      if (run <= 3 && !isIn(NEVER_FIRST, after)) roles[at] = "open";
    }
  }
  return roles;
}

const isIn = (chars: string, c: string | undefined) => c !== undefined && chars.includes(c);
const isLetter = (c: string | undefined) => c !== undefined && /[\p{L}\p{N}]/u.test(c);
