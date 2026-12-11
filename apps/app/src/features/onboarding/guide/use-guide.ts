/**
 * The guide's hooks over the live sources: the connect screens' source (the person's real accounts, or the sample store in the
 * sample-data build) and Mepedia's import source, followed for every state they show (not only the ones React draws), and taken into
 * the device's record by ./record.
 *
 *   const connectors = useGuideConnectors();     // the connect core's state, followed: a connection made marks the task done
 *   const importing = useGuideImport(brings);    // Mepedia's import, followed: one that brought notes in is counted
 *   useGuideImport(brings, { leaves: true });    // the import page: and when it goes, however it was left, an ended import settled
 *   backToGuide();                               // from the import page: back to the guide
 */
import { type Href, router } from "expo-router";
import { useEffect, useSyncExternalStore } from "react";

import type { BringsSource, NotedImport } from "@/features/mepedia/noted/source";
import type { ConnectorsState } from "@/features/onboarding/connect/source";
import { useConnectorsSource, useConnectorsState } from "@/features/onboarding/connect/use-connectors";

import { followConnect, followImport, leaveImport, takeConnectors } from "./record";

/** The connect source's state, with each state it shows taken into the guide's record (a connection made, one that ended without). */
export function useGuideConnectors(): ConnectorsState {
  const source = useConnectorsSource();
  useEffect(() => {
    let following = false;
    const take = () => {
      const now = source.getState();
      following = followConnect(following, now);
      takeConnectors(now);
    };
    // what is there already (an email listed when the guide opens, a page that went out and came back): taken at once
    take();
    return source.subscribe(take);
  }, [source]);
  return useConnectorsState(source);
}

const NO_SOURCE = { subscribe: () => () => {}, getState: () => undefined };

/**
 * How Mepedia's import stands, with an import that brought notes in counted in the guide's record. Undefined where this build can't import.
 * `leaves` (the import page): when the page goes, however it was left (its own buttons, a swipe, Android's back, the browser's), an import
 * that ended is settled (./record `leaveImport`).
 */
export function useGuideImport(brings: BringsSource | undefined, { leaves = false }: { leaves?: boolean } = {}): NotedImport | undefined {
  useEffect(() => {
    if (brings === undefined) return;
    const take = () => followImport(brings);
    take();
    const stop = brings.subscribe(take);
    return () => {
      stop();
      if (leaves) leaveImport(brings);
    };
  }, [brings, leaves]);
  const from = brings ?? NO_SOURCE;
  return useSyncExternalStore(from.subscribe, () => from.getState()?.importing);
}

/**
 * Back to the guide from the import page (its back button, its done state's way back): the page goes, and an import that ended is settled
 * as it does (`useGuideImport`'s `leaves`), so a swipe or a system back settles it the same way. The page keeps its done state as it leaves.
 */
export function backToGuide(): void {
  if (router.canGoBack()) router.back();
  else router.replace("/guide" as Href);
}
