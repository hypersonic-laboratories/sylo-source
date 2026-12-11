// Installed first by boot/app.ts, so an interval the app makes while it starts is seen by the developer screen's profile.
import { AppState, Linking } from "react-native";

import { installBusyProfiler, listenForBusyLink } from "./js-busy.ts";

installBusyProfiler();
listenForBusyLink(
  {
    initial: () => Linking.getInitialURL(),
    listen: (fn) => Linking.addEventListener("url", (e) => fn(e.url)),
    moved: (fn) => AppState.addEventListener("change", (state) => fn(state === "active")),
  },
  20_000,
);
