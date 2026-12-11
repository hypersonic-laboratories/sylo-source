/**
 * Every word of "Rebuild Mepedia", worked out from the state of the last ask: the row, the sheet that confirms it, and the line under
 * the row after it was asked. Plain sentences, the person's Sylo by its name, and cost in the Sparks the rest of the app uses.
 */

import { plural, t } from "@lingui/core/macro";
import { sparksText } from "../../call/model";
import type { RebuildState } from "./source";

/** What a rebuild may use at most: about one dollar, in Sparks (250 million to the dollar), which is all of a Free week's. */
export const REBUILD_SPARKS = 250_000_000;

export type RebuildView = {
  readonly row: { readonly title: string; readonly line: string; readonly busy: boolean; readonly hint: string };
  readonly sheet: {
    readonly title: string;
    readonly what: string;
    readonly time: string;
    readonly cost: string;
    readonly confirm: string;
    readonly decline: string;
  };
  /** What became of the last ask, under the row; absent before one. */
  readonly said?: { readonly words: string; readonly failed: boolean };
};

/** Whether pages are being written now: a press on the row then says so instead of asking again. */
export function rebuilding(state: RebuildState): boolean {
  return state.status === "started" || state.status === "running";
}

/** How far the rebuild has got, in words, when the Sylo said: "38 of 120 rewritten · the rest over the next nights", or "Done · 120 of 120 rewritten". */
export function progressWords(state: RebuildState): string | undefined {
  const { done, total } = state;
  if (done === undefined || total === undefined || total < 1) return undefined;
  if (state.status === "done" || (rebuilding(state) && done >= total)) return t`Done · ${total} of ${total} rewritten`;
  return rebuilding(state) ? t`${done} of ${total} rewritten · the rest over the next nights` : undefined;
}

/** `again`: the row was pressed while pages were being written, which is answered plainly and starts nothing. */
export function rebuildView(state: RebuildState, name: string, again = false): RebuildView {
  const sparks = sparksText(REBUILD_SPARKS);
  return {
    row: {
      title: t`Rebuild Mepedia`,
      line: progressWords(state) ?? t`Write your pages again from your notes.`,
      busy: state.status === "asking",
      // a press while pages are being written asks nothing: it says how it stands
      hint: rebuilding(state) ? t`Tells you how the rebuild is going` : t`Asks you to confirm first`,
    },
    sheet: {
      title: t`Rebuild Mepedia?`,
      what: t`${name} writes your pages again from your notes.`,
      time: t`About 10 to 20 minutes; pages update as they are written.`,
      cost: t`Uses up to about ${sparks}. On the Free plan that is a whole week's Sparks.`,
      confirm: t`Rebuild`,
      decline: t`Not now`,
    },
    ...saidOf(state, name, again),
  };
}

/** What is said while pages are being written, "Rebuilding 31 pages." and its "Already" form, whole in each case since a number is no fragment to glue into. */
function writingWords(state: RebuildState, already: boolean): string {
  const { pages } = state;
  if (pages === undefined || pages < 1) {
    return already ? t`Already rebuilding. Pages update as they are written.` : t`Rebuilding. Pages update as they are written.`;
  }
  return already
    ? plural(pages, {
        one: "Already rebuilding # page. Pages update as they are written.",
        other: "Already rebuilding # pages. Pages update as they are written.",
      })
    : plural(pages, { one: "Rebuilding # page. Pages update as they are written.", other: "Rebuilding # pages. Pages update as they are written." });
}

function saidOf(state: RebuildState, name: string, again: boolean): { said?: { words: string; failed: boolean } } {
  switch (state.status) {
    case "idle":
    case "asking":
      return {};
    case "done":
      return {};
    case "started":
    case "running":
      // the row's own line says how far it has got
      if (progressWords(state) !== undefined) return {};
      // "running" is the Sylo's own answer to a second ask: it was already at it
      return {
        said: {
          words: writingWords(state, again || state.status === "running"),
          failed: false,
        },
      };
    case "recent":
      return { said: { words: t`Rebuilt a short while ago.`, failed: false } };
    case "nothing":
      return { said: { words: t`There is nothing to rebuild yet.`, failed: false } };
    case "spent":
      return { said: { words: t`Rebuilding has used what it is allowed for now. Try again later.`, failed: false } };
    case "off":
      return { said: { words: t`Writing pages is turned off.`, failed: false } };
    case "unavailable":
      return { said: { words: t`${name} couldn’t start just now. Try again in a moment.`, failed: true } };
    case "offline":
      return { said: { words: t`Not connected to ${name}. Try again when it is back.`, failed: true } };
    case "older":
      return { said: { words: t`${name} needs to update before it can do this.`, failed: true } };
    case "silent":
      return { said: { words: t`No answer from ${name} yet. Look at Mepedia again in a moment.`, failed: true } };
  }
}
