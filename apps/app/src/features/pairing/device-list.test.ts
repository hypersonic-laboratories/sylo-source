// The plain device list's view (./device-list.ts) over snapshots shaped as the device list's core gives them: the rows a snapshot makes, and
// what each press asks of the core, Remove only after the page's own question.
import { describe, expect, it, type Mock, vi } from "vitest";

import type { DevicesSnapshot, ListedDevice, ListedLogin } from "@/core/devices/devices-core";
import type { DevicesState } from "@/core/devices/use-devices";

import { deviceName, REMOVED_WORDS, readLine, removalLine } from "../../core/devices/words";
import { ago, ahead, DEVICE_LIST_WORDS, type DeviceListView, deviceListView, isListed } from "./device-list";
import { sampleDevices } from "./device-samples";

const NOW = Date.UTC(2026, 9, 16, 12);
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const PLACE = { country: "MX", region: "CDMX", city: "Mexico City" };

const THIS: ListedDevice = {
  kind: "device",
  id: "dGhpcw",
  name: "iPhone 17",
  platform: "ios",
  lastUse: NOW,
  place: PLACE,
  isThis: true,
  isDev: false,
  canRemove: false,
  isRemoving: false,
  canRename: true,
};
const MAC: ListedDevice = {
  kind: "device",
  id: "bWFj",
  name: "MacBook Air",
  platform: "macos",
  lastUse: NOW - 3 * HOUR,
  isThis: false,
  isDev: false,
  canRemove: true,
  isRemoving: false,
  canRename: true,
};
const OPEN: ListedLogin = {
  kind: "login",
  grant: "b3Blbg",
  name: "Chrome on macOS",
  isChrome: true,
  place: PLACE,
  by: THIS.id,
  at: NOW - 2 * HOUR,
  exp: NOW + 10 * HOUR,
  lastUse: NOW,
  isOpen: true,
  canEnd: true,
  isEnding: false,
  canRename: true,
};
const ENDED: ListedLogin = {
  kind: "login",
  grant: "ZW5kZWQ",
  name: "A browser",
  by: "Z29uZQ",
  at: NOW - 9 * DAY,
  exp: NOW + 21 * DAY,
  ended: { at: NOW - 4 * DAY, how: "removed" },
  canEnd: false,
  isEnding: false,
  canRename: false,
};

function devicesState(snapshot: Partial<DevicesSnapshot>): DevicesState {
  return {
    state: "ready",
    devices: [THIS, MAC],
    logins: [OPEN, ENDED],
    notices: [],
    ...snapshot,
    refresh: vi.fn(),
    remove: vi.fn(),
    end: vi.fn(),
    endAll: vi.fn(),
    seen: vi.fn(),
    eraseRemoved: vi.fn(),
    lockOutStanding: vi.fn<DevicesState["lockOutStanding"]>(() => Promise.resolve({ can: false, why: "unavailable" })),
    lockOut: vi.fn<DevicesState["lockOut"]>(() => Promise.resolve({ ok: false, code: "unavailable_here" })),
    dismissRotated: vi.fn(),
    seenWords: vi.fn(),
    rename: vi.fn<DevicesState["rename"]>(() => Promise.resolve({ ok: true })),
  };
}

function asking(id?: string): { id: string | undefined; ask: Mock<(id: string | undefined) => void> } {
  return { id, ask: vi.fn<(id: string | undefined) => void>() };
}

function ready(view: DeviceListView): Extract<DeviceListView, { state: "ready" }> {
  if (view.state !== "ready") throw new Error(`expected the list, got ${view.state}`);
  return view;
}

