/**
 * The iPhone's notification service extension (backend API spec, rule 109): a target of its own, `SyloNotice`, that opens a sealed notice with
 * the notice keys the app keeps for it (src/core/notifications/notice-keys.ts) and shows its words in place of the fixed ones, and a chat's alert with
 * the alert keys (src/core/notifications/alert-keys.ts), under its sender's name. Its Swift is
 * modules/sylo-keys/notice-extension/ and the key module's NoticeKeychain.swift, copied into ios/SyloNotice/ at prebuild; it links the crypto
 * core's static library the app links (crypto/mobile's SyloCryptoMobile.xcframework) for the core's three C functions.
 *
 * Key custody, which this plugin sets and its test (tools/src/notice-extension-plugin.test.ts) checks:
 * - the shared keychain group is `$(AppIdentifierPrefix)<the app's id>.notice`, and the extension's entitlements name it alone, so the system
 *   refuses the extension every item of the app's own group: the device record, the vault, the vault key, the background and presence keys;
 * - the app's entitlements name its own group (`$(AppIdentifierPrefix)<the app's id>`, its application identifier) first, then the shared one:
 *   the first group is where an item made without a group goes, so everything the app keeps stays in its own group, as before this target;
 * - both Info.plists name the shared group (`SyloNoticeAccessGroup`) for the code to read, and nothing else of the app's.
 *
 * EAS makes the extension's provisioning profile from `extra.eas.build.experimental.ios.appExtensions`. Lab and default are the same.
 */
const fs = require("node:fs");
const path = require("node:path");
const { withDangerousMod, withEntitlementsPlist, withInfoPlist, withXcodeProject } = require("expo/config-plugins");

const TARGET = "SyloNotice";
const GROUP_INFO_KEY = "SyloNoticeAccessGroup";
const KEYCHAIN = "keychain-access-groups";
/** The extension's id under the app's, which Apple requires of an app extension. */
const EXTENSION_SUFFIX = "NoticeService";
/** Where the app's iOS project finds the crypto core's static library, as the CryptoMobile pod vendors it (crypto/mobile/CryptoMobile.podspec). */
const CORE_FRAMEWORK = "../node_modules/@sylo/crypto-mobile/build/SyloCryptoMobile.xcframework";
const DEFAULT_DEPLOYMENT_TARGET = "16.4";

const MODULE = path.join(__dirname, "..", "modules", "sylo-keys");
/** The extension's files, from where they live in the repository. */
const SOURCES = [
  path.join(MODULE, "notice-extension", "NotificationService.swift"),
  path.join(MODULE, "notice-extension", "NoticeOpener.swift"),
  path.join(MODULE, "notice-extension", "NoticeContent.swift"),
  path.join(MODULE, "notice-extension", "ChatAlert.swift"),
  path.join(MODULE, "notice-extension", "AlertOpener.swift"),
  path.join(MODULE, "ios", "NoticeKeychain.swift"),
];
const BRIDGING_HEADER = path.join(MODULE, "notice-extension", "SyloNotice-Bridging-Header.h");

/** The shared group for the app `bundleId`, as the entitlements and Info.plists write it. */
function sharedGroup(bundleId) {
  return `$(AppIdentifierPrefix)${bundleId}.notice`;
}

/** The app's own keychain group: its application identifier, which iOS takes as a group whatever the entitlements list. */
function ownGroup(bundleId) {
  return `$(AppIdentifierPrefix)${bundleId}`;
}

/** The app's keychain groups: its own first (the default for an item made with none), any another plugin listed, the shared one last. */
function appGroups(bundleId, listed) {
  const own = ownGroup(bundleId);
  const shared = sharedGroup(bundleId);
  const others = (Array.isArray(listed) ? listed : []).filter((group) => group !== own && group !== shared);
  return [own, ...others, shared];
}

/** The extension's entitlements: the shared group, and nothing else. */
function extensionEntitlements(bundleId) {
  return { [KEYCHAIN]: [sharedGroup(bundleId)] };
}

