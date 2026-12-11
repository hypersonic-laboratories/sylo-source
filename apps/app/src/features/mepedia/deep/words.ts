/** What the deep import says of an export it has read, before anything is sent: counts and fixed words, never a word of what was written. */
import { plural, t } from "@lingui/core/macro";

import { i18n } from "@/i18n";

import type { Plan } from "../../settings/sparks";
import { weekday } from "../../things/time";
import { type History, historyEstimate } from "./history";

/** What a Spark is worth in dollars of work: 250 million to the dollar (the edge's own figure). Used to compare the estimate with the plan; never shown. */
const SPARKS_PER_USD = 250_000_000;

/** What the person's plan has left this week, as far as the app is sure of it: what is left of the limit, the limit, and the moment it renews. */
export type Cover = { readonly left: number; readonly limit: number | null; readonly renews: number };

/** The cover a plan gives, or none where the app does not know it exactly (unread, a sample's) or the plan has no limit: then only the time is said. */
export function coverOf(plan: Plan | undefined): Cover | undefined {
  if (plan === undefined || plan.sparks.exact !== true || plan.sparks.limit === null) return undefined;
  return { left: Math.max(0, plan.sparks.limit - plan.sparks.used), limit: plan.sparks.limit, renews: plan.sparks.refillsAt };
}

/** Where the reading is, for a line under the button: which file of how many, and which of its parts. */
export type ReadProgress = { file: number; files: number; part: number; parts: number };

/** "2025-10-12" as "Oct 2025". */
export function monthOf(day: string): string {
  const [year, month] = day.split("-");
  if (i18n.locale !== "en" && year !== undefined && month !== undefined)
    return i18n.date(new Date(Number(year), Number(month) - 1, 1), { month: "short", year: "numeric" });
  return `${MONTHS[Number(month) - 1] ?? ""} ${year ?? ""}`.trim();
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;

/** "15,126 messages from you in 2,654 conversations", and "and 5 lines of what it remembers about you" where the service keeps notes: no full stop. */
function heldParts(h: Pick<History, "messages" | "conversations" | "memoryLines">): string {
  const chats = h.messages - h.memoryLines;
  const talks = h.conversations - (h.memoryLines > 0 ? 1 : 0);
  const said = plural(chats, { one: "# message", other: "# messages" });
  const inTalks = plural(talks, { one: "# conversation", other: "# conversations" });
  const lines = plural(h.memoryLines, { one: "# line", other: "# lines" });
  const chatPart = t`${said} from you in ${inTalks}`;
  const memoryPart = t`${lines} of what it remembers about you`;
  if (chats > 0 && h.memoryLines > 0) return t`${chatPart}, and ${memoryPart}`;
  if (chats > 0) return chatPart;
  return h.memoryLines > 0 ? memoryPart : "";
}

/** The same with its full stop. */
export function heldWords(h: Pick<History, "messages" | "conversations" | "memoryLines">): string {
  const parts = heldParts(h);
  return t`${parts}.`;
}

/** The span of a history: "Jan 2023 to Sep 2026", or the one month. */
export function spanWords(h: Pick<History, "from" | "to">): string | undefined {
  if (h.from === undefined || h.to === undefined) return undefined;
  if (h.from.slice(0, 7) === h.to.slice(0, 7)) return monthOf(h.to);
  const from = monthOf(h.from);
  const to = monthOf(h.to);
  return t`${from} to ${to}`;
}

/** How much of the work a plan covers, in words: "about a tenth of it" for a share between none and all. */
function shareWords(share: number): string {
  if (share < 0.05) return t`a little of it`;
  if (share >= 0.95) return t`nearly all of it`;
  const shares: readonly (readonly [number, string])[] = [
    [0.1, t`about a tenth of it`],
    [0.25, t`about a quarter of it`],
    [1 / 3, t`about a third of it`],
    [0.5, t`about half of it`],
    [2 / 3, t`about two thirds of it`],
    [0.75, t`about three quarters of it`],
    [0.9, t`most of it`],
  ];
  let best = shares[0] as readonly [number, string];
  for (const each of shares) if (Math.abs(each[0] - share) < Math.abs(best[0] - share)) best = each;
  return best[1];
}

/** How long it takes and whether the plan covers it: "About 40 min. Your plan covers it." */
export function estimateWords(messages: number, cover?: Cover): string {
  const { usd, minutes } = historyEstimate(messages);
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  const time = minutes < 60 ? t`${minutes} min` : rest === 0 ? t`${hours} h` : t`${hours} h ${rest} min`;
  const about = t`About ${time}.`;
  if (cover === undefined || cover.limit === null) return about;
  const needs = Math.round(usd * SPARKS_PER_USD);
  const day = weekday(cover.renews);
  if (needs <= cover.left) return t`${about} Your plan covers it.`;
  if (cover.left <= 0) return t`${about} It starts when your plan renews on ${day}.`;
  const share = shareWords(cover.left / needs);
  return t`${about} Your plan covers ${share} this week; the rest carries on when it renews on ${day}.`;
}

/** The lines under "Ready to import": what is held, that all of it is read, and how long it takes. */
export function readyLines(h: History, cover?: Cover): string[] {
  const span = spanWords(h);
  const parts = heldParts(h);
  const lines = [span === undefined ? t`${parts}.` : t`${parts}, ${span}.`];
  lines.push(t`Sylo reads all of it, oldest first, and dates every fact by the day you said it.`);
  lines.push(estimateWords(h.messages, cover));
  return lines;
}

/** Where the reading of the file has got to: whole sentences, so each language says them its own way. */
export function readingWords(p: ReadProgress | undefined): string {
  if (p === undefined) return t`Opening it…`;
  const { file, files, part, parts } = p;
  if (files > 1 && parts <= 1) return t`Opening file ${file} of ${files}…`;
  if (parts > 1) return files > 1 ? t`Reading ${part} of ${parts}, file ${file} of ${files}…` : t`Reading ${part} of ${parts}…`;
  return t`Opening it…`;
}
