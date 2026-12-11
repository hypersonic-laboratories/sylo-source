/**
 * with-sylo-android-text-size: Android keeps MainActivity, and every screen in it, when the person changes the system text size.
 *
 * By default Android recreates the activity on a text-size change: the React tree is mounted again from its root, so the person sees a blank window for
 * seconds and the app comes back on Chat, not the screen they were on. Handling `fontScale` in `android:configChanges` keeps the activity, and React Native
 * 0.86 already refreshes its display metrics and asks for a new layout (`enableFontScaleChangesUpdatingLayout`, on by default). Two things it leaves out:
 *
 * 1. JavaScript never hears of the new font scale. The DeviceInfo module that feeds `Dimensions` and `useWindowDimensions` reads it in `onHostResume`, which a
 *    kept activity never gets. So MainActivity also runs that hook once from `onConfigurationChanged`, after React Native's own handling; the hook compares
 *    the font scale with the one it sent last and emits `didUpdateDimensions` only when it changed, so any other configuration change is a no-op. The module
 *    is `internal` to React Native, hence the lookup by name and the cast to its public `LifecycleEventListener`.
 * 2. The layout it leaves is stale: React Native dirties its measurable native nodes once, and React's next commit puts its own copies, still measured at
 *    the old size, back (metro/android-text.js says how, and gives every text new props for it). This is React Native 0.86's bug, fixed upstream in
 *    react/react-native#57246 (0.87); iOS has it too (#57512) and is not covered. The redraw is removed on the move to React Native 0.87 or later.
 *
 * A change here is native: the app's fingerprint changes with it, so it ships in a new build and never as an update. tools/src/android-text-size.test.ts
 * holds the shape of what it writes.
 */
const { AndroidConfig, withAndroidManifest, withMainActivity } = require("expo/config-plugins");

/** The configuration changes MainActivity handles itself, added to whatever the template already lists. */
const HANDLED = ["fontScale"];

const IMPORTS = ["import android.content.res.Configuration", "import com.facebook.react.bridge.LifecycleEventListener"];

const MARK = "(with-sylo-android-text-size.js)";

const OVERRIDE = `  /**
   * A text-size change keeps this activity (AndroidManifest configChanges). React Native lays the native views out again for it; this
   * tells JavaScript the new font scale too, which its DeviceInfo module only learns on resume (with-sylo-android-text-size.js).
   */
  override fun onConfigurationChanged(newConfig: Configuration) {
    super.onConfigurationChanged(newConfig)
    // posted, because Expo's delegate hands the change to React Native from a coroutine, which may run just after this call
    window.decorView.post {
      (reactHost?.currentReactContext?.getNativeModule("DeviceInfo") as? LifecycleEventListener)?.onHostResume()
    }
  }

`;

/** The template's `getMainComponentName` doc comment starts the block the override goes before. */
const ANCHOR = "  /**\n   * Returns the name of the main component";

function addConfigChanges(manifest) {
  const activity = AndroidConfig.Manifest.getMainActivityOrThrow(manifest);
  const current = String(activity.$["android:configChanges"] ?? "")
    .split("|")
    .filter(Boolean);
  for (const name of HANDLED) if (!current.includes(name)) current.push(name);
  activity.$["android:configChanges"] = current.join("|");
  return manifest;
}

function addOverride(source) {
  if (source.includes(MARK)) return source;
  // an override that is not ours would take the place of this one, and JavaScript would never hear the new font scale
  if (source.includes("override fun onConfigurationChanged"))
    throw new Error(
      "with-sylo-android-text-size: MainActivity already overrides onConfigurationChanged; fold the DeviceInfo hook into it in plugins/with-sylo-android-text-size.js",
    );
  if (!source.includes(ANCHOR))
    throw new Error("with-sylo-android-text-size: MainActivity's template changed; update ANCHOR in plugins/with-sylo-android-text-size.js");
  let out = source.replace(ANCHOR, `${OVERRIDE}${ANCHOR}`);
  for (const line of IMPORTS) if (!out.includes(line)) out = out.replace("import android.os.Bundle\n", `import android.os.Bundle\n${line}\n`);
  return out;
}

module.exports = function withSyloAndroidTextSize(config) {
  const withManifest = withAndroidManifest(config, (c) => {
    c.modResults = addConfigChanges(c.modResults);
    return c;
  });
  return withMainActivity(withManifest, (c) => {
    if (c.modResults.language !== "kt") throw new Error("with-sylo-android-text-size: MainActivity is not Kotlin");
    c.modResults.contents = addOverride(c.modResults.contents);
    return c;
  });
};
module.exports.HANDLED = HANDLED;
module.exports.addConfigChanges = addConfigChanges;
module.exports.addOverride = addOverride;
