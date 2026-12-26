import type { ConfigContext, ExpoConfig } from "expo/config";

// The app's config is app.json, plus what depends on the kind of build. A phone build is a staging build (internal, TestFlight, Play or review,
// all talking to staging), named by SYLO_APP_PROFILE in the EAS build profile and in the CI job that publishes its updates, and takes updates
// from its profile's channel: `staging`, or `review` for review builds (eas.json). Or it is production's store build (eas.production.json),
// which takes no update at all: its JavaScript changes only with a new build from its store.

/** The Expo account and project the phone builds and their updates belong to: public values, from the project's page on expo.dev. */
const EXPO_OWNER: string = "hypersoniclabs";
const EAS_PROJECT_ID: string = "0ac0a078-87c9-4887-876e-344b82dc4dfe";

const PROFILES = ["staging"] as const;

/**
 * The media that ships inside the native build alone: the creatures' clips and drawings, the stickers and the empty-state art, about 1,300
 * files, more than the 1,000 assets EAS takes in one update. An update leaves them out and runs with the build's own copies: expo-updates, on
 * iOS and Android alike, starts every update's asset map from the assets embedded in the build, then adds the update's. So these folders are
 * part of the native fingerprint too (fingerprint.config.js lists the same three): a change to any file in them makes a new runtime version,
 * which only a new native build carries, and an update can never ask for media the installed build doesn't have.
 */
export const MEDIA_IN_THE_BUILD = ["assets/creatures", "assets/stickers", "assets/art/empty"] as const;

/**
 * Every other asset the bundler finds goes into each update: fonts, icons, the other images, and what packages ship. These are picomatch
 * globs, relative to this folder, as Expo matches them against each asset's path; picomatch's `**` skips dot folders, so pnpm's store has a
 * pattern of its own. Whatever they miss is left to the build, which is right only for MEDIA_IN_THE_BUILD: tools/src/app-update-assets.test.ts
 * checks that every other asset file matches.
 */
export const ASSETS_IN_UPDATES = [
  "../../node_modules/.pnpm/**",
  "../../!(apps)/**",
  "../!(app)/**",
  "!(assets)/**",
  "assets/*",
  "assets/!(creatures|stickers|art)/**",
  "assets/art/*",
  "assets/art/!(empty)/**",
] as const;

/**
 * What a store build of Android never declares. Google Play refuses an upload whose bundle declares the photo and video permissions
 * (READ_MEDIA_IMAGES, READ_MEDIA_VISUAL_USER_SELECTED) unless the developer files a core-functionality declaration, and READ_EXTERNAL_STORAGE
 * (kept to Android 12 and below by the media library) is the same permission for those versions. A chat's Photos is the system's own picker,
 * which reads the chosen pictures for the app and needs none of them, and the camera hands back a file of its own; the only thing that held them
 * was the roll of the newest photos across the attach sheet (expo-media-library), which a store build of Android leaves out (`libraryRollAvailable`,
 * features/chat/attachments/roll.ts). The launcher badge permissions are the notifications library's, for dots on app icons that nothing here sets
 * (the tab badges are drawn in the app). Blocking adds `tools:node="remove"`, which strips a line from every library's manifest as well.
 */
export const STORE_ANDROID_BLOCKED_PERMISSIONS = [
  "android.permission.READ_MEDIA_IMAGES",
  "android.permission.READ_MEDIA_VISUAL_USER_SELECTED",
  "android.permission.READ_EXTERNAL_STORAGE",
  "android.permission.READ_APP_BADGE",
  "com.sec.android.provider.badge.permission.READ",
  "com.sec.android.provider.badge.permission.WRITE",
  "com.htc.launcher.permission.READ_SETTINGS",
  "com.htc.launcher.permission.UPDATE_SHORTCUT",
  "com.sonyericsson.home.permission.BROADCAST_BADGE",
  "com.sonymobile.home.permission.PROVIDER_INSERT_BADGE",
  "com.anddoes.launcher.permission.UPDATE_COUNT",
  "com.majeur.launcher.permission.UPDATE_BADGE",
  "com.huawei.android.launcher.permission.CHANGE_BADGE",
  "com.huawei.android.launcher.permission.READ_SETTINGS",
  "com.huawei.android.launcher.permission.WRITE_SETTINGS",
  "com.oppo.launcher.permission.READ_SETTINGS",
  "com.oppo.launcher.permission.WRITE_SETTINGS",
  "me.everything.badger.permission.BADGE_COUNT_READ",
  "me.everything.badger.permission.BADGE_COUNT_WRITE",
] as const;

