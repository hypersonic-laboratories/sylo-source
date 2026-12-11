// biome-ignore-all lint/style/noCommonJs: Metro loads this in place of React Native's own modules, which are CommonJS-shaped for it.
/**
 * The one number the Android Text stand-in (android-text.js) hangs on: the layout epoch (layout-epoch-core.js: a count of the changes of the window's
 * width and the system text size), followed, and what to pass as `maxFontSizeMultiplier` so React Native lays the text out again after each one.
 * See android-text.js for why and for when it goes.
 *
 * It follows the count and not the font scale on purpose. A font scale is a value, and React compares values: 1.0 -> 2.0 -> 1.0 read in one go is
 * the value it was, so a text got no new props, was never measured again, and stayed laid out at 2.0 while the system was at 1.0. A count has no
 * such gap. The count also goes up once more two frames after the last change, which measures the text a commit put back stale in between.
 */
const React = require("react");
const { getLayoutEpoch, subscribeLayoutEpoch } = require("./layout-epoch-source.js");

/**
 * Room above any font scale the system offers (Android's largest is 2.0): with no cap set by the caller, this one never bites. It is small so a step
 * of the nudge stays far above float32 resolution (about 1e-6 here; at 100 it was 1e-5).
 */
const NO_CAP = 8;
/**
 * The smallest nudge. At least ten times the float32 resolution at NO_CAP (about 9.5e-7), which is what native keeps `maxFontSizeMultiplier` in, so
 * every step is a different number after rounding.
 */
const STEP = 1e-5;
/**
 * How many different nudges there are before the first comes round again: 64 changes in a row, each one different from the one before it. The most the
 * nudge adds is STEP * K = 0.064 % of a cap of 1 (the smallest a caller passes), far below a visible difference in size.
 */
const K = 64;

/**
 * `maxFontSizeMultiplier` for a text at layout epoch `epoch`: the caller's own cap (or none), plus a step that is different for each of K epochs in a
 * row. It is one of the props React Native's text sends to the native view, so when the layout changes the view gets new props, which is what makes
 * React Native measure it again (a keyed copy would too, but it is a new native view each time: a selection, accessibility focus and the animation bound
 * to the old one are lost with it).
 * @param {number | null | undefined} cap the caller's `maxFontSizeMultiplier`
 * @param {number} epoch
 */
function capForEpoch(cap, epoch) {
  return (typeof cap === "number" && cap >= 1 ? cap : NO_CAP) + STEP * (1 + (epoch % K));
}

/**
 * `maxFontSizeMultiplier` for a text on the screen now. The component renders again on each change because it follows the epoch (Dimensions' change,
 * which MainActivity makes JavaScript send).
 * @param {number | null | undefined} cap the caller's `maxFontSizeMultiplier`
 */
function useFontScaledCap(cap) {
  const epoch = React.useSyncExternalStore(subscribeLayoutEpoch, getLayoutEpoch, getLayoutEpoch);
  return capForEpoch(cap, epoch);
}

module.exports = { useFontScaledCap, capForEpoch, NO_CAP, STEP, K };
