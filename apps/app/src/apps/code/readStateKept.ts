/** What the person has read is kept in the app's sealed cache (core/cache): wiped with it at sign-out. Apart from ./readState.ts so the store and its tests need no native storage. */
import { keepInCache } from "@/core/cache/cache";

import { boundedRead, isKeptRead, type KeptRead, useReadState } from "./readState";

/** The cache slot the read stamps lie in. */
export const READ_SLOT = "code-read";

/** Keeps the store in its slot: merged with anything read since the cache opened (latest wins, the earlier baseline), written a moment after each change. */
export function keepRead(): () => void {
  let last: { readonly read: KeptRead["read"]; readonly baseline: number; readonly value: KeptRead } | undefined;
  return keepInCache(useReadState, READ_SLOT, {
    renamedFrom: "remote-read",
    pick: (state): KeptRead => {
      if (last?.read !== state.read || last.baseline !== state.baseline) {
        last = { read: state.read, baseline: state.baseline, value: { v: 1, baseline: state.baseline, read: state.read } };
      }
      return last.value;
    },
    isValue: isKeptRead,
    restore: (kept) =>
      useReadState.setState((s) => {
        const read: Record<string, number> = { ...kept.read };
        for (const [key, at] of Object.entries(s.read)) read[key] = Math.max(read[key] ?? 0, at);
        const baseline = kept.baseline > 0 && s.baseline > 0 ? Math.min(kept.baseline, s.baseline) : kept.baseline || s.baseline;
        return { read: boundedRead(read), baseline };
      }),
    hasLive: () => false,
  });
}