/** The app's blocked permissions, and a store build's as well. */
function blockedFor(store: boolean, own: readonly string[] | undefined): Partial<NonNullable<ExpoConfig["android"]>> {
  return store ? { blockedPermissions: [...(own ?? []), ...STORE_ANDROID_BLOCKED_PERMISSIONS] } : {};
}

/**
 * The expo-audio plugin with background playback on, for the Music player's lock screen and notification: only a testing build (not a store build,
 * not production) declares the audio background mode and the media foreground service. app.json's `false` stays the base for every other build.
 */
export function withBackgroundPlayback(plugins: ExpoConfig["plugins"], enabled: boolean): NonNullable<ExpoConfig["plugins"]> {
  return (plugins ?? []).map((plugin) =>
    enabled && Array.isArray(plugin) && plugin[0] === "expo-audio" ? ["expo-audio", { ...(plugin[1] as object), enableBackgroundPlayback: true }] : plugin,
  );
}

/** The Android notification channel FCM's notifications go to, which the app makes whenever it reads the permission, before any ask (src/core/notifications). */
const NOTIFICATION_CHANNEL = "default";

/** The languages the app speaks (src/i18n), and so the languages its notifications' fixed words are in. */
export const ALERT_LANGUAGES = ["en", "es", "ko"] as const;

/**
 * Each notification kind's fixed words (backend API spec, rule 109) in each language: the English ones are the backend's alert itself
 * (apps/api/src/push/notifications.ts). An iPhone finds the others in the build's Localizable.strings under the alert's `loc-key`, which is the
 * English words; an Android phone in modules/sylo-notify's strings.xml, which tools/src/alert-words.test.ts holds to these. The kinds
 * `ask` and `group` are here before anything sends them, so the build that carries them is out first. Native: a change ships in a new build.
 */
export const ALERT_WORDS = {
  // biome-ignore lint/security/noSecrets: words in Korean, which only look random.
  message: { en: "Your Sylo has a message", es: "Tu Sylo tiene un mensaje", ko: "내 사일로에게서 메시지가 왔어요" },
  card: { en: "Your Sylo needs you", es: "Tu Sylo te necesita", ko: "내 사일로가 확인을 기다려요" },
  task: { en: "Your Sylo finished a task", es: "Tu Sylo terminó una tarea", ko: "내 사일로가 작업을 마쳤어요" },
  // biome-ignore lint/security/noSecrets: words in Korean, which only look random.
  login: { en: "A browser logged in to your Sylo", es: "Un navegador inició sesión en tu Sylo", ko: "브라우저에서 내 사일로에 로그인했어요" },
  device: { en: "A device was added to your Sylo", es: "Se agregó un dispositivo a tu Sylo", ko: "내 사일로에 기기가 추가됐어요" },
  join: { en: "A device wants to join your Sylo", es: "Un dispositivo quiere unirse a tu Sylo", ko: "기기 하나가 내 사일로에 연결하려고 해요" },
  review: { en: "A note from Sylo about your account", es: "Una nota de Sylo sobre tu cuenta", ko: "계정에 관한 사일로의 안내가 있어요" },
  people: { en: "Someone sent you something", es: "Alguien te envió algo", ko: "누군가 무언가를 보냈어요" },
  ask: { en: "Someone asked you something", es: "Alguien te preguntó algo", ko: "누군가 질문을 보냈어요" },
  group: { en: "New in a group", es: "Novedades en un grupo", ko: "그룹에 새 소식이 있어요" },
  chat: { en: "New message", es: "Mensaje nuevo", ko: "새 메시지가 왔어요" },
} as const satisfies Record<string, Record<(typeof ALERT_LANGUAGES)[number], string>>;

