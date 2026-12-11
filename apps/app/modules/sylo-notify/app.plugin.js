/**
 * The scheme a tap on a notification opens the app with (src/core/notifications/notice-link.ts), which the native side builds the link from:
 * the build's own, so a Sylo Dev tap opens Sylo Dev. Written into the Android manifest as meta-data.
 */
const { withAndroidManifest, AndroidConfig } = require("expo/config-plugins");

const SCHEME = "im.sylo.notify.SCHEME";

module.exports = function withSyloNotify(config, options = {}) {
  const scheme = typeof options.scheme === "string" && options.scheme !== "" ? options.scheme : "sylo";
  return withAndroidManifest(config, (c) => {
    const application = AndroidConfig.Manifest.getMainApplicationOrThrow(c.modResults);
    AndroidConfig.Manifest.addMetaDataItemToMainApplication(application, SCHEME, scheme);
    return c;
  });
};
