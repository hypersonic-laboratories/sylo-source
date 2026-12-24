/**
 * What was sent, as the report sheet has it (the people spec, rules 6 and 49; client protocol, rule 1174): read when the reporter turns it on, shown to them, and gone
 * when they turn it off. In memory alone, for as long as the sheet is up.
 */
import { createStore, type StoreApi } from "zustand/vanilla";
import type { ItemsRead, ReportItem } from "@/core/people/report-items";

export interface ReportItemsState {
  readonly on: boolean;
  /** Undefined while they are read. */
  readonly read: ItemsRead | undefined;
  turn(on: boolean): void;
  again(): void;
}

export function createReportItems(load: () => Promise<ItemsRead>): StoreApi<ReportItemsState> {
  // a read that ends after the switch was turned off, or after another began, is let go
  let asked = 0;
  return createStore<ReportItemsState>()((set) => {
    const read = () => {
      asked += 1;
      const mine = asked;
      set({ on: true, read: undefined });
      void load()
        .catch((): ItemsRead => ({ ok: false }))
        .then((items) => {
          if (mine === asked) {
            set({ read: items });
          }
        });
    };
    return {
      on: false,
      read: undefined,
      turn: (on) => {
        if (on) {
          return read();
        }
        asked += 1;
        set({ on: false, read: undefined });
      },
      again: read,
    };
  });
}

/** What goes with the report as it stands: the items on screen, and none while they are read, where they can't be, or with the switch off. */
export function itemsToSend({ on, read }: Pick<ReportItemsState, "on" | "read">): readonly ReportItem[] | undefined {
  return on && read?.ok === true ? read.items : undefined;
}