/**
 * The build's per-language Localizable.strings, from ALERT_WORDS. Expo writes each line as `key = "value";`, quoting the value and not the key,
 * so the key carries its own quotes: the English words hold spaces, which a .strings key holds only quoted. No word holds a quote or a backslash
 * (tools/src/alert-words.test.ts), which Expo would not escape.
 */
export function alertLocales(): NonNullable<ExpoConfig["locales"]> {
  return Object.fromEntries(
    ALERT_LANGUAGES.map((language) => [
      language,
      { ios: { "Localizable.strings": Object.fromEntries(Object.values(ALERT_WORDS).map((words) => [`"${words.en}"`, words[language]])) } },
    ]),
  );
}

/**
 * The link host of each environment's pairing links (`https://<host>/p#<code>`) and invite links (`https://<host>/i#…`, and `/g` for a group's),
 * served by the link Worker (apps/link). A phone build claims its own environment's alone, as universal links on iOS and verified app links on
 * Android, so it never opens another environment's links; a local build claims none. A new claim ships only in a new native build: the
 * entitlement and the intent filter are part of the native fingerprint.
 */
export const LINK_HOSTS = { staging: "link.staging.sylo.im", production: "link.sylo.im" } as const;
/**
 * The paths Android opens in the app: the pairing link, a person's invite and a group's (the people spec, rule 21). iOS takes its paths from
 * the link host's Apple file instead, which names `/i` and `/g` only once this build is the oldest a store offers (apps/link/src/files.ts).
 */
const LINK_PATHS = ["/p", "/i", "/g"] as const;

/**
 * Sylo Dev (`isDevVariant`) always talks to staging, so it claims staging's host as a staging build does; the link Worker names its package and
 * bundle id beside the app's on that host alone (apps/link/src/files.ts). A development build with no variant, a local one, claims none.
 */
function linkHost(profile: (typeof PROFILES)[number] | undefined, isProduction: boolean, isDevVariant: boolean): string | undefined {
  if (isProduction) {
    return LINK_HOSTS.production;
  }
  if (profile === undefined) {
    return isDevVariant ? LINK_HOSTS.staging : undefined;
  }
  return LINK_HOSTS[profile];
}

function iosLinks(host: string | undefined): Partial<NonNullable<ExpoConfig["ios"]>> {
  return host === undefined ? {} : { associatedDomains: [`applinks:${host}`] };
}

/** Android checks the host's assetlinks.json as the app installs, and opens only that host's `/p`, `/i` and `/g` in the app once it's verified. */
function androidLinks(host: string | undefined): Partial<NonNullable<ExpoConfig["android"]>> {
  if (host === undefined) {
    return {};
  }
  const data = LINK_PATHS.map((path) => ({ scheme: "https", host, path }));
  return { intentFilters: [{ action: "VIEW", autoVerify: true, data, category: ["BROWSABLE", "DEFAULT"] }] };
}

/**
 * A person's own build (`SYLO_APP_VARIANT=owner`, `SYLO_APP_OWNER=<name>`): its own id (`im.sylo.app.<name>`), name ("Sylo <Name>") and scheme, so it installs beside
 * staging Sylo and the staging Sylo Dev build and replaces neither. It claims no link host, as the link Worker names no package of theirs, and it updates itself
 * only when its build names an update server (selfUpdates). Undefined for every other build, and for an owner name that is not a plain label.
 */
export function ownerOf(
  variant: string | undefined,
  name: string | undefined,
): { readonly id: string; readonly name: string; readonly scheme: string } | undefined {
  if (variant !== "owner" || name === undefined || !/^[a-z][a-z0-9]{1,20}$/.test(name)) {
    return undefined;
  }
  return { id: `im.sylo.app.${name}`, name: `Sylo ${name.charAt(0).toUpperCase()}${name.slice(1)}`, scheme: `sylo-${name}` };
}

/**
 * The EAS file variable that holds the Firebase project's Android config (google-services.json) for a build. Production's project is its own,
 * under its own name, and a production build reads no other: staging's builds read theirs from the same EAS environment, and a build that took
 * the wrong project's file would register its notification tokens where its backend cannot send.
 */