/** The extension's Info.plist. Its version is the app's, as the App Store requires of an extension. */
function extensionInfoPlist(bundleId) {
  return {
    CFBundleDevelopmentRegion: "$(DEVELOPMENT_LANGUAGE)",
    CFBundleDisplayName: TARGET,
    CFBundleExecutable: "$(EXECUTABLE_NAME)",
    CFBundleIdentifier: "$(PRODUCT_BUNDLE_IDENTIFIER)",
    CFBundleInfoDictionaryVersion: "6.0",
    CFBundleName: "$(PRODUCT_NAME)",
    CFBundlePackageType: "$(PRODUCT_BUNDLE_PACKAGE_TYPE)",
    CFBundleShortVersionString: "$(MARKETING_VERSION)",
    CFBundleVersion: "$(CURRENT_PROJECT_VERSION)",
    [GROUP_INFO_KEY]: sharedGroup(bundleId),
    NSExtension: {
      NSExtensionPointIdentifier: "com.apple.usernotifications.service",
      NSExtensionPrincipalClass: "$(PRODUCT_MODULE_NAME).NotificationService",
    },
  };
}

/** A property list's XML, for the strings, dictionaries and arrays the extension's two files hold. */
function plist(value) {
  const escaped = (text) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const write = (item, indent) => {
    const pad = "\t".repeat(indent);
    if (Array.isArray(item)) {
      return `${pad}<array>\n${item.map((each) => write(each, indent + 1)).join("")}${pad}</array>\n`;
    }
    if (typeof item === "object" && item !== null) {
      const members = Object.keys(item)
        .sort()
        .map((key) => `${pad}\t<key>${escaped(key)}</key>\n${write(item[key], indent + 1)}`)
        .join("");
      return `${pad}<dict>\n${members}${pad}</dict>\n`;
    }
    if (typeof item === "string") {
      return `${pad}<string>${escaped(item)}</string>\n`;
    }
    throw new Error(`a plist value this plugin doesn't write: ${typeof item}`);
  };
  return `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0">\n${write(value, 0)}</plist>\n`;
}

/**
 * Links the crypto core's static library into the extension's target alone: a file reference beside the project (`SOURCE_ROOT`), in the
 * extension's group and its Frameworks phase, never embedded (it is static) and adding no search path to the app's own target.
 */
function linkCore(project, targetUuid, groupUuid) {
  const objects = project.hash.project.objects;
  const name = path.basename(CORE_FRAMEWORK);
  const fileRef = project.generateUuid();
  const buildFile = project.generateUuid();
  objects.PBXFileReference[fileRef] = {
    isa: "PBXFileReference",
    lastKnownFileType: "wrapper.xcframework",
    name: `"${name}"`,
    path: `"${CORE_FRAMEWORK}"`,
    sourceTree: "SOURCE_ROOT",
  };
  objects.PBXFileReference[`${fileRef}_comment`] = name;
  objects.PBXBuildFile[buildFile] = { isa: "PBXBuildFile", fileRef, fileRef_comment: name };
  objects.PBXBuildFile[`${buildFile}_comment`] = `${name} in Frameworks`;
  project.pbxFrameworksBuildPhaseObj(targetUuid).files.push({ value: buildFile, comment: `${name} in Frameworks` });
  objects.PBXGroup[groupUuid].children.push({ value: fileRef, comment: name });
}

