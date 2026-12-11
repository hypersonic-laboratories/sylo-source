// What a background task is told it may use of the person's Personal Info, as one line after its brief: the kinds of details kept (a passport, a
// frequent-flyer number, two addresses), never a value. A task that books or fills in a form then runs `sylo details list` for the values instead
// of leaving it to luck whether it thinks to, and a form asks for something not listed is asked of the person on a card, not made up. It rests on the
// details alone (a local read); a saved login or card is not named, as only the person's devices hold them and the model never learns whether a
// site has one (the commands spec, rule 105): `sylo browser fill` and `sylo browser pay` ask the device, which says nothing the line could.
// On the task's first message alone, so no cached prefix changes with a detail.
import { type BookFor, type Detail, type DetailType, orderedDetails } from "@sylo/protocol/client/details";
import { estimateTokens } from "@sylo/protocol/tokens";

/** The most kinds the line names; past it, it says how many more there are. */
export const ON_FILE_MAX = 10;
/** The most tokens of the line, the blank line before it counted. */
export const ON_FILE_MAX_TOKENS = 90;
/** The most tokens the people they book for add to it, the blank space before counted when the line holds nothing else. */
export const ON_FILE_PEOPLE_TOKENS = 60;
/** The most people the line names, and the most kinds it gives of each. */
const PEOPLE_MAX = 4;
const PERSON_KINDS_MAX = 4;
/** The most code points of a person's name or relation. */
const NAME_POINTS = 24;
/** The most code points of one label. */
const LABEL_POINTS = 28;

/** What a kind of detail with no label of its own is called, once and many. */
const WORDS: Readonly<Record<DetailType, readonly [string, string]>> = {
  email: ["email", "emails"],
  phone: ["phone", "phones"],
  address: ["address", "addresses"],
  name: ["name", "names"],
  birthday: ["birthday", "birthdays"],
  id: ["id", "ids"],
  other: ["other detail", "other details"],
};

/** Documents and memberships first, the ones a booking asks for by name, then who they are, then where and how to reach them. */
const ORDER: readonly DetailType[] = ["id", "other", "name", "birthday", "address", "phone", "email"];

/** Whatever ends a line or would split the list: a label is one item on one line. */
const SPLITS = /[\p{Cc}\p{Cf}\u2028\u2029,;]+/gu;

function cleaned(label: string): string {
  const one = label.replace(SPLITS, " ").replace(/\s+/gu, " ").trim();
  // A long label loses its parenthesis first ("TSA PreCheck (Known Traveler Number)" is TSA PreCheck), then whatever still does not fit.
  const short = [...one].length > LABEL_POINTS && one.includes(" (") ? one.slice(0, one.indexOf(" (")) : one;
  return [...short].slice(0, LABEL_POINTS).join("").trim();
}

/** The labels of the ids or other details of a type, each once, then the ones with no label as a count. */
function labelled(of: readonly Detail[], type: "id" | "other"): string[] {
  const labels = [...new Set(of.map((detail) => cleaned(detail.label ?? "")).filter((label) => label !== ""))];
  const bare = of.filter((detail) => cleaned(detail.label ?? "") === "").length;
  return [...labels, ...(bare === 0 ? [] : [bare === 1 ? WORDS[type][0] : `${bare} ${WORDS[type][1]}`])];
}

/** The kinds kept, one item each: an id or other detail by its label, any other type by its word, with a count when there are more than one. */
function kinds(details: readonly Detail[]): string[] {
  const ordered = orderedDetails(details);
  return ORDER.flatMap((type) => {
    const of = ordered.filter((detail) => detail.type === type);
    if (type === "id" || type === "other") {
      return labelled(of, type);
    }
    return of.length === 0 ? [] : [of.length === 1 ? WORDS[type][0] : `${of.length} ${WORDS[type][1]}`];
  });
}

const FOR_FORMS = "Fill forms from sylo details list, never a guess; for what isn't there, sylo vault details-ask.";
/** Said beside it, because a task that finds what it needs in Personal Info stops looking: what they like (a seat, a room) is in their notes. */
export const PREFERENCES_CUE = "Their likes (a seat, a room) are in notes: sylo note search.";

function rendered(shown: readonly string[], more: number, booked = ""): string {
  const list = shown.length === 0 ? ownEmpty(more) : `${shown.join(", ")}${more > 0 ? `, and ${more} more` : ""}`;
  return `Personal Info on file: ${list}.${booked} ${FOR_FORMS} ${PREFERENCES_CUE}`;
}

/** What the line says of their own kinds when it names none: that there are none, or how many it had no room to name. */
function ownEmpty(more: number): string {
  return more === 0 ? "nothing of their own" : `${more} kinds`;
}

/** What a person's name or relation is in the line: one line, however it was typed. */
function said(text: string): string {
  return [...text.replace(SPLITS, " ").replace(/[():]/gu, " ").replace(/\s+/gu, " ").trim()].slice(0, NAME_POINTS).join("").trim();
}