export function googleServicesVariable(isProduction: boolean): "GOOGLE_SERVICES_JSON" | "PRODUCTION_GOOGLE_SERVICES_JSON" {
  return isProduction ? "PRODUCTION_GOOGLE_SERVICES_JSON" : "GOOGLE_SERVICES_JSON";
}

/**
 * Settings some of the app's code still reads that a production build must never be bundled with: a second backend address and two test probes.
 * The ship script refuses them from its own environment, but EAS hands a build every variable of its EAS environment too, which no script
 * sees. The config is resolved on EAS's server with the build's whole environment, so a production build stops here instead.
 */
export const PRODUCTION_REFUSED_SETTINGS = ["EXPO_PUBLIC_SYLO_API_URL", "EXPO_PUBLIC_SYLO_PROBE", "EXPO_PUBLIC_SYLO_PERF_BUSY"] as const;

/** The refused settings an environment holds, an empty value being none. */
export function refusedIn(environment: Readonly<Record<string, string | undefined>>): string[] {
  return PRODUCTION_REFUSED_SETTINGS.filter((name) => (environment[name] ?? "") !== "");
}

/**
 * A staging build's own app (eas.json's `staging`, `testflight`, `play` and `review` profiles): its id, name and scheme, so it installs beside
 * production's `im.sylo.app` and never takes its links, its notifications or its returns. Native: the id is part of the fingerprint.
 */
export const STAGING_IDENTITY = { name: "Sylo Staging", scheme: "sylo-staging", id: "im.sylo.app.staging" } as const;

/**
 * The name, scheme and application id a build sets over app.json's, which are production's: a person's own first, then Sylo Dev's, then a
 * staging build's; none for production's build and a local one.
 */
export function identityOf(
  profile: (typeof PROFILES)[number] | undefined,
  isDevVariant: boolean,
  owner: ReturnType<typeof ownerOf>,
): { readonly name?: string; readonly scheme?: string; readonly id?: string } {
  if (owner !== undefined) {
    return owner;
  }
  if (isDevVariant) {
    return { name: "Sylo Dev", scheme: "sylo-dev", id: "im.sylo.app.dev" };
  }
  return profile === "staging" ? STAGING_IDENTITY : {};
}

/**
 * The export compliance answer in the iPhone build's Info.plist (ITSAppUsesNonExemptEncryption), which must match the one given by hand in App Store
 * Connect: on staging's app (by identity, not id) and production's store build (its profile and store setting, with no identity of its own).
 */
export function exportCompliance(
  identity: ReturnType<typeof identityOf>,
  build: { readonly production: boolean; readonly store: boolean },
  own: NonNullable<ExpoConfig["ios"]>["config"],
): Partial<NonNullable<ExpoConfig["ios"]>> {
  return identity === STAGING_IDENTITY || (build.production && build.store && identity.id === undefined)
    ? { config: { ...own, usesNonExemptEncryption: false } }
    : {};
}

/** The phone icons a build sets over app.json's, relative to this folder: native, so part of the build's fingerprint. */
export type BuildIcons = { readonly icon: string; readonly iosLight: string; readonly iosDark: string; readonly androidForeground: string };

/**
 * A build's icons, production's with a band in its channel's colour carrying its name (tools/make-logo.py), as identityOf chooses: dev's for a
 * person's own build and Sylo Dev, staging's for a staging build; none for production's build and a local one, which keep app.json's.
 */
export function iconsOf(profile: (typeof PROFILES)[number] | undefined, isDevVariant: boolean, owner: ReturnType<typeof ownerOf>): BuildIcons | undefined {
  let channel: "dev" | "staging";
  if (owner !== undefined || isDevVariant) {
    channel = "dev";
  } else if (profile === "staging") {
    channel = "staging";
  } else {
    return undefined;
  }
  const folder = `./assets/images/channels/${channel}`;
  return {
    icon: `${folder}/icon.png`,
    iosLight: `${folder}/ios-icon-light.png`,
    iosDark: `${folder}/ios-icon-dark.png`,
    androidForeground: `${folder}/android-icon-foreground.png`,
  };
}

