/**
 * Onboarding stack. Steps push with the platform transition and keep the back swipe (going back to
 * fix a number is normal). Signing in is the first screen (sample data: Phone -> Code), then Arrival fades in as the intro. Reduce Motion: cross-fade.
 * Consent (and its data page) -> the egg -> Make it yours -> Connect (email) -> Autonomy. The guide (its connect sheet, Mepedia's Import) is off the walk: only its dev states open it.
 * Every screen sets the canvas background so the push never shows a grey frame.
 * A step whose swipe back is off has no way back on Android's Back either (features/onboarding/no-way-back.tsx): it does the step's own Back, or nothing.
 */
import { type Href, Redirect, router, Stack, useGlobalSearchParams, useSegments } from "expo-router";
import { useEffect, useState } from "react";

import { MOCK } from "@/api/config";
import { useReducedMotion, useTheme } from "@/design";
import { openedByBack } from "@/features/onboarding/back-to";
import { HIDDEN_ONBOARDING_ROUTES, HIDDEN_WHERE_PAGES, SAMPLE_DEV_STATE_PAGES } from "@/features/onboarding/hidden";
import { NoWayBack } from "@/features/onboarding/no-way-back";
import { noteWalk, StepFade } from "@/features/onboarding/StepFade";
import { WindowDrag } from "@/features/onboarding/WindowDrag";
import { eggIsBehind, joinIsDue, pagesInView, walkIsBehind, whereIsBehind } from "@/features/onboarding/walk-behind";
import { movingFromSettings } from "@/features/onboarding/where/go";
import { useWideStep } from "@/features/onboarding/wide";
import { sessionPhase, useSession } from "@/session/session";
import { entryRoute, useOnboarding } from "@/state/onboarding";
import { detailOptions } from "@/ui/DetailSheet";

// `__DEV__` first, so Metro drops the samples from what ships (samples-not-shipped.guard.test.ts)
const keys = __DEV__ && MOCK ? (require("@/features/onboarding/keys/sample") as typeof import("@/features/onboarding/keys/sample")) : undefined;

