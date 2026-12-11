// biome-ignore-all lint/style/noCommonJs: @expo/fingerprint loads its config with require.
// What the app's native fingerprint (its runtime version) is made from, beyond what Expo finds itself. The crypto core's native libraries are
// built from the Rust sources below, so a change there needs a native build, as a change in the binding's own folder does. Left out of that
// folder: the libraries CI builds into it just before `eas build` (the update published before them must carry the build's fingerprint), and
// its node_modules, whose bin shims hold the machine's absolute paths, which would give CI and EAS's servers different fingerprints.
// Nor the tsconfig*.tsbuildinfo files `tsc -b` writes there (git-ignored), or a typecheck alone would move the fingerprint.
// Left out too: the Firebase file app.config.ts names as android.googleServicesFile, which CI never has a copy of. Expo hashes that file's
// contents wherever it is, so EAS's copy alone changed the fingerprint and EAS refused the build. EAS writes it from the secret file variable
// to eas-environment-secrets/<hash> beside the checkout, a name `**/google-services.json` never matched. Expo drops a path's leading `../`
// before matching a pattern that starts with `**/`, so the secrets folder's pattern holds at any depth; the other covers a local copy.
// The media that ships in the build alone is in it too (MEDIA_IN_THE_BUILD in app.config.ts, the same three folders): updates leave those
// files out, so a change to any of them needs a native build, and its new fingerprint says one is due.
// The iPhone notification extension's sources (modules/sylo-keys/notice-extension) are in it too: Expo hashes only the key module's ios/ folder, and
// the config plugin copies these into the extension's own target, so a change to them alone needs a native build that nothing else would say is due.
// Reanimated's static feature flags (package.json "reanimated") are compiled into its native library, but Expo hashes only a package.json's
// scripts, so a flag change would alter the binary and leave the runtime version as it was: nothing fingerprint-driven would ship it. The flag
// there works around software-mansion/react-native-reanimated#10805 (an animated view's settled place is dropped after a busy second and the next
// React commit puts it back at its first render's, so an open drawer snaps shut). Both the flag and this entry go when Reanimated is 4.6 or later.

const config = {
  ignorePaths: [
    "**/crypto/mobile/android/src/main/jniLibs/**/*",
    "**/crypto/mobile/build/**/*",
    "**/crypto/mobile/node_modules/**/*",
    "**/crypto/mobile/*.tsbuildinfo",
    "**/eas-environment-secrets/**/*",
    "**/google-services.json",
  ],
  extraSources: [
    { type: "file", filePath: "../../crypto/Cargo.toml", reasons: ["syloCryptoCore"] },
    { type: "file", filePath: "../../crypto/Cargo.lock", reasons: ["syloCryptoCore"] },
    { type: "file", filePath: "../../crypto/rust-toolchain.toml", reasons: ["syloCryptoCore"] },
    { type: "file", filePath: "../../crypto/core/Cargo.toml", reasons: ["syloCryptoCore"] },
    { type: "dir", filePath: "../../crypto/core/src", reasons: ["syloCryptoCore"] },
    { type: "file", filePath: "../../crypto/native/Cargo.toml", reasons: ["syloCryptoCore"] },
    { type: "dir", filePath: "../../crypto/native/src", reasons: ["syloCryptoCore"] },
    { type: "file", filePath: "../../crypto/wasm/Cargo.toml", reasons: ["syloCryptoCore"] },
    { type: "dir", filePath: "../../crypto/wasm/src", reasons: ["syloCryptoCore"] },
    { type: "dir", filePath: "modules/sylo-keys/notice-extension", reasons: ["syloNoticeExtension"] },
    { type: "dir", filePath: "assets/creatures", reasons: ["nativeMedia"] },
    { type: "dir", filePath: "assets/stickers", reasons: ["nativeMedia"] },
    { type: "dir", filePath: "assets/art/empty", reasons: ["nativeMedia"] },
    {
      type: "contents",
      id: "reanimatedStaticFeatureFlags",
      contents: JSON.stringify(require("./package.json").reanimated ?? null),
      reasons: ["reanimatedStaticFeatureFlags"],
    },
  ],
};

module.exports = config;