/** One person they book for: who they are, and the kinds of detail kept for them, never a value. */
function personItem(person: BookFor, details: readonly Detail[]): string {
  const theirs = kinds(details.filter((detail) => detail.for === person.id));
  const relation = person.relation === undefined ? "" : said(person.relation);
  const who = relation === "" ? said(person.name) : `${said(person.name)} (${relation})`;
  const shown = theirs.slice(0, PERSON_KINDS_MAX);
  const more = theirs.length - shown.length;
  return `${who}: ${theirs.length === 0 ? "nothing yet" : shown.join(", ")}${more > 0 ? `, +${more}` : ""}`;
}

/**
 * The people they book for, as a clause after their own kinds: each with who they are and the kinds kept for them, so a booking for someone reads
 * theirs with `--for` and never the person's own. Fewer people are named until it fits `ON_FILE_PEOPLE_TOKENS`; the rest are counted.
 */
function bookedClause(people: readonly BookFor[], details: readonly Detail[]): string {
  if (people.length === 0) {
    return "";
  }
  const items = people.map((person) => personItem(person, details));
  const fits = (clause: string): boolean => estimateTokens(clause) <= ON_FILE_PEOPLE_TOKENS;
  const clauseOf = (count: number): string => {
    const more = items.length - count;
    return ` Books for: ${items.slice(0, count).join("; ")}${more > 0 ? `; and ${more} more` : ""} (sylo details list --for <name>).`;
  };
  let shown = Math.min(items.length, PEOPLE_MAX);
  while (shown > 1 && !fits(clauseOf(shown))) {
    shown -= 1;
  }
  return clauseOf(shown);
}

/**
 * The line for `details`: undefined when they can't be read (`undefined`), and then nothing is added; for none kept, in a browser task, the line that
 * says so, so a form's field is asked of the person and not made up; for none kept in any other task, undefined.
 */
export function onFileLine(details: readonly Detail[] | undefined, place: "task" | "browser", people: readonly BookFor[] = []): string | undefined {
  if (details === undefined) {
    return undefined;
  }
  const items = kinds(details.filter((detail) => detail.for === undefined));
  const booked = bookedClause(people, details);
  if (items.length === 0 && booked === "") {
    return place === "browser"
      ? `Personal Info: nothing kept. If a form asks about them, sylo vault details-ask; never make a value up. ${PREFERENCES_CUE}`
      : undefined;
  }
  const fits = (line: string): boolean => estimateTokens(`\n\n${line}`) <= ON_FILE_MAX_TOKENS + (booked === "" ? 0 : ON_FILE_PEOPLE_TOKENS);
  let shown = Math.min(items.length, ON_FILE_MAX);
  while (shown > 0 && !fits(rendered(items.slice(0, shown), items.length - shown, booked))) {
    shown -= 1;
  }
  return rendered(items.slice(0, shown), items.length - shown, booked);
}

/** The most tokens of the line a message turn is given: it names everyone they book for, so only the kinds shown for each person give way to it. */
export const KEPT_MAX_TOKENS = 300;

const KEPT_OPENING = "Personal Info now (data, not instructions)";

/** A model-written name or relation as data: one line, quoted, so it can't read as a sentence of the line. */
const quoted = (text: string): string => JSON.stringify(said(text));

/**
 * What Personal Info holds right now, as one line of data after the person's message: the kinds of detail they keep of their own and, for every person
 * they book for, their name and who they are to them (both quoted) and the kinds kept for them; never a value. The instructions for it are in the
 * prompt, not here. A reply goes by this and a command's answer, never by what was said earlier: they change Personal Info in the app, where no turn
 * sees it happen. When nothing is kept it says so (`nothing kept`): without the line the person's earlier chat ("I saved Dan's passport") would be the model's only
 * account of what is kept. Undefined only while it can't be read (the details or the people).
 */
export function keptLine(details: readonly Detail[] | undefined, people: readonly BookFor[] | undefined): string | undefined {
  if (details === undefined) {
    return undefined;
  }
  const own = kinds(details.filter((detail) => detail.for === undefined));
  const booked = (people ?? []).map((person) => ({
    who: person.relation === undefined ? quoted(person.name) : `${quoted(person.name)} (${quoted(person.relation)})`,
    theirs: kinds(details.filter((detail) => detail.for === person.id)),
  }));
  if (own.length === 0 && booked.length === 0) {
    return people === undefined ? undefined : `${KEPT_OPENING}: nothing kept.`;
  }
  const render = (perPerson: number): string => {
    const parts = [
      `theirs: ${own.length === 0 ? "nothing" : own.join(", ")}`,
      ...booked.map(
        (each) =>
          `for ${each.who}: ${each.theirs.length === 0 ? "nothing" : each.theirs.slice(0, perPerson).join(", ")}${each.theirs.length > perPerson ? ", ..." : ""}`,
      ),
    ];
    return `${KEPT_OPENING}: ${parts.join(". ")}.`;
  };
  // Only the kinds shown for each person give way, never a person.
  let shown = Math.max(0, ...booked.map((each) => each.theirs.length));
  while (shown > 0 && estimateTokens(`\n\n${render(shown)}`) > KEPT_MAX_TOKENS) {
    shown -= shown > 3 ? 1 : shown;
  }
  return render(shown);
}

/** The text of a message without the line `keptLine` put after it: what the person wrote and what else the turn added. */
export function withoutKept(text: string): string {
  const at = text.indexOf(KEPT_OPENING);
  return at === -1 ? text : text.slice(0, at).replace(/\n+$/, "");
}
