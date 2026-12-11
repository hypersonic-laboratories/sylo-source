/**
 * Asking for a recipe (./recipe.ts), with the patience of a button: a time budget, a way out, and a plain answer about what happened. Pure: the
 * asking itself is handed in (the app's line to the person's Sylo), so the budget, the cancel and the reading are tested with no network.
 *
 *   const asked = askForRecipe(send, brief);         // send(brief, signal): the answer, whatever it is
 *   asked.cancel();                                  // the person changed their mind
 *   const got = await asked.result;                  // { ok: true, recipe } | { ok: false, why }
 *
 * - `BUDGET_MS`: after this the ask is given up and its signal aborted. The app's own suggestion is still there; nothing has changed.
 * - An answer that is not a recipe is "invalid", never applied in part.
 * - Never throws: whatever `send` does, the result says so in a word.
 */
import { type Brief, type Recipe, readRecipe } from "./recipe";

/** How long Sylo may take over a picture. */
export const BUDGET_MS = 20_000;

export type Asked = { ok: true; recipe: Recipe } | { ok: false; why: "timeout" | "cancelled" | "unavailable" | "sparks" | "invalid" };

export type Send = (brief: Brief, signal: AbortSignal) => Promise<unknown>;

/**
 * Thrown by a `Send` (or returned as its rejection) when there is no Sylo to ask just now: offline, signed out, a build with none. `spent`: there is
 * one, and the day's Sparks are used up.
 */
export class Unavailable extends Error {
  readonly spent: boolean;
  constructor(message?: string, spent = false) {
    super(message);
    this.spent = spent;
  }
}

export function askForRecipe(send: Send, brief: Brief, budgetMs = BUDGET_MS): { result: Promise<Asked>; cancel: () => void } {
  const abort = new AbortController();
  let settle: (asked: Asked) => void = () => undefined;
  let settled = false;
  const result = new Promise<Asked>((resolve) => {
    settle = (asked) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      // whatever is still on its way is told to stop
      if (!asked.ok) abort.abort();
      resolve(asked);
    };
  });
  const timer = setTimeout(() => settle({ ok: false, why: "timeout" }), budgetMs);
  Promise.resolve()
    .then(() => send(brief, abort.signal))
    .then(
      (answer) => {
        const recipe = readRecipe(answer);
        settle(recipe === null ? { ok: false, why: "invalid" } : { ok: true, recipe });
      },
      (error: unknown) =>
        settle({ ok: false, why: error instanceof Unavailable ? (error.spent ? "sparks" : "unavailable") : abort.signal.aborted ? "cancelled" : "invalid" }),
    );
  return { result, cancel: () => settle({ ok: false, why: "cancelled" }) };
}
