/**
 * Dev, in the sample-data build: the sticker book's introduction on the guide (`/guide?intro=1`, with any of the guide's states). The
 * pretend sticker book (features/stickers/pretend) stands in for your Sylo's: it opens not yet introduced, holding the stickers onboarding
 * earned before the guide (It has a name, Safe keeping) unseen, and earns as the guide's tasks are done, as your Sylo would: Plugged in and
 * Gmail once the email is connected, Moved in once an import brought notes in. The celebration follows that book as it follows the live
 * one, so what plays is the real order: nothing before connect or import, the introduction then, after the globe being born where an
 * import owes one.
 *
 *   /guide?state=start&intro=1      nothing yet: press Connect (or Import) and the introduction follows
 *   /guide?state=connected&intro=1  connected as it opens: the introduction plays at once
 *   /guide?state=born-few&intro=1   an import that files people: the globe is born first, the sticker after
 */
import { useEffect, useRef } from "react";

import { loadDevStickers } from "@/features/stickers/build";
import { pretendEarn } from "@/features/stickers/pretend";
import { useOnboarding } from "@/state/onboarding";

import { cameIn, type GuideRecord } from "./tasks";

export function useDevIntro(enabled: boolean, record: GuideRecord) {
  const started = useRef(false);
  useEffect(() => {
    if (!enabled || started.current) return;
    started.current = true;
    // a book not introduced, with what onboarding earned before the guide in it, unseen (a beat apart, as they were earned)
    loadDevStickers("empty");
    pretendEarn(["hello-named", "hello-kept-words"], useOnboarding.getState().species, Date.now() - 60_000);
  }, [enabled]);
  const connected = record.connect === "connected";
  const imported = cameIn(record) !== undefined;
  // read again from the store: a dev state sets the record in a layout effect, after the render that saw the record kept from before
  useEffect(() => {
    if (enabled && connected && useOnboarding.getState().guide?.connect === "connected")
      pretendEarn(["hello-connected", "link-gmail"], useOnboarding.getState().species);
  }, [enabled, connected]);
  useEffect(() => {
    if (enabled && imported && cameIn(useOnboarding.getState().guide) !== undefined) pretendEarn(["hello-imported"], useOnboarding.getState().species);
  }, [enabled, imported]);
}
