/**
 * The app's one live holder of the autonomy level, and its link to the session's chat.
 *
 *   const unlink = linkAutonomy(chat);   // session/SessionBridge.tsx, beside "What Sylo keeps"
 *   liveAutonomy                         // ./use-autonomy.ts hands it to the screens wherever the build isn't the sample-data one
 *
 * It outlives the screens, as the chat's connection does: a change sent just before onboarding's step or Settings is left is still
 * answered. Unlinking (a sign-out, another account) lets go of everything it holds, and so does linking.
 */
import { newId } from "@/core/platform/random";
import { useTodos } from "@/features/things/todo-store";
import { useOnboarding } from "@/state/onboarding";

import { type AutonomyLink, LiveAutonomy } from "./live";

// A to-do to choose the level stays open once the person reopens it, and only a choice made after completes it: tapping the level already held
// is that choice then.
const autonomyToDoOpen = () => useTodos.getState().list?.items.some((item) => item.starter === "autonomy" && item.state === "todo") ?? false;

export const liveAutonomy = new LiveAutonomy({ newId, sayAgain: autonomyToDoOpen });

/** Reads `chat`'s level for as long as it is the session's. Returns the unlink. */
export function linkAutonomy(chat: AutonomyLink): () => void {
  liveAutonomy.link(chat);
  // the level your Sylo holds, kept beside the rest of the person's choices on this device: the lines that promise what it asks first
  // (features/onboarding/autonomy/promise.ts) read it from there
  const unmirror = liveAutonomy.subscribe(() => {
    const level = liveAutonomy.getState().shown?.level;
    if (level !== undefined && level !== useOnboarding.getState().autonomy) useOnboarding.getState().set({ autonomy: level });
  });
  return () => {
    unmirror();
    liveAutonomy.unlink(chat);
  };
}
