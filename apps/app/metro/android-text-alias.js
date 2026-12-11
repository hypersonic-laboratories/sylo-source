// biome-ignore-all lint/style/noCommonJs: Metro loads its config, and this, with require.
/**
 * Metro's answer for Android: React Native's own Text (Libraries/Text/Text.js, whoever asks for it) resolves to ./android-text.js, which lays it out again
 * when the system text size changes. The module itself asks for React Native's Text by the same name, so it is let through to the real one. A stopgap
 * for React Native 0.86 (see android-text.js).
 */
const path = require("node:path");

const RN_TEXT = /[\\/]react-native[\\/]Libraries[\\/]Text[\\/]Text(\.android)?\.js$/u;
const ANDROID_TEXT = path.join(__dirname, "android-text.js");

/**
 * @param {{ originModulePath?: string }} context Metro's resolution context
 * @param {{ type: string, filePath?: string }} resolution what Metro would use for the request
 * @param {string | null} platform
 */
function androidText(context, resolution, platform) {
  if (platform !== "android" || resolution.type !== "sourceFile" || !resolution.filePath) {
    return resolution;
  }
  if (!RN_TEXT.test(resolution.filePath)) {
    return resolution;
  }
  return context.originModulePath === ANDROID_TEXT ? resolution : { type: "sourceFile", filePath: ANDROID_TEXT };
}

module.exports = { androidText, ANDROID_TEXT };
