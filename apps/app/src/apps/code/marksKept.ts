/** What the person marked is kept in the app's sealed cache (core/cache): wiped with it at sign-out. Apart from ./marks.ts so the store and its tests need no native storage. */
import { dropCached, keepInCache, onCacheOpen, readCached, writeCached } from "@/core/cache/cache";

import { ARCHIVE_SLOT, bounded, fromArchive, isKeptArchive, isKeptMarks, type KeptMarks, MARKS_SLOT, useMarks } from "./marks";

const VERSION = 1;

/** Keeps the store in its slot: merged under anything marked since the cache opened, written a moment after each change; the old archive's slot is read into it once. */
export function keepMarks(): () => void {
  // the same object while `marks` stands, so opening or closing the fold writes nothing
  let last: { readonly of: KeptMarks["marks"]; readonly value: KeptMarks } | undefined;
  const stop = keepInCache(useMarks, MARKS_SLOT, {
    renamedFrom: "remote-marks",
    pick: (state): KeptMarks => {
      if (last?.of !== state.marks) last = { of: state.marks, value: { v: VERSION, marks: state.marks } };
      return last.value;
    },
    isValue: isKeptMarks,
    restore: (kept) => useMarks.setState((s) => ({ marks: bounded({ ...kept.marks, ...s.marks }) })),
    hasLive: () => false,
  });
  // sessions put away before names and deletes existed: they stay away, and the old slot goes
  const stopMigrating = onCacheOpen(() => {
    const old = readCached(ARCHIVE_SLOT, isKeptArchive);
    if (old === undefined) return;
    useMarks.setState((s) => ({ marks: fromArchive(old, s.marks) }));
    // written now, not a moment later: the old slot goes only once its sessions are safe in the new one
    if (writeCached(MARKS_SLOT, { v: VERSION, marks: useMarks.getState().marks })) dropCached(ARCHIVE_SLOT);
  });
  return () => {
    stop();
    stopMigrating();
  };
}
