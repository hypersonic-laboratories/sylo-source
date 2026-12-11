/**
 * with-sylo-android-window-background: the Android window behind the first frame is the page's colour, in light and in dark.
 *
 * When Android recreates MainActivity (a language change, or the system closing the app behind it), the new window shows the theme's `windowBackground` until React paints. That is
 * `@color/activityBackground`, which Expo writes from `android.backgroundColor` (app.json) as one colour with no night variant: a white window in dark mode.
 * `activityBackground` is the canvas of src/design/tokens.ts in light (app.json) and here in dark (`values-night`); tools/src/android-window-background.test.ts
 * holds both to the tokens.
 *
 * A text-size change no longer recreates the activity (with-sylo-android-text-size.js), so this colour shows on a language change and on the first launch.
 *
 * A change here is native: the app's fingerprint changes with it, so it ships in a new build and never as an update.
 */
const { AndroidConfig, withAndroidColorsNight } = require("expo/config-plugins");

/** The dark page colour (src/design/tokens.ts: colors.dark.bg.canvas). */
const NIGHT_BACKGROUND = "#0B0B0C";

module.exports = function withSyloAndroidWindowBackground(config) {
  return withAndroidColorsNight(config, (c) => {
    c.modResults = AndroidConfig.Colors.assignColorValue(c.modResults, { name: "activityBackground", value: NIGHT_BACKGROUND });
    return c;
  });
};
module.exports.NIGHT_BACKGROUND = NIGHT_BACKGROUND;
