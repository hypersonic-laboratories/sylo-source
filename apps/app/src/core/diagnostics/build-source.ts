// The platform's readings behind build-facts.ts: the OS, the native build (expo-application), the update that runs (expo-updates), the build's
// settings and the protocol minor. Each is read where the platform keeps it, never from the app's config, which an update replaces.
import { SESSION_MINOR } from "@sylo/protocol/client/session";
import { ApplicationReleaseType, applicationId, getIosApplicationReleaseTypeAsync, nativeApplicationVersion, nativeBuildVersion } from "expo-application";
import * as Device from "expo-device";
import * as Updates from "expo-updates";
import { Platform } from "react-native";
import app from "../../../app.json";
import { buildProfileSetting, buildSettings, reportingBuildSettings } from "../config/build-settings.ts";
import type { Environment } from "../config/endpoints.ts";
import { reportingNow } from "../errors/reporting.ts";
import type { BuildReadings, Distribution, RunningUpdate } from "./build-facts.ts";
import type { DeviceReadings } from "./device-facts.ts";
import { rememberedProfile } from "./local-store.ts";

export function readBuild(env: Environment | undefined, connectUrl: string | undefined): BuildReadings {
  return {
    platform: Platform.OS,
    osVersion: osOf(),
    apiLevel: Platform.OS === "android" && typeof Platform.Version === "number" ? Platform.Version : undefined,
    applicationId: given(applicationId),
    appVersion: given(nativeApplicationVersion),
    nativeBuild: given(nativeBuildVersion),
    configVersion: app.expo.version,
    distribution: undefined,
    bundleProfile: buildProfileSetting(),
    rememberedProfile: rememberedProfile(),
    commit: reportingBuildSettings().release,
    env: env ?? given(buildSettings().env) ?? "local",
    update: runningUpdate(),
    protocolMinor: SESSION_MINOR,
    connectUrl,
    reporting: reportingNow(),
  };
}

/** The device's model and OS as the platform names them: expo-device's marketing model first, then the one Android names itself. */
export function readDevice(): DeviceReadings {
  const constants: unknown = Platform.constants;
  const androidModel: unknown = typeof constants === "object" && constants !== null ? Reflect.get(constants, "Model") : undefined;
  return {
    platform: Platform.OS,
    model: given(Device.modelName) ?? (typeof androidModel === "string" ? given(androidModel) : undefined),
    platformVersion: Platform.OS === "web" ? undefined : Platform.Version,
    osName: given(Device.osName),
    osVersion: given(Device.osVersion),
  };
}

// The web build takes no updates, whatever expo-updates' web stand-in says of itself.
function runningUpdate(): RunningUpdate | undefined {
  if (Platform.OS === "web" || !Updates.isEnabled) {
    return undefined;
  }
  return {
    id: given(Updates.updateId),
    publishedAt: Updates.createdAt?.getTime(),
    isEmbedded: Updates.isEmbeddedLaunch,
    isEmergency: Updates.isEmergencyLaunch,
    runtimeVersion: given(Updates.runtimeVersion),
    channel: given(Updates.channel),
  };
}

/** The OS and its version; on the web, the one the browser runs on. */
function osOf(): string | undefined {
  const version = given(Device.osVersion);
  if (Platform.OS !== "web") {
    return version;
  }
  const name = given(Device.osName);
  return name === undefined ? undefined : [name, version].filter((part) => part !== undefined).join(" ");
}

/** A reading the platform gave, or undefined for none or an empty one. */
function given(value: string | null | undefined): string | undefined {
  return value === null || value === undefined || value === "" ? undefined : value;
}

/** How iOS says the binary was signed, which tells a staging build (ad hoc) from TestFlight's (App Store); Android and the web don't say. */
export async function readDistribution(): Promise<Distribution | undefined> {
  if (Platform.OS !== "ios") {
    return undefined;
  }
  try {
    switch (await getIosApplicationReleaseTypeAsync()) {
      case ApplicationReleaseType.SIMULATOR:
        return "simulator";
      case ApplicationReleaseType.DEVELOPMENT:
        return "development";
      case ApplicationReleaseType.AD_HOC:
        return "ad-hoc";
      case ApplicationReleaseType.APP_STORE:
        return "app-store";
      case ApplicationReleaseType.ENTERPRISE:
        return "enterprise";
      default:
        return undefined;
    }
  } catch {
    return undefined;
  }
}
