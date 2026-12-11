/**
 * What the model and permissions sheet holds (./SessionSettings.tsx), apart from the screen so it is tested without one: the model's rows (the one standing marked) and the list as the sheet draws it. The new-session screen's chips (./ComposerTools.tsx) read the same rows.
 */

import { t } from "@lingui/core/macro";
import { usePicks } from "./choices";
import { type Choice, fixedModelWords, type Harness, type Model, type SessionSettings } from "./harness";
import { choiceName, sameModel, withStanding } from "./models";
import type { PickSection } from "./PickBody";

/** A model called by its exact name (./models.ts `modelName`): the listed choice's, else the one its own full id gives. */
export function nameOfModel(harness: Harness, choices: readonly Choice<Model>[], id: Model | ""): string {
  return choiceName(choices, id) ?? (id === "" ? t`Default model` : (harness.models.find((m) => m.id === id)?.label ?? id));
}

/**
 * The sheet's rows for the model: what the host's program offers, the standing one marked (a pick for the next words, else the one the session is on). In a running
 * session's sheet (`running`) they are the concrete models: a row that names a family or Default and no version is not one, and the Default that no explicit row is
 * the model of is a row only while the session is on it (a running session is switched by naming a model, and "Default" is never named to the host, so a press of it
 * would change nothing). The session's own model is a marked row of its own where the list does not hold it, so a family row is never drawn beside it as a second
 * Opus. The New session chip (./ComposerTools.tsx) keeps every row: nothing is running there to name.
 */
export function modelRows(
  harness: Harness,
  choices: readonly Choice<Model>[],
  value: Model | "" | undefined,
  next: Model | undefined,
  fixed: boolean,
  running = false,
) {
  const nameOf = (id: Model | "") => nameOfModel(harness, choices, id);
  // a session whose host reported no model (one started at the computer has no started line) is on the program's own pick: that row is marked, never none
  const standing = fixed ? value : (next ?? value);
  const marked = standing ?? (running ? "" : undefined);
  // the row that is on: the one the marked model is, or any that names the same model (a session on `claude-opus-5-5` has the Opus 5.5 row on)
  const standingName = marked === undefined ? undefined : nameOf(marked);
  const listed = choices
    .filter((m) => !running || m.generic !== true)
    .map((m) => ({
      id: m.id,
      label: m.label,
      on: marked !== undefined && (m.id === marked || m.also === marked || m.label === standingName || m.exact === standingName),
    }))
    .filter((row) => !running || row.id !== "" || row.on);
  // a model on that none of the rows is (the list does not hold it) is a marked row of its own at the top, named as the chip names it
  const standingRows = withStanding(listed, marked, (id) => ({ id, label: nameOf(id), on: true }));
  // the program's own pick that no row is the model of: a marked row, so a running session's sheet never shows none chosen
  return running && marked === "" && !standingRows.some((r) => r.on) ? [{ id: "", label: nameOf(""), on: true }, ...standingRows] : standingRows;
}

/** The line under a model list that holds only the session's own model: the computer has not said which others it offers. */
export const noListWords = (computer: string): string => t`Sylo has not heard which models Claude Code on ${computer} offers yet.`;

/** The list the sheet holds: the model (read-only on a session started at the computer, with the line that says where to change it). */
export function sectionsOfSettings(settings: SessionSettings, program: Harness, models: readonly Choice<Model>[], hostName: string): PickSection[] {
  const out: PickSection[] = [];
  const fixed = settings.kind === "fixed" && settings.forks !== true;
  if (models.length > 0) {
    const rows = modelRows(program, models, settings.model, settings.nextModel, fixed, true);
    // nothing but the session's own model: the list was not told (or names no version), and the sheet says so rather than offering a family
    const alone = !models.some((m) => m.generic !== true && m.id !== "");
    out.push({
      // the sheet is titled Model: the one list needs no heading of its own
      key: "model",
      rows,
      ...(fixed ? { note: fixedModelWords(hostName) } : alone ? { note: noListWords(hostName) } : {}),
    });
  }
  return out;
}

/**
 * A row of the sheet pressed, for the session `sessionKey` and nobody else's (a pick is kept per session, ./choices.ts `usePicks`): the model it names becomes the pick that goes
 * with that session's next words. A model of a session started at the computer that cannot be carried on goes nowhere; the model the session is on again, by any of its names (Default, an alias, the full id), takes the pick back.
 */
export function applyChoice(sessionKey: string, settings: SessionSettings, models: readonly Choice<Model>[], id: string): void {
  if (settings.kind === "fixed" && settings.forks !== true) return;
  if (id === "" || sameModel(models, id, settings.model)) usePicks.getState().drop(sessionKey, "model");
  else usePicks.getState().pick(sessionKey, { model: id });
}
