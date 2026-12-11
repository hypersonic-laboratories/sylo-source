// biome-ignore-all lint/style/noCommonJs: Metro loads its config with require.
const path = require("node:path");
const { unstableBeforeAssetSerializationDebugIdPlugin } = require("@sentry/react-native/metro");
const { getDefaultConfig } = require("expo/metro-config");
const { androidText } = require("./metro/android-text-alias.js");

// An exported bundle carries the debug id Expo gives it and its source map, where the app's sender reads it from to name the bundle in each
// event (src/core/errors/event.ts), so our GlitchTip finds the source map uploaded for exactly that bundle (scripts/sourcemaps.mts).
// biome-ignore lint/style/useNamingConvention: Expo's own option.
const config = getDefaultConfig(__dirname, { unstable_beforeAssetSerializationPlugins: [unstableBeforeAssetSerializationDebugIdPlugin] });
// A module runs when the app first uses it, not all at launch: Expo leaves Metro's inline requires off, so every module the entry reaches ran
// before the first frame (the release build's launch, measured on a phone). Side-effect-only imports (`import "x"`) still run where they stand.
const expoTransformOptions = config.transformer.getTransformOptions;
config.transformer.getTransformOptions = async (...args) => {
  const options = await expoTransformOptions(...args);
  return { ...options, transform: { ...options.transform, inlineRequires: true } };
};
// Lane worktrees share one transform cache: Metro keys an entry by the file's path inside the project and its contents, so a second worktree
// of the same commit finds the first one's work. `pnpm run worktree env` sets this (docs/lanes.md); unset, Expo's own folder in the temp
// directory is used, as before. The store is the one Expo itself uses by default.
// biome-ignore lint/style/noProcessEnv: a lane's shared cache folder, read once when Metro starts.
const sharedMetroCache = process.env.SYLO_METRO_CACHE_DIR;
if (sharedMetroCache) {
  const expoMetroConfigDir = path.dirname(require.resolve("expo/metro-config"));
  const { FileStore } = require(require.resolve("@expo/metro-config/build/binary-file-store", { paths: [expoMetroConfigDir] }));
  config.cacheStores = [new FileStore({ root: path.resolve(sharedMetroCache) })];
}
// A CI runner's memory is shared with other jobs and Metro starts one worker per core, so the exporting jobs name how many (scripts/eas-ship.sh,
// deploy.yml's web build); unset, Metro's own count is used.
// biome-ignore lint/style/noProcessEnv: the CI cap on Metro's workers, read once when Metro starts.
const metroMaxWorkers = Number.parseInt(process.env.SYLO_METRO_MAX_WORKERS ?? "", 10);
if (metroMaxWorkers > 0) {
  config.maxWorkers = metroMaxWorkers;
}
// Workspace packages are bundled from source, as the tests and the type checker take them.
config.resolver.unstable_conditionNames = [...(config.resolver.unstable_conditionNames ?? []), "@sylo/source"];

// The web has no device check to give (expo-local-authentication has no web build), so there it resolves to a stand-in that says it's unavailable.
// The phones get the real module: Face ID, Touch ID, the fingerprint or the screen lock confirm the person for the Vault's changes your Sylo asked
// for (features/vault/passkey.ts), the money slide and Unlock; a phone bundled with the stand-in answered "no lock set" to every one of them.
// The file picker and the photo picker are the real ones: Mepedia's Import chooses a file with the first, and
// a chat message takes pictures with the second (the system's own picker and a camera still; neither needs the photo library). The attach sheet's
// roll of the newest photos is the third, expo-media-library, which does read the library, on the device alone.
const webStubs = {
  "expo-local-authentication": path.join(__dirname, "src/stubs/local-authentication.ts"),
  // the web's SymbolView draws its glyph in the frame it mounts once the icon font is in (the package's waits for an effect: blank icons on the first frame)
  "expo-symbols": path.join(__dirname, "src/stubs/expo-symbols-web.tsx"),
};
// A local set of filmed creatures kept outside the repository (tools/creature-media/manifest.mjs --root): their requires resolve there.
// biome-ignore lint/style/noProcessEnv: a developer's own media folder, read once when Metro starts.
const creatureMedia = process.env.SYLO_CREATURE_MEDIA;
if (creatureMedia) {
  config.watchFolders = [...(config.watchFolders ?? []), path.resolve(creatureMedia)];
}
// The designed UI imports through "@/" (src) and "@/assets/" (assets), as tsconfig.ui.json's paths say; Metro reads only tsconfig.json.
const ALIASES = [
  ...(creatureMedia ? [["@/assets/creatures/", `${path.resolve(creatureMedia)}/`]] : []),
  ["@/assets/", path.join(__dirname, "assets/")],
  ["@/", path.join(__dirname, "src/")],
];
// The web build's fonts are cut to what the app draws and compressed as woff2 (scripts/subset-fonts.py): the icon font to the icons src names
// (966 KB to 26 KB), each Inter weight to every character below U+3000, Cyrillic and Greek included (342 KB to ~80 KB). The phones keep the full files. Metro takes woff2 as an asset only when told.
config.resolver.assetExts.push("woff2");
// The Hub's seed is a file the app reads when the Hub opens, never a module Metro compiles into the bundle: `.seed` is its asset extension, so
// `require("./seed/<env>.seed")` hands back an asset id and the megabyte stays out of Hermes bytecode (features/hub/seed-text.ts).
config.resolver.assetExts.push("seed");
const WEB_ICON_FONT = path.join(__dirname, "src/stubs/material-symbols-web.ts");
const INTER_TTF = /\/inter-(regular|medium|semibold)\.ttf$/;
// zod's `z.locales` (all 60 translations of its messages) is 285 KB of the web build's first download and nothing reads it: its entry takes English from locales/en.js on its own
const ZOD_LOCALES_WEB = path.join(__dirname, "src/stubs/zod-locales-web.ts");
const ZOD_LOCALES_USERS = /\/zod\/v4\/(classic\/external|core\/index)\.js$/;
const upstream = config.resolver.resolveRequest;
config.resolver.resolveRequest = (context, moduleName, platform) => {
  const stub = platform === "web" ? webStubs[moduleName] : undefined;
  if (stub) {
    return { type: "sourceFile", filePath: stub };
  }
  if (platform === "web" && moduleName === "@expo-google-fonts/material-symbols/400Regular") {
    return { type: "sourceFile", filePath: WEB_ICON_FONT };
  }
  if (platform === "web" && moduleName === "../locales/index.js" && ZOD_LOCALES_USERS.test(context.originModulePath)) {
    return { type: "sourceFile", filePath: ZOD_LOCALES_WEB };
  }
  const resolve = upstream ?? context.resolveRequest;
  if (platform === "web" && INTER_TTF.test(moduleName)) {
    return resolve(context, moduleName.replace(INTER_TTF, "/inter-$1-web.woff2"), platform);
  }
  const alias = ALIASES.find(([prefix]) => moduleName.startsWith(prefix));
  if (alias) {
    return resolve(context, alias[1] + moduleName.slice(alias[0].length), platform);
  }
  // Android lays every text out again when the system text size changes (metro/android-text.js), until React Native 0.87.
  return androidText(context, resolve(context, moduleName, platform), platform);
};
module.exports = config;
