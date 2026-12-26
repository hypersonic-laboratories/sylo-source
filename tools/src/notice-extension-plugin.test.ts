// biome-ignore-all lint/security/noSecrets: keychain group names, Xcode's own setting names and a project's ids, which only look random to the check.
// biome-ignore-all lint/style/useNamingConvention: Xcode's build settings, project sections and property-list keys are Apple's names.
// The iPhone's notification extension's config plugin (apps/app/plugins/with-sylo-notice-extension.js), which decides its key custody: the
// shared keychain group is the extension's only one, the app keeps its own group first so nothing it keeps moves, and the extension's target
// links the crypto core and is embedded in the app. Also what the extension's Swift may touch: only the shared group's two items, through
// NoticeKeychain.swift. Whether the system then refuses the extension the app's group needs a phone (a TestFlight build) to see.

import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const APP = fileURLToPath(new URL("../../apps/app/", import.meta.url));
const appRequire = createRequire(`${APP}x.js`);
const plugin = appRequire("./plugins/with-sylo-notice-extension.js") as {
  TARGET: string;
  SOURCES: string[];
  BRIDGING_HEADER: string;
  sharedGroup(bundleId: string): string;
  appGroups(bundleId: string, listed: unknown): string[];
  extensionEntitlements(bundleId: string): Record<string, string[]>;
  extensionInfoPlist(bundleId: string): Record<string, unknown>;
  addNoticeTarget(project: XcodeProject, options: { bundleId: string; version: string; buildNumber: string }): XcodeProject;
  writeExtensionFiles(iosRoot: string, bundleId: string): void;
  withEasExtension(config: Record<string, unknown>, bundleId: string): { extra: { eas: { build: { experimental: { ios: { appExtensions: unknown[] } } } } } };
};
// The `xcode` package the config plugins edit projects with, from where Expo's own plugins resolve it.
const expoRequire = createRequire(appRequire.resolve("expo/config-plugins"));
const xcode = createRequire(expoRequire.resolve("@expo/config-plugins"))("xcode") as { project(path: string): XcodeProject };

interface XcodeProject {
  parseSync(): XcodeProject;
  writeSync(): string;
  hash: { project: { objects: Record<string, Record<string, Record<string, unknown> | string> | undefined> } };
  pbxNativeTargetSection(): Record<string, Record<string, unknown> | string>;
  pbxXCBuildConfigurationSection(): Record<string, { buildSettings?: Record<string, unknown> } | string>;
  getFirstTarget(): { uuid: string };
}

const ID = "im.sylo.app";