describe("the rows a snapshot makes", () => {
  it("lists every full device, this one marked, with what it is, its last use and where it joined", () => {
    const view = ready(deviceListView(devicesState({}), NOW, asking()));
    expect(view.devices.map(({ remove: _remove, rename: _rename, ...row }) => row)).toEqual([
      { key: THIS.id, name: "iPhone 17", kind: "iphone", line: "iPhone or iPad · This device", place: "Mexico City, CDMX, Mexico", isThis: true, isNew: false },
      { key: MAC.id, name: "MacBook Air", kind: "mac", line: "Mac · Last used 3 hours ago", isThis: false, isNew: false },
    ]);
  });

  it("lists every web login that is on: when it ends, its use, the device that approved it, where it was", () => {
    const view = ready(deviceListView(devicesState({ logins: [OPEN] }), NOW, asking()));
    expect(view.logins.map(({ end: _end, rename: _rename, ...row }) => row)).toEqual([
      {
        key: OPEN.grant,
        name: "Chrome on macOS",
        isChrome: true,
        line: "Open now · Ends in 10 hours",
        by: "Approved on iPhone 17",
        place: "Mexico City, CDMX, Mexico",
        isNew: false,
      },
    ]);
  });

  it("lists no login that ended, however it ended and however moments ago, and none whose time has passed", () => {
    for (const how of ["cancelled", "removed", "expired", "signed-out"]) {
      const ended = { ...ENDED, ended: { at: NOW - 3 * MINUTE, how } };
      expect(ready(deviceListView(devicesState({ logins: [OPEN, ended] }), NOW, asking())).logins.map((row) => row.key)).toEqual([OPEN.grant]);
    }
    const chrome = { ...OPEN, grant: "Y2hyb21l", isOpen: undefined, ended: { at: NOW - 5_000, how: "cancelled" } };
    expect(ready(deviceListView(devicesState({ logins: [OPEN, chrome] }), NOW, asking())).logins.map((row) => row.key)).toEqual([OPEN.grant]);
    // the core has not read that it lapsed yet: the page does not wait for it
    const lapsed = { ...ENDED, ended: undefined, exp: NOW - 1 };
    expect(ready(deviceListView(devicesState({ logins: [OPEN, lapsed] }), NOW, asking())).logins.map((row) => row.key)).toEqual([OPEN.grant]);
    expect(isListed(OPEN, NOW)).toBe(true);
    expect(isListed(OPEN, OPEN.exp)).toBe(false);
  });

  it("says when a browser was last used, and that a device just added hasn't been used yet", () => {
    const idle = { ...OPEN, isOpen: undefined, lastUse: NOW - 5 * MINUTE };
    const fresh = { ...MAC, lastUse: undefined, added: NOW - 1 * MINUTE };
    const view = ready(
      deviceListView(
        devicesState({ devices: [THIS, fresh], logins: [idle, { ...OPEN, grant: "bmV3", isOpen: undefined, lastUse: undefined }] }),
        NOW,
        asking(),
      ),
    );
    expect(view.logins.map((row) => row.line)).toEqual(["Last used 5 minutes ago · Ends in 10 hours", "Not used yet · Ends in 10 hours"]);
    expect(view.devices[1]?.line).toBe("Mac · Added just now");
  });

  it("names no development jargon, and leaves out a place it doesn't know", () => {
    const dev = { ...MAC, isDev: true, platform: "terminal" as const, place: { country: "XX" } };
    const [, row] = ready(deviceListView(devicesState({ devices: [THIS, dev] }), NOW, asking())).devices;
    expect(row).toMatchObject({ line: "Terminal · Last used 3 hours ago" });
    expect(row).not.toHaveProperty("place");
  });

  it("says when the list has no web login, the core's problem, and reads again on a press", () => {
    const state = devicesState({ logins: [], problem: { code: "network", line: "Can't reach Sylo right now." } });
    const view = ready(deviceListView(state, NOW, asking()));
    expect(view.logins).toEqual([]);
    expect(view.problem).toBe("Can't reach Sylo right now.");
    view.refresh.press();
    expect(state.refresh).toHaveBeenCalledOnce();
  });

  it("lists every device by type with no Rename while a computer that hosts your Sylo hasn't given the names, and says why in your Sylo's words", () => {
    expect(readLine("home_waiting")).toBe("Names show once your Sylo answers from your computer.");
    expect(readLine("home_away")).toBe("Your computer is away, so names show once it's back.");
    for (const state of ["home-waiting", "home-away"]) {
      const view = ready(deviceListView(sampleDevices(state, NOW), NOW, asking()));
      expect(view.problem).toBe(readLine(state === "home-away" ? "home_away" : "home_waiting"));
      expect(view.devices.map((row) => row.name)).toEqual([deviceName("ios"), deviceName("macos"), deviceName("android")]);
      expect(view.devices.some((row) => row.rename !== undefined)).toBe(false);
      expect(view.devices.some((row) => row.place !== undefined)).toBe(false);
    }
  });

  it("keeps the page for a first read that failed: the core's own line and a way to try again, not a loading that never ends", () => {
    const state = devicesState({ state: "loading", devices: [], logins: [], problem: { code: "network", line: "Can't reach Sylo right now." } });
    const view = deviceListView(state, NOW, asking());
    expect(view).toMatchObject({ state: "failed", line: "Can't reach Sylo right now.", retry: { label: DEVICE_LIST_WORDS.retry } });
    if (view.state !== "failed") throw new Error("a failed read");
    view.retry.press();
    expect(state.refresh).toHaveBeenCalledOnce();
    // while nothing is said to have gone wrong, it is still loading
    expect(deviceListView(devicesState({ state: "loading" }), NOW, asking())).toMatchObject({ state: "loading" });
  });

  it("shows the loading, unavailable and removed states plainly", () => {
    expect(deviceListView(devicesState({ state: "loading" }), NOW, asking())).toEqual({ state: "loading", line: DEVICE_LIST_WORDS.loading });
    const unavailable = deviceListView(devicesState({ state: "unavailable" }), NOW, asking());
    expect(unavailable).toMatchObject({ state: "unavailable", line: DEVICE_LIST_WORDS.unavailable, retry: { label: DEVICE_LIST_WORDS.retry } });
    const erased = deviceListView(devicesState({ state: "removed", removed: { at: NOW, isErased: true } }), NOW, asking());
    expect(erased).toEqual({ state: "removed", title: REMOVED_WORDS.title, body: REMOVED_WORDS.body, erased: REMOVED_WORDS.erased });
  });
});

