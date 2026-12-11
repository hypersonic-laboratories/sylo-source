/**
 * with-sylo-android-scroll: the phone's scroll views apply the content offset they were created with once their content is laid out (modules/sylo-scroll).
 *
 * React Native 0.86's Android `ReactScrollView` is created with the `contentOffset` its list wants, before its content has any size (View.scrollTo clamps it to 0), keeps the
 * wanted offset as pending and applies it only in its own `onLayout`. Fabric lays out the scroll view before its content container, so at that `onLayout` the content is still 0
 * high and nothing is applied; the content container's later layout only pulls an offset that is too large back. A thread that opens at its end is drawn at its top and moved a
 * moment later. modules/sylo-scroll has a `ReactScrollView` that applies the offset when its content gets a size, and a package that answers the view name `RCTScrollView` with it.
 *
 * The bridgeless view manager resolver takes the FIRST on-demand package that answers a name, and React Native's own `MainReactPackage` (the first of `PackageList`) answers
 * `RCTScrollView`, so the package is put at index 0 of MainApplication's list.
 *
 * A change here is native: the app's fingerprint changes with it, so it ships in a new build and never as an update. tools/src/android-scroll.test.ts holds the shape of what it writes.
 */
const { withMainApplication } = require("expo/config-plugins");

const MARK = "(with-sylo-android-scroll.js)";

const IMPORT = "import expo.modules.sylo.scroll.SyloScrollPackage";

/** The template's package list: `PackageList(this).packages.apply {` (expo-template-bare-minimum, SDK 57). */
const ANCHOR = /(PackageList\(this\)\.packages\.apply \{\n)/;

function addScroll(source) {
  if (source.includes(MARK)) return source;
  if (!ANCHOR.test(source))
    throw new Error("with-sylo-android-scroll: MainApplication's template changed; update ANCHOR in plugins/with-sylo-android-scroll.js");
  let out = source.replace(ANCHOR, `$1          add(0, SyloScrollPackage()) // ${MARK}\n`);
  if (!out.includes(IMPORT)) out = out.replace(/(^package .*\n)/m, `$1\n${IMPORT}\n`);
  return out;
}

module.exports = function withSyloAndroidScroll(config) {
  return withMainApplication(config, (c) => {
    if (c.modResults.language !== "kt") throw new Error("with-sylo-android-scroll: MainApplication is not Kotlin");
    c.modResults.contents = addScroll(c.modResults.contents);
    return c;
  });
};
module.exports.addScroll = addScroll;