/** Expo's `icon`, which a platform without an icon of its own takes. */
function appIcon(icons: BuildIcons | undefined): Partial<ExpoConfig> {
  return icons === undefined ? {} : { icon: icons.icon };
}

/** The iPhone's light and dark icons, keeping any other appearance app.json names. */
function iosIcons(icons: BuildIcons | undefined, own: NonNullable<ExpoConfig["ios"]>["icon"]): Partial<NonNullable<ExpoConfig["ios"]>> {
  return icons === undefined ? {} : { icon: { ...(typeof own === "object" ? own : {}), light: icons.iosLight, dark: icons.iosDark } };
}

/** The adaptive icon's foreground alone: its background and monochrome layers are production's in every build. */
function androidIcons(icons: BuildIcons | undefined, own: NonNullable<ExpoConfig["android"]>["adaptiveIcon"]): Partial<NonNullable<ExpoConfig["android"]>> {
  return icons === undefined ? {} : { adaptiveIcon: { ...own, foregroundImage: icons.androidForeground } };
}

/**
 * The variants that update themselves: Sylo Dev only. Their builds carry the sylo-updater module and its install-packages
 * permission (modules/sylo-updater/app.plugin.js); every other build, the Google Play and App Store ones above all, carries neither, because Play
 * restricts the permission and a store build updates through its store. A build installed by direct download (sideloaded) can update
 * itself the same way: its variant's name goes in this list, and its manifest address in the build's environment.
 */
const SELF_UPDATING_VARIANTS: readonly string[] = ["dev"];

/**
 * Whether a build updates itself: Sylo Dev always, and a person's own build (`SYLO_APP_VARIANT=owner`) when its build names an update server
 * (SYLO_DEV_UPDATES_URL, set by `pnpm android:build --env dev` from the owner's `~/.sylo/dev-env.json`), as the personal dev environment's phone app does.
 */
export function selfUpdates(variant: string | undefined, isOwner: boolean): boolean {
  // biome-ignore lint/style/noProcessEnv: the build names its update server when it generates the native project.
  return SELF_UPDATING_VARIANTS.includes(variant ?? "") || (isOwner && devUpdatesUrlOk(process.env.SYLO_DEV_UPDATES_URL));
}

