// The app's own presence (./app-presence.ts), read from the platform's app state: on the web it is the page's `visibilitychange`.
import { AppState } from "react-native";

import { SyloKeep } from "../../modules/sylo-keep/index.ts";
import { type AppPresence, createAppPresence, type PresenceKeeper } from "./app-presence.ts";

// Android 15 blocks a backgrounded app's network seconds after its activity stops, and React Native's timers do not run in the background: the native
// keeper (modules/sylo-keep) holds the network for the grace and times it, and says when it is over. None on the web, or in a build from before the module.
const native = SyloKeep;
const keeper: PresenceKeeper | undefined =
  native === null
    ? undefined
    : {
        setHolding: (holding) => native.setHolding(holding),
        onOver: (listener) => {
          const subscription = native.addListener("onGraceOver", listener);
          return () => subscription.remove();
        },
      };

export const appPresence: AppPresence = createAppPresence({
  onState: (listener) => {
    const subscription = AppState.addEventListener("change", listener);
    return () => subscription.remove();
  },
  later: (ms, run) => {
    const timer = setTimeout(run, ms);
    return () => clearTimeout(timer);
  },
  keeper,
  // the keeper's own number, so the timer here and the one there are one
  graceMs: native?.graceMs,
});
