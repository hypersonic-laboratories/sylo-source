/**
 * The signed-in build's Unlock Log, for the designed screen: the log's core read from the session through its own hook
 * (core/unlock-log/use-unlock-log.ts), and what the screen holds between reads. Reading, checking and opening are the core's; nothing here
 * reaches past it.
 *
 *   const source = useLiveUnlockLog();             // the log as the core read it, and reading it again
 *   const screen = useLogScreen(source, { now });  // the view (./model.ts) and the screen's own controls
 *
 * - The core reads again every half minute while the screen is up. Entries that brings wait behind a count until the person shows them, so
 *   the list never moves under a reading eye; a read the person asked for shows what it brought at once.
 * - "Read again" is on its way until the core says the reading is done, however it went, and takes no second press meanwhile. Only a pull
 *   turns the pull's own spinner: on a phone that spinner moves the whole page down to show itself, which a press on "Read again" must not.
 * - Whenever the rows change place for any reason but a press on one of them (a read the person asked for landing, new entries shown, older
 *   ones added, the filter, a row's words changing), `listMovedAt` says when, so a press on a row can rest (features/chat/cards/rest.ts).
 */
import { useMemo, useRef, useState } from "react";

import type { UnlockLogSnapshot } from "@/core/unlock-log/unlock-log-core";
import { useUnlockLog } from "@/core/unlock-log/use-unlock-log";
import { useSession } from "@/session/session";

import { takesPress } from "../chat/cards/rest";
import { type Clock, type Filter, type LogView, logView, PAGE, shownThrough } from "./model";

/** What the designed screen draws from, whoever fills it. */
export interface UnlockLogSource {
  /** The log as the core read it: its status, its entries newest first, its checks, and when it was last read. */
  readonly log: UnlockLogSnapshot;
  /** Reads what is new now. Settles when the reading is done, whether or not it reached the backend. */
  refresh(): Promise<void>;
  /** Sets aside, on this device, the checkpoints of the key a fork names, as the person asked, and reads again; whether they are. */
  setAside(key: string): Promise<boolean>;
}

export function useLiveUnlockLog(): UnlockLogSource {
  const core = useSession((s) => s.unlockLog);
  const log = useUnlockLog(core);
  return useMemo(() => ({ log, refresh: log.refresh, setAside: log.setAside }), [log]);
}

export interface LogScreen {
  readonly view: LogView;
  /** A read the person asked for is on its way. */
  readonly isAsking: boolean;
  /** That read was asked for by pulling the page down: the pull's own spinner turns for it, and for no other read. */
  readonly isPulling: boolean;
  /** When the rows last changed place by something other than a press on one of them; undefined before the first draw. */
  readonly listMovedAt: number | undefined;
  /** Reads again because the person asked ("Read again", or a pull); settles when the reading is done. */
  ask(by?: "pull"): Promise<void>;
  /** The key a fork names is being set aside, and the last try at it didn't take. */
  readonly isSettingAside: boolean;
  readonly didSetAsideFail: boolean;
  /** Sets aside the checkpoints of the key the fork on screen names, and shows what the log then holds; nothing where the view offers it for none. */
  setAside(): Promise<void>;
  /** Shows the entries that arrived while the list was being read. */
  showNew(): void;
  showOlder(): void;
  /** Only the suspect entries, or all of them. The second tap of a double tap changes nothing: the control that set it unsets it, in place. */
  setFilter(filter: Filter): void;
}

/** What decides where each row sits: which rows are drawn, in which order, and the words that set each one's height. */
function placesOf(view: LogView): string {
  if (view.kind !== "log") {
    return view.kind;
  }
  const rows = view.days.flatMap((day) => day.rows.map((row) => [row.seq, row.what, row.who, row.detail ?? "", ...row.suspect].join("\u0001")));
  return [view.filter, ...rows].join("\u0002");
}

/** The screen over a source: the same for the signed-in build and the sample one. */
export function useLogScreen(source: UnlockLogSource, clock: Clock): LogScreen {
  const { log } = source;
  const [isAsking, setAsking] = useState(false);
  const [isPulling, setPulling] = useState(false);
  const [held, setHeld] = useState<number | undefined>(undefined);
  const [shown, setShown] = useState(PAGE);
  const [filter, setFilterTo] = useState<Filter>("all");
  const [aside, setAside] = useState<"idle" | "going" | "failed">("idle");
  const asking = useRef<Promise<void> | undefined>(undefined);
  const filteredAt = useRef<number | undefined>(undefined);
  const places = useRef<{ readonly drawn: string; readonly movedAt: number | undefined } | undefined>(undefined);
  // settled as the log is drawn, so an entry is never shown for a frame and then taken back behind the count
  const through = shownThrough(held, log, isAsking);
  if (through !== held) setHeld(through);
  const { now, zone, locale } = clock;
  const view = useMemo(
    () => logView(log, { through, shown, filter }, { now, ...(zone === undefined ? {} : { zone }), ...(locale === undefined ? {} : { locale }) }),
    [log, through, shown, filter, now, zone, locale],
  );
  // "only the suspect ones" ends when no entry is suspect any more, or the log isn't shown: it never comes back by itself with a later entry
  if (filter === "suspect" && (view.kind !== "log" || view.filter === "all")) setFilterTo("all");
  // noted as the rows are drawn, so a press that follows this draw already knows of it
  const drawn = useMemo(() => placesOf(view), [view]);
  if (places.current?.drawn !== drawn) {
    places.current = { drawn, movedAt: places.current === undefined ? undefined : Date.now() };
  }
  return {
    view,
    isAsking,
    isPulling,
    listMovedAt: places.current.movedAt,
    ask: (by) => {
      if (by === "pull") setPulling(true);
      if (asking.current !== undefined) return asking.current;
      setAsking(true);
      const reading = source
        .refresh()
        .catch(() => undefined)
        .then(() => {
          asking.current = undefined;
          setAsking(false);
          setPulling(false);
          // what this read brought is what the person asked for: the next draw shows all of it
          setHeld(undefined);
        });
      asking.current = reading;
      return reading;
    },
    isSettingAside: aside === "going",
    didSetAsideFail: aside === "failed",
    setAside: async () => {
      const key = view.kind === "log" ? view.summary.fork?.setAside?.key : undefined;
      if (key === undefined || aside === "going") return;
      setAside("going");
      const isAside = await source.setAside(key).catch(() => false);
      setAside(isAside ? "idle" : "failed");
    },
    showNew: () => setHeld(undefined),
    showOlder: () => setShown((before) => before + PAGE),
    setFilter: (next) => {
      const now = Date.now();
      if (next === filter || !takesPress(filteredAt.current, now)) return;
      filteredAt.current = now;
      setFilterTo(next);
      setShown(PAGE);
    },
  };
}
