// The writer of the counts: the one object a place's `Services` hands the Sylo, which turns an event into a data point and writes it to Analytics Engine, our own
// host's store. It has no network of its own, never throws into the work it counts, and a place without the binding has none (`notHere`).
import { type CountContext, type CountEvent, encode, encodeDayRow } from "./events.ts";

/** What feature code sees of the counts: events in, nothing out. */
export interface Counts {
  record(event: CountEvent, context?: CountContext): void;
}

/** The dataset's side of the write, as Cloudflare's binding has it. */
export type CountsDataset = Pick<AnalyticsEngineDataset, "writeDataPoint">;

export function countsInto(dataset: CountsDataset): Counts {
  return {
    record(event, context) {
      const point = encode(event, context);
      if (point === undefined) {
        return;
      }
      try {
        dataset.writeDataPoint({ indexes: point.indexes, blobs: point.blobs, doubles: [...point.doubles] });
        // A closed day also leaves its row under the month's pseudonym; every other event has none.
        const row = encodeDayRow(event, context);
        if (row !== undefined) {
          dataset.writeDataPoint({ indexes: row.indexes, blobs: row.blobs, doubles: [...row.doubles] });
        }
      } catch {
        // A count lost is a count lost: the work it describes goes on.
      }
    },
  };
}
