// What this device says it is in a pairing's offer (crypto objects spec, rule 109): its model and system on a phone ("Pixel 9 on Android
// 17"), its browser and system on the web build ("Chrome on macOS"), the desktop app on its system in the app's window ("Sylo on Windows"),
// from the platform, never a name the person gave it. The approving phone shows it as this device's own word.
import * as Device from "expo-device";
import { Platform } from "react-native";

import { type DesktopSystem, desktopSystem } from "../desktop/system.ts";
import { DESKTOP_APPS, friendlyModel, plainSystem } from "./model-name.ts";

/** The most code points a label holds. */
const MAX_LABEL = 64;
/** Control characters, and the line and paragraph separators, which a label never holds. */
const UNSHOWN = /[\p{Cc}\u2028\u2029]/gu;

/** What the platform says of a device. */
export interface DeviceFacts {
  readonly model?: string | null | undefined;
  /** The maker, which names a model that is only a code. */
  readonly maker?: string | null | undefined;
  readonly os?: string | null | undefined;
  readonly version?: string | null | undefined;
  /** A browser's `User-Agent`, on the web build. */
  readonly userAgent?: string | undefined;
  /** The system of the desktop app's window, where the web build is that window: its web view's `User-Agent` names a browser it isn't. */
  readonly desktop?: DesktopSystem | undefined;
}

/** The label of a device with these facts: 1 to 64 code points with no control character, `A device` when the platform says nothing. */
export function labelFrom(facts: DeviceFacts): string {
  if (facts.desktop !== undefined) {
    return DESKTOP_APPS[facts.desktop];
  }
  const browser = facts.userAgent === undefined ? undefined : browserOf(facts.userAgent);
  // a browser's own User-Agent says its system better than the platform's guess (a headless or an iOS Chrome still names its system)
  const agentSystem = browser === undefined || facts.userAgent === undefined ? undefined : systemOf(facts.userAgent);
  const named = agentSystem ?? systemName(facts.os ?? undefined);
  // a desktop window's User-Agent (no Safari token) freezes its version at 10.15.7, and a version of no system says nothing: only a phone's own is said
  const version = browser === undefined && facts.userAgent === undefined && named !== undefined ? (facts.version ?? undefined) : undefined;
  const system = [named, version].filter((part): part is string => part !== undefined && part !== "").join(" ");
  const what = browser ?? (facts.model === null || facts.model === undefined ? undefined : friendlyModel(facts.model, facts.maker));
  // a computer's own window says what it is once ("Mac"), not "Mac on macOS"
  const text =
    what === "Mac" && system.startsWith("macOS") ? what : [what, system].filter((part): part is string => part !== undefined && part !== "").join(" on ");
  const clean = text.replaceAll(UNSHOWN, "").trim();
  return clean === "" ? "A device" : [...clean].slice(0, MAX_LABEL).join("");
}

/** This device's label, from what the platform says of it now. */
export function deviceLabel(): string {
  const userAgent = Platform.OS === "web" && typeof navigator !== "undefined" ? navigator.userAgent : undefined;
  // Android's `osName` is its build fingerprint on some phones (Samsung's): the platform says what the system is
  const os = Platform.OS === "android" ? "Android" : Device.osName;
  return labelFrom({ model: Device.modelName, maker: Device.manufacturer, os, version: Device.osVersion, userAgent, desktop: desktopSystem() });
}

function systemName(os: string | undefined): string | undefined {
  return os === "Mac OS" ? "macOS" : plainSystem(os);
}

/**
 * The browser a `User-Agent` names, among those people use; undefined for another. Most say Chrome and Safari too, so the specific
 * names come first. `HeadlessChrome` says so; iOS's `CriOS` is Chrome; `FxiOS` is Firefox; `EdgA` and `EdgiOS` are Edge.
 */
function browserOf(userAgent: string): string | undefined {
  const names: readonly (readonly [RegExp, string])[] = [
    [/\bEdg(?:e|A|iOS)?\//, "Edge"],
    [/\b(?:OPR|OPT)\/|\bOpera\b/, "Opera"],
    [/\bVivaldi\//, "Vivaldi"],
    [/\bSamsungBrowser\//, "Samsung Internet"],
    [/\bDuckDuckGo\//, "DuckDuckGo"],
    [/\b(?:Firefox|FxiOS)\//, "Firefox"],
    [/\bHeadlessChrome\//, "Headless Chrome"],
    [/\b(?:Chrome|CriOS)\//, "Chrome"],
    [/\bSafari\//, "Safari"],
  ];
  return names.find(([pattern]) => pattern.test(userAgent))?.[1];
}

/** The system a browser's `User-Agent` names; undefined when it names none of these. */
function systemOf(userAgent: string): string | undefined {
  if (/\biPhone\b|\biPod\b/.test(userAgent)) {
    return "iOS";
  }
  if (/\biPad\b/.test(userAgent)) {
    return "iPadOS";
  }
  if (/\bAndroid\b/.test(userAgent)) {
    return "Android";
  }
  if (/\bCrOS\b/.test(userAgent)) {
    return "ChromeOS";
  }
  if (/\bWindows\b/.test(userAgent)) {
    return "Windows";
  }
  if (/\bMacintosh\b|\bMac OS X\b/.test(userAgent)) {
    return "macOS";
  }
  return /\bLinux\b/.test(userAgent) ? "Linux" : undefined;
}
