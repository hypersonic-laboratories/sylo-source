// biome-ignore-all lint/style/noCommonJs: Metro bundles this for the Android Text stand-in (android-font-scale.js), which is CommonJS-shaped, and the app imports it too.
/**
 * The one layout count of the app (layout-epoch-core.js says what it counts), made from React Native's Dimensions the first time anyone asks. The
 * Android Text stand-in and the app's lists both read THIS module, and Metro gives them one instance of it, so they count the same changes.
 *
 * React Native is asked for when the count is first read, not when this file loads: this file is reached from React Native's own Text, and from a
 * test that has no React Native.
 */
const { createLayoutEpoch } = require("./layout-epoch-core.js");

let epoch;

function layoutEpoch() {
  if (epoch) {
    return epoch;
  }
  const { Dimensions, Platform } = require("react-native");
  epoch = createLayoutEpoch({
    read: () => Dimensions.get("window"),
    subscribe: (onEvent) => {
      const subscription = Dimensions.addEventListener("change", (event) => onEvent(event?.window));
      return () => subscription.remove();
    },
    setTimer: (fn, ms) => setTimeout(fn, ms),
    clearTimer: (timer) => clearTimeout(timer),
    web: Platform.OS === "web",
  });
  return epoch;
}

/** How many times the layout has changed since the app started. */
const getLayoutEpoch = () => layoutEpoch().get();
/** Calls `listener` at every count; returns the way to stop. */
const subscribeLayoutEpoch = (listener) => layoutEpoch().subscribe(listener);

module.exports = { getLayoutEpoch, subscribeLayoutEpoch };
