import { type ReactNode, useEffect, useState } from "react";
import { InteractionManager } from "react-native";

/**
 * Draws its children once the screen's own transition has finished. A page of the Hub mounts its first screenful at once and the rest (cards, pictures, lists,
 * all below the fold) a moment later, so the push is not spent building what is not on screen yet and Back is not spent tearing it down.
 */
export function Later({ children }: { children: ReactNode }) {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const task = InteractionManager.runAfterInteractions(() => setReady(true));
    // an interaction handle some other screen leaves open must not keep the page empty
    const timer = setTimeout(() => setReady(true), 600);
    return () => {
      task.cancel();
      clearTimeout(timer);
    };
  }, []);
  return ready ? children : null;
}
