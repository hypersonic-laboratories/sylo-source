// When a pay request reached this device and when its sheet was wanted, shown and left, for the client log (`pay.sheet` lines): the time from the edge's offer to
// the sheet is the sum of these hops, and the log has to say which one is slow (owner-pay-7: 2 of 4 timed runs within 5 s, one of 21 s). In memory, content-free:
// request ids, counts and times only.

import { appLog, type LogFields } from "../diagnostics/app-log.ts";

interface Mark {
  readonly asked: number;
  readonly at: number;
}

const received = new Map<string, Mark>();
/** Most requests kept: a phone sees a handful a day. */
const KEEP = 16;

let now: () => number = Date.now;

export const paySheetClock = {
  /** The request (asked `asked` times) reached this device. */
  received(requestId: string, asked: number): void {
    received.set(requestId, { asked, at: now() });
    if (received.size > KEEP) {
      const oldest = received.keys().next();
      if (!oldest.done) {
        received.delete(oldest.value);
      }
    }
  },
  /** Ms since the request reached this device (the latest asking of it); undefined when this device never heard it. */
  since(requestId: string): number | undefined {
    const mark = received.get(requestId);
    return mark === undefined ? undefined : now() - mark.at;
  },
  /** For tests: the clock, and a clean slate. */
  reset(clock: () => number = Date.now): void {
    now = clock;
    received.clear();
  },
};

/**
 * One line of the sheet's timing: in the client log (`pay.sheet`) and on the console (`SYLO_PAYSHEET`, tag ReactNativeJS in logcat), as the app's other timing marks are
 * (core/perf/marks.ts), so a phone harness reads the hops to the millisecond without opening the app's screens. Content-free by the log's field rule.
 */
export function sheetLog(fields: LogFields): void {
  appLog.record("pay.sheet", fields);
  const words = Object.entries(fields)
    .filter(([, value]) => value !== undefined)
    .map(([key, value]) => `${key}=${value}`)
    .join(" ");
  // biome-ignore lint/suspicious/noConsole: the phone harness reads these from logcat
  console.log(`SYLO_PAYSHEET ${Date.now()} ${words}`);
}
