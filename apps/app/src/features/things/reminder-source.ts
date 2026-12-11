/** The reminders this device holds, among whichever source the Tasks list has (./reminder-join.ts). */
import { useEffect, useMemo, useState } from "react";

import { withReminders } from "./reminder-join";
import { useReminders } from "./reminder-store";
import { deviceZone } from "./reminders";
import type { ThingsSource } from "./shape";
import { clockNow, MINUTE } from "./time";

const DOES = { cancel: (id: string) => useReminders.getState().cancel(id) };

/** The clock to the minute while `on` (a render in the same minute reads the same value), and left alone otherwise: a screen with no reminders is not woken every minute. */
function useMinuteWhile(on: boolean): number {
  const [ticks, tick] = useState(0);
  useEffect(() => {
    if (!on) return;
    const t = setTimeout(() => tick(ticks + 1), MINUTE - (clockNow() % MINUTE) + 50);
    return () => clearTimeout(t);
  }, [on, ticks]);
  return clockNow() - (clockNow() % MINUTE);
}

/** `source` with the reminders this device holds; their words ("Today 6:00 PM") are read against the clock of the minute. */
export function useWithReminders(source: ThingsSource): ThingsSource {
  const list = useReminders((s) => s.list);
  const gone = useReminders((s) => s.gone);
  const canCancel = useReminders((s) => s.canCancel);
  const now = useMinuteWhile(list !== null && list.length > 0);
  return useMemo(() => withReminders(source, list, gone, now, deviceZone(), { ...DOES, canCancel }), [source, list, gone, now, canCancel]);
}