describe("Remove", () => {
  it("is offered on another full device, never on this one, and asks the page first", () => {
    const state = devicesState({});
    const ask = asking();
    const [mine, mac] = ready(deviceListView(state, NOW, ask)).devices;
    expect(mine?.remove).toBeUndefined();
    expect(mac?.confirm).toBeUndefined();
    mac?.remove?.press();
    expect(ask.ask).toHaveBeenCalledWith(MAC.id);
    expect(state.remove).not.toHaveBeenCalled();
  });

  it("goes to the core on the person's yes, naming the device, and the core asks for Face ID, a fingerprint or the passcode", () => {
    const state = devicesState({});
    const ask = asking(MAC.id);
    const mac = ready(deviceListView(state, NOW, ask)).devices[1];
    expect(mac?.confirm).toMatchObject({ title: "Remove MacBook Air?", body: DEVICE_LIST_WORDS.confirmBody });
    // a removed phone or computer keeps the account's keys (no rotation in this version), so the question says a lost one isn't locked out
    expect(mac?.confirm?.body).toContain("if it's lost or stolen, removing it doesn't lock it out yet");
    mac?.confirm?.yes.press();
    expect(state.remove).toHaveBeenCalledWith(MAC.id);
    expect(ask.ask).toHaveBeenCalledWith(undefined);
  });

  it("sends nothing on Cancel", () => {
    const state = devicesState({});
    const ask = asking(MAC.id);
    ready(deviceListView(state, NOW, ask)).devices[1]?.confirm?.no.press();
    expect(ask.ask).toHaveBeenCalledWith(undefined);
    expect(state.remove).not.toHaveBeenCalled();
  });

  it("shows a removal under way as busy, and none where the core says a device can't be removed", () => {
    const busy = ready(deviceListView(devicesState({ devices: [THIS, { ...MAC, isRemoving: true }] }), NOW, asking(MAC.id))).devices[1];
    expect(busy?.remove).toMatchObject({ label: DEVICE_LIST_WORDS.removing, isBusy: true });
    expect(busy?.confirm).toBeUndefined();
    const blocked = ready(deviceListView(devicesState({ devices: [THIS, { ...MAC, canRemove: false }] }), NOW, asking())).devices[1];
    expect(blocked?.remove).toBeUndefined();
  });

  it("leaves the core's line for a removal that didn't go", () => {
    const view = ready(deviceListView(devicesState({ problem: { code: "cancelled", line: removalLine("cancelled") } }), NOW, asking()));
    expect(view.problem).toBe(removalLine("cancelled"));
  });
});

