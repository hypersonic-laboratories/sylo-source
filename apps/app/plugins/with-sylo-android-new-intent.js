/**
 * with-sylo-android-new-intent: a notification tap's link reaches JavaScript even when it arrives while the app is still loading.
 *
 * A tap on a push while the app is killed but its task is still in recents brings that task back to the front: Android recreates MainActivity with the
 * task's first intent (the launcher's, no link) and hands the tap's intent to `onNewIntent` straight after `onCreate`. Expo's activity wrapper
 * (expo/android/.../ReactActivityDelegateWrapper.kt, `onNewIntent`) drops a new intent while expo-updates still holds the app's load
 * (`if (!loadAppReady.isCompleted) return false`), so neither expo-linking nor React Native ever heard the link and the tap opened the main chat.
 *
 * MainActivity therefore records the link in expo-linking's own record (`ExpoLinkingModule.initialURL`) before handing the intent on, whatever the wrapper
 * then does with it. JavaScript reads that record at its first route (apps/app/src/core/links/held-link.ts) and clears it once taken, so a link is
 * opened once. A warm tap is unchanged: the wrapper hands it to expo-linking too, which writes the same link and tells JavaScript.
 *
 * A change here is native: the app's fingerprint changes with it, so it ships in a new build and never as an update. tools/src/android-new-intent.test.ts
 * holds the shape of what it writes.
 */
const { withMainActivity } = require("expo/config-plugins");

const IMPORTS = ["import android.content.Intent", "import expo.modules.linking.ExpoLinkingModule"];

const MARK = "(with-sylo-android-new-intent.js)";

const OVERRIDE = `  /**
   * A tap's link, kept for JavaScript before Expo's wrapper sees the intent: while the app is still loading the wrapper drops a new intent, and a
   * tap that brings the killed app's task back to the front comes exactly then (with-sylo-android-new-intent.js).
   */
  override fun onNewIntent(intent: Intent) {
    intent.data?.let { ExpoLinkingModule.initialURL = it }
    super.onNewIntent(intent)
  }

`;

/** The template's `getMainComponentName` doc comment starts the block the override goes before. */
const ANCHOR = "  /**\n   * Returns the name of the main component";

function addOverride(source) {
  if (source.includes(MARK)) return source;
  // an override that is not ours would take the place of this one, and a tap during loading would open the main chat again
  if (source.includes("override fun onNewIntent"))
    throw new Error(
      "with-sylo-android-new-intent: MainActivity already overrides onNewIntent; fold the link record into it in plugins/with-sylo-android-new-intent.js",
    );
  if (!source.includes(ANCHOR))
    throw new Error("with-sylo-android-new-intent: MainActivity's template changed; update ANCHOR in plugins/with-sylo-android-new-intent.js");
  let out = source.replace(ANCHOR, `${OVERRIDE}${ANCHOR}`);
  for (const line of IMPORTS) if (!out.includes(line)) out = out.replace("import android.os.Bundle\n", `import android.os.Bundle\n${line}\n`);
  return out;
}

module.exports = function withSyloAndroidNewIntent(config) {
  return withMainActivity(config, (c) => {
    if (c.modResults.language !== "kt") throw new Error("with-sylo-android-new-intent: MainActivity is not Kotlin");
    c.modResults.contents = addOverride(c.modResults.contents);
    return c;
  });
};
module.exports.addOverride = addOverride;
