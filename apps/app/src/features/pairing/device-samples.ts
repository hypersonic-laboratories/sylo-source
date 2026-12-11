/**
 * Dev only, in the sample-data build: the plain device list in each state of its core, from `?state=`, for looking at it without a backend
 * and two devices. Every sentence is the page's or the core's.
 *
 *   /pairing/devices?state=ready|full|desktop|machine|twins|kinds|web|long|notices|confirm|removing|ending|problem|unfinished|loading|failed|unavailable|removed|erased|home-waiting|home-away
 *
 * `machine` is a Mac that is one entry (the desktop app's device and the Mac your Sylo works on, joined by the `machine` both say; add
 * `&macs=bison`) with its Chrome extension inside, a web sign-in beside it and a second extension on no computer. `kinds` is one of each icon.
 *
 * `full` is a busy account: this phone, a Mac window, a Motorola, a terminal, two long names and a Windows PC, three browsers, the labels as the
 * devices stored them before the friendly names (`tidyLabel` reads them as the list's core does). `desktop` is that account as the desktop app
 * on Windows lists it: this device is the Windows app, and the Linux app is on the account too.
 *
 * `home-waiting` and `home-away` are the list of a Sylo that lives on the person's computer before its names could be read there: each entry
 * named by what it runs on, nothing renamed, and the line for a computer not answering yet or away.
 */

import { t } from "@lingui/core/macro";
import type { ListedDevice, ListedLogin } from "@/core/devices/devices-core";
import type { DevicesState } from "@/core/devices/use-devices";
import { chromeName, deviceName, LOGIN_NAME, readLine, removalLine } from "../../core/devices/words";
import { DESKTOP_APPS, tidyLabel } from "../../core/pairing/model-name.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const PLACE = { country: "MX", region: "CDMX", city: "Mexico City" } as const;
const none = () => undefined;
const CALLS = {
  refresh: none,
  remove: () => Promise.resolve(false),
  end: none,
  endAll: none,
  seen: none,
  eraseRemoved: none,
  // sample data stands on a phone whose own key signs, with the words asked for: nothing is signed or sent
  lockOutStanding: () => Promise.resolve({ can: true as const, way: "biometric" as const, words: "ask" as const }),
  lockOut: () => Promise.resolve({ ok: true as const, state: "done" as const }),
  dismissRotated: none,
  seenWords: none,
  rename: () => Promise.resolve({ ok: true as const }),
};

/** The device sample `?state=confirm` asks about. */
export const SAMPLE_ASKED = "c2FtcGxlLW1hYw";

function devices(now: number, removing: boolean): ListedDevice[] {
  return [
    {
      kind: "device",
      id: "c2FtcGxlLXBob25l",
      name: "iPhone 17",
      label: t`iPhone 17`,
      platform: "ios",
      lastUse: now,
      place: PLACE,
      isThis: true,
      isDev: false,
      canRemove: false,
      isRemoving: false,
      canRename: true,
    },
    {
      kind: "device",
      id: SAMPLE_ASKED,
      name: "MacBook Air",
      label: t`MacBook Air`,
      platform: "macos",
      lastUse: now - 3 * HOUR,
      place: PLACE,
      isThis: false,
      added: now - 12 * DAY,
      addedBy: "c2FtcGxlLXBob25l",
      isDev: false,
      canRemove: true,
      isRemoving: removing,
      canRename: !removing,
    },
    {
      kind: "device",
      id: "c2FtcGxlLXBpeGVs",
      name: "An Android device",
      platform: "android",
      lastUse: now - 2 * DAY,
      isThis: false,
      isDev: false,
      canRemove: true,
      isRemoving: false,
      canRename: true,
    },
  ];
}

