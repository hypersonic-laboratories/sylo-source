import { useSession } from "@/session/session";
import { useOnboarding } from "@/state/onboarding";

/**
 * The name the person goes by, from one place for every chip and receipt: the profile the session holds (a companion web session and a fresh install have no
 * onboarding name, only this), then what onboarding kept. None while neither holds one.
 */
export function personNameNow(): string | undefined {
  const held = useSession.getState().profile?.personName;
  const kept = useOnboarding.getState().personName;
  const name = typeof held === "string" && held.trim() !== "" ? held : kept;
  return typeof name === "string" && name.trim() !== "" ? name.trim() : undefined;
}
