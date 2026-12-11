/**
 * useOnward: a page the session decides (sign-in, the phone check, Join, the recovery words) goes on by itself once the
 * session has moved past it, to wherever the walk lands next (state/onboarding.ts `onwardRoute`).
 *
 * While your Sylo has no name yet it waits first: one that has (a returning person, a second device, a new install) says so inside the
 * connection's first sync, and the walk then goes past the name and look steps. It waits for that sync to be over, not just for the
 * connection to open: on a slow or cold edge the profile came after a fixed wait, so a returning person was shown the new person's walk
 * (Arrival, Where, the egg) and its Make it yours could send a profile over the one their Sylo held. A connection that never syncs gives up
 * after SYNC_CAP_MS, as before with a longer wait.
 */
import { type Href, router } from "expo-router";
import { useEffect } from "react";

import { goOnAsRoot } from "@/features/onboarding/root-step";
import { onwardRoute } from "@/state/onboarding";

import { type SessionPhase, sessionPhase, useSession } from "./session";

/** After the sync is over: a breath for the profile it brought to reach the session. */
export const SYNCED_WAIT_MS = 300;
/** The most it waits for a sync that never ends (no connection): then the walk goes on with what it knows. */
export const SYNC_CAP_MS = 10_000;

/** Whether the connection has said all it holds: a held Sylo's profile comes inside the first sync, so "no profile" means none only after it. */
export function syncedOnce(snapshot: { readonly isSynced: boolean } | undefined): boolean {
  return snapshot?.isSynced === true;
}

/**
 * `root`: the page is signing in, so where it goes on to becomes the walk's root (features/onboarding/root-step.ts): nothing under it to go
 * Back to. `enabled`: false while the page isn't the one in front (the new device's page, under Join): only the page in front goes on, so two
 * pages that wait on the same phase don't both replace the route when it moves.
 */
export function useOnward(here: readonly SessionPhase[], { root = false, enabled = true }: { root?: boolean; enabled?: boolean } = {}) {
  const phase = useSession(sessionPhase);
  const stays = !enabled || here.includes(phase) || phase === "loading" || phase === "broken";
  useEffect(() => {
    if (stays) return;
    let gone = false;
    const go = () => {
      if (gone) return;
      gone = true;
      const route = onwardRoute();
      if (!route) return;
      if (root) goOnAsRoot(route, router);
      else router.replace(route as Href);
    };
    if (phase !== "meet") {
      go();
      return;
    }
    const chat = useSession.getState().chat;
    const timers: ReturnType<typeof setTimeout>[] = [setTimeout(go, SYNC_CAP_MS)];
    const heard = () => {
      if (syncedOnce(chat?.getSnapshot()) && timers.length === 1) timers.push(setTimeout(go, SYNCED_WAIT_MS));
    };
    const unsubscribe = chat?.subscribe(heard);
    heard();
    return () => {
      gone = true;
      for (const t of timers) clearTimeout(t);
      unsubscribe?.();
    };
  }, [stays, phase, root]);
}