// An app's project as Expo's bare template makes it, cut to what the plugin reads and edits: one app target with its three phases.
const PROJECT = `// !$*UTF8*$!
{
	archiveVersion = 1;
	classes = {
	};
	objectVersion = 54;
	objects = {

/* Begin PBXBuildFile section */
		13B07FBC1A68108700A75B9A /* AppDelegate.swift in Sources */ = {isa = PBXBuildFile; fileRef = 13B07FB01A68108700A75B9A /* AppDelegate.swift */; };
/* End PBXBuildFile section */

/* Begin PBXFileReference section */
		13B07F961A680F5B00A75B9A /* Sylo.app */ = {isa = PBXFileReference; explicitFileType = wrapper.application; includeInIndex = 0; path = Sylo.app; sourceTree = BUILT_PRODUCTS_DIR; };
		13B07FB01A68108700A75B9A /* AppDelegate.swift */ = {isa = PBXFileReference; lastKnownFileType = sourcecode.swift; name = AppDelegate.swift; path = Sylo/AppDelegate.swift; sourceTree = "<group>"; };
/* End PBXFileReference section */

/* Begin PBXFrameworksBuildPhase section */
		13B07F8C1A680F5B00A75B9A /* Frameworks */ = {
			isa = PBXFrameworksBuildPhase;
			buildActionMask = 2147483647;
			files = (
			);
			runOnlyForDeploymentPostprocessing = 0;
		};
/* End PBXFrameworksBuildPhase section */

/* Begin PBXGroup section */
		13B07FAE1A68108700A75B9A /* Sylo */ = {
			isa = PBXGroup;
			children = (
				13B07FB01A68108700A75B9A /* AppDelegate.swift */,
			);
			name = Sylo;
			sourceTree = "<group>";
		};
		2D16E6871FA4F8E400B85C8A /* Frameworks */ = {
			isa = PBXGroup;
			children = (
			);
			name = Frameworks;
			sourceTree = "<group>";
		};
		83CBB9F61A601CBA00E9B192 = {
			isa = PBXGroup;
			children = (
				13B07FAE1A68108700A75B9A /* Sylo */,
				2D16E6871FA4F8E400B85C8A /* Frameworks */,
				83CBBA001A601CBA00E9B192 /* Products */,
			);
			indentWidth = 2;
			sourceTree = "<group>";
			tabWidth = 2;
			usesTabs = 0;
		};
		83CBBA001A601CBA00E9B192 /* Products */ = {
			isa = PBXGroup;
			children = (
				13B07F961A680F5B00A75B9A /* Sylo.app */,
			);
			name = Products;
			sourceTree = "<group>";
		};
/* End PBXGroup section */

/* Begin PBXNativeTarget section */
		13B07F861A680F5B00A75B9A /* Sylo */ = {
			isa = PBXNativeTarget;
			buildConfigurationList = 13B07F931A680F5B00A75B9A /* Build configuration list for PBXNativeTarget "Sylo" */;
			buildPhases = (
				13B07F871A680F5B00A75B9A /* Sources */,
				13B07F8C1A680F5B00A75B9A /* Frameworks */,
				13B07F8E1A680F5B00A75B9A /* Resources */,
			);
			buildRules = (
			);
			dependencies = (
			);
			name = Sylo;
			productName = Sylo;
			productReference = 13B07F961A680F5B00A75B9A /* Sylo.app */;
			productType = "com.apple.product-type.application";
		};
/* End PBXNativeTarget section */

/* Begin PBXProject section */
		83CBB9F71A601CBA00E9B192 /* Project object */ = {
			isa = PBXProject;
			attributes = {
				LastUpgradeCheck = 1130;
			};
			buildConfigurationList = 83CBB9FA1A601CBA00E9B192 /* Build configuration list for PBXProject "Sylo" */;
			compatibilityVersion = "Xcode 12.0";
			developmentRegion = en;
			hasScannedForEncodings = 0;
			knownRegions = (
				en,
				Base,
			);
			mainGroup = 83CBB9F61A601CBA00E9B192;
			productRefGroup = 83CBBA001A601CBA00E9B192 /* Products */;
			projectDirPath = "";
			projectRoot = "";
			targets = (
				13B07F861A680F5B00A75B9A /* Sylo */,
			);
		};
/* End PBXProject section */

/* Begin PBXResourcesBuildPhase section */
		13B07F8E1A680F5B00A75B9A /* Resources */ = {
			isa = PBXResourcesBuildPhase;
			buildActionMask = 2147483647;
			files = (
			);
			runOnlyForDeploymentPostprocessing = 0;
		};
/* End PBXResourcesBuildPhase section */

/* Begin PBXSourcesBuildPhase section */
		13B07F871A680F5B00A75B9A /* Sources */ = {
			isa = PBXSourcesBuildPhase;
			buildActionMask = 2147483647;
			files = (
				13B07FBC1A68108700A75B9A /* AppDelegate.swift in Sources */,
			);
			runOnlyForDeploymentPostprocessing = 0;
		};
/* End PBXSourcesBuildPhase section */

/* Begin XCBuildConfiguration section */
		13B07F941A680F5B00A75B9A /* Debug */ = {
			isa = XCBuildConfiguration;
			buildSettings = {
				CODE_SIGN_ENTITLEMENTS = Sylo/Sylo.entitlements;
				IPHONEOS_DEPLOYMENT_TARGET = 16.4;
				PRODUCT_BUNDLE_IDENTIFIER = im.sylo.app;
				PRODUCT_NAME = Sylo;
			};
			name = Debug;
		};
		13B07F951A680F5B00A75B9A /* Release */ = {
			isa = XCBuildConfiguration;
			buildSettings = {
				CODE_SIGN_ENTITLEMENTS = Sylo/Sylo.entitlements;
				IPHONEOS_DEPLOYMENT_TARGET = 16.4;
				PRODUCT_BUNDLE_IDENTIFIER = im.sylo.app;
				PRODUCT_NAME = Sylo;
			};
			name = Release;
		};
		83CBBA201A601CBA00E9B192 /* Debug */ = {
			isa = XCBuildConfiguration;
			buildSettings = {
				SDKROOT = iphoneos;
			};
			name = Debug;
		};
		83CBBA211A601CBA00E9B192 /* Release */ = {
			isa = XCBuildConfiguration;
			buildSettings = {
				SDKROOT = iphoneos;
			};
			name = Release;
		};
/* End XCBuildConfiguration section */

/* Begin XCConfigurationList section */
		13B07F931A680F5B00A75B9A /* Build configuration list for PBXNativeTarget "Sylo" */ = {
			isa = XCConfigurationList;
			buildConfigurations = (
				13B07F941A680F5B00A75B9A /* Debug */,
				13B07F951A680F5B00A75B9A /* Release */,
			);
			defaultConfigurationIsVisible = 0;
			defaultConfigurationName = Release;
		};
		83CBB9FA1A601CBA00E9B192 /* Build configuration list for PBXProject "Sylo" */ = {
			isa = XCConfigurationList;
			buildConfigurations = (
				83CBBA201A601CBA00E9B192 /* Debug */,
				83CBBA211A601CBA00E9B192 /* Release */,
			);
			defaultConfigurationIsVisible = 0;
			defaultConfigurationName = Release;
		};
/* End XCConfigurationList section */
	};
	rootObject = 83CBB9F71A601CBA00E9B192 /* Project object */;
}
`;