describe("End", () => {
  it("ends a web login that's still on through the core, and isn't offered on one that ended", () => {
    const state = devicesState({});
    const [open, ended] = ready(deviceListView(state, NOW, asking())).logins;
    expect(ended?.end).toBeUndefined();
    open?.end?.press();
    expect(state.end).toHaveBeenCalledWith(OPEN.grant);
  });

  it("shows an ending under way as busy", () => {
    const [open] = ready(deviceListView(devicesState({ logins: [{ ...OPEN, isEnding: true }] }), NOW, asking())).logins;
    expect(open?.end).toMatchObject({ label: DEVICE_LIST_WORDS.ending, isBusy: true });
  });
});

describe("what is new and a removed device", () => {
  it("marks a device added and a browser logged in as new on their own rows, and marks them seen as the page is left", () => {
    const state = devicesState({
      logins: [OPEN],
      notices: [
        { kind: "login", id: OPEN.grant, name: OPEN.name, place: PLACE, at: NOW - 2 * HOUR, canEnd: true },
        { kind: "device", id: MAC.id, name: MAC.name, canEnd: false },
      ],
    });
    const view = ready(deviceListView(state, NOW, asking()));
    expect(view).not.toHaveProperty("notices");
    const [login] = view.logins;
    const mac = view.devices.find((each) => each.key === MAC.id);
    const own = view.devices.find((each) => each.key === THIS.id);
    expect(mac).toMatchObject({ isNew: true });
    expect(mac?.line.startsWith("New · ")).toBe(true);
    expect(login).toMatchObject({ isNew: true });
    expect(login?.line.startsWith("New · ")).toBe(true);
    expect(own).toMatchObject({ isNew: false });
    expect(own?.line).not.toContain("New");
    // Remove and End stay on the row itself
    expect(mac?.remove?.label).toBe("Remove");
    expect(login?.end?.label).toBe("End");
    login?.end?.press();
    expect(state.end).toHaveBeenCalledWith(OPEN.grant);
    expect(state.seen).not.toHaveBeenCalled();
    expect(new Set(view.fresh)).toEqual(new Set([MAC.id, OPEN.grant]));
    view.seen(view.fresh);
    expect(state.seen).toHaveBeenCalledWith(MAC.id);
    expect(state.seen).toHaveBeenCalledWith(OPEN.grant);
  });

  it("marks only the ids it is given and that are still new, so one that arrived while the page was open stays new", () => {
    const state = devicesState({ notices: [{ kind: "device", id: MAC.id, name: MAC.name, canEnd: false }] });
    ready(deviceListView(state, NOW, asking())).seen(["not-new-any-more"]);
    expect(state.seen).not.toHaveBeenCalled();
  });

  it("puts what is new right after this device, and a login that is new first", () => {
    const unused = { ...MAC, id: "bmV3", name: "Never used", lastUse: undefined, added: NOW - HOUR };
    const state = devicesState({
      devices: [THIS, MAC, unused],
      logins: [OPEN, { ...OPEN, grant: "bmV3LWxvZ2lu", name: "Firefox on Linux" }],
      notices: [
        { kind: "device", id: unused.id, name: unused.name, canEnd: false },
        { kind: "login", id: "bmV3LWxvZ2lu", name: "Firefox on Linux", canEnd: true },
      ],
    });
    const view = ready(deviceListView(state, NOW, asking()));
    expect(view.devices.map((each) => each.name)).toEqual([THIS.name, "Never used", MAC.name]);
    expect(view.logins.map((each) => each.name)).toEqual(["Firefox on Linux", OPEN.name]);
  });

  it("marks nothing as new when the core has no notice", () => {
    const state = devicesState({});
    const view = ready(deviceListView(state, NOW, asking()));
    expect([...view.devices, ...view.logins].some((each) => each.isNew)).toBe(false);
    view.seen(view.fresh);
    expect(state.seen).not.toHaveBeenCalled();
    expect(view.logins[0]?.line).not.toContain("New");
  });

  it("offers a removed device the erasing of its keys, as the core words it", () => {
    const state = devicesState({ state: "removed", removed: { at: NOW, isErased: false } });
    const view = deviceListView(state, NOW, asking());
    if (view.state !== "removed") throw new Error(view.state);
    expect(view.erase?.label).toBe(REMOVED_WORDS.erase);
    view.erase?.press();
    expect(state.eraseRemoved).toHaveBeenCalledOnce();
  });
});