function logins(now: number, ending: boolean): ListedLogin[] {
  return [
    {
      kind: "login",
      grant: "c2FtcGxlLWdyYW50LW9wZW4",
      name: "Chrome on macOS",
      label: t`Chrome on macOS`,
      place: PLACE,
      by: "c2FtcGxlLXBob25l",
      at: now - 2 * HOUR,
      exp: now + 10 * HOUR,
      lastUse: now,
      isOpen: true,
      canEnd: !ending,
      isEnding: ending,
      canRename: true,
    },
    {
      // a Chrome disconnected a moment ago from its own popup: not listed (features/pairing/device-list.ts `isListed`)
      kind: "login",
      grant: "c2FtcGxlLWdyYW50LWNocm9tZQ",
      name: "Chrome on Mac",
      label: t`Chrome on Mac`,
      isChrome: true,
      by: "c2FtcGxlLXBob25l",
      at: now - HOUR,
      exp: now + 10 * HOUR,
      lastUse: now - 30_000,
      ended: { at: now - 20_000, how: "cancelled" },
      canEnd: false,
      isEnding: false,
      canRename: false,
    },
    {
      kind: "login",
      grant: "c2FtcGxlLWdyYW50LWVuZGVk",
      name: "Safari on iPadOS",
      label: t`Safari on iPadOS`,
      by: SAMPLE_ASKED,
      at: now - 9 * DAY,
      exp: now + 21 * DAY,
      lastUse: now - 5 * DAY,
      ended: { at: now - 4 * DAY, how: "cancelled" },
      canEnd: false,
      isEnding: false,
      canRename: false,
    },
  ];
}

const SF = { country: "US", region: "California", city: "San Francisco" } as const;
const FULL_THIS = "ZnVsbC10aGlz";

function full(now: number): DevicesState {
  const one = (id: string, raw: string, rest: Omit<ListedDevice, "kind" | "id" | "name" | "label" | "isRemoving" | "isDev">): ListedDevice => ({
    kind: "device",
    id,
    name: tidyLabel(raw),
    label: tidyLabel(raw),
    isRemoving: false,
    isDev: false,
    ...rest,
  });
  const base = { canRemove: true, canRename: true, isThis: false, addedBy: FULL_THIS } as const;
  const devicesList = [
    one(FULL_THIS, "SM-F976U1 on samsung/q8quew/q8q:17/CP2A.260605.016/F976U1UEU3A", {
      platform: "android",
      lastUse: now,
      place: SF,
      isThis: true,
      added: now - 40 * DAY,
      canRemove: false,
      canRename: true,
    }),
    one("ZnVsbC1tYWM", "Macintosh on macOS 10.15.7", { ...base, platform: "web", lastUse: now - 2 * DAY, place: SF, added: now - HOUR }),
    one("ZnVsbC1yYXpy", "motorola razr fold 2026 on Android 16", { ...base, platform: "android", lastUse: now - DAY, place: SF, added: now - 31 * DAY }),
    one("ZnVsbC1sYWI", "Debug Agent", { ...base, platform: "terminal", lastUse: now - DAY - 2 * HOUR, added: now - 20 * DAY, addedBy: undefined }),
    one("ZnVsbC1tYnA", "Sam's MacBook Pro 16-inch (Home Office, second floor)", {
      ...base,
      platform: "macos",
      lastUse: now - 3 * HOUR,
      place: SF,
      added: now - 90 * DAY,
    }),
    one("ZnVsbC13aW4", "DESKTOP-4F8K2LQ", { ...base, platform: "windows", lastUse: now - 23 * DAY, added: now - 120 * DAY, addedBy: undefined }),
  ];
  const login = (
    grant: string,
    raw: string,
    rest: Omit<ListedLogin, "kind" | "grant" | "name" | "label" | "isEnding" | "canEnd" | "canRename" | "by" | "at">,
  ): ListedLogin => ({
    kind: "login",
    grant,
    name: tidyLabel(raw),
    label: tidyLabel(raw),
    by: FULL_THIS,
    at: now - 2 * HOUR,
    isEnding: false,
    canEnd: true,
    canRename: true,
    ...rest,
  });
  return {
    ...CALLS,
    state: "ready",
    devices: devicesList,
    logins: [
      login("ZnVsbC1jaHJvbWU", "Chrome on macOS", { place: SF, exp: now + 29 * DAY, lastUse: now, isOpen: true }),
      login("ZnVsbC1zYWZhcmk", "Safari on iOS", { exp: now + 21 * DAY, lastUse: now - 5 * DAY, isOpen: false }),
    ],
    notices: [{ kind: "device", id: "ZnVsbC1tYWM", name: "Mac", at: now - HOUR, canEnd: false }],
    readAt: now,
  };
}

