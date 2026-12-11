/**
 * Notices that an open app's day has turned over. An app asks `sylo.context()` for the person's day once, when it starts, and has no way to hear that midnight passed, so a screen left open
 * keeps showing yesterday. This reads the same answer (the pod's person zone, the one source of the day for chat, server functions and apps) and tells the host to draw the app again when the
 * day in it changes: at the zone's next midnight, and when the app comes back to the foreground.
 *
 *   const stop = watchDay({ read, now, onChange, onForeground });
 */

export interface DayContext {
  readonly timeZone: string;
  readonly today: string;
}

export interface DayWatch {
  /** The pod's answer to `context`; a read that fails is skipped. */
  readonly read: () => Promise<unknown>;
  readonly now: () => number;
  /** The day an open app was started with changed. */
  readonly onChange: () => void;
  /** Subscribes to the app coming back to the foreground (the page visible, the application active); returns the unsubscribe. */
  readonly onForeground?: (listener: () => void) => () => void;
}

const MAX_WAIT_MS = 60 * 60 * 1000;
const MIN_WAIT_MS = 1000;

/** Milliseconds from `now` to the next midnight in `zone`; a zone the runtime does not know counts as UTC. */
export function msToMidnight(now: number, zone: string): number {
  const at = (timeZone: string) =>
    new Intl.DateTimeFormat("en-GB", { timeZone, hourCycle: "h23", hour: "2-digit", minute: "2-digit", second: "2-digit" }).formatToParts(now);
  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = at(zone);
  } catch {
    parts = at("UTC");
  }
  const of = (type: string) => Number(parts.find((part) => part.type === type)?.value ?? 0);
  const into = ((of("hour") * 60 + of("minute")) * 60 + of("second")) * 1000 + (((now % 1000) + 1000) % 1000);
  return 24 * 60 * 60 * 1000 - into;
}

const readContext = (value: unknown): DayContext | undefined => {
  if (typeof value !== "object" || value === null) return undefined;
  const { timeZone, today } = value as { timeZone?: unknown; today?: unknown };
  return typeof today === "string" && /^\d{4}-\d{2}-\d{2}$/u.test(today) ? { today, timeZone: typeof timeZone === "string" ? timeZone : "UTC" } : undefined;
};

/** Starts watching; returns the function that stops it. */
export function watchDay(watch: DayWatch): () => void {
  let stopped = false;
  let kept: DayContext | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let busy = false;
  const arm = (): void => {
    if (stopped) return;
    if (timer !== undefined) clearTimeout(timer);
    const wait = kept === undefined ? MAX_WAIT_MS : Math.min(MAX_WAIT_MS, Math.max(MIN_WAIT_MS, msToMidnight(watch.now(), kept.timeZone) + 500));
    timer = setTimeout(() => void look(), wait);
  };
  const look = async (): Promise<void> => {
    if (busy || stopped) return;
    busy = true;
    try {
      const now = readContext(await watch.read());
      if (stopped || now === undefined) return;
      const before = kept;
      kept = now;
      if (before !== undefined && before.today !== now.today) watch.onChange();
    } catch {
      // a failed read is looked at again at the next wait
    } finally {
      busy = false;
      arm();
    }
  };
  void look();
  const off = watch.onForeground?.(() => void look());
  return () => {
    stopped = true;
    if (timer !== undefined) clearTimeout(timer);
    off?.();
  };
}
