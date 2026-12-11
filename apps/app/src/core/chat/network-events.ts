// The platform's word on the network, for the connection (./connection.ts `NetworkEvents`). The web has `online` and `offline`. A phone has
// nothing in React Native itself: NetInfo or expo-network would need a native module and so a new build of the app, so on a phone the
// connection learns of the network from the edge's health check (./health.ts) and its socket's own liveness. A phone build that carries
// NetInfo plugs in here, and nothing else changes.
import type { NetworkEvents } from "./connection.ts";

/** The browser's `online` and `offline` events, or undefined where the global has none. */
export function webNetworkEvents(target: Pick<EventTarget, "addEventListener" | "removeEventListener"> | undefined = globalThis): NetworkEvents | undefined {
  if (typeof target?.addEventListener !== "function") {
    return undefined;
  }
  return {
    subscribe: (listener) => {
      const online = () => listener(true);
      const offline = () => listener(false);
      target.addEventListener("online", online);
      target.addEventListener("offline", offline);
      return () => {
        target.removeEventListener("online", online);
        target.removeEventListener("offline", offline);
      };
    },
  };
}
