/**
 * The Sylo extension on this Mac, joining by itself: the window asks the app's host for the code the extension handed it and opens the approval
 * sheet for it (src/core/desktop/join-poll.ts). Runs for the life of the window in the desktop app, including while it is hidden in the menu bar
 * (the page keeps running). Never approves: the person's tap with their presence key does.
 */
import { type Href, router } from "expo-router";

import { startJoinPoll } from "@/core/desktop/join-poll";
import { noteWake } from "@/core/desktop/wake";
import { handOffCode, hasHandedCode, takeHandedCode } from "@/core/pairing/handoff";
import { placeForCode } from "@/core/pairing/open-approvers";
import { CHROME_HERE } from "@/features/chrome/here";
import { routeForCode, stageShown } from "@/features/chrome/model";
import { saidAdded } from "@/features/chrome/use-chrome";
import { useSession } from "@/session/session";
import { onboardingOver, useOnboarding } from "@/state/onboarding";

import { HANDS_HERE, hands } from "./store";

let poll: ReturnType<typeof startJoinPoll> | undefined;

/** Starts looking for the extension's code, once. Does nothing where there can be no hands. */
export function startJoinWatch(): void {
  if (!HANDS_HERE || poll) return;
  poll = startJoinPoll({
    hands,
    wake: noteWake,
    signedIn: () => useSession.getState().pairing?.backendToken !== undefined,
    place: placeForCode,
    hand: (code, computer) => handOffCode(code, { fromExtension: true, ...(computer === undefined ? {} : { computer }) }),
    hasHanded: hasHandedCode,
    dropHanded: () => void takeHandedCode(),
    // the pairing link's own route once the app is open; during setup the walk's Chrome page, which takes the code wherever the person was. A code
    // that comes is proof the extension is added, so that page is at its code stage (the person's "I added it" is not waited for)
    open: () => {
      const open = onboardingOver();
      const to = routeForCode(open, useOnboarding.getState().step, stageShown(), CHROME_HERE);
      // nowhere to show it yet: the code stays with the poll, which hands it over again until a place opens or it lapses
      if (to === null) throw new Error("no place for the code yet");
      if (!open) saidAdded();
      router.navigate(to as Href);
    },
  });
}