/** `full` seen from the desktop app on Windows: the Windows app is this device, and the Linux app is on the account too. */
function desktop(now: number): DevicesState {
  const all = full(now);
  const app = (id: string, name: string, rest: Pick<ListedDevice, "platform" | "isThis" | "lastUse" | "added" | "canRemove">): ListedDevice => ({
    kind: "device",
    id,
    name,
    label: name,
    place: SF,
    addedBy: FULL_THIS,
    isDev: false,
    isRemoving: false,
    canRename: true,
    ...rest,
  });
  return {
    ...all,
    devices: [
      app("ZnVsbC13aW5kb3dz", DESKTOP_APPS.windows, { platform: "windows", isThis: true, lastUse: now, added: now - 2 * DAY, canRemove: false }),
      ...all.devices.map((device) => (device.isThis ? { ...device, isThis: false, canRemove: true } : device)),
      app("ZnVsbC1saW51eA", DESKTOP_APPS.linux, { platform: "linux", isThis: false, lastUse: now - 6 * DAY, added: now - 9 * DAY, canRemove: true }),
    ],
  };
}

/** The computer `?state=machine` and the Mac look `?macs=bison` (yourmac/devSample.ts) both say they are. */
export const SAMPLE_MACHINE = "bison-machine";

/** One computer: the desktop app's device, its Chrome extension, and (with `?macs=bison`) the Mac, plus the web and an extension of their own. */
function machine(now: number): DevicesState {
  const one = (id: string, label: string, rest: Omit<ListedDevice, "kind" | "id" | "name" | "label" | "isRemoving" | "isDev" | "canRename">): ListedDevice => ({
    kind: "device",
    id,
    name: label,
    label,
    isRemoving: false,
    isDev: false,
    canRename: true,
    ...rest,
  });
  const login = (
    grant: string,
    label: string,
    rest: Omit<ListedLogin, "kind" | "grant" | "name" | "label" | "isEnding" | "canEnd" | "canRename" | "by" | "at" | "exp">,
  ): ListedLogin => ({
    kind: "login",
    grant,
    name: label,
    label,
    by: "c2FtcGxlLXBob25l",
    at: now - 2 * DAY,
    exp: now + 28 * DAY,
    isEnding: false,
    canEnd: true,
    canRename: true,
    ...rest,
  });
  return {
    ...CALLS,
    state: "ready",
    devices: [
      one("c2FtcGxlLXBob25l", "iPhone 17", { platform: "ios", lastUse: now, place: PLACE, isThis: true, canRemove: false }),
      one("mac-app-sample", DESKTOP_APPS.macos, {
        platform: "macos",
        lastUse: now - 3 * HOUR,
        place: SF,
        isThis: false,
        added: now - 12 * DAY,
        addedBy: "c2FtcGxlLXBob25l",
        machine: SAMPLE_MACHINE,
        canRemove: true,
      }),
      one("c2FtcGxlLXBpeGVs", "Pixel 9 on Android 17", { platform: "android", lastUse: now - 2 * DAY, isThis: false, canRemove: true }),
    ],
    logins: [
      login("ext-bison-sample", "Bison", { isChrome: true, machine: SAMPLE_MACHINE, place: SF, lastUse: now - 20 * 60_000, isOpen: false }),
      login("web-chrome-sample", "Chrome on Mac", { place: SF, lastUse: now, isOpen: true }),
      login("web-chrome-bison", "Chrome on Bison", { machine: SAMPLE_MACHINE, lastUse: now - 3 * 60_000, isOpen: true }),
      login("web-safari-sample", "Safari on iPad", { lastUse: now - 5 * DAY, isOpen: false }),
      login("ext-studio-sample", "Studio", { isChrome: true, lastUse: now - DAY, isOpen: false }),
    ],
    notices: [],
    readAt: now,
  };
}

