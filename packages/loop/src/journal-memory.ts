// The Journal's items and summaries held in memory, as far as reading goes (`JournalReadSource`): for the reads' tests and the recall eval, which read the same
// items the Durable Object seals. Not a store: nothing here writes, merges or marks a summary stale.
import { type DayCount, type ItemGroup, itemSeq, type PeriodKind } from "@sylo/protocol/client/journal-items";
import { groupOfSource, type ItemPage, type JournalItem, type PeriodLine, type PeriodRecord } from "./journal-items-store.ts";
import type { JournalReadSource } from "./journal-reads.ts";

export interface HeldJournal {
  readonly items: readonly JournalItem[];
  readonly periods?: readonly (PeriodRecord & { readonly stale?: boolean })[];
}

/** A read source over `held`: items by day oldest first, the counts by group, the periods in key order. */
export function memoryJournalSource(held: HeldJournal): JournalReadSource {
  const periods = held.periods ?? [];
  return {
    async get(id) {
      return held.items.find((item) => item.id === id);
    },
    async forDay(day, after = 0, limit = 120): Promise<ItemPage> {
      const inDay = held.items.filter((item) => item.day === day && itemSeq(item.id) > after).toSorted((a, b) => itemSeq(a.id) - itemSeq(b.id));
      return { items: inDay.slice(0, limit), more: inDay.length > limit };
    },
    async counts(from, to): Promise<readonly DayCount[]> {
      const days = new Map<string, { count: number; groups: Partial<Record<ItemGroup, number>> }>();
      for (const item of held.items) {
        if (item.day < from || item.day > to) {
          continue;
        }
        const each = days.get(item.day) ?? { count: 0, groups: {} };
        const group = groupOfSource(item.source);
        each.count += 1;
        each.groups[group] = (each.groups[group] ?? 0) + 1;
        days.set(item.day, each);
      }
      return [...days].toSorted(([a], [b]) => a.localeCompare(b)).map(([day, each]) => ({ day, count: each.count, groups: each.groups }));
    },
    async period(kind: PeriodKind, key: string) {
      return periods.find((record) => record.kind === kind && record.key === key);
    },
    async periodLines(kind: PeriodKind, from: string, to: string): Promise<readonly PeriodLine[]> {
      return periods
        .filter((record) => record.kind === kind && record.key >= from && record.key <= to)
        .toSorted((a, b) => a.key.localeCompare(b.key))
        .map((record) => ({ kind, key: record.key, at: record.at, stale: record.stale === true }));
    },
  };
}
