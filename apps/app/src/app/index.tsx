/**
 * Entry: redirect by gate state. Dev: a -SyloRoute launch argument (scripts/dev/launch.sh) wins,
 * once per process, so agents can open any route/state headlessly.
 */
import { type Href, Redirect } from "expo-router";

import { MOCK } from "@/api/config";
import { takeLaunchRoute } from "@/dev/launch-route";
import { useLaunchResume } from "@/features/onboarding/resume";
import { launchRoute } from "@/features/onboarding/resume-rules";
import { isWalkAddress } from "@/lazy/walk-addresses";
import { useWalkReady } from "@/lazy/walk-screen";
import { resumePlace } from "@/nav/resume-place";
import { sessionPhase, useSession } from "@/session/session";
import { entryRoute, START_ROUTE, useAppOpen, useOnboarding } from "@/state/onboarding";

export default function Index() {
  const onboarded = useOnboarding((s) => s.onboarded);
  const consentedAt = useOnboarding((s) => s.consentedAt);
  const phase = useSession(sessionPhase);
  // a sign-in code still on its way: the app opens on the step that takes it, not on the address
  const resume = useLaunchResume();
  const open = useAppOpen();
  // what this device kept is still being read: nothing to choose between yet
  if ((!MOCK && phase === "loading") || resume === undefined) return null;
  const route = __DEV__ ? takeLaunchRoute() : null;
  // withAnchor: land the way a real deep link does (a stack's anchor screen beneath, e.g. Things' list)
  if (route && route !== "/") return <Redirect href={route as Href} withAnchor />;
  // the root mounted again in a run that is still going: back to the tab the person had open, a Code session included (nav/resume-place.ts)
  const again = open ? resumePlace.again() : null;
  if (again !== null) return <Redirect href={again as Href} withAnchor />;
  return <OpenAt href={launchRoute(entryRoute({ onboarded, consentedAt }), START_ROUTE, resume)} />;
}

/** Where the app opens; into the walk only once the web has its screens (a chunk of their own), so its first frame is the walk's own, never an empty one between. */
function OpenAt({ href }: { href: string }) {
  const ready = useWalkReady(isWalkAddress(href));
  return ready ? <Redirect href={href as Href} /> : null;
}
