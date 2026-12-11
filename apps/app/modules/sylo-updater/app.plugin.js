/**
 * Whether a build carries sylo-updater. The module and its REQUEST_INSTALL_PACKAGES permission go into a build only when `enabled`: the
 * Google Play and App Store builds must not carry either (Play restricts the permission, and a store build updates through its store). The
 * module sits in modules/, which Expo autolinks into every build, so a build without it is told to leave it out: `expoAutolinking.exclude`
 * in the Android project's settings.gradle, ahead of the call that links the modules. Because the permission is in the module's own
 * manifest, leaving the module out leaves the permission out.
 *
 * Turned on by SELF_UPDATING_VARIANTS in app.config.ts. A sideloaded build (direct download, not the store) adds its variant's name there.
 */
const { withSettingsGradle } = require("expo/config-plugins");

const MODULE = "sylo-updater";
const MARKER = "// sylo-updater: left out of builds that do not update themselves";
const LINK = "expoAutolinking.useExpoModules()";

/** The project's settings.gradle with the module left out of the autolinking (or, when `enabled`, as the template has it). */
function settingsGradle(contents, enabled) {
  const present = contents.includes(MARKER);
  if (enabled) {
    return present ? contents.replace(new RegExp(`${MARKER}\\n.*\\n`), "") : contents;
  }
  if (present) {
    return contents;
  }
  if (!contents.includes(LINK)) {
    throw new Error(`sylo-updater: settings.gradle has no "${LINK}" to put the exclusion before`);
  }
  return contents.replace(LINK, `${MARKER}\nexpoAutolinking.exclude = ["${MODULE}"]\n${LINK}`);
}

module.exports = function withSyloUpdater(config, options = {}) {
  return withSettingsGradle(config, (c) => {
    c.modResults.contents = settingsGradle(c.modResults.contents, options.enabled === true);
    return c;
  });
};

module.exports.settingsGradle = settingsGradle;
module.exports.MODULE = MODULE;
