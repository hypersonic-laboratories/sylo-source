/**
 * Notices a change to an open app's own tables that its screen did not make (your Sylo logged a run in chat, a routine added a row), so the screen is drawn again from the saved data: an app
 * reads its tables when it starts and has no way to hear of a write made elsewhere. Each table is read every few seconds and the rows compared; a screen's own write is its own business and
 * only moves the baseline.
 *
 *   const stop = watchTables({ tables, read, wroteSince, onChange });
 */

export const WATCH_MS = 8000;

export interface TableWatch {
  readonly tables: readonly string[];
  /** The rows of one table as the pod holds them now; a read that fails is skipped. */
  readonly read: (table: string) => Promise<unknown>;
  /** How many writes the screen has made so far; a count that moved since the last look began means the change may be its own. */
  readonly writes: () => number;
  /** Something other than the screen changed the data. */
  readonly onChange: () => void;
  readonly everyMs?: number;
  /** Whether the app is being looked at now; a hidden one is not read. */
  readonly visible?: () => boolean;
}

/** Starts watching; returns the function that stops it. */
export function watchTables(watch: TableWatch): () => void {
  if (watch.tables.length === 0) return () => undefined;
  let last: string | undefined;
  let seen = watch.writes();
  let busy = false;
  let stopped = false;
  const look = async (): Promise<void> => {
    if (busy || stopped || watch.visible?.() === false) return;
    busy = true;
    const began = watch.writes();
    try {
      const rows = await Promise.all(watch.tables.map((table) => watch.read(table).then((value) => JSON.stringify(value ?? null))));
      const now = rows.join("\n");
      // a write made while the read was out is read as the screen's own, not as a change from outside
      const own = watch.writes() !== seen;
      seen = began;
      if (!stopped && last !== undefined && now !== last && !own) watch.onChange();
      last = now;
    } catch {
      // a failed read is looked at again next time
    } finally {
      busy = false;
    }
  };
  void look();
  const timer = setInterval(() => void look(), watch.everyMs ?? WATCH_MS);
  return () => {
    stopped = true;
    clearInterval(timer);
  };
}
