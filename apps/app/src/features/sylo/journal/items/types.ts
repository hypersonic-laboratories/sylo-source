/**
 * What the Journal view holds of one person's days and periods, as the wire gave them (client protocol, rules 1046 to 1050): a day's items with its summary
 * and what is still going, and a week, month or year with its summary, the days that held something and the next span down. Items are the person's own
 * words: they live in this store, in the sealed cache and nowhere else.
 */
import type {
  DayCount,
  ItemGroup,
  JournalItemWire,
  LiveLine,
  PeriodKind,
  PeriodPart,
  PeriodState,
  PeriodSummaryWire,
} from "@sylo/protocol/client/journal-items";

import type { JournalWhy } from "../types";

export type { DayCount, ItemGroup, JournalItemWire, LiveLine, PeriodKind, PeriodPart, PeriodState, PeriodSummaryWire };

/** A day as the view holds it: the items read so far, oldest first. */
export type DayData = {
  readonly day: string;
  readonly items: readonly JournalItemWire[];
  /** The day holds more items than were read. */
  readonly more: boolean;
  readonly summary?: PeriodSummaryWire;
  /** What is still going, for Today. */
  readonly live: readonly LiveLine[];
  /** When this device read it. */
  readonly at: number;
};

/** A week, month or year as the view holds it. */
export type PeriodData = {
  readonly kind: Exclude<PeriodKind, "day">;
  readonly key: string;
  readonly state: PeriodState;
  readonly summary?: PeriodSummaryWire;
  readonly days: readonly DayCount[];
  readonly parts: readonly PeriodPart[];
  readonly at: number;
};

export type DayPage = {
  readonly items: readonly JournalItemWire[];
  readonly more: boolean;
  readonly summary?: PeriodSummaryWire;
  readonly live: readonly LiveLine[];
};
export type PeriodPage = Omit<PeriodData, "at">;

/** Days and periods that changed on your Sylo's side (rule 1049): the view reads them again if it holds them. */
export type Changed = { readonly days: readonly string[]; readonly periods: readonly { readonly kind: Exclude<PeriodKind, "day">; readonly key: string }[] };

/** Where the Journal's items come from: the live frames, or the sample. Reads reject with a `JournalRefusal`. */
export type ItemsSource = {
  day: (day: string, after?: number) => Promise<DayPage>;
  period: (kind: Exclude<PeriodKind, "day">, key: string) => Promise<PeriodPage>;
  /** The person's own day as the connection last said it, where it has. */
  today?: () => string | undefined;
  /** Told when items or summaries changed, and when the connection opens again. Returns what stops listening. */
  changed: (on: (change: Changed | "open") => void) => () => void;
};

/** How a key of the store names a period. */
export const periodSlot = (kind: PeriodKind, key: string): string => `${kind}:${key}`;

export type { JournalWhy };
