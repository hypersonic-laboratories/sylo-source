// Whether two task starts ask for the same job, from their titles and briefs: what tells a start that runs a task again from one that starts another job
// (the commands spec, rule 82, change `status-not-restart`). A turn that answered "how's it going?" or "done? what is it" started the task it was asked about
// a second time, under a title and brief written afresh, so its result reached the person twice. Matching the exact title alone misses those; matching every
// task with a word in common, or every task with the same brief, would stop real new work ("Task 1" and "Task 2", each "something that takes a while"). So
// the title leads: the same title, or titles whose stems mostly agree and whose title and brief together agree by half. A brief alone never makes two the
// same job. A miss starts the task as before; a match is refused once and then starts, so nothing here ever stops a start the person asked for. Words in a script without spaces between them read as one word each, which seldom
// matches: such a start goes ahead as before.

/** The share of the two titles' words they hold in common at which two starts are the same job. */
export const SAME_TITLE_SHARE = 0.6;
/** The share of all the words of title and brief at which two starts are the same job. */
export const SAME_WORDS_SHARE = 0.5;

/** One side of the comparison: what a start or a task says it is doing. */
export interface JobWords {
  readonly title: string;
  readonly brief?: string | undefined;
}

// Words that say nothing of which job it is: the joins of an English sentence and the verbs every brief opens with.
const PLAIN = new Set(
  (
    "a an the of to in on at for from by with into onto about and or but if as so than then is are was were be been being it its this that these those " +
    "my me i you your our we they them their he she his her what which who how many much each every all any some per via up out over just only also " +
    "please can could would should will go going through get getting tell let lets want need"
  ).split(" "),
);

const WORD = /[\p{L}\p{N}]+/gu;

/** One word as the comparison reads it: its stem, crudely, so "counting" and "count", "authors" and "author", "logging" and "log" are one. */
export function stemOf(word: string): string {
  let stem = word.toLowerCase();
  if (/\d/u.test(stem)) {
    return stem;
  }
  if (stem.endsWith("ies") && stem.length > 4) {
    stem = `${stem.slice(0, -3)}y`;
  } else if (stem.endsWith("ing") && stem.length > 5) {
    stem = stem.slice(0, -3);
  } else if (stem.endsWith("ed") && stem.length > 4) {
    stem = stem.slice(0, -2);
  } else if (stem.endsWith("es") && stem.length > 4) {
    stem = stem.slice(0, -2);
  } else if (stem.endsWith("s") && !stem.endsWith("ss") && stem.length > 3) {
    stem = stem.slice(0, -1);
  }
  if (stem.endsWith("e") && stem.length > 4) {
    stem = stem.slice(0, -1);
  }
  // A consonant doubled before an ending ("logging", "planned") is one.
  const last = stem.at(-1);
  if (stem.length > 3 && last !== undefined && stem.at(-2) === last && !/[aeiou]/u.test(last)) {
    stem = stem.slice(0, -1);
  }
  return stem;
}

/** The stems of the words of `text` that say which job it is. */
export function jobStems(text: string): ReadonlySet<string> {
  const words = text.normalize("NFKC").toLowerCase().match(WORD) ?? [];
  return new Set(words.filter((word) => !PLAIN.has(word) && (word.length > 1 || /\d/u.test(word))).map(stemOf));
}

/** The share of their words two sets hold in common (Jaccard); 0 when both are empty. */
function shared(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  if (a.size === 0 && b.size === 0) {
    return 0;
  }
  let common = 0;
  for (const word of a) {
    if (b.has(word)) {
      common += 1;
    }
  }
  return common / (a.size + b.size - common);
}

const plainText = (text: string | undefined): string => (text ?? "").normalize("NFKC").replace(/\s+/gu, " ").trim().toLowerCase();

/**
 * Whether `a` and `b` ask for the same job: the same title, case and spacing aside, or of the same stems; or titles that share `SAME_TITLE_SHARE` of their
 * words and, with their briefs, `SAME_WORDS_SHARE` of all of theirs. The same brief under another title is not.
 */
export function sameJob(a: JobWords, b: JobWords): boolean {
  const titleA = plainText(a.title);
  if (titleA !== "" && titleA === plainText(b.title)) {
    return true;
  }
  const titles = shared(jobStems(a.title), jobStems(b.title));
  // Titles of the same words, stems alike ("Log into LinkedIn", "Logging into LinkedIn"), are the same job whatever the briefs say.
  return (
    titles === 1 || (titles >= SAME_TITLE_SHARE && shared(jobStems(`${a.title} ${a.brief ?? ""}`), jobStems(`${b.title} ${b.brief ?? ""}`)) >= SAME_WORDS_SHARE)
  );
}
