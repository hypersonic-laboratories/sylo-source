/**
 * SessionBridge: what the root layout draws of the session, which is little. The session itself (what the device kept, the tokens, the chat, every
 * core and link) is held by the session owner (./owner.ts), started once per process, so this component mounting again (Android bringing the task
 * back) starts nothing over. Here: the fonts the sign-in screens set their words in, the two notices the owner raises (an account deleted, a login the
 * browser would not promise to keep), where the routes are for a notification's tap, a profile your Sylo already holds, and onboarding's end.
 *
 * Mounted once, in the root layout, in every build that talks to a backend (never in the prototype's MOCK).
 */

import { useFonts } from "expo-font";
import { type Href, router, usePathname, useRootNavigationState } from "expo-router";
import { useEffect, useRef, useSyncExternalStore } from "react";
import { tapReadiness } from "@/core/notifications/tap-routing";
import type { KnownProfile } from "@/core/onboarding/profile";
import { FONT_FILES } from "@/core/theme/fonts";
import { markFontsReady } from "@/design/fontsReady";
import { heardHeldProfile, settleOver, useOnboardingOver } from "@/state/onboarding";
import { DeletedNotice } from "./DeletedNotice";
import { sessionOwner } from "./owner";
import { StorageNotice } from "./StorageNotice";
import { sessionPhase, useSession } from "./session";

export function SessionBridge() {
  // core's sign-in screens set their words in Inter; a face that fails to load falls back to the system's
  const [fontsLoaded, fontsError] = useFonts(FONT_FILES);
  // text that hugs its words measures again once the faces are in (design/fontsReady.ts)
  useEffect(() => {
    if (fontsLoaded || fontsError) markFontsReady();
  }, [fontsLoaded, fontsError]);
  const isDeletedNotice = useSyncExternalStore(sessionOwner.deletedNotice.subscribe, sessionOwner.deletedNotice.get);
  const isStorageNotice = useSyncExternalStore(sessionOwner.storageNotice.subscribe, sessionOwner.storageNotice.get);
  // the walk that decides where the app opens says when onboarding is over; a tap on a notification waits for it
  const over = useOnboardingOver();
  useTapReadiness(over);
  useHeldProfile(useSession((s) => s.profile));
  // the device's record of the end follows the walk (a returning sign-in can reach Chat without passing a step's Continue)
  useEffect(() => {
    if (over) settleOver();
  }, [over]);
  return (
    <>
      <DeletedNotice shown={isDeletedNotice} onDone={() => sessionOwner.deletedNotice.set(false)} />
      <StorageNotice shown={isStorageNotice} onDone={() => sessionOwner.storageNotice.set(false)} />
    </>
  );
}

/**
 * A name and character your Sylo already holds (a second device, a new install) are the person's: the app shows
 * them, and someone on the name or look step goes on past them, to wherever the walk goes next.
 */
function useHeldProfile(profile: KnownProfile | undefined) {
  // where the person is when it arrives: only the name and look steps move (state/onboarding.ts `heardHeldProfile`)
  const pathname = usePathname();
  const at = useRef(pathname);
  at.current = pathname;
  useEffect(() => {
    if (!profile?.isHeld) return;
    // held, a profile without the person's name says your Sylo holds none
    const route = heardHeldProfile({ name: profile.name, character: profile.character, personName: profile.personName ?? null }, at.current);
    if (route) router.replace(route as Href);
  }, [profile]);
}

/**
 * Where the routes are, for the owner's notification taps (core/notifications/tap-routing.ts): each opens once the session is read, the routes are up
 * past the entry and onboarding is over; never while the person is in onboarding.
 */
function useTapReadiness(over: boolean) {
  const sessionLoading = useSession((s) => sessionPhase(s) === "loading");
  const routesUp = useRootNavigationState()?.key !== undefined;
  const at = usePathname();
  const readiness = tapReadiness({ sessionLoading, routesUp, at, onboardingOver: over });
  useEffect(() => sessionOwner.taps.setReadiness(readiness), [readiness]);
}