/** Whether the project has the target already: prebuild runs on a project made fresh, but a second run must not add it twice. */
function hasTarget(project) {
  const targets = project.pbxNativeTargetSection();
  return Object.keys(targets).some((key) => !key.endsWith("_comment") && targets[key].name?.replace(/"/g, "") === TARGET);
}

/** The app target's build setting `name`, or undefined. */
function appSetting(project, name) {
  const first = project.getFirstTarget();
  const list = project.pbxXCConfigurationList()[first.firstTarget.buildConfigurationList];
  const configurations = project.pbxXCBuildConfigurationSection();
  for (const { value } of list?.buildConfigurations ?? []) {
    const setting = configurations[value]?.buildSettings?.[name];
    if (setting !== undefined) {
      return String(setting).replace(/"/g, "");
    }
  }
  return undefined;
}

/**
 * What the `xcode` package leaves that a project shouldn't hold: build files `addPbxGroup` made for the group's files that no phase lists
 * (the phases take the ones they need), and members of the new file references written as the text `undefined` (an `explicitFileType` of
 * `undefined` would stand over the file's real type).
 */
function tidy(objects, before) {
  const listed = new Set();
  for (const isa of ["PBXSourcesBuildPhase", "PBXFrameworksBuildPhase", "PBXResourcesBuildPhase", "PBXCopyFilesBuildPhase", "PBXHeadersBuildPhase"]) {
    for (const phase of Object.values(objects[isa] ?? {})) {
      for (const file of typeof phase === "object" ? phase.files : []) {
        listed.add(file.value);
      }
    }
  }
  for (const key of Object.keys(objects.PBXBuildFile)) {
    const uuid = key.replace(/_comment$/, "");
    if (!before.buildFiles.has(key) && !listed.has(uuid)) {
      delete objects.PBXBuildFile[key];
    }
  }
  for (const [key, file] of Object.entries(objects.PBXFileReference)) {
    if (before.fileRefs.has(key) || typeof file !== "object") {
      continue;
    }
    for (const [member, setting] of Object.entries(file)) {
      if (setting === undefined || setting === "undefined" || setting === "unknown") {
        delete file[member];
      }
    }
  }
}

/**
 * Adds the extension's target to `project` (the `xcode` package's project): its files, its build phases, the core's static library linked and
 * not embedded, its settings, and the app embedding it and depending on it. Returns the project.
 */
function addNoticeTarget(project, { bundleId, version, buildNumber }) {
  if (hasTarget(project)) {
    return project;
  }
  const objects = project.hash.project.objects;
  // The `xcode` package adds a dependency only into sections that exist.
  objects.PBXTargetDependency ??= {};
  objects.PBXContainerItemProxy ??= {};
  const deploymentTarget = appSetting(project, "IPHONEOS_DEPLOYMENT_TARGET") ?? DEFAULT_DEPLOYMENT_TARGET;
  const swiftFiles = SOURCES.map((file) => path.basename(file));
  const files = [...swiftFiles, path.basename(BRIDGING_HEADER), "Info.plist", `${TARGET}.entitlements`];
  const before = { buildFiles: new Set(Object.keys(objects.PBXBuildFile)), fileRefs: new Set(Object.keys(objects.PBXFileReference)) };
  const group = project.addPbxGroup(files, TARGET, TARGET);
  project.addToPbxGroup(group.uuid, project.getFirstProject().firstProject.mainGroup);
  const target = project.addTarget(TARGET, "app_extension", TARGET, `${bundleId}.${EXTENSION_SUFFIX}`);
  project.addBuildPhase(swiftFiles, "PBXSourcesBuildPhase", "Sources", target.uuid);
  project.addBuildPhase([], "PBXResourcesBuildPhase", "Resources", target.uuid);
  project.addBuildPhase([], "PBXFrameworksBuildPhase", "Frameworks", target.uuid);
  linkCore(project, target.uuid, group.uuid);
  project.addTargetDependency(project.getFirstTarget().uuid, [target.uuid]);
  tidy(objects, before);
  const configurations = project.pbxXCBuildConfigurationSection();
  for (const key of Object.keys(configurations)) {
    const settings = configurations[key]?.buildSettings;
    if (settings === undefined || settings.PRODUCT_NAME !== `"${TARGET}"`) {
      continue;
    }
    Object.assign(settings, {
      INFOPLIST_FILE: `${TARGET}/Info.plist`,
      CODE_SIGN_ENTITLEMENTS: `${TARGET}/${TARGET}.entitlements`,
      SWIFT_OBJC_BRIDGING_HEADER: `"${TARGET}/${path.basename(BRIDGING_HEADER)}"`,
      SWIFT_VERSION: "5.0",
      IPHONEOS_DEPLOYMENT_TARGET: deploymentTarget,
      TARGETED_DEVICE_FAMILY: '"1,2"',
      APPLICATION_EXTENSION_API_ONLY: "YES",
      MARKETING_VERSION: version,
      CURRENT_PROJECT_VERSION: buildNumber,
      CODE_SIGN_STYLE: "Automatic",
      // The Rust core's static library calls into the system's Security framework for its randomness.
      OTHER_LDFLAGS: '"$(inherited) -framework Security"',
      CLANG_ENABLE_MODULES: "YES",
    });
  }
  return project;
}

/** Copies the extension's files into the generated project's `ios/SyloNotice/`, with its Info.plist and entitlements written. */
function writeExtensionFiles(iosRoot, bundleId) {
  const folder = path.join(iosRoot, TARGET);
  fs.mkdirSync(folder, { recursive: true });
  for (const file of [...SOURCES, BRIDGING_HEADER]) {
    fs.copyFileSync(file, path.join(folder, path.basename(file)));
  }
  fs.writeFileSync(path.join(folder, "Info.plist"), plist(extensionInfoPlist(bundleId)));
  fs.writeFileSync(path.join(folder, `${TARGET}.entitlements`), plist(extensionEntitlements(bundleId)));
}

/** The app extension EAS makes a provisioning profile for, beside any another plugin declared. */
function withEasExtension(config, bundleId) {
  const extra = config.extra ?? {};
  const eas = extra.eas ?? {};
  const build = eas.build ?? {};
  const experimental = build.experimental ?? {};
  const ios = experimental.ios ?? {};
  const others = (ios.appExtensions ?? []).filter((each) => each.targetName !== TARGET);
  const extension = { targetName: TARGET, bundleIdentifier: `${bundleId}.${EXTENSION_SUFFIX}`, entitlements: extensionEntitlements(bundleId) };
  return {
    ...config,
    extra: { ...extra, eas: { ...eas, build: { ...build, experimental: { ...experimental, ios: { ...ios, appExtensions: [...others, extension] } } } } },
  };
}

function withSyloNoticeExtension(config) {
  const bundleId = config.ios?.bundleIdentifier;
  if (typeof bundleId !== "string" || bundleId === "") {
    return config;
  }
  let next = withEasExtension(config, bundleId);
  next = withEntitlementsPlist(next, (c) => {
    c.modResults[KEYCHAIN] = appGroups(bundleId, c.modResults[KEYCHAIN]);
    return c;
  });
  next = withInfoPlist(next, (c) => {
    c.modResults[GROUP_INFO_KEY] = sharedGroup(bundleId);
    return c;
  });
  next = withDangerousMod(next, [
    "ios",
    (c) => {
      writeExtensionFiles(c.modRequest.platformProjectRoot, bundleId);
      return c;
    },
  ]);
  return withXcodeProject(next, (c) => {
    addNoticeTarget(c.modResults, { bundleId, version: c.version ?? "1.0.0", buildNumber: c.ios?.buildNumber ?? "1" });
    return c;
  });
}

module.exports = withSyloNoticeExtension;
module.exports.TARGET = TARGET;
module.exports.EXTENSION_SUFFIX = EXTENSION_SUFFIX;
module.exports.SOURCES = SOURCES;
module.exports.BRIDGING_HEADER = BRIDGING_HEADER;
module.exports.sharedGroup = sharedGroup;
module.exports.appGroups = appGroups;
module.exports.extensionEntitlements = extensionEntitlements;
module.exports.extensionInfoPlist = extensionInfoPlist;
module.exports.addNoticeTarget = addNoticeTarget;
module.exports.writeExtensionFiles = writeExtensionFiles;
module.exports.withEasExtension = withEasExtension;