describe("Rename on a row", () => {
  it("is offered on every device and on a login that hasn't ended, and on none that can't be renamed", () => {
    const view = ready(deviceListView(devicesState({ logins: [OPEN, { ...OPEN, grant: "dHdv", canRename: false }] }), NOW, asking(), asking()));
    expect(view.devices.map((row) => row.rename?.open.label)).toEqual(["Rename", "Rename"]);
    expect(view.logins.map((row) => row.rename?.open.label)).toEqual(["Rename", undefined]);
  });

  it("opens the edit for that row alone, starting from its record's label", () => {
    const renaming = asking();
    const state = devicesState({ devices: [{ ...THIS, label: "My iPhone" }, MAC] });
    const open = ready(deviceListView(state, NOW, asking(), renaming)).devices[0]?.rename?.open;
    open?.press();
    expect(renaming.ask).toHaveBeenCalledWith(THIS.id);
    const editing = ready(deviceListView(state, NOW, asking(), asking(THIS.id)));
    expect(editing.devices[0]?.rename?.editing?.start).toBe("My iPhone");
    expect(editing.devices[1]?.rename?.editing).toBeUndefined();
  });

  it("saves through the core as a device or a login, closes the edit when it went, and gives the sentence when it didn't", async () => {
    const state = devicesState({});
    const renaming = asking(MAC.id);
    const mac = ready(deviceListView(state, NOW, asking(), renaming)).devices[1]?.rename?.editing;
    expect(await mac?.save("Studio Mac")).toBeUndefined();
    expect(state.rename).toHaveBeenLastCalledWith({ kind: "device", id: MAC.id }, "Studio Mac");
    expect(renaming.ask).toHaveBeenCalledWith(undefined);
    const failing = devicesState({});
    vi.mocked(failing.rename).mockResolvedValueOnce({ ok: false, code: "invalid", line: "Use 1 to 64 characters, with no line breaks." });
    const kept = asking(OPEN.grant);
    const chrome = ready(deviceListView(failing, NOW, asking(), kept)).logins[0]?.rename?.editing;
    expect(await chrome?.save("")).toBe("Use 1 to 64 characters, with no line breaks.");
    expect(failing.rename).toHaveBeenLastCalledWith({ kind: "login", id: OPEN.grant }, "");
    expect(kept.ask).not.toHaveBeenCalled();
  });

  it("tells a Chrome's rename that its name is shown after \"Chrome on\", and no other row's", () => {
    const view = ready(deviceListView(devicesState({}), NOW, asking(), asking(OPEN.grant)));
    const chromes = view.logins.filter((login) => login.rename?.editing !== undefined);
    expect(chromes.length).toBeGreaterThan(0);
    for (const login of chromes) {
      expect(login.rename?.editing?.hint).toContain("Chrome on");
    }
    const phone = ready(deviceListView(devicesState({}), NOW, asking(), asking(THIS.id))).devices[0]?.rename?.editing;
    expect(phone?.hint).toBeUndefined();
  });
});