/** Two Chrome sign-ins on the web that read alike, from two cities: Devices tells them apart by the city, never by a guess at the computer. */
function twins(now: number): DevicesState {
  const base = machine(now);
  const chrome = base.logins.find((login) => login.grant === "web-chrome-sample");
  if (chrome === undefined) return base;
  const lisbon = {
    ...chrome,
    grant: "web-chrome-lisbon",
    at: now - 6 * DAY,
    place: { country: "PT", region: "Lisboa", city: "Lisbon" },
    isOpen: false,
    lastUse: now - 2 * DAY,
  };
  return { ...base, logins: [...base.logins, lisbon] };
}

/** The machine account with long names everywhere: a row must still say its one line, and the page its name, at phone width. */
function longNames(now: number): DevicesState {
  const base = machine(now);
  const devices = base.devices.map((device) =>
    device.platform === "android"
      ? { ...device, name: "Alexandra's Pixel 9 Pro Fold in the kitchen", label: t`Alexandra's Pixel 9 Pro Fold in the kitchen` }
      : device,
  );
  const longer = new Map([
    ["Chrome on Mac", "Chrome on Windows 11 Pro Workstation"],
    ["Safari on iPad", "Safari on the iPad Pro in the living room"],
    ["Studio", "Studio Display Mac Pro in the back office"],
  ]);
  const logins = base.logins.map((login) => {
    const label = longer.get(login.label ?? "") ?? login.label;
    return label === undefined ? login : { ...login, name: label, label };
  });
  return { ...base, devices, logins };
}

/** One of each icon: every system a device can be and every browser a sign-in can name, and an extension. */
function kinds(now: number): DevicesState {
  const base = machine(now);
  const one = (id: string, label: string, platform: NonNullable<ListedDevice["platform"]>, rest: Partial<ListedDevice> = {}): ListedDevice => ({
    kind: "device",
    id,
    name: label,
    label,
    platform,
    lastUse: now - HOUR,
    isThis: false,
    isDev: false,
    isRemoving: false,
    canRemove: true,
    canRename: true,
    ...rest,
  });
  const web = (grant: string, label: string): ListedLogin => ({
    kind: "login",
    grant,
    name: label,
    label,
    by: "c2FtcGxlLXBob25l",
    at: now - DAY,
    exp: now + 29 * DAY,
    lastUse: now - 3 * HOUR,
    isEnding: false,
    canEnd: true,
    canRename: true,
  });
  return {
    ...base,
    devices: [
      ...(base.devices[0] ? [base.devices[0]] : []),
      one("kind-ipad", "iPad Pro on iPadOS 26", "ios"),
      one("kind-android", "Pixel 9 on Android 17", "android"),
      one("kind-mac", DESKTOP_APPS.macos, "macos", { machine: "kind-mac-machine" }),
      one("kind-win", DESKTOP_APPS.windows, "windows"),
      one("kind-linux", DESKTOP_APPS.linux, "linux"),
      one("kind-term", "Debug terminal", "terminal"),
    ],
    logins: [
      web("kind-chrome", "Chrome on Mac"),
      web("kind-safari", "Safari on iPhone"),
      web("kind-firefox", "Firefox on Windows"),
      web("kind-edge", "Edge on Windows"),
      web("kind-other", "Opera on Linux"),
      ...base.logins.filter((login) => login.isChrome === true && login.machine === undefined),
    ],
  };
}

