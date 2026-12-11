/**
 * The import going on now, as the bar and the Import in progress view read it: the desk's imports, the reading of each source, the run's
 * percent, the facts kept so far (the notes list) and the pages they make (the pages), put together by ./live-view.
 *
 *   const live = useImportLive();   // ImportLive | undefined
 *
 * What the person lets go of is kept for the session (a bar that said "done" goes when it is let go; the next import is a new one).
 */
import { useEffect, useState, useSyncExternalStore } from "react";

import { fromOrigin } from "@/features/chat/paste/import-words";
import { importDesk, importReadings } from "@/features/chat/paste/paste-link";
import { useRuns } from "@/features/things/run-link";
import { clockNow } from "@/features/things/time";

import { useHeldLines } from "../noted/use-held";
import { useMepediaSource } from "../noted/use-noted";
import { useCountedPages } from "../pages/use-counted";
import { useSourcesState, useWatchSources } from "../sources/use-sources";
import { type ImportLive, liveView } from "./live-view";
import { runOf } from "./run-progress";

const gone = new Set<string>();
const goneListeners = new Set<() => void>();
let goneSnapshot: ReadonlySet<string> = new Set();

/** The person let go of a finished import's bar. */
export function dismissImport(source: string): void {
  gone.add(source);
  goneSnapshot = new Set(gone);
  for (const listener of [...goneListeners]) listener();
}

const subscribeGone = (listener: () => void) => {
  goneListeners.add(listener);
  return () => goneListeners.delete(listener);
};

/** The sources seen reading that this session did not start: the bar keeps them until they are let go of, so one ends in a receipt like any other. */
const adopted = new Set<string>();
function adopt(active: readonly (readonly [string, unknown])[]): readonly string[] {
  for (const [source] of active) adopted.add(source);
  return [...adopted];
}

/** The sources already reading when an import was first seen sending (by its id): a reading begun later is its own, one going before is not (./live-view `before`). */
const readingBeforeSend = new Map<string, ReadonlySet<string>>();
function noteSends(
  imports: readonly { readonly importId: string; readonly status: string }[],
  active: readonly (readonly [string, { readonly state: string }])[],
): ReadonlyMap<string, ReadonlySet<string>> {
  for (const each of imports) {
    if (each.status === "sending" && !readingBeforeSend.has(each.importId)) {
      readingBeforeSend.set(each.importId, new Set(active.flatMap(([source, reading]) => (reading.state === "reading" ? [source] : []))));
    }
  }
  return readingBeforeSend;
}

/** Whether there is an import to say anything of: the desk is sending, a made one's reading is known and not let go of, or a reading is going that this session did not start. Cheap: no notes, no pages. */
export function useImportCandidate(): boolean {
  const desk = useSyncExternalStore(importDesk.subscribe, importDesk.getState, importDesk.getState);
  const active = useSyncExternalStore(importReadings.subscribe, importReadings.reading, importReadings.reading);
  const dismissed = useSyncExternalStore(
    subscribeGone,
    () => goneSnapshot,
    () => goneSnapshot,
  );
  const kept = adopt(active);
  return (
    kept.some((source) => importReadings.get(source) !== undefined && (importReadings.get(source)?.state === "reading" || !dismissed.has(source))) ||
    desk.imports.some(
      (each) =>
        each.status === "sending" ||
        (each.status === "made" &&
          each.source !== undefined &&
          importReadings.get(each.source) !== undefined &&
          (importReadings.get(each.source)?.state === "reading" || !dismissed.has(each.source))),
    )
  );
}

/**
 * The import as the view reads it. With no `only`, the one going on now (or just finished and not let go of): what the bar and a fresh import's view
 * show. With `only`, that source's own record, going or done however long ago: what a source's address opens, so one import is one view.
 */
export function useImportLive(only?: string): ImportLive | undefined {
  const desk = useSyncExternalStore(importDesk.subscribe, importDesk.getState, importDesk.getState);
  const active = useSyncExternalStore(importReadings.subscribe, importReadings.reading, importReadings.reading);
  const dismissed = useSyncExternalStore(
    subscribeGone,
    () => goneSnapshot,
    () => goneSnapshot,
  );
  const source = useMepediaSource();
  const lines = useHeldLines(source.noted);
  const { pages } = useCountedPages(source);
  useWatchSources(only === undefined ? undefined : source.sources);
  const sources = useSourcesState(source.sources);
  // the source a record is asked for by name: from the list, or (past its first page) read whole once
  const standing = only === undefined ? undefined : sources.standing.get(only);
  const one =
    only === undefined ? undefined : (sources.sources.find((each) => each.source === only) ?? (standing?.kind === "read" ? standing.source : undefined));
  const wantsRead = only !== undefined && one === undefined && standing === undefined && (sources.status === "ready" || sources.status === "stale");
  useEffect(() => {
    if (wantsRead && only !== undefined) source.sources?.read(only);
  }, [wantsRead, only, source.sources]);
  useEffect(() => {
    if (only !== undefined) importReadings.want(only);
  }, [only]);
  // an import this device has just made: your Sylo is asked how it stands, so its view fills as the reading goes (the paste is no longer a page of its own that asks)
  const madeSources = desk.imports.flatMap((each) => (each.status === "made" && each.source !== undefined ? [each.source] : []));
  const madeKey = madeSources.join(",");
  useEffect(() => {
    for (const each of madeKey === "" ? [] : madeKey.split(",")) importReadings.want(each);
  }, [madeKey]);
  const running = useRuns((state) => state.book.going);
  // an import being forgotten, in its record or in the bar, says that alone (./live-view)
  const forgetting = sources.forgetting?.kind === "working" ? sources.forgetting.source : undefined;
  const now = clockNow();
  const view = liveView({
    imports: desk.imports,
    reading: (each) => importReadings.get(each),
    active,
    adopted: adopt(active),
    before: noteSends(desk.imports, active),
    percent: (each) => runOf(running, each)?.progress,
    lines,
    pages,
    now,
    dismissed,
    ...(only === undefined
      ? {}
      : {
          only,
          forgetting,
          // an import the list holds that has no extraction was never read here: it is shown as it stands, finished
          settled: (each: string) => one?.source === each && one.kind === "import" && one.extraction === undefined,
          fromOf: (each: string) => {
            const origin = one?.source === each ? one.from : undefined;
            return origin === undefined ? undefined : fromOrigin(origin);
          },
        }),
  });
  // nothing else changes while the next pages are waited for: look again every few seconds, so "gathering more" comes up on its own
  const writing = view?.phase === "writing";
  const [, tick] = useState(0);
  useEffect(() => {
    if (!writing) return;
    const id = setInterval(() => tick((n) => n + 1), 4000);
    return () => clearInterval(id);
  }, [writing]);
  return view;
}