describe("the words for a time", () => {
  it("says roughly how long ago, and how long until", () => {
    expect([0, 5, 59, 60, 179, 24 * 60, 48 * 60].map((minutes) => ago(NOW - minutes * MINUTE, NOW))).toEqual([
      "just now",
      "5 minutes ago",
      "59 minutes ago",
      "an hour ago",
      "2 hours ago",
      "yesterday",
      "2 days ago",
    ]);
    expect([1, 30, 60, 600, 24 * 60, 30 * 24 * 60].map((minutes) => ahead(NOW + minutes * MINUTE, NOW))).toEqual([
      "in a minute",
      "in 30 minutes",
      "in an hour",
      "in 10 hours",
      "tomorrow",
      "in 30 days",
    ]);
  });
});

describe("the desktop app in the list", () => {
  it("is a computer, registered as its system: Windows' app here, and Linux's", () => {
    const view = deviceListView(sampleDevices("desktop", NOW), NOW, asking());
    if (view.state !== "ready") throw new Error("the sample is ready");
    const mine = view.devices.find((row) => row.isThis);
    expect(mine).toMatchObject({ name: "Sylo on Windows", kind: "windows", line: "Windows computer · This device" });
    expect(view.devices.find((row) => row.name === "Sylo on Linux")).toMatchObject({ kind: "linux", line: expect.stringMatching(/^Linux computer · /) });
  });
});

describe("the icon of a device", () => {
  const kindOf = (device: Partial<ListedDevice>) =>
    ready(deviceListView(devicesState({ devices: [{ ...THIS, isThis: true, ...device }] }), NOW, asking())).devices[0]?.kind;

  it("is its system's: an iPhone, an iPad, an Android phone, a Mac, a Windows PC, a Linux computer, a terminal", () => {
    expect(kindOf({ platform: "ios", name: "iPhone 17" })).toBe("iphone");
    expect(kindOf({ platform: "ios", name: "iPad Pro on iPadOS 26" })).toBe("ipad");
    expect(kindOf({ platform: "android" })).toBe("android");
    expect(kindOf({ platform: "macos" })).toBe("mac");
    expect(kindOf({ platform: "windows" })).toBe("windows");
    expect(kindOf({ platform: "linux" })).toBe("linux");
    expect(kindOf({ platform: "terminal" })).toBe("terminal");
    expect(kindOf({ platform: "web" })).toBe("browser");
    expect(kindOf({ platform: undefined })).toBe("computer");
  });
});

describe("the sample-data build's states", () => {
  it("draws every state its route names", () => {
    const states = [
      "ready",
      "desktop",
      "machine",
      "kinds",
      "notices",
      "confirm",
      "removing",
      "ending",
      "problem",
      "unfinished",
      "loading",
      "unavailable",
      "removed",
      "erased",
      "home-waiting",
      "home-away",
    ];
    expect(states.map((state) => deviceListView(sampleDevices(state, NOW), NOW, asking()).state)).toEqual([
      "ready",
      "ready",
      "ready",
      "ready",
      "ready",
      "ready",
      "ready",
      "ready",
      "ready",
      "ready",
      "loading",
      "unavailable",
      "removed",
      "removed",
      "ready",
      "ready",
    ]);
  });
});

