/**
 * Name and look, and what your Sylo calls the person, kept in step with your Sylo. The onboarding store is what the screens read; a change made here
 * goes to your Sylo as its profile (the session keeps it on this device until your Sylo shows it took it), and
 * what your Sylo holds comes back into the store (session/SessionBridge.tsx).
 */
import { MOCK } from "@/api/config";
import { useSession } from "@/session/session";
import { ONBOARDING_STEPS, useOnboarding } from "@/state/onboarding";
import { reportSendFailure } from "@/state/profile-failure";

// relative: the walk test loads this module on its own launch, where only the app's own aliases are stood in for
import { characterOf } from "../presence/looks";

let timer: ReturnType<typeof setTimeout> | null = null;

/**
 * Send the store's name and look when they differ from what your Sylo has (debounced: typing a name is many sets). `failed` is told when a send made
 * later, once typing stops, could not be made (one made now throws to the caller): the caller then makes it again. Either way the failure is
 * reported to the error tracker (state/profile-failure.ts, once per kind).
 */
export function syncProfile(failed?: () => void) {
  if (MOCK) return;
  if (timer) clearTimeout(timer);
  // the first name and look go at once (the app opens only once your Sylo has them); later edits wait for typing to stop
  if (!useSession.getState().profile) pushNow();
  else
    timer = setTimeout(() => {
      try {
        pushNow();
      } catch (error) {
        reportSendFailure(error);
        failed?.();
      }
    }, 600);
}

export function pushNow() {
  timer = null;
  const s = useOnboarding.getState();
  const session = useSession.getState();
  // a browser that logs in through a phone (a companion) holds no credential of its own: its login being kept is its sign-in, and its changes are sent too
  if (!session.credential && session.companion?.state !== "kept") return;
  // a guest's page is on someone else's account: what is typed there is never that person's name or their Sylo's, so nothing is sent or kept as waiting
  if (session.guest) return;
  // the name and look are the person's own once they're past Make it yours (before that, "Sylo" and the hedgehog are just defaults)
  const chose = s.onboarded || ONBOARDING_STEPS.indexOf(s.step) > ONBOARDING_STEPS.indexOf("name");
  const name = s.agentName.trim();
  if (!chose || !name) return;
  // the look is one id: the bot's when one is chosen, otherwise the creature's (presence/looks.ts)
  const character = characterOf(s);
  const known = session.profile;
  // what the person would like to be called goes only when this device changed it from what your Sylo holds (a name, or null once they
  // took it away); otherwise it says nothing of it, which leaves your Sylo's as it is, so a device that hasn't heard another's change yet
  // never sends its older idea back over it. A change that still waits with a name in it keeps carrying it: a rename made before your
  // Sylo took it goes with the name, never without it (which would drop the person's name unsent)
  const stored = typeof s.personName === "string" ? s.personName.trim() || null : s.personName;
  const waiting = known !== undefined && !known.isHeld ? known.personName : undefined;
  const said = stored === undefined || (waiting === undefined && stored === (known?.personName ?? null)) ? undefined : stored;
  if (known && known.name === name && known.character === character && (said === undefined || said === waiting)) return;
  session.meet({ name, character, ...(said === undefined ? {} : { personName: said }) });
}

export function forgetServerProfile() {
  if (timer) clearTimeout(timer);
  timer = null;
}
