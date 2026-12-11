/**
 * Where the person is, as their Sylo holds it for the routine that uses it (client protocol, rule 994): the words, and whether the network guessed them or the
 * person said them. One screen, two sources, as the routines are: a signed-in build reads the routine's listing and tells its Sylo through the chat; the
 * sample-data build keeps a place of its own for the Morning plan's sample.
 */
import type { ListedRoutine } from "@sylo/protocol/client/frames";
import { useState, useSyncExternalStore } from "react";

import { MOCK } from "@/api";
import { useSession } from "@/session/session";

export type ShownPlace = NonNullable<ListedRoutine["place"]>;

/** The place the page of `routine` shows, if the routine uses one, and how the person changes it: `undefined` says go back to the network's guess. */
export interface PlaceSource {
  readonly place: ShownPlace | undefined;
  tell(text: string | undefined): void;
}

const NO_STORE = (): (() => void) => () => undefined;

function useLivePlace(routine: string): PlaceSource {
  const chat = useSession((s) => s.chat);
  const place = useSyncExternalStore(
    chat?.subscribe ?? NO_STORE,
    () => chat?.getSnapshot().routines?.routines.find((each) => each.routine === routine)?.place,
    () => undefined,
  );
  return { place, tell: (text) => chat?.setPlace(text) };
}

const SAMPLE_NETWORK: ShownPlace = { text: "Oakland, California, United States", by: "network" };

function useSamplePlace(routine: string): PlaceSource {
  const [own, setOwn] = useState<string | undefined>(undefined);
  if (routine !== "sample-routine-plan") {
    return { place: undefined, tell: () => undefined };
  }
  return { place: own === undefined ? SAMPLE_NETWORK : { text: own, by: "you" }, tell: setOwn };
}

export const usePlaceSource: (routine: string) => PlaceSource = MOCK ? useSamplePlace : useLivePlace;
