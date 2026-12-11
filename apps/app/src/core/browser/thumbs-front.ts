// Whether the app is in front, for the stills (./thumbs.ts): the platform's own word for it, so a hidden window or a backgrounded app asks for none.
import { AppState } from "react-native";

import type { AppFront } from "./thumbs.ts";

export const appFront: AppFront = {
  isFront: () => AppState.currentState === "active",
  subscribe: (listener) => {
    // The stills' refresh (and the sheet of work behind it) waits for the first frame drawn after the return, then for an idle moment: the page the person comes
    // back to is the first thing the JavaScript thread paints. The listener reads the state when it runs, so a change that came and went in between asks for nothing.
    const subscription = AppState.addEventListener("change", () => {
      requestAnimationFrame(() => setTimeout(listener, 0));
    });
    return () => subscription.remove();
  },
};
