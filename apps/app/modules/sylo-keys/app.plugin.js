/**
 * sylo-keys' settings in the native projects: why the app asks for Face ID (iOS reads it before a Face ID check), and on Android whether
 * this build takes an emulator's software keys, which only staging and local builds do.
 */
const { AndroidConfig, withAndroidManifest, withInfoPlist } = require("expo/config-plugins");

const FACE_ID =
  "Sylo checks it's you with Face ID before your Sylo does something that needs your approval, for example before it pays for something or saves a login for you.";
const SOFTWARE_FALLBACK = "im.sylo.keys.SOFTWARE_FALLBACK";

module.exports = function withSyloKeys(config, options = {}) {
  // Written over what other plugins put there first: Expo applies expo-local-authentication's by itself, with its own default reason, and
  // its change runs before this one. Only a reason the app's own config gives (`ios.infoPlist`, read before any plugin's change) wins.
  const own = config.ios?.infoPlist?.NSFaceIDUsageDescription;
  const withFaceId = withInfoPlist(config, (c) => {
    c.modResults.NSFaceIDUsageDescription = own ?? FACE_ID;
    return c;
  });
  return withAndroidManifest(withFaceId, (c) => {
    const application = AndroidConfig.Manifest.getMainApplicationOrThrow(c.modResults);
    if (options.softwareFallback === true) {
      AndroidConfig.Manifest.addMetaDataItemToMainApplication(application, SOFTWARE_FALLBACK, "true");
    } else {
      AndroidConfig.Manifest.removeMetaDataItemFromMainApplication(application, SOFTWARE_FALLBACK);
    }
    return c;
  });
};
