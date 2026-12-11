// The numbers the memory index files the Journal's words under (design decision 6): an item by its sequence number, which is 1 or more, and a day, week,
// month or year summary by a number below 0 that says its kind and key, so one table of rows holds both and a summary's row is made again when the summary is.
import { isPeriodKey, type PeriodKind, periodKinds } from "@sylo/protocol/client/journal-items";

const KIND_STEP = 1_000_000_000;

/** The row number of a period's summary: below 0, never an item's. */
export function periodRowId(kind: PeriodKind, key: string): number {
  const kindNumber = periodKinds.indexOf(kind) + 1;
  return -(kindNumber * KIND_STEP + Number(key.replaceAll("-", "")));
}

/** The period a row number names, or none for an item's. */
export function periodOfRowId(id: number): { readonly kind: PeriodKind; readonly key: string } | undefined {
  if (!Number.isSafeInteger(id) || id >= 0) {
    return undefined;
  }
  const kind = periodKinds[Math.floor(-id / KIND_STEP) - 1];
  const digits = String(-id % KIND_STEP);
  if (kind === undefined) {
    return undefined;
  }
  const key = keyOf(kind, digits);
  return isPeriodKey(kind, key) ? { kind, key } : undefined;
}

/** The words of a summary as the memory index embeds them: the headline, the bullets and what is still open. */
export function periodWords(summary: { readonly headline: string; readonly bullets: readonly string[]; readonly stillOpen: readonly string[] }): string {
  return [summary.headline, ...summary.bullets, ...summary.stillOpen].join(". ");
}

// The key a kind of period names from the digits of its number: `YYYY`, `YYYY-MM`, or `YYYY-MM-DD`.
function keyOf(kind: PeriodKind, digits: string): string {
  if (kind === "year") {
    return digits.padStart(4, "0");
  }
  const year = digits.slice(0, kind === "month" ? -2 : -4).padStart(4, "0");
  return kind === "month" ? `${year}-${digits.slice(-2)}` : `${year}-${digits.slice(-4, -2)}-${digits.slice(-2)}`;
}
