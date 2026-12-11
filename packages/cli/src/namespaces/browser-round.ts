// What a browser task is told when its actions go round on one page (the commands spec, rule 83, change `browser-going-round`): a line after an action's
// result once the last few actions changed nothing, or the same action came out on the same page again and again. It reads structure only: the box's
// outcome sentence (the browser-box spec, rule 32), and the call's op and arguments and the page's node lines compared only for equality, no word of them
// shown. It is information and nothing more: no action waits, is refused or counts against any limit because of it.

import type { Observation } from "@sylo/protocol/box/observation";

/** Actions in a row that changed nothing on the page before the task is told so. */
export const UNCHANGED_TOLD_AT = 5;
/** Times in a row the same action came out on the same page before the task is told so. */
export const REPEATS_TOLD_AT = 3;

/** What the task's latest actions did, kept between its commands (`CommandMemory.round`). Nothing in it is shown to the model but the two counts. */
export interface Round {
  /** Actions in a row whose outcome was no change. */
  unchanged: number;
  /** Times in a row the latest action was made and came out on the same page. */
  repeats: number;
  /** The latest action, as its op and arguments without the ref: the same control after a redraw is the same action. */
  action?: string;
  /** The page that action came out on, as its address and node lines without refs. */
  page?: string;
}

export function newRound(): Round {
  return { unchanged: 0, repeats: 0 };
}

/** A string the site or the model wrote, as the box quotes it in an action line. */
const QUOTED = /"(?:[^"\\]|\\.)*"/gu;
/** The box's outcome sentence (the browser-box spec, rule 32), read once every quoted string is emptied, so no word of the page can pass for it. */
const OUTCOME = /(?:^| )Outcome: (navigated to ""|page changed|no change|a new page is still loading)\./u;

/** What an action did, as the box's outcome sentence says it: no change, a change on the same page, another page, or a page still loading. */
export type Outcome = "none" | "changed" | "navigated" | "loading";

/** The outcome an action line says, or undefined when it says none (a read, a box of an earlier minor, or looks that could not tell). */
export function outcomeOf(line: string | undefined): Outcome | undefined {
  const said: RegExpExecArray | null = line === undefined ? null : OUTCOME.exec(line.replace(QUOTED, '""'));
  switch (said === null ? undefined : said[1]) {
    case "no change":
      return "none";
    case "page changed":
      return "changed";
    case 'navigated to ""':
      return "navigated";
    case "a new page is still loading":
      return "loading";
    default:
      return undefined;
  }
}

/** The call as the tally compares it: its op and its arguments in a fixed order, without the ref and the window, which name where and not what. */
function actionKey(op: string, args: Readonly<Record<string, unknown>>): string {
  const kept = Object.entries(args)
    .filter(([name]) => name !== "ref" && name !== "window")
    .sort(([one], [other]) => one.localeCompare(other, "en"));
  return JSON.stringify([op, kept]);
}

/** The page as the tally compares it: its address and its node lines without refs or the mark of a new one, so a redraw that changed nothing is the same page. */
function pageKey(page: Observation): string {
  return JSON.stringify([page.url, page.nodes.map((node) => [node.depth, node.role, node.level, node.name, node.value, node.states])]);
}

/**
 * Notes one action the box carried out, and answers the line its result ends with, if any. An action whose line says no outcome (a read, a wait) leaves the
 * tally as it was and is told nothing.
 */
export function tallied(round: Round, op: string, args: Readonly<Record<string, unknown>>, page: Observation): string | undefined {
  const outcome = outcomeOf(page.action);
  if (outcome === undefined) {
    return undefined;
  }
  round.unchanged = outcome === "none" ? round.unchanged + 1 : 0;
  const action = actionKey(op, args);
  const after = pageKey(page);
  round.repeats = action === round.action && after === round.page ? round.repeats + 1 : 1;
  round.action = action;
  round.page = after;
  return roundLine(round);
}

/** The line for the tally as it stands: the run of unchanged actions first, being the wider of the two; none below both marks. */
export function roundLine(round: Round): string | undefined {
  if (round.unchanged >= UNCHANGED_TOLD_AT) {
    return `Your last ${round.unchanged} actions changed nothing on this page.`;
  }
  if (round.repeats >= REPEATS_TOLD_AT) {
    return `You have made this same action ${round.repeats} times in a row, and the page came out the same each time.`;
  }
  return undefined;
}
