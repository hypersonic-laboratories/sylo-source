/**
 * with-sylo-scroll-keys: PageUp, PageDown and the D-pad's up and down from a hardware keyboard scroll the list the person is reading.
 *
 * A key reaches only the view that has the focus, and a message list never has it: in touch mode nothing does, and once a key is pressed the system hands the focus to the first
 * control it finds (a header button), and focus search from there lands on a message row, which takes no scroll key. Android's own scroll-by-key therefore never runs, and nothing in
 * JavaScript hears a key. A key that no view took falls to the activity's `onKeyDown`, so MainActivity offers it to modules/sylo-scroll-keys first: it scrolls the list JavaScript named
 * (src/ui/scroll-keys) and answers true, or answers false when a text field has the focus, the list is not on screen, or the key is a remote's d-pad, and the key goes on as before.
 * The activity gets a key only after the window's views have had it, which is what keeps the composer's keys the composer's. Only while the focus is inside the thread itself are
 * the keys offered first (`dispatchKeyEvent`): Android's own scroll view would take them there and walk the focus from message to message.
 *
 * A change here is native: the app's fingerprint changes with it, so it ships in a new build and never as an update. tools/src/android-scroll-keys.test.ts holds the shape of
 * what it writes.
 */
const { withMainActivity } = require("expo/config-plugins");

const IMPORTS = ["import android.view.KeyEvent", "import expo.modules.sylo.scrollkeys.ScrollKeys"];

const IMPORT_ANCHOR = "import android.os.Bundle\n";

const MARK = "with-sylo-scroll-keys.js)";

const OVERRIDE = `  /**
   * The scroll keys, offered before the views only when the focus is inside the thread (Android's own scroll view would take them there and walk the focus from message to message)
   * (modules/sylo-scroll-keys, with-sylo-scroll-keys.js).
   */
  override fun dispatchKeyEvent(event: KeyEvent): Boolean {
    if (ScrollKeys.onKey(window, event, true)) return true
    return super.dispatchKeyEvent(event)
  }

  /**
   * A key that no view in the window took: the scroll keys scroll the thread the person is reading, and every other key goes on as before
   * (modules/sylo-scroll-keys, with-sylo-scroll-keys.js).
   */
  override fun onKeyDown(keyCode: Int, event: KeyEvent?): Boolean {
    if (ScrollKeys.onKey(window, event, false)) return true
    return super.onKeyDown(keyCode, event)
  }

`;

/** The template's `getMainComponentName` doc comment starts the block the override goes before. */
const ANCHOR = "  /**\n   * Returns the name of the main component";

function addOverride(source) {
  if (source.includes(MARK)) return source;
  // an override that is not ours would take the place of this one, and the keys would not reach the list
  if (source.includes("override fun onKeyDown") || source.includes("override fun dispatchKeyEvent"))
    throw new Error(
      "with-sylo-scroll-keys: MainActivity already overrides onKeyDown or dispatchKeyEvent; fold the scroll keys into it in plugins/with-sylo-scroll-keys.js",
    );
  if (!source.includes(ANCHOR)) throw new Error("with-sylo-scroll-keys: MainActivity's template changed; update ANCHOR in plugins/with-sylo-scroll-keys.js");
  let out = source.replace(ANCHOR, `${OVERRIDE}${ANCHOR}`);
  for (const line of IMPORTS) {
    if (out.includes(line)) continue;
    // the imports go after the template's Bundle import: without it the file would not compile, so say so now rather than at the Gradle build
    if (!out.includes(IMPORT_ANCHOR))
      throw new Error(
        "with-sylo-scroll-keys: MainActivity's template changed (no `import android.os.Bundle`); update IMPORT_ANCHOR in plugins/with-sylo-scroll-keys.js",
      );
    out = out.replace(IMPORT_ANCHOR, `${IMPORT_ANCHOR}${line}\n`);
  }
  return out;
}

module.exports = function withSyloScrollKeys(config) {
  return withMainActivity(config, (c) => {
    if (c.modResults.language !== "kt") throw new Error("with-sylo-scroll-keys: MainActivity is not Kotlin");
    c.modResults.contents = addOverride(c.modResults.contents);
    return c;
  });
};
module.exports.addOverride = addOverride;