export default function OnboardingLayout() {
  // the app that opens after this walk fades in on the web (features/onboarding/StepFade.tsx `AppArrival`)
  noteWalk();
  const { colors } = useTheme();
  const reduced = useReducedMotion();
  const wide = useWideStep();
  const onboarded = useOnboarding((s) => s.onboarded);
  const consentedAt = useOnboarding((s) => s.consentedAt);
  // a step this build doesn't have (release.ts: keys, kit, connect, autonomy) never opens by address:
  // signed in -> where the app opens (Chat, or Consent first), signed out -> the start
  const segments = useSegments() as string[];
  const here = segments.includes("(onboarding)") ? segments.slice(segments.indexOf("(onboarding)") + 1) : [];
  // the last pages seen hold while a redirect has drawn the stack away (features/onboarding/walk-behind.ts `pagesInView`)
  const [last, setLast] = useState<readonly string[]>(here);
  if (here.length > 0 && here.join("/") !== last.join("/")) setLast(here);
  const [page, subPage] = pagesInView(here, last);
  // what the egg was on this device as the page in view came into view (features/onboarding/walk-behind.ts `eggIsBehind`)
  const egg = useOnboarding((s) => s.egg);
  // and whether where your Sylo lives had been gone on from (walk-behind.ts `whereIsBehind`)
  const whereLeft = useOnboarding((s) => s.whereLeft);
  const [arrived, setArrived] = useState({ at: here.join("/"), egg, whereLeft });
  if (here.length > 0 && here.join("/") !== arrived.at) setArrived({ at: here.join("/"), egg, whereLeft });
  // a dev build on sample data opens the signed-in build's designed sign-in, Kit, Join and Keys by their dev states (`?state=`), on stand-ins
  const { state } = useGlobalSearchParams<{ state?: string }>();
  const devState =
    __DEV__ && MOCK && typeof state === "string" && (SAMPLE_DEV_STATE_PAGES.has(page ?? "") || (page === "keys" && keys?.isKeysDevState(state) === true));
  const isJoining = useSession((s) => sessionPhase(s) === "join");
  const opens = entryRoute({ onboarded, consentedAt });
  // this device was removed from the account, learnt on a later step: joining comes first again. The page in view is replaced with the stack still
  // drawn: a Redirect in the stack's place takes it from under that page, and the app then goes round its start with no end
  const isJoinDue = joinIsDue(page, isJoining, typeof state === "string");
  useEffect(() => {
    if (isJoinDue) router.replace(opens as Href);
  }, [isJoinDue, opens]);
  if (page && HIDDEN_ONBOARDING_ROUTES.has(page) && !devState) return <Redirect href={opens as Href} />;
  // the computer's setup pages, where the computer is Coming soon: a typed /where/setup lands where the walk is, never on a setup
  const wherePage = page === "where" ? subPage : undefined;
  if (wherePage && HIDDEN_WHERE_PAGES.has(wherePage)) return <Redirect href={opens as Href} />;
  // a step already walked, reached by the browser's Back: the app, not the step again (Android's stack no longer holds it)
  if (walkIsBehind(page, opens, typeof state === "string", movingFromSettings() ? "move" : "walk")) return <Redirect href={opens as Href} />;
  // the egg, gone on from, reached by the browser's Back from Make it yours: on to where the walk is (sample data keeps the prototype's walk back to it)
  if (!MOCK && eggIsBehind(page, arrived.egg, typeof state === "string")) return <Redirect href={opens as Href} />;
  // a setup page reached by the browser's Back after the step was settled: on to where the walk is, never the move run again
  if (!MOCK && whereIsBehind(page, arrived.whereLeft, movingFromSettings() ? "move" : "walk", typeof state === "string"))
    return <Redirect href={opens as Href} />;
  return (
    <>
      <Stack
        screenOptions={({ route }) => ({
          headerShown: false,
          contentStyle: { backgroundColor: colors.bg.canvas },
          animation: reduced ? "fade" : "default",
          gestureEnabled: true,
          // Back to a step that wasn't under this one (a relaunch opened it): it replaces it as Back does, not as a step going on (features/onboarding/back-to.ts)
          animationTypeForReplace: openedByBack(route.params) ? "pop" : "push",
        })}
        // a step with no swipe back has no way back on Android's Back either
        // and on the web, where the stack draws no transition, a step fades in as its phone twin does (features/onboarding/StepFade.tsx)
        screenLayout={({ options, children }) => (
          <NoWayBack held={options.gestureEnabled === false}>
            <StepFade animation={options.animation}>{children}</StepFade>
          </NoWayBack>
        )}
      >
        {/* the intro, after sign-in: it fades in, and there is no way back to signing in from it. Its script waits for this fade to land
          (features/onboarding/arrival/landing.ts): one motion at a time */}
        <Stack.Screen name="arrival" options={{ animation: "fade", gestureEnabled: MOCK }} />
        <Stack.Screen name="phone" />
        {/* the country picker is a quick picker: the app's one sheet (@/ui/DetailSheet) over the phone step */}
        <Stack.Screen name="country" options={detailOptions} />
        <Stack.Screen name="phone-code" />
        {/* why: once keys exist, swiping back to the code step would be a lie about state (the prototype's explainer turns it back on) */}
        <Stack.Screen name="keys" options={{ gestureEnabled: MOCK }} />
        <Stack.Screen name="kit" options={{ gestureEnabled: false }} />
        {/* why: signed in, there's no true way back from naming (the session brings you straight back to it) */}
        {/* from the hatched scene: it opens on the creature the egg left standing (features/onboarding/handoff.ts; the route is pushed with handoff=1), which the page carries up, so it appears at once, with no fade to double the creature; any other way in (Reduce Motion, a wide window, a resumed walk) a short fade */}
        <Stack.Screen
          name="name"
          options={({ route }) => ({
            gestureEnabled: MOCK,
            animation: !reduced && !wide && (route.params as { handoff?: string } | undefined)?.handoff === "1" ? "none" : "fade",
            animationDuration: 220,
          })}
        />
        {/* what is sent to the AI services and to whom: a yes or a sign out, so no swipe back */}
        <Stack.Screen name="consent" options={{ animation: "fade", gestureEnabled: false }} />
        {/* the egg: a moment of its own, so it fades in over the fine print and has no swipe back into the shell */}
        <Stack.Screen name="egg" options={{ animation: "fade", gestureEnabled: false }} />
        {/* the guide: the hatched Sylo's tasks. It fades in from Make it yours, where there is no true way back, so no swipe back */}
        <Stack.Screen name="guide" options={{ animation: "fade", gestureEnabled: false }} />
        {/* its email task: the shared connect sheet (the app's one sheet, @/ui/DetailSheet) */}
        <Stack.Screen name="guide-connect" options={detailOptions} />
        {/* its memory task: Mepedia's Import, pushed, with the back swipe to the guide */}
        <Stack.Screen name="guide-import" />
        {/* the new device's code: it fades in after sign-in, which there's no true way back to; Join pushes over it, with the swipe back to it */}
        <Stack.Screen name="new-device" options={{ animation: "fade", gestureEnabled: false }} />
        {/* why: the words come straight after sign-in, which there's no true way back to; and they can't be shown again */}
        <Stack.Screen name="recovery-words" options={{ gestureEnabled: false }} />
        {/* the computer path's recovery words: the Sylo moved in before them, so there is no way back into its setup, and they can't be shown again */}
        <Stack.Screen name="computer-words" options={{ animation: "fade", gestureEnabled: false }} />
        <Stack.Screen name="connect" />
        {/* the email sign-in (a stand-in until there's a server): a short interruption, so the app's one sheet (@/ui/DetailSheet) */}
        <Stack.Screen name="connect-sheet" options={detailOptions} />
        <Stack.Screen name="autonomy" />
        {/* where your Sylo lives: the choice fades in after sign-in, which there's no true way back to; its setup pages push with the back swipe,
          except the computer's last ones, which go on by themselves */}
        <Stack.Screen name="where/index" options={{ animation: "fade", gestureEnabled: false }} />
        <Stack.Screen name="where/connected" options={{ gestureEnabled: false }} />
        <Stack.Screen name="where/moving" options={{ gestureEnabled: false }} />
      </Stack>
      {/* the desktop window on a Mac: the walk's top drags the window, as the app's title row does (features/onboarding/WindowDrag) */}
      <WindowDrag />
    </>
  );
}