function project(): XcodeProject {
  const folder = mkdtempSync(join(tmpdir(), "notice-pbx-"));
  const file = join(folder, "project.pbxproj");
  writeFileSync(file, PROJECT);
  return xcode.project(file).parseSync();
}

/** The objects of `isa` in the project, by uuid, without the comment entries. */
function objects(edited: XcodeProject, isa: string): [string, Record<string, unknown>][] {
  return Object.entries(edited.hash.project.objects[isa] ?? {}).filter((entry): entry is [string, Record<string, unknown>] => typeof entry[1] === "object");
}

function settingsOf(edited: XcodeProject, productName: string): Record<string, unknown>[] {
  return Object.values(edited.pbxXCBuildConfigurationSection())
    .filter((each): each is { buildSettings: Record<string, unknown> } => typeof each === "object" && each.buildSettings !== undefined)
    .map((each) => each.buildSettings)
    .filter((settings) => String(settings.PRODUCT_NAME).replace(/"/g, "") === productName);
}

function extensionTarget(edited: XcodeProject): [string, Record<string, unknown>] {
  const found = objects(edited, "PBXNativeTarget").find(([, target]) => String(target.name).replace(/"/g, "") === plugin.TARGET);
  if (found === undefined) {
    throw new Error("no extension target");
  }
  return found;
}

function filesOfPhase(edited: XcodeProject, phaseUuid: string): string[] {
  for (const isa of ["PBXSourcesBuildPhase", "PBXFrameworksBuildPhase", "PBXResourcesBuildPhase", "PBXCopyFilesBuildPhase"]) {
    const phase = edited.hash.project.objects[isa]?.[phaseUuid];
    if (typeof phase === "object") {
      // the `xcode` package quotes some names in its comments; the names are what count
      return (phase.files as { comment: string }[]).map((file) => file.comment.replace(/"/g, ""));
    }
  }
  return [];
}

describe("the notification extension's keychain groups", () => {
  it("are registered for every build in the app's config", () => {
    expect(readFileSync(`${APP}app.config.ts`, "utf8")).toContain('"./plugins/with-sylo-notice-extension.js",');
  });

  it("give the extension the shared group alone, so the system refuses it the app's own group", () => {
    expect(plugin.sharedGroup(ID)).toBe("$(AppIdentifierPrefix)im.sylo.app.notice");
    expect(plugin.extensionEntitlements(ID)).toEqual({ "keychain-access-groups": ["$(AppIdentifierPrefix)im.sylo.app.notice"] });
    expect(plugin.extensionEntitlements("im.sylo.app.dev")).toEqual({ "keychain-access-groups": ["$(AppIdentifierPrefix)im.sylo.app.dev.notice"] });
  });

  it("keep the app's own group first, where everything it keeps without naming a group stays, and the shared one last", () => {
    expect(plugin.appGroups(ID, undefined)).toEqual(["$(AppIdentifierPrefix)im.sylo.app", "$(AppIdentifierPrefix)im.sylo.app.notice"]);
    // Another plugin's group stays between them, and running twice changes nothing.
    const once = plugin.appGroups(ID, ["$(AppIdentifierPrefix)other", "$(AppIdentifierPrefix)im.sylo.app.notice"]);
    expect(once).toEqual(["$(AppIdentifierPrefix)im.sylo.app", "$(AppIdentifierPrefix)other", "$(AppIdentifierPrefix)im.sylo.app.notice"]);
    expect(plugin.appGroups(ID, once)).toEqual(once);
  });

  it("are named in the extension's Info.plist, which iOS starts as a notification service with this principal class", () => {
    expect(plugin.extensionInfoPlist(ID)).toMatchObject({
      SyloNoticeAccessGroup: "$(AppIdentifierPrefix)im.sylo.app.notice",
      CFBundleShortVersionString: "$(MARKETING_VERSION)",
      NSExtension: {
        NSExtensionPointIdentifier: "com.apple.usernotifications.service",
        NSExtensionPrincipalClass: "$(PRODUCT_MODULE_NAME).NotificationService",
      },
    });
  });

  it("are declared to EAS with the extension's id, so its profile is made, beside any other extension", () => {
    const config = plugin.withEasExtension(
      { extra: { eas: { projectId: "p", build: { experimental: { ios: { appExtensions: [{ targetName: "Other" }] } } } } } },
      ID,
    );
    expect(config.extra.eas.build.experimental.ios.appExtensions).toEqual([
      { targetName: "Other" },
      {
        targetName: "SyloNotice",
        bundleIdentifier: "im.sylo.app.NoticeService",
        entitlements: { "keychain-access-groups": ["$(AppIdentifierPrefix)im.sylo.app.notice"] },
      },
    ]);
    expect((config.extra.eas as unknown as { projectId: string }).projectId).toBe("p");
  });
});

describe("the notification extension's target", () => {
  it("builds its Swift, links the crypto core without embedding it, and is embedded in the app, which waits for it", () => {
    const edited = plugin.addNoticeTarget(project(), { bundleId: ID, version: "1.0.0", buildNumber: "7" });
    const [uuid, target] = extensionTarget(edited);
    expect(target.productType).toBe('"com.apple.product-type.app-extension"');
    const phases = (target.buildPhases as { value: string; comment: string }[]).map((phase) => [phase.comment, filesOfPhase(edited, phase.value)]);
    expect(Object.fromEntries(phases)).toEqual({
      Sources: [
        "NotificationService.swift in Sources",
        "NoticeOpener.swift in Sources",
        "NoticeContent.swift in Sources",
        "ChatAlert.swift in Sources",
        "AlertOpener.swift in Sources",
        "NoticeKeychain.swift in Sources",
      ],
      Resources: [],
      Frameworks: ["SyloCryptoMobile.xcframework in Frameworks"],
    });
    const core = objects(edited, "PBXFileReference").find(([, file]) => file.lastKnownFileType === "wrapper.xcframework")?.[1];
    expect(core).toMatchObject({ path: '"../node_modules/@sylo/crypto-mobile/build/SyloCryptoMobile.xcframework"', sourceTree: "SOURCE_ROOT" });
    // The app copies the extension into its PlugIns folder and depends on it.
    const app = edited.pbxNativeTargetSection()[edited.getFirstTarget().uuid] as { buildPhases: { value: string }[]; dependencies: { value: string }[] };
    const embed = app.buildPhases.map((phase) => edited.hash.project.objects.PBXCopyFilesBuildPhase?.[phase.value]).find((phase) => typeof phase === "object");
    expect(embed).toMatchObject({ dstSubfolderSpec: 13 });
    expect((embed as { files: { comment: string }[] }).files.map((file) => file.comment)).toEqual(["SyloNotice.appex in Copy Files"]);
    const dependency = edited.hash.project.objects.PBXTargetDependency?.[app.dependencies[0]?.value ?? ""];
    expect(dependency).toMatchObject({ target: uuid });
  });

  it("is signed with its own entitlements, takes the app's version and deployment target, and leaves the app's settings as they were", () => {
    const edited = plugin.addNoticeTarget(project(), { bundleId: ID, version: "1.2.3", buildNumber: "42" });
    const settings = settingsOf(edited, "SyloNotice");
    expect(settings).toHaveLength(2);
    for (const each of settings) {
      expect(each).toMatchObject({
        PRODUCT_BUNDLE_IDENTIFIER: '"im.sylo.app.NoticeService"',
        CODE_SIGN_ENTITLEMENTS: "SyloNotice/SyloNotice.entitlements",
        INFOPLIST_FILE: "SyloNotice/Info.plist",
        SWIFT_OBJC_BRIDGING_HEADER: '"SyloNotice/SyloNotice-Bridging-Header.h"',
        IPHONEOS_DEPLOYMENT_TARGET: "16.4",
        APPLICATION_EXTENSION_API_ONLY: "YES",
        MARKETING_VERSION: "1.2.3",
        CURRENT_PROJECT_VERSION: "42",
      });
    }
    for (const each of settingsOf(edited, "Sylo")) {
      expect(each).toEqual({
        CODE_SIGN_ENTITLEMENTS: "Sylo/Sylo.entitlements",
        IPHONEOS_DEPLOYMENT_TARGET: "16.4",
        PRODUCT_BUNDLE_IDENTIFIER: "im.sylo.app",
        PRODUCT_NAME: "Sylo",
      });
    }
  });

  it("is added once however often prebuild runs, and the project still writes", () => {
    const edited = plugin.addNoticeTarget(plugin.addNoticeTarget(project(), { bundleId: ID, version: "1", buildNumber: "1" }), {
      bundleId: ID,
      version: "1",
      buildNumber: "1",
    });
    expect(objects(edited, "PBXNativeTarget").filter(([, target]) => String(target.name).includes("SyloNotice"))).toHaveLength(1);
    const written = edited.writeSync();
    expect(written).toContain("SyloNotice.appex");
    // Nothing the `xcode` package writes as `undefined`, and no build file that no phase lists.
    expect(written).not.toContain("undefined");
    expect(written).not.toContain(" in Resources */ = {isa = PBXBuildFile");
  });

  it("gets the extension's files as they are in the repository, with entitlements naming the shared group alone", () => {
    const ios = mkdtempSync(join(tmpdir(), "notice-ios-"));
    plugin.writeExtensionFiles(ios, ID);
    for (const file of [...plugin.SOURCES, plugin.BRIDGING_HEADER]) {
      expect(readFileSync(join(ios, "SyloNotice", basename(file)), "utf8")).toBe(readFileSync(file, "utf8"));
    }
    const entitlements = readFileSync(join(ios, "SyloNotice", "SyloNotice.entitlements"), "utf8");
    expect(entitlements.match(/<string>[^<]*<\/string>/g)).toEqual(["<string>$(AppIdentifierPrefix)im.sylo.app.notice</string>"]);
    expect(entitlements).toContain("<key>keychain-access-groups</key>");
    const info = readFileSync(join(ios, "SyloNotice", "Info.plist"), "utf8");
    expect(info).toContain("<string>com.apple.usernotifications.service</string>");
    expect(info).toContain("<key>SyloNoticeAccessGroup</key>");
  });
});

describe("what the extension's Swift may touch", () => {
  const read = (file: string) => readFileSync(file, "utf8");
  const keychain = plugin.SOURCES.find((file) => file.endsWith("NoticeKeychain.swift")) ?? "";
  const extensionOnly = plugin.SOURCES.filter((file) => file !== keychain);

  it("reaches the keychain only through NoticeKeychain.swift, never with a call of its own", () => {
    for (const file of extensionOnly) {
      expect(read(file), file).not.toMatch(/SecItem(?:CopyMatching|Add|Update|Delete)|kSecAttrAccessGroup|kSecClass/);
      // What it keeps of its own (the ids it drew lately) stays in its own container: no app group's defaults or folder.
      expect(read(file), file).not.toMatch(/suiteName|containerURL\(forSecurityApplicationGroupIdentifier/);
    }
  });

  it("asks the keychain only with the shared group's queries, never the key module's service or a query without a group", () => {
    const source = read(keychain);
    const calls = [...source.matchAll(/SecItem(?:CopyMatching|Add|Update|Delete)\((.+?) as CFDictionary/g)].map((match) => match[1]?.trim());
    expect(calls.length).toBeGreaterThan(0);
    for (const argument of calls) {
      expect(argument).toMatch(/^(?:query|itemQuery\(group: group, slot: slot\)|keyQuery\(group: group, slot: slot\))$/);
    }
    // Every query it builds names the group it was given.
    for (const builder of ["itemQuery", "keyQuery", "keyAttributes"]) {
      const body = source.slice(source.indexOf(`static func ${builder}(`), source.indexOf("\n  }\n", source.indexOf(`static func ${builder}(`)));
      expect(body, builder).toContain("kSecAttrAccessGroup as String: group");
    }
    // The key module's own service, under which the device's vault and blobs are kept, and the app's secure store, are never named.
    expect(source).not.toMatch(/"im\.sylo\.keys"|SecureStore|expo-secure-store/);
    // No check of the person: the extension can't ask anyone anything.
    expect(source).not.toMatch(/\.userPresence|\.biometryCurrentSet|\.devicePasscode/);
    expect(source).toContain("kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly");
  });
});
