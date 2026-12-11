/**
 * sylo-apps' settings in the Android manifest: a `<queries>` entry for each AI app Sylo can open, without which Android's package
 * visibility (API 30+) hides the app and it reads as not installed. The list is the module's own (android/.../SyloAppsModule.kt), which
 * src/features/mepedia/assistant-apps.test.ts keeps in step with this one. iOS declares its schemes in app.json instead.
 */
const { withAndroidManifest } = require("expo/config-plugins");

const ASSISTANT_PACKAGES = ["com.openai.chatgpt", "com.anthropic.claude", "com.google.android.apps.bard"];

const APP_SCHEMES = ["chatgpt", "claude"];

module.exports = function withSyloApps(config) {
  return withAndroidManifest(config, (c) => {
    const manifest = c.modResults.manifest;
    const queries = (manifest.queries = manifest.queries ?? []);
    const have = new Set(queries.flatMap((query) => (query.package ?? []).map((entry) => entry.$["android:name"])));
    const missing = ASSISTANT_PACKAGES.filter((name) => !have.has(name));
    if (missing.length > 0) {
      queries.push({ package: missing.map((name) => ({ $: { "android:name": name } })) });
    }
    // Android 11+ answers `canOpenURL` only for an address an intent query names: the app addresses of src/features/mepedia/assistants.ts.
    const haveSchemes = new Set(queries.flatMap((query) => (query.intent ?? []).flatMap((i) => (i.data ?? []).map((d) => d.$["android:scheme"]))));
    const schemes = APP_SCHEMES.filter((scheme) => !haveSchemes.has(scheme));
    if (schemes.length > 0) {
      queries.push({
        intent: schemes.map((scheme) => ({
          action: [{ $: { "android:name": "android.intent.action.VIEW" } }],
          data: [{ $: { "android:scheme": scheme } }],
        })),
      });
    }
    return c;
  });
};

module.exports.ASSISTANT_PACKAGES = ASSISTANT_PACKAGES;