describe("a computer that can sign in for you", () => {
  const WEB: ListedDevice = {
    kind: "device",
    id: "d2Vi",
    name: "Chrome on MacBook Pro",
    platform: "web",
    lastUse: NOW - 2 * HOUR,
    isThis: false,
    isDev: false,
    canRemove: true,
    isRemoving: false,
    canRename: true,
    web: { until: NOW + 20 * DAY, synced: true, scopes: ["core", "vault"] },
  };

  it("devices_row_says_browser_keys_in_software: the row says a browser with its keys in software, and removing it says the Vault gets a new key", () => {
    const view = ready(deviceListView(devicesState({ devices: [THIS, WEB] }), NOW, asking(WEB.id)));
    const row = view.devices.find((each) => each.key === WEB.id);
    expect(row?.kind).toBe("browser");
    expect(row?.line).toContain("Browser, keys in software");
    expect(row?.confirm?.body).toContain("Vault gets a new key");
    expect(row?.confirm?.body).not.toBe(DEVICE_LIST_WORDS.confirmBody);
    expect(JSON.stringify([DEVICE_LIST_WORDS.webType, DEVICE_LIST_WORDS.webConfirmBody])).not.toMatch(/\b(agent|assistant|bot)s?\b|\u2014/i);
  });

  it("offers to take back the chats of one given them, asks first, says that isn't removing it, and only then takes them back", () => {
    const GIVEN: ListedDevice = { ...WEB, web: { until: NOW + 20 * DAY, synced: true, scopes: ["core", "vault"], talk: true, canTakeChats: true } };
    const state = {
      ...devicesState({ devices: [THIS, GIVEN] }),
      takeChatsBack: vi.fn<NonNullable<DevicesState["takeChatsBack"]>>(() => Promise.resolve(true)),
    };
    const ask = asking();
    const row = ready(deviceListView(state, NOW, ask)).devices.find((each) => each.key === WEB.id);
    expect(row?.takeChats?.label).toBe("Take back chats");
    expect(row?.confirm).toBeUndefined();
    row?.takeChats?.press();
    expect(ask.ask).toHaveBeenCalledWith(`chats:${WEB.id}`);
    expect(state.takeChatsBack).not.toHaveBeenCalled();
    const asked = ready(deviceListView(state, NOW, asking(`chats:${WEB.id}`))).devices.find((each) => each.key === WEB.id);
    expect(asked?.confirm?.title).toBe("Take back chats from this browser?");
    // it stays on the account and keeps what it had; removing it is what cuts it off
    expect(asked?.confirm?.body).toContain("stays on your account");
    expect(asked?.confirm?.body).toContain("remove it");
    asked?.confirm?.yes.press();
    expect(state.takeChatsBack).toHaveBeenCalledWith(WEB.id);
    // one not given chats, or a list from a device that can't take them back, offers nothing
    expect(ready(deviceListView(devicesState({ devices: [THIS, WEB] }), NOW, asking())).devices.find((each) => each.key === WEB.id)?.takeChats).toBeUndefined();
    expect(
      ready(deviceListView(devicesState({ devices: [THIS, GIVEN] }), NOW, asking())).devices.find((each) => each.key === WEB.id)?.takeChats,
    ).toBeUndefined();
  });

  it("a removed phone that keeps a lock-out it hasn't seen through offers no erase, says why, and offers Try again", () => {
    const state = devicesState({ state: "removed", removed: { at: 1, isErased: false, rotationKept: true }, devices: [], logins: [] });
    const view = deviceListView(state, 2, asking());
    if (view.state !== "removed") throw new Error("not the removed view");
    expect(view.erase).toBeUndefined();
    expect(view.canLockOut).toBe(true);
    expect(view.kept?.line).toContain("hasn't finished");
    view.kept?.retry.press();
    expect(state.refresh).toHaveBeenCalled();
    // with nothing kept, the erase is offered as before, after the lock-out
    const plain = deviceListView(devicesState({ state: "removed", removed: { at: 1, isErased: false }, devices: [], logins: [] }), 2, asking());
    expect(plain.state === "removed" && plain.erase !== undefined && plain.canLockOut === true).toBe(true);
  });
});
