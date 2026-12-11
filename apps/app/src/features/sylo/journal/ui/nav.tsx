/**
 * Where the person is in the Journal: a range (day, week, month, year) around a day, with an hour or a group picked in a chart and, when a row was opened,
 * its record. One small piece of state shared by the controls, the charts and the lists through a context, so every part moves together.
 */
import { createContext, type ReactNode, useCallback, useContext, useMemo, useState } from "react";

import { canGoLater, type Range, startOf, stepped } from "../items/span";

export type Opened = { readonly day: string; readonly id: string };

export type Nav = {
  range: Range;
  /** Any day inside the span shown: the span is worked out from it. */
  day: string;
  today: string;
  /** An hour picked in the Day chart. */
  hour: number | undefined;
  /** A group lit in the legend. */
  solo: string | undefined;
  /** The item whose record is open. */
  opened: Opened | undefined;
  canLater: boolean;
  setRange: (range: Range) => void;
  /** Zoom: show `range` around `day`. */
  go: (range: Range, day: string) => void;
  step: (dir: 1 | -1) => void;
  goToday: () => void;
  setHour: (hour: number | undefined) => void;
  setSolo: (solo: string | undefined) => void;
  open: (item: Opened | undefined) => void;
};

const NavCtx = createContext<Nav | null>(null);
export const useNav = (): Nav => {
  const nav = useContext(NavCtx);
  if (nav === null) throw new Error("useNav outside the Journal");
  return nav;
};

export type NavStart = { range?: Range; day?: string; hour?: number; solo?: string; item?: string };

export function NavProvider({ today, start, children }: { today: string; start?: NavStart; children: ReactNode }) {
  const [range, setRangeState] = useState<Range>(start?.range ?? "day");
  // Today is followed, not copied: the person's day can change under the screen (the first read of it comes after the screen drew, midnight passes), and a
  // Journal that sat on Today stays on Today. A day is held only once one was picked, by a way down or a step back.
  const [picked, setDay] = useState<string | undefined>(start?.day);
  const day = picked ?? today;
  const [hour, setHour] = useState<number | undefined>(start?.hour);
  const [solo, setSolo] = useState<string | undefined>(start?.solo);
  const [opened, open] = useState<Opened | undefined>(start?.item === undefined ? undefined : { day: start.day ?? today, id: start.item });
  const reset = useCallback(() => {
    setHour(undefined);
    setSolo(undefined);
    open(undefined);
  }, []);
  const value = useMemo<Nav>(
    () => ({
      range,
      day,
      today,
      hour,
      solo,
      opened,
      canLater: canGoLater(range, day, today),
      setRange: (next) => {
        setRangeState(next);
        // the span around the same day; a span that would start after Today shows the one that holds it
        setDay((d) => (startOf(next, d ?? today) > today ? undefined : d));
        reset();
      },
      go: (next, d) => {
        setRangeState(next);
        setDay(d);
        reset();
      },
      step: (dir) => {
        setDay((d) => stepped(range, d, today, dir));
        reset();
      },
      goToday: () => {
        setDay(undefined);
        reset();
      },
      setHour,
      setSolo,
      open,
    }),
    [range, day, today, hour, solo, opened, reset],
  );
  return <NavCtx.Provider value={value}>{children}</NavCtx.Provider>;
}
