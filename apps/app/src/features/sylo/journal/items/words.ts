/**
 * The words a row says about an item, from the item and where it came from (never from its text): which group it belongs to, the line under its title that
 * names its source in its hue ("Remote · sylo-cloud"), and how it stands.
 */
import { t } from "@lingui/core/macro";
import {
  emphasisParts,
  emphasisPlain,
  type JournalItemWire,
  type LiveLine,
  type PeriodState,
  type PeriodSummaryWire,
} from "@sylo/protocol/client/journal-items";

import type { LinePart } from "../../../mepedia/growth/PeriodLine";

import { type AppCounts, GROUP_BY, groupOfItem, namedApps } from "./groups";
import type { Range } from "./span";
import { type Clock, clockIn } from "./zone";

/** A hub app's name, or the plain word when this build doesn't know it. */
export type AppNames = (app: string) => string | undefined;

/** The source's name as the row says it: "Chat", "Remote · sylo-cloud", "Expenses". */
export function sourceWords(item: Pick<JournalItemWire, "source" | "label">, names: AppNames): string {
  const group = groupOfItem(item);
  const app = item.source?.app;
  if (group === "app") return (app === undefined ? undefined : names(app)) ?? t`An app`;
  const base = GROUP_BY[group].one;
  return item.label === undefined ? base : `${base} · ${item.label}`;
}

export const stateWords = (state: JournalItemWire["state"]): string | undefined =>
  state === "in_progress" ? t`Working now` : state === "waiting" ? t`Waiting on you` : state === "failed" ? t`Did not finish` : undefined;

/** The time an item was first made, and, for work that ran a while, how long it went on, on the person's clock (./zone.ts). */
export function whenWords(item: Pick<JournalItemWire, "at" | "updatedAt" | "n">, clock: Clock): string {
  const mins = Math.round((item.updatedAt - item.at) / 60_000);
  const span = mins >= 2 ? ` · ${mins} min` : "";
  return `${item.n > 1 ? "Latest " : ""}${clockIn(item.n > 1 ? item.updatedAt : item.at, clock)}${span}`;
}

/** A live line's group, as a row reads it. */
export const liveSourceWords = (line: LiveLine, names: AppNames): string => sourceWords({ source: line.source }, names);

/**
 * What a live line says beside its group: "Working now" for a line that is going, and for a conversation whose turn is over (capability `journal_today`) the
 * time of its last message on the person's clock. Only a line without `over` is ever called working.
 */
export const liveWhenWords = (line: Pick<LiveLine, "over" | "since">, clock: Clock): string =>
  line.over === true ? clockIn(line.since, clock) : t`Working now`;

/** A live line for a screen reader: its words, its group, and when (never "working now" for a line that is over). */
export const liveLabel = (line: LiveLine, names: AppNames, clock: Clock): string =>
  `${line.line}. ${liveSourceWords(line, names)}, ${line.over === true ? liveWhenWords(line, clock) : t`working now`}`;

/**
 * What a span's headline says while it has no summary (rule 1048): a span still going is summed up once it ends; a closed one says whether your Sylo is
 * writing it now (`making`), has used the day's room for that (`capped`), or has not written it. Nothing is promised that the state does not say.
 */
export function noSummaryWords(a: { range: Range; count: number; closed: boolean; state: PeriodState | undefined }): string {
  if (a.count === 0) return t`Nothing here.`;
  if (!a.closed) return t`I'll sum this ${{ range: a.range }} up once it ends.`;
  if (a.state === "making") return t`Writing this ${{ range: a.range }} up now.`;
  if (a.state === "capped") return t`I'll write this ${{ range: a.range }} up tomorrow.`;
  return t`Not summed up yet.`;
}

/**
 * The one sentence under the Journal's header (rule 1048): the summary your Sylo wrote for a span, else (Today, or a span still going) its running line, else
 * what the span lacks. A summary marks one or two key phrases (`**like this**`), drawn emphasised and never with their markers; a running line opens with its
 * count ("5 things so far."), which is the bold lead. `placeholder` says the words are not a summary.
 */
export function headlineWords(a: {
  range: Range;
  summary: PeriodSummaryWire | undefined;
  running: string | undefined;
  count: number;
  going: number;
  today: boolean;
  closed: boolean;
  state: PeriodState | undefined;
}): { text: string; parts: LinePart[]; placeholder: boolean } {
  if (a.summary !== undefined) {
    return { text: emphasisPlain(a.summary.headline), parts: emphasisParts(a.summary.headline), placeholder: false };
  }
  if (a.running === undefined) {
    const text = a.going > 0 && a.count === 0 ? `${a.going} going.` : noSummaryWords({ range: a.range, count: a.count, closed: a.closed, state: a.state });
    return { text, parts: [{ text }], placeholder: true };
  }
  const lead = a.today ? /^\d+ things?/.exec(a.running)?.[0] : undefined;
  const parts: LinePart[] = lead === undefined ? [{ text: a.running }] : [{ text: lead, strong: true }, { text: a.running.slice(lead.length) }];
  return { text: a.running, parts, placeholder: false };
}

/** The apps inside the Apps group as a screen reader says them: "Expenses 4, Trips 2, and 1 more". */
export function appWords(apps: AppCounts, appGroupTotal: number, names: AppNames): string {
  const { list, rest } = namedApps(apps, appGroupTotal);
  const parts = list.map((a) => `${names(a.id) ?? t`An app`} ${a.n}`);
  if (rest > 0) parts.push(t`and ${rest} more`);
  return parts.join(", ");
}
