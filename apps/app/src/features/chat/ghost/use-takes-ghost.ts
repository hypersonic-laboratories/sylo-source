/** Whether the live chat's connection speaks `ghost` now (client protocol rule 1127): only the lab family's does, so a ghost is offered nowhere else. */
import { useSyncExternalStore } from "react";
import { liveChat, subscribeLive } from "../live-chat";

function subscribe(listener: () => void): () => void {
  let stopChat = liveChat()?.chat.subscribe(listener);
  const stopLive = subscribeLive(() => {
    stopChat?.();
    stopChat = liveChat()?.chat.subscribe(listener);
    listener();
  });
  return () => {
    stopLive();
    stopChat?.();
  };
}

const snapshot = (): boolean => liveChat()?.chat.takesGhost ?? false;

export function useTakesGhost(): boolean {
  return useSyncExternalStore(subscribe, snapshot, () => false);
}
