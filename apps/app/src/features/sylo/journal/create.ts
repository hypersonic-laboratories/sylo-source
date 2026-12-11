/**
 * The Journal store's body, made over a source and a clock so it is tested without a screen (./store.ts makes the one the app reads).
 *
 * It asks for the first page when Your Sylo opens and again when it opens a second time, the next page when the end of the list comes within a
 * screen, a day's entries when the day opens, and the first page again whenever a connection says its journal's counts (a gap in the live
 * entries may have passed). A read that fails says why in `failed`, `moreFailed` or `dayFailed` and changes nothing else: the list held stays
 * as it was, and asking again is the screen's.
 */
import { create } from "zustand";

import {
  dayKey,
  initial,
  type JournalState,
  nextCursor,
  toggled,
  wantsEntries,
  withDayEntries,
  withFirstPage,
  withLiveEntry,
  withPage,
  withSummary,
} from "./model";
import { type JournalSource, type JournalWhy, whyOf } from "./types";

export type JournalStore = JournalState & {
  /** The first page is on its way / the next is. */
  loading: boolean;
  /** Days whose entries are on their way. */
  fetching: readonly string[];
  /** Why the first page didn't come, or null. */
  failed: JournalWhy | null;
  /** Why the next page didn't come, or null. */
  moreFailed: JournalWhy | null;
  /** Why a day's entries didn't come, by day. */
  dayFailed: Readonly<Record<string, JournalWhy>>;
  /** The list is what your Sylo's last read found (not the days kept from the last launch): only such a list is kept for the next one (./cached.ts). */
  live: boolean;
  /** The session ended: nothing of this person's stays. */
  reset: () => void;
  load: () => Promise<void>;
  loadMore: () => Promise<void>;
  /** The next entries of a day that holds more than it has read. */
  moreOfDay: (day: string) => Promise<void>;
  toggle: (day: string) => void;
  /** A day's entries again after they didn't come. */
  retryDay: (day: string) => void;
  listen: () => () => void;
};

export function createJournal(source: () => JournalSource, now: () => number) {
  return create<JournalStore>()((set, get) => {
    /** Fetch every open day that has no entries yet, once each. */
    const fetchOpen = () => {
      const s = get();
      for (const day of wantsEntries(s).filter((d) => !s.fetching.includes(d) && s.dayFailed[d] === undefined)) {
        set((x) => ({ fetching: [...x.fetching, day] }));
        void source()
          .day(day)
          .then(
            (r) => set((x) => ({ ...withDayEntries(x, day, r.entries, r.more), fetching: x.fetching.filter((d) => d !== day) })),
            (error: unknown) => set((x) => ({ fetching: x.fetching.filter((d) => d !== day), dayFailed: { ...x.dayFailed, [day]: whyOf(error) } })),
          );
      }
    };
    const today = () => source().today?.() ?? dayKey(now());
    /** The first page over the list held; a failure leaves the list as it was. */
    const refresh = async (day?: string) => {
      try {
        const page = await source().list();
        set((x) => ({ ...withFirstPage(x, page.days, page.more), failed: null, live: true, today: day ?? today() }));
        fetchOpen();
      } catch {
        // the list held is as good as it was; the next sync or visit reads again
      }
    };
    return {
      ...initial(dayKey(now())),
      loading: false,
      fetching: [],
      failed: null,
      moreFailed: null,
      dayFailed: {},
      live: false,
      reset: () => set({ ...initial(dayKey(now())), loading: false, fetching: [], failed: null, moreFailed: null, dayFailed: {}, live: false }),
      load: async () => {
        if (get().loading) return;
        if (get().days.length) return refresh();
        set({ loading: true, failed: null, today: today() });
        try {
          const page = await source().list();
          set((x) => ({ ...withFirstPage(x, page.days, page.more), loading: false, live: true, today: today() }));
          fetchOpen();
        } catch (error) {
          set({ loading: false, failed: whyOf(error) });
        }
      },
      loadMore: async () => {
        const before = nextCursor(get());
        if (!before || get().loading) return;
        set({ loading: true, moreFailed: null });
        try {
          const page = await source().list(before);
          set((x) => ({ ...withPage(x, page.days, page.more), loading: false }));
          fetchOpen();
        } catch (error) {
          set({ loading: false, moreFailed: whyOf(error) });
        }
      },
      moreOfDay: async (day) => {
        const d = get().days.find((each) => each.day === day);
        const before = d?.entries?.at(-1)?.id;
        if (!d?.moreEntries || before === undefined || get().fetching.includes(day)) return;
        set((x) => ({ fetching: [...x.fetching, day] }));
        try {
          const r = await source().day(day, before);
          set((x) => ({ ...withDayEntries(x, day, r.entries, r.more), fetching: x.fetching.filter((each) => each !== day) }));
        } catch (error) {
          set((x) => ({ fetching: x.fetching.filter((each) => each !== day), dayFailed: { ...x.dayFailed, [day]: whyOf(error) } }));
        }
      },
      toggle: (day) => {
        set((x) => toggled(x, day));
        fetchOpen();
      },
      retryDay: (day) => {
        set((x) => {
          const { [day]: _gone, ...rest } = x.dayFailed;
          return { dayFailed: rest };
        });
        fetchOpen();
      },
      listen: () => {
        // The sync a source tells at once, as it is listened to, is the one the first read is already answering.
        let listening = true;
        const stop = source().live({
          entry: (entry) => set((x) => withLiveEntry(x, entry)),
          summary: (day, summary, at) => set((x) => withSummary(x, day, summary, at)),
          synced: (day) => {
            if (listening) return;
            set({ today: day });
            const s = get();
            if (s.failed) void s.load();
            else if (s.days.length && !s.loading) void refresh(day);
          },
        });
        listening = false;
        return stop;
      },
    };
  });
}