/** Two computers that can sign in for you (crypto objects spec, rule 259): one whose passkey may sync to the other computers, one that stays on its computer. */
function webComputers(now: number): DevicesState {
  const base = machine(now);
  const one = (id: string, label: string, web: NonNullable<ListedDevice["web"]>): ListedDevice => ({
    kind: "device",
    id,
    name: label,
    label,
    platform: "web",
    lastUse: now - 2 * HOUR,
    place: SF,
    added: now - 6 * DAY,
    addedBy: "c2FtcGxlLXBob25l",
    isThis: false,
    isDev: false,
    isRemoving: false,
    canRemove: true,
    canRename: true,
    web,
  });
  const scopes = ["connectors", "conversation", "core", "files", "profile", "vault"];
  return {
    ...base,
    devices: [
      ...base.devices,
      one("web-sample-synced", "Chrome on MacBook Pro", { until: now + 24 * DAY, synced: true, scopes }),
      one("web-sample-bound", "Edge on Surface Laptop", { until: now + 3 * DAY, synced: false, scopes }),
    ],
  };
}

/** The list before its names were read: what the chain and the registrations say alone, as the core lists it then. */
function unnamed(now: number, code: "home_waiting" | "home_away"): DevicesState {
  return {
    ...CALLS,
    state: "ready",
    devices: devices(now, false).map(({ label: _label, place: _place, ...device }) => ({ ...device, name: deviceName(device.platform), canRename: false })),
    logins: logins(now, false).map(({ label: _label, place: _place, ...login }) => ({
      ...login,
      name: login.isChrome === true ? chromeName(undefined) : LOGIN_NAME,
      canRename: false,
    })),
    notices: [],
    readAt: now,
    problem: { code, line: readLine(code) },
  };
}

export function sampleDevices(state: string | undefined, now: number): DevicesState {
  const ready: DevicesState = { ...CALLS, state: "ready", devices: devices(now, false), logins: logins(now, false), notices: [], readAt: now };
  switch (state) {
    case "full":
      return full(now);
    case "desktop":
      return desktop(now);
    case "machine":
      return machine(now);
    case "kinds":
      return kinds(now);
    case "web":
      return webComputers(now);
    case "long":
      return longNames(now);
    case "twins":
      return twins(now);
    case "loading":
      return { ...CALLS, state: "loading", devices: [], logins: [], notices: [] };
    case "failed":
      // a first read that did not come back: the core stays loading and says why
      return { ...CALLS, state: "loading", devices: [], logins: [], notices: [], problem: { code: "network", line: readLine("network") } };
    case "unavailable":
      return { ...CALLS, state: "unavailable", devices: [], logins: [], notices: [] };
    case "removed":
      return { ...CALLS, state: "removed", devices: [], logins: [], notices: [], removed: { at: now - HOUR, isErased: false } };
    case "erased":
      return { ...CALLS, state: "removed", devices: [], logins: [], notices: [], removed: { at: now - HOUR, isErased: true } };
    case "notices":
      return {
        ...ready,
        notices: [
          { kind: "login", id: "c2FtcGxlLWdyYW50LW9wZW4", name: "Chrome on macOS", place: PLACE, at: now - 2 * HOUR, canEnd: true },
          { kind: "device", id: "c2FtcGxlLXBpeGVs", name: "An Android device", at: now - 2 * DAY, canEnd: false },
        ],
      };
    case "removing":
      return { ...ready, devices: devices(now, true) };
    case "ending":
      return { ...ready, logins: logins(now, true) };
    case "problem":
      return { ...ready, problem: { code: "cancelled", line: removalLine("cancelled") } };
    case "home-waiting":
      return unnamed(now, "home_waiting");
    case "home-away":
      return unnamed(now, "home_away");
    case "unfinished":
      // This device counts the Mac removed, as its own chain does, while both servers hold another change in its place.
      return {
        ...ready,
        devices: devices(now, false).filter((each) => each.id !== SAMPLE_ASKED),
        problem: { code: "unfinished", line: removalLine("unfinished") },
      };
    default:
      return ready;
  }
}

let remembered: string | undefined;

/** The sample `?state=` asked for, kept for the page a press opens (the device's own page is pushed without the address's parameters). */
export function sampleChoice(asked: string | undefined): string | undefined {
  remembered = asked ?? remembered;
  return remembered;
}
