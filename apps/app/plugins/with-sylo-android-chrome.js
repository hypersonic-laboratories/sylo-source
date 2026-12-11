/**
 * with-sylo-android-chrome: Android window chrome for SyloNav.
 *
 * `android:enforceNavigationBarContrast=false`: React Native's edge-to-edge reads this theme
 * attribute; left at its default (true) Android lays a translucent scrim under 3-button
 * navigation, which would sit as a second, flat bar beneath our floating capsule. Gesture
 * navigation is unaffected either way. (API 29+, our minSdk.)
 */
const { AndroidConfig, withAndroidStyles } = require("expo/config-plugins");

module.exports = function withSyloAndroidChrome(config) {
  return withAndroidStyles(config, (c) => {
    c.modResults = AndroidConfig.Styles.assignStylesValue(c.modResults, {
      add: true,
      name: "android:enforceNavigationBarContrast",
      value: "false",
      parent: AndroidConfig.Styles.getAppThemeGroup(),
    });
    return c;
  });
};