function devUpdatesUrlOk(url: string | undefined): boolean {
  return url !== undefined && /^https:\/\/[^\s#@]+$/.test(url);
}

/**
 * Where a Sylo Dev release build looks for newer JavaScript (SYLO_DEV_UPDATES_URL): a self-hosted server that speaks the Expo Updates
 * protocol, as the preview publishes `expo export` output to it. The build carries its JavaScript as Hermes bytecode, starts from it or from
 * the newest update it already downloaded without waiting for the network, and applies a newer update at the next launch. Sylo Dev alone, and only
 * an https address; without it Sylo Dev has no updates (its debug build gets its JavaScript from Metro).
 */
function devUpdatesUrl(selfUpdating: boolean): string | undefined {
  // biome-ignore lint/style/noProcessEnv: the build script names its update server when it generates the native project.
  const url = selfUpdating ? process.env.SYLO_DEV_UPDATES_URL : undefined;
  return url !== undefined && /^https:\/\/[^\s#@]+$/.test(url) ? url : undefined;
}

/**
 * The EAS update channel a person's own build follows, so `eas update --channel <channel>` reaches the installed app. The channel is a
 * request header the native build embeds (expo-updates reads `expo-channel-name`); a build follows one channel for its life, and an update
 * reaches only a build whose fingerprint matches, so the dev channel is separate from staging's and the stores'. Nothing else sets it.
 */
function devChannel(owner: ReturnType<typeof ownerOf>): string | undefined {
  if (owner === undefined) {
    return undefined;
  }
  // biome-ignore lint/style/noProcessEnv: the channel is chosen when the native project is generated, as the owner is.
  const channel = process.env.SYLO_APP_UPDATE_CHANNEL;
  return channel !== undefined && /^[a-z][a-z0-9-]{0,63}$/.test(channel) ? channel : "dev";
}

/**
 * The number the preview's sync script gives a Sylo Dev build (SYLO_DEV_BUILD), as the native build number the app reports to its
 * JavaScript, so a build too old for the current JavaScript can say so (src/core/dev-build/native-build-gate.ts). Nothing for any other build.
 */
function devBuildNumbers(selfUpdating: boolean): { readonly ios: { buildNumber?: string }; readonly android: { versionCode?: number } } {
  // biome-ignore lint/style/noProcessEnv: the number is chosen when the native project is generated.
  const number = selfUpdating ? process.env.SYLO_DEV_BUILD : undefined;
  if (number === undefined || !/^[1-9]\d*$/.test(number)) {
    return { ios: {}, android: {} };
  }
  return { ios: { buildNumber: number }, android: { versionCode: Number(number) } };
}

// biome-ignore lint/style/noDefaultExport: Expo reads the app's config from this file's default export.
export default function appConfig({ config }: ConfigContext): ExpoConfig {
  // biome-ignore lint/style/noProcessEnv: the EAS build profile, or the job publishing an update, names the kind of build; nothing else can.
  const profile = PROFILES.find((name) => name === process.env.SYLO_APP_PROFILE);
  // biome-ignore lint/style/noProcessEnv: the build's profile says whether it is production; nothing else can.
  const isProduction = process.env.SYLO_APP_PROFILE === "production";
  // biome-ignore lint/style/noProcessEnv: EAS writes the Firebase project's Android config, a file variable of the project's, here at build time.
  const googleServices = process.env[googleServicesVariable(isProduction)];
  // biome-ignore lint/style/noProcessEnv: a side-by-side development variant (own id, name and scheme) is chosen when the native project is generated.
  const isDevVariant = process.env.SYLO_APP_VARIANT === "dev";
  // biome-ignore lint/style/noProcessEnv: a person's own side-by-side build (`im.sylo.app.<owner>`, "Sylo <Owner>") is chosen when the native project is generated.
  const owner = ownerOf(process.env.SYLO_APP_VARIANT, process.env.SYLO_APP_OWNER);
  const identity = identityOf(profile, isDevVariant, owner);
  const icons = iconsOf(profile, isDevVariant, owner);
  const host = linkHost(profile, isProduction, isDevVariant);
  // biome-ignore lint/style/noProcessEnv: the EAS build profile names a store build (eas.json) as it names the kind of build; nothing else can.
  const store = process.env.EXPO_PUBLIC_SYLO_STORE === "1";
  // biome-ignore lint/style/noProcessEnv: as above.
  const updatesItself = selfUpdates(process.env.SYLO_APP_VARIANT, owner !== undefined);
  const devBuild = devBuildNumbers(updatesItself);
  const selfHostedUpdates = devUpdatesUrl(updatesItself);
  const base: ExpoConfig = {
    ...config,
    name: identity.name ?? config.name ?? "Sylo",
    ...(identity.scheme === undefined ? {} : { scheme: identity.scheme }),
    ...appIcon(icons),
    slug: config.slug ?? "sylo-cloud",
    // the notifications' fixed words in each language (ALERT_WORDS), for an iPhone to show an alert in the phone's language
    locales: { ...config.locales, ...alertLocales() },
    // A phone build (staging's, a store's, production's) is signed for APNs's production environment; anything else is a development build.
    plugins: [
      ...withBackgroundPlayback(config.plugins, !store && !isProduction),
      ["expo-notifications", { mode: profile === undefined && !isProduction ? "development" : "production", defaultChannel: NOTIFICATION_CHANNEL }],
      // The phones' key module (modules/sylo-keys): an Android emulator's software keys are taken by staging and local builds, never by production.
      ["./modules/sylo-keys/app.plugin.js", { softwareFallback: !isProduction }],
      // The iPhone's notification extension, which opens a sealed notice with the notice keys the app keeps for it in a keychain group the two
      // alone share (plugins/with-sylo-notice-extension.js); every iOS build has it, as lab and default alike.
      "./plugins/with-sylo-notice-extension.js",
      // The notifications a phone draws from a sealed notice (modules/sylo-notify): the scheme a tap on one opens the app with is this build's own.
      ["./modules/sylo-notify/app.plugin.js", { scheme: identity.scheme ?? "sylo" }],
      // The phone's list of AI apps it can open (modules/sylo-apps): the Android manifest's `<queries>` that let it see them.
      "./modules/sylo-apps/app.plugin.js",
      // The module that installs a downloaded update (modules/sylo-updater): linked, with its permission, only into a build that updates itself.
      ["./modules/sylo-updater/app.plugin.js", { enabled: updatesItself }],
      // R8 shrinks the release build (code and resources), with the keep rules native code needs.
      "./plugins/with-sylo-android-r8.js",
    ],
    ios: {
      ...config.ios,
      ...(identity.id === undefined ? {} : { bundleIdentifier: identity.id }),
      ...iosIcons(icons, config.ios?.icon),
      ...exportCompliance(identity, { production: isProduction, store }, config.ios?.config),
      ...devBuild.ios,
      ...iosLinks(host),
      // a store build is iPhone only (EXPO_PUBLIC_SYLO_STORE=1: eas.json's testflight, play and review profiles); a native setting, so part of its fingerprint
      ...(store ? { supportsTablet: false } : {}),
    },
    android: {
      ...config.android,
      // a store build declares no photo permission and no launcher badge one (STORE_ANDROID_BLOCKED_PERMISSIONS)
      ...blockedFor(store, config.android?.blockedPermissions),
      ...(identity.id === undefined ? {} : { package: identity.id }),
      ...androidIcons(icons, config.android?.adaptiveIcon),
      ...devBuild.android,
      // Without the file the build still runs; the app then has no FCM token to register.
      ...(googleServices === undefined || googleServices === "" ? {} : { googleServicesFile: googleServices }),
      ...androidLinks(host),
    },
  };
  if (EAS_PROJECT_ID === "") {
    return { ...base, updates: { enabled: false } };
  }
  if (isProduction) {
    return productionConfig(base);
  }
  return {
    ...base,
    owner: EXPO_OWNER,
    extra: { ...base.extra, eas: { projectId: EAS_PROJECT_ID } },
    runtimeVersion: { policy: "fingerprint" },
    updates: profile === undefined ? developmentUpdates(selfHostedUpdates, devChannel(owner)) : updates(),
  };
}

/** Production's store build: no updates and no runtime version, as there is no update to match one against; turning them on later is a new build. */
function productionConfig(base: ExpoConfig): ExpoConfig {
  // biome-ignore lint/style/noProcessEnv: the build's whole environment is what has to be free of them.
  const refused = refusedIn(process.env);
  if (refused.length > 0) {
    throw new Error(`A production build takes no ${refused.join(", ")}: remove it from the build's environment`);
  }
  return { ...base, owner: EXPO_OWNER, extra: { ...base.extra, eas: { projectId: EAS_PROJECT_ID } }, updates: { enabled: false } };
}

function developmentUpdates(url: string | undefined, channel: string | undefined): NonNullable<ExpoConfig["updates"]> {
  if (url !== undefined) {
    return updates(url);
  }
  // A person's own build takes dev's JavaScript over the air from EAS's update server on its channel; anything else with no profile has none.
  return channel === undefined ? { enabled: false } : updates(undefined, channel);
}

function updates(url: string = `https://u.expo.dev/${EAS_PROJECT_ID}`, channel?: string): NonNullable<ExpoConfig["updates"]> {
  return {
    url,
    // The channel a dev build follows; a store or staging build's channel is set by EAS from eas.json, not here.
    ...(channel === undefined ? {} : { requestHeaders: { "expo-channel-name": channel } }),
    // Updates aren't signed yet, which waits for the security pass: then each kind of build gets its certificate in certs/ as
    // codeSigningCertificate, with codeSigningMetadata { keyid: "main", alg: "rsa-v1_5-sha256" }, and refuses updates its key didn't sign.
    checkAutomatically: "ON_LOAD",
    fallbackToCacheTimeout: 0,
    assetPatternsToBeBundled: [...ASSETS_IN_UPDATES],
  };
}
