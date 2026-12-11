// biome-ignore-all lint/style/noCommonJs: Metro loads this in place of React Native's own Text, which is CommonJS-shaped for it.
/**
 * React Native's Text for Android, laid out again when the system text size changes. Metro uses it in place of React Native's own Text, for every
 * text there is (ours, a library's, Animated.Text): see android-text-alias.js. iOS and the web never see it.
 *
 * This is a stopgap for a React Native 0.86 bug: Fabric reuses nodes laid out at a stale font scale. Upstream fixed it in react/react-native#57246
 * (shipped in 0.87). iOS has the same bug on 0.86 (react/react-native#57512, fixed in 0.87.1) and is not covered here. DELETE this file,
 * android-font-scale.js and android-text-alias.js (and the line in metro.config.js) when Sylo moves to React Native 0.87 or
 * later; tools/src/android-text.test.ts fails on that upgrade to remind us.
 *
 * Why. MainActivity keeps the screen on a text-size change (plugins/with-sylo-android-text-size.js) and React Native lays the native views out again
 * for it: SurfaceHandler::constraintLayout dirties every measurable node once, in the native shadow tree. React's next commit then sets its own
 * copies of the unchanged nodes in place of those (React holds the node it made last, and cannot know of a native clone), and those still carry
 * their measurements at the old size. The text is drawn at the new size inside boxes laid out for the old one (measured on an emulator, at 200%:
 * a heading drawn at two lines in a one-line box, a button label larger than its button) until something gives that text new props: a theme change
 * does. So every text gets new props when the size changes (android-font-scale.js): its `maxFontSizeMultiplier` moves by a step too small to see.
 * It is the same native view, not a new one as a changed `key` would make, so a selection, screen reader focus and what Reanimated bound to the
 * view (a CSS transition, a worklet style on Animated.Text) are kept.
 */
const React = require("react");
const RnText = require("react-native/Libraries/Text/Text").default;
const { useFontScaledCap } = require("./android-font-scale.js");

/** As React 19 passes a ref through the props, so does this: the native text it holds is the one drawn. */
function Text(props) {
  return React.createElement(RnText, { ...props, maxFontSizeMultiplier: useFontScaledCap(props.maxFontSizeMultiplier) });
}
Text.displayName = "Text";

// biome-ignore lint/style/useNamingConvention: the name Babel's interop looks for.
module.exports = { __esModule: true, default: Text };
