/**
 * What a fact's sheet (./FactDetail) shows and lets be done, worked out from the fact, what is being done to it and what the source takes:
 * plain data, so every state is checked here without a screen. The same sheet opens from every way into a fact, and nothing here depends on
 * the connection: a source that can change facts always offers every act, and an act asked with no connection is kept and goes when it is back
 * (./live `#hold`), so the sheet never says a fact "can't be changed right now".
 */

import { t } from "@lingui/core/macro";
import { IMPORTANCE_STEPS, stepOf } from "../sources/weight";
import { SHOW_FACT } from "./hidden-words";
import type { NotedDoing, NotedLine } from "./source";
import { atStart, endOf, forgetOne } from "./view";

export type FactDetailInput = {
  line: NotedLine;
  doing: NotedDoing | undefined;
  /** Your Sylo keeps importance, the mark and a fade on this connection (or did, before it went); `NotedState.weighs`. */
  weighs: boolean;
  /** The source changes facts at all (`does`); a source that only reads has no acts. */
  acts: boolean;
  name: string;
  /** The person has shown this fact on this visit (./revealed): only a sensitive fact is ever hidden. */
  revealed: boolean;
  /** Every line the source holds and the time now, to find what replaced this fact and what it replaced. Absent: no history is told. */
  lines?: readonly NotedLine[];
  now?: number;
};

/** What a fact keeps of its past (rule 1016): the fact that took its place, and the facts it took the place of. Words of a sensitive fact are never given. */
export type FactHistory = {
  /** "Replaced Nov 3", for a fact a newer one took the place of, with the newer one's words where it is open to read. */
  replaced?: { label: string; by: string | undefined };
  /** The words of the facts this one replaced, newest first. */
  earlier: string[];
};

export type FactDetailView = {
  history?: FactHistory;
  /** How much it matters: absent where your Sylo keeps no figure and the source can't set one. */
  weight?: {
    /** The step the fact is in (as asked, where a step was just asked), or none for a fact not yet rated. */
    step: number | undefined;
    /** Whose word it is, in a few words. */
    by: string;
    /** A step already on its way takes no second press; one only kept (no connection) takes the person's last word. */
    locked: boolean;
  };
  /** Mark sensitive, Edit and Hold to forget are offered. */
  acts: boolean;
  /** Show, for a sensitive fact whose words are hidden: offered whatever the source can do, as the row offers it. */
  show: { label: string; hint: string } | undefined;
  /** The fact's pages and its quote: only once its words are shown. */
  pages: boolean;
  forget: { label: string; disabled: boolean };
};

function historyOf(line: NotedLine, lines: readonly NotedLine[], now: number): FactHistory | undefined {
  const open = (each: NotedLine | undefined) => (each === undefined || each.sensitive === true ? undefined : each.text);
  const replaced =
    line.replacedBy === undefined ? undefined : { label: endOf(line, now) ?? t`Replaced`, by: open(lines.find((each) => each.id === line.replacedBy)) };
  const earlier = lines
    .filter((each) => each.replacedBy === line.id)
    .sort((a, b) => b.at - a.at)
    .flatMap((each) => open(each) ?? []);
  return replaced === undefined && earlier.length === 0 ? undefined : { ...(replaced === undefined ? {} : { replaced }), earlier };
}

export function factDetailView({ line, doing, weighs, acts, name, revealed, lines, now }: FactDetailInput): FactDetailView {
  const hidden = line.sensitive === true && !revealed;
  // a fact still hidden tells nothing of its past either: what replaced it, or what it replaced, is for once it is shown
  const history = hidden || lines === undefined || now === undefined ? undefined : historyOf(line, lines, now);
  const shown = { show: hidden ? { ...SHOW_FACT } : undefined, pages: !hidden, ...(history === undefined ? {} : { history }) };
  const forgetting = doing?.kind === "forgetting";
  const forget = {
    label: forgetting ? t`Forgetting…` : forgetOne().hold,
    // a hold on a fact whose change is on its way would be dropped by the list: it waits for the answer (a kept one doesn't)
    disabled: forgetting || (doing?.kind === "weighing" && doing.held === undefined),
  };
  if (!weighs || !acts) return { acts, forget, ...shown };
  // what was just asked is shown as if it had landed, until it does
  const pending = doing?.kind === "weighing" ? doing.pending?.importance : undefined;
  const figure = pending ?? line.importance;
  const Name = atStart(name);
  const by = pending !== undefined || line.importanceBy === "you" ? t`Set by you` : figure === undefined ? t`Not set yet` : t`${Name}’s guess`;
  return {
    weight: { step: figure === undefined ? undefined : stepOf(figure), by, locked: doing?.kind === "weighing" && doing.held === undefined },
    acts,
    forget,
    ...shown,
  };
}

/** The value a step stands for: what a tap on it sets. */
export const stepValue = (step: number): number | undefined => IMPORTANCE_STEPS[step]?.value;
