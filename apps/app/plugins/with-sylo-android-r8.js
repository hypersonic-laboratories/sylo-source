/**
 * with-sylo-android-r8: the Android release build is shrunk by R8 (code and resources), with keep rules for what native code reaches by name.
 *
 * The release APK carried every class of every library (7 dex, 68 MB, against 3 dex and 22.5 MB for a comparable app): on a phone the unshrunk dex is mapped and
 * read at class load and holds Dalvik heap at rest. Expo's template turns R8 on from two gradle properties and reads `proguard-rules.pro`; this sets the
 * properties, adds plugins/sylo-proguard-rules.pro to that file (replacing its own block on each prebuild) and writes res/raw/keep.xml for the drawables looked up by name. Libraries' own consumer rules cover most of React Native, Expo, Hermes, Stripe, Sentry and
 * ML Kit; sylo-proguard-rules.pro holds only what native code looks up by name.
 *
 * A change here is native: the app's fingerprint changes with it, so it ships in a new build and never as an update.
 */
const { withGradleProperties, withDangerousMod } = require("expo/config-plugins");
const fs = require("node:fs");
const path = require("node:path");

const PROPERTIES = [
  { key: "android.enableMinifyInReleaseBuilds", value: "true" },
  { key: "android.enableShrinkResourcesInReleaseBuilds", value: "true" },
];
const RULES_FILE = path.join(__dirname, "sylo-proguard-rules.pro");
const MARK = "# --- sylo-proguard-rules.pro (with-sylo-android-r8.js) ---";
const END = "# --- end sylo-proguard-rules.pro ---";
// Resources looked up by name (Resources.getIdentifier in modules/sylo-notify and modules/sylo-updater, and the notifications' fixed words an FCM
// notification names as its body_loc_key, which the Firebase SDK looks up): the resource shrinker cannot see them.
const KEEP_RESOURCES = ["@drawable/sylo_avatar_*", "@drawable/ic_stat_sylo", "@string/sylo_alert_*"];
const KEEP_XML = `<?xml version="1.0" encoding="utf-8"?>\n<resources xmlns:tools="http://schemas.android.com/tools" tools:keep="${KEEP_RESOURCES.join(",")}" />\n`;

/** Sets each property in the gradle.properties list `properties`, replacing a value the template wrote and adding one it did not. */
function apply(properties) {
  for (const { key, value } of PROPERTIES) {
    const at = properties.findIndex((property) => property.type === "property" && property.key === key);
    if (at >= 0) {
      properties[at].value = value;
    } else {
      properties.push({ type: "property", key, value });
    }
  }
  return properties;
}

/** `existing` with our rules block replaced by `rules` (or appended): a block from an older run, with or without its end mark, never survives. */
function withRules(existing, rules) {
  const start = existing.indexOf(MARK);
  let base = existing;
  if (start >= 0) {
    const end = existing.indexOf(END, start);
    base = existing.slice(0, start) + (end >= 0 ? existing.slice(end + END.length) : "");
  }
  return `${base.replace(/\s*$/, "\n")}\n${MARK}\n${rules.replace(/\s*$/, "\n")}${END}\n`;
}

module.exports = function withSyloAndroidR8(config) {
  const withProperties = withGradleProperties(config, (c) => {
    apply(c.modResults);
    return c;
  });
  return withDangerousMod(withProperties, [
    "android",
    (c) => {
      const target = path.join(c.modRequest.platformProjectRoot, "app", "proguard-rules.pro");
      const existing = fs.existsSync(target) ? fs.readFileSync(target, "utf8") : "";
      fs.writeFileSync(target, withRules(existing, fs.readFileSync(RULES_FILE, "utf8")));
      const raw = path.join(c.modRequest.platformProjectRoot, "app", "src", "main", "res", "raw");
      fs.mkdirSync(raw, { recursive: true });
      fs.writeFileSync(path.join(raw, "keep.xml"), KEEP_XML);
      return c;
    },
  ]);
};
module.exports.apply = apply;
module.exports.withRules = withRules;
module.exports.KEEP_XML = KEEP_XML;
