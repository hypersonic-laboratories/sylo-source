// Devices' one list: the device list's rows and the Macs your Sylo works on, as the page draws them.
import type { ListedHost } from "@sylo/protocol/client/frames";
import { describe, expect, it, vi } from "vitest";

import { SAMPLE_MACHINE, sampleDevices } from "../pairing/device-samples";
import { browserMark, countEntries, type DeviceItems, deviceItems, ITEM_WORDS, macKey, webFacts, when } from "./device-items";

const NOW = Date.UTC(2026, 9, 27, 12);
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

const host = (hostId: string, extra: Partial<ListedHost> = {}): ListedHost =>
  ({ hostId, platform: "macos", state: "offline", since: NOW - 4 * DAY, linkedAt: NOW - 20 * DAY, ...extra }) as ListedHost;

function build(macs: readonly ListedHost[], over: { asking?: string; coding?: boolean; turn?: boolean } = {}) {
  const pause = vi.fn();
  const forget = vi.fn();
  const ask = vi.fn();
  const items = deviceItems({
    state: sampleDevices("full", NOW),
    now: NOW,
    asking: { id: over.asking, ask },
    renaming: { id: undefined, ask: () => undefined },
    mac: {
      macs,
      pausing: new Map(),
      work: { turn: over.turn === true, runs: [] },
      failed: new Map(),
      syloName: "Max",
      pause,
      stop: () => undefined,
      forget,
      ...(over.coding ? { coding: () => undefined } : {}),
    },
  });
  return { items, pause, forget, ask };
}

describe("the names", () => {
  it("never show a model code, a build fingerprint, a frozen version or a lab's name", () => {
    const { items } = build([]);
    const names = [items.mine, ...items.others, ...items.logins].map((item) => item?.name);
    expect(names).toContain("Galaxy Z Fold8 Ultra");
    expect(names).toContain("Sylo on Mac");
    expect(names).toContain("Motorola razr fold 2026");
    expect(names).toContain("Debug terminal");
    expect(names).toContain("Chrome on Mac");
    expect(names).toContain("Safari on iPhone");
    for (const name of names) {
      expect(name, String(name)).not.toMatch(/SM-F976|samsung\/|10\.15\.7|Macintosh|Debug Agent|macOS|iOS$/);
    }
  });

  it("put the system under the name: it is a fact of its own, never part of the title", () => {
    const { items } = build([]);
    expect(items.mine?.facts[0]).toEqual({ label: "System", value: "Android 17" });
    expect(items.mine?.meta).toBe("This device");
  });
});

describe("a browser's name", () => {
  const browsers = ["Edge on Windows", "Chrome on Windows", "Firefox on Windows", "Edge on Linux", "Chrome on Linux", "Firefox on Linux", "Chrome on ChromeOS"];

  it("keeps its system, so a Windows Edge reads 'Edge on Windows' in the list, on its page and as an approver", () => {
    const full = sampleDevices("full", NOW);
    const first = full.devices[1];
    if (first === undefined) throw new Error("the sample has a second device");
    const state = {
      ...full,
      devices: [
        ...full.devices,
        ...browsers.map((label, index) => ({
          ...first,
          id: `br${index}`,
          name: label,
          label,
          platform: "web" as const,
          addedBy: index === 0 ? undefined : `br${index - 1}`,
        })),
      ],
    };
    const items = deviceItems({
      state,
      now: NOW,
      asking: { id: undefined, ask: vi.fn() },
      renaming: { id: undefined, ask: () => undefined },
      mac: {
        macs: [],
        pausing: new Map(),
        work: { turn: false, runs: [] },
        failed: new Map(),
        syloName: "Max",
        pause: vi.fn(),
        stop: () => undefined,
        forget: vi.fn(),
      },
    });
    const names = items.all.map((item) => item.name);
    for (const label of browsers) {
      expect(names, label).toContain(label);
    }
    const second = items.all.find((item) => item.key === "br1");
    expect(second?.facts.find((fact) => fact.label === "Approved on")?.value).toBe("Edge on Windows");
    expect(second?.facts[0]).toEqual({ label: "Type", value: "Browser device" });
  });
});

describe("the desktop app as a device", () => {
  function desktopItems() {
    return deviceItems({
      state: sampleDevices("desktop", NOW),
      now: NOW,
      asking: { id: undefined, ask: vi.fn() },
      renaming: { id: undefined, ask: () => undefined },
    });
  }

  it("is the app on its system, a computer, never a browser: the Windows app here, and the Linux app", () => {
    const items = desktopItems();
    expect(items.mine?.name).toBe("Sylo on Windows");
    expect(items.mine?.kind).toBe("windows");
    expect(items.mine?.facts[0]).toEqual({ label: "Type", value: "Windows app" });
    const linux = items.others.find((item) => item.name === "Sylo on Linux");
    expect(linux?.kind).toBe("linux");
    expect(linux?.facts[0]).toEqual({ label: "Type", value: "Linux app" });
  });

  it("leaves a Windows PC that isn't the app a Windows computer", () => {
    const pc = desktopItems().others.find((item) => item.name === "DESKTOP-4F8K2LQ");
    expect(pc?.kind).toBe("windows");
    expect(pc?.facts[0]).toEqual({ label: "Type", value: "Windows computer" });
  });
});

describe("the Macs among the devices", () => {
  it("are listed with the others, by when each was last used", () => {
    const { items } = build([host("h1", { state: "ready", since: NOW - HOUR, label: "Studio" }), host("h2", { label: "Attic" })]);
    const names = items.others.map((item) => item.name);
    expect(names).toContain("Studio");
    expect(names).toContain("Attic");
    // a Mac that is on is in use now, so it is first among those not new
    const rest = items.others.filter((item) => !item.isNew);
    expect(rest[0]?.name).toBe("Studio");
    expect(items.all.map((item) => item.key)).toContain(macKey("h2"));
  });

  it("say how each stands, the way the Mac's page always did", () => {
    const { items } = build([host("h1", { state: "paused", label: "Studio" }), host("h2", { state: "ready", acting: "mail", label: "Air" }), host("h3")]);
    const line = (key: string) => items.all.find((item) => item.key === key)?.meta;
    expect(line(macKey("h1"))).toBe("Paused");
    expect(line(macKey("h2"))).toBe("Working in Mail");
    expect(line(macKey("h3"))).toMatch(/^Asleep since /);
  });

  it("are told apart when two give the same name, by the order they were linked", () => {
    const { items } = build([host("b", { linkedAt: NOW - 3 * DAY }), host("a", { linkedAt: NOW - 9 * DAY })]);
    const name = (key: string) => items.all.find((item) => item.key === key)?.name;
    expect([name(macKey("a")), name(macKey("b"))]).toEqual(["Mac 1", "Mac 2"]);
    // the desktop app's own window is "Sylo on Mac", a Mac Sylo works on is "Mac": two rows never read alike, and the page says what each is
    expect(items.others.find((item) => item.what === "device" && item.name === "Sylo on Mac")?.facts[0]).toEqual({ label: "Type", value: "Mac app" });
    const same = new Set(items.others.map((item) => item.name));
    expect(same.size).toBe(items.others.length);
    // a Mac that gives its own name keeps it
    expect(build([host("a", { label: "Studio" })]).items.all.find((item) => item.key === macKey("a"))?.name).toBe("Studio");
  });

  it("says what Pause and Stop do to a screen reader, in the Sylo's name", () => {
    const { items } = build([host("h1", { state: "ready", label: "Studio", acting: "mail" })], { turn: true });
    const mac = items.all.find((item) => item.key === macKey("h1"));
    expect(mac?.actions.find((action) => action.label === ITEM_WORDS.pause)?.hint).toBe("Stops Max there at once. Only you can resume it, on the Mac.");
    expect(mac?.actions.find((action) => action.label === ITEM_WORDS.stop)?.hint).toBe("Stops what Max is doing on it now");
  });

  it("names the numbered device in the question before Remove", () => {
    const { items } = build([host("a", { label: "Studio", linkedAt: NOW - 9 * DAY }), host("b", { label: "Studio", linkedAt: NOW - 3 * DAY })], {
      asking: macKey("b"),
    });
    const asked = items.all.find((item) => item.key === macKey("b"));
    expect(asked?.name).toBe("Studio 2");
    expect(asked?.confirm?.title).toBe("Remove Studio 2?");
  });

  it("each carry Pause and Remove on their own page, and what the Mac says of itself", () => {
    const { items, pause, ask } = build([host("h1", { state: "ready", label: "Studio" })], { coding: true });
    const mac = items.all.find((item) => item.key === macKey("h1"));
    expect(mac?.what).toBe("mac");
    expect(mac?.actions.map((action) => action.label)).toEqual([ITEM_WORDS.pause, ITEM_WORDS.codingSessions]);
    mac?.actions[0]?.press();
    expect(pause).toHaveBeenCalledWith("h1");
    expect(mac?.main?.label).toBe(ITEM_WORDS.removeMac);
    mac?.main?.press();
    expect(ask).toHaveBeenCalledWith(macKey("h1"));
    expect(mac?.facts.map((fact) => fact.label)).toEqual(["Status", "Type", "Linked"]);
    expect(mac?.note).toBe("To change what Max can do there, use Sylo on the Mac.");
  });

  it("have no Pause once paused, and remove only after the question is answered", () => {
    const paused = build([host("h1", { state: "paused", label: "Studio" })]).items.all.find((item) => item.key === macKey("h1"));
    expect(paused?.actions).toEqual([]);
    const { items, forget, ask } = build([host("h1", { label: "Studio" })], { asking: macKey("h1") });
    const mac = items.all.find((item) => item.key === macKey("h1"));
    expect(mac?.confirm?.title).toBe("Remove Studio?");
    expect(mac?.confirm?.body).toBe("Max stops working there at once. To link it again, set it up in Sylo on the Mac.");
    expect(forget).not.toHaveBeenCalled();
    mac?.confirm?.yes.press();
    expect(forget).toHaveBeenCalledWith("h1");
    expect(ask).toHaveBeenLastCalledWith(undefined);
  });

  it("are not listed where this window does not list Macs", () => {
    const items = deviceItems({
      state: sampleDevices("full", NOW),
      now: NOW,
      asking: { id: undefined, ask: () => undefined },
      renaming: { id: undefined, ask: () => undefined },
    });
    expect(items.all.some((item) => item.what === "mac")).toBe(false);
  });
});

describe("a linked PC", () => {
  const pc = (hostId: string, extra: Partial<ListedHost> = {}) => host(hostId, { platform: "windows", ...extra });

  // breaks if a computer Sylo works on is always written as a Mac
  it("is called a PC on its page: its type, Pause, Remove, the question and the note", () => {
    const { items } = build([pc("p1", { state: "ready", label: "Desk" })], { asking: macKey("p1") });
    const item = items.all.find((each) => each.key === macKey("p1"));
    expect(item?.kind).toBe("windows");
    expect(item?.facts.find((fact) => fact.label === "Type")?.value).toBe("Windows computer");
    expect(item?.actions[0]).toMatchObject({ label: "Pause your PC", hint: "Stops Max there at once. Only you can resume it, on the PC." });
    expect(item?.main?.label).toBe("Remove this PC");
    expect(item?.confirm?.body).toBe("Max stops working there at once. To link it again, set it up in Sylo on the PC.");
    expect(item?.note).toBe("To change what Max can do there, use Sylo on the PC.");
  });

  // breaks if an asleep computer that lists no name is "Mac"
  it("is 'PC' while asleep with no name", () => {
    const { items } = build([pc("p1", { label: undefined })]);
    expect(items.all.find((each) => each.key === macKey("p1"))?.name).toBe("PC");
  });
});

describe("a device's page", () => {
  it("asks the removal's two short sentences, and says Remove from account", () => {
    const state = sampleDevices("full", NOW);
    const id = state.devices.find((each) => !each.isThis)?.id;
    const items = deviceItems({
      state,
      now: NOW,
      asking: { id, ask: () => undefined },
      renaming: { id: undefined, ask: () => undefined },
    });
    const asked = items.others.find((item) => item.key === id);
    expect(asked?.confirm?.body).toContain("To use it again, add it from a device on your account.");
    expect(asked?.main?.label).toBe(ITEM_WORDS.removeDevice);
  });

  it("says how long ago in a few plain words", () => {
    expect(when(NOW - 3 * DAY, NOW)).toBe("3 days ago");
    expect(when(NOW - 21 * DAY, NOW)).toBe("3 weeks ago");
    expect(when(NOW - DAY, NOW)).toBe("Yesterday");
  });
});

const BISON = host("bison-link", { state: "ready", since: NOW - HOUR, label: "Bison", machine: SAMPLE_MACHINE });

function machine(
  over: {
    macs?: readonly ListedHost[];
    asking?: string;
    remove?: (id: string) => Promise<boolean>;
    end?: (grant: string) => void;
    devices?: ReturnType<typeof sampleDevices>["devices"];
    logins?: ReturnType<typeof sampleDevices>["logins"];
  } = {},
) {
  const base = sampleDevices("machine", NOW);
  const state = {
    ...base,
    devices: over.devices ?? base.devices,
    logins: over.logins ?? base.logins,
    remove: vi.fn(over.remove ?? (() => Promise.resolve(true))),
    end: vi.fn(over.end ?? (() => undefined)),
    endAll: vi.fn(),
  };
  const forget = vi.fn();
  const ask = vi.fn();
  const items: DeviceItems = deviceItems({
    state,
    now: NOW,
    asking: { id: over.asking, ask },
    renaming: { id: undefined, ask: () => undefined },
    mac: {
      macs: over.macs ?? [BISON],
      pausing: new Map(),
      work: { turn: false, runs: [] },
      failed: new Map(),
      syloName: "Max",
      pause: vi.fn(),
      stop: () => undefined,
      forget,
      coding: () => undefined,
    },
  });
  return { items, state, forget, ask };
}

describe("a Chrome extension and Sylo on the web", () => {
  it("are two kinds, read from the grant and not the name, in two sections", () => {
    const { items } = machine({ macs: [] });
    expect(items.logins.map((item) => [item.what, item.name])).toEqual([
      ["web", "Chrome on Mac"],
      ["web", "Safari on iPad"],
    ]);
    // the one on a computer sits in that computer's page, the one on none is listed on its own: both are extensions with their own page
    expect(items.all.filter((item) => item.what === "extension").map((item) => item.name)).toEqual(["Chrome extension on Studio", "Chrome extension on Bison"]);
    expect(items.extensions.map((item) => item.name)).toEqual(["Chrome extension on Studio"]);
    // a web sign-in whose label reads like an extension's is still a web sign-in
    const looks = sampleDevices("machine", NOW);
    const swapped = {
      ...looks,
      logins: looks.logins
        .filter((login) => login.grant !== "web-chrome-bison")
        .map((login) => (login.isChrome === true ? { ...login, isChrome: undefined } : { ...login, isChrome: true as const })),
    };
    const other = deviceItems({ state: swapped, now: NOW, asking: { id: undefined, ask: vi.fn() }, renaming: { id: undefined, ask: vi.fn() } });
    // the one that says its computer (Bison) sits inside that computer's page
    expect(other.logins.map((item) => item.name)).toEqual(["Studio"]);
    expect(
      other.all
        .filter((item) => item.what === "web")
        .map((item) => item.name)
        .sort(),
    ).toEqual(["Bison", "Studio"]);
  });

  describe("two browsers of one name", () => {
    const base = sampleDevices("machine", NOW);
    const chrome = base.logins.find((login) => login.grant === "web-chrome-sample");
    const twin = (grant: string, at: number, extra: Record<string, unknown>) => ({
      ...(chrome as NonNullable<typeof chrome>),
      grant,
      at,
      isOpen: false,
      ...extra,
    });
    const city = (name: string) => ({ city: name, region: "XX", country: "US" });
    const names = (logins: ReturnType<typeof sampleDevices>["logins"]) =>
      machine({ macs: [], logins })
        .items.logins.filter((item) => item.name.startsWith("Chrome on Mac"))
        .map((item) => item.name);

    it("are told by the city each signed in from when every one has its own", () => {
      const logins = [twin("one", 1, { place: city("Berlin") }), twin("two", 2, { place: city("Lisbon") })];
      expect(names(logins)).toEqual(["Chrome on Mac · Berlin", "Chrome on Mac · Lisbon"]);
    });

    it("fall back to the device that approved each, then to a number, and never guess at a computer", () => {
      const sameCity = { place: city("Berlin") };
      const byPhone = [twin("one", 1, { ...sameCity, by: "c2FtcGxlLXBob25l" }), twin("two", 2, { ...sameCity, by: "mac-app-sample" })];
      expect(names(byPhone)).toEqual(["Chrome on Mac · iPhone 17", "Chrome on Mac · Sylo on Mac"]);
      expect(names([twin("one", 1, sameCity), twin("two", 2, sameCity)])).toEqual(["Chrome on Mac 1", "Chrome on Mac 2"]);
    });
  });

  it("each have their own icon: the browser's for a sign-in, the extension's for a link", () => {
    const { items } = machine({ macs: [] });
    expect(items.logins.map((item) => item.kind)).toEqual(["chrome", "safari"]);
    expect(items.all.filter((item) => item.what === "extension").map((item) => item.kind)).toEqual(["extension", "extension"]);
    expect(["Chrome on Mac", "Safari on iPhone", "Firefox on Windows", "Edge on Windows", "Opera on Linux", undefined].map(browserMark)).toEqual([
      "chrome",
      "safari",
      "firefox",
      "edge",
      "browser",
      "browser",
    ]);
  });

  it("say exactly what stops, and have a Cancel and a button named for what it does", () => {
    const web = machine({ macs: [], asking: "web-chrome-sample" }).items.logins[0];
    expect(web?.main?.label).toBe("Sign out of this browser");
    expect(web?.confirm).toMatchObject({
      title: "Sign out of Chrome on Mac?",
      body: "Sylo in Chrome on Mac will be signed out. To use it there again, sign in to Sylo on the web.",
      yes: { label: "Sign out" },
      no: { label: "Cancel" },
    });
    const extension = machine({ macs: [], asking: "ext-bison-sample" }).items.all.find((item) => item.key === "ext-bison-sample");
    expect(extension?.main?.label).toBe("Remove this extension");
    expect(extension?.confirm).toMatchObject({
      title: "Remove the Chrome extension on Bison?",
      body: "Sylo will no longer use Chrome on Bison. To use it again, link the extension from Chrome.",
      yes: { label: "Remove extension" },
      no: { label: "Cancel" },
    });
  });

  it("asks before ending, and ends only on the button", () => {
    const first = machine({ macs: [] });
    const web = first.items.logins[0];
    web?.main?.press();
    expect(first.ask).toHaveBeenCalledWith("web-chrome-sample");
    expect(first.state.end).not.toHaveBeenCalled();
    const asked = machine({ macs: [], asking: "web-chrome-sample" });
    asked.items.logins[0]?.confirm?.no.press();
    expect(asked.state.end).not.toHaveBeenCalled();
    asked.items.logins[0]?.confirm?.yes.press();
    expect(asked.ask).toHaveBeenLastCalledWith(undefined);
    expect(asked.state.end).toHaveBeenCalledOnce();
  });

  it("lists none that ended or lapsed", () => {
    const base = sampleDevices("machine", NOW);
    const [first, second] = base.logins;
    if (first === undefined || second === undefined) throw new Error("the sample has logins");
    const state = { ...base, logins: [{ ...first, ended: { at: NOW - 1000, how: "cancelled" } }, { ...second, exp: NOW - 1 }, ...base.logins.slice(2)] };
    const items = deviceItems({ state, now: NOW, asking: { id: undefined, ask: vi.fn() }, renaming: { id: undefined, ask: vi.fn() } });
    expect(items.logins.map((item) => item.key)).toEqual(["web-safari-sample"]);
    expect(items.all.map((item) => item.key)).not.toContain(first.grant);
    expect(items.all.map((item) => item.key)).not.toContain(second.grant);
  });
});

describe("a computer as one entry", () => {
  it("joins the desktop app's device and the Mac by the machine they both say: one name, its details, then its controls", () => {
    const { items } = machine();
    const computers = items.others.filter((item) => item.kind === "mac");
    expect(computers).toHaveLength(1);
    const bison = computers[0];
    expect(bison?.name).toBe("Bison");
    expect(bison?.aliases).toEqual([macKey("bison-link")]);
    expect(bison?.what).toBe("mac");
    expect(bison?.facts.map((fact) => fact.label)).toEqual(["Status", "Where", "Added", "Last used", "Approved on"]);
    expect(bison?.meta).toBe("On");
    expect(bison?.actions.map((action) => action.label)).toEqual([ITEM_WORDS.pause, ITEM_WORDS.codingSessions]);
    expect(bison?.rename?.open.label).toBe("Rename");
    expect(bison?.main?.label).toBe(ITEM_WORDS.removeMac);
    // neither of the two is left as an entry of its own
    expect(items.all.map((item) => item.name)).not.toContain("Sylo on Mac");
    expect(items.all.filter((item) => item.key === macKey("bison-link"))).toHaveLength(0);
  });

  it("holds the computer's Chrome extension inside it, and lists the one on no computer on its own", () => {
    const { items } = machine();
    const bison = items.others.find((item) => item.name === "Bison");
    expect(bison?.parts?.[0]).toEqual({ key: "ext-bison-sample", name: "Chrome extension", meta: expect.stringContaining("Used"), kind: "extension" });
    expect(items.extensions.map((item) => item.name)).toEqual(["Chrome extension on Studio"]);
    // its page still opens, for its own Remove
    expect(items.all.find((item) => item.key === "ext-bison-sample")?.what).toBe("extension");
  });

  it("holds a web sign-in that said its computer inside that computer's page, named for it, and lists the others on their own (rule 1103)", () => {
    const { items } = machine();
    const bison = items.others.find((item) => item.name === "Bison");
    expect(bison?.parts?.map((part) => [part.key, part.name])).toEqual([
      ["ext-bison-sample", "Chrome extension"],
      ["web-chrome-bison", "Chrome on Bison"],
    ]);
    expect(items.logins.map((item) => item.name).sort()).toEqual(["Chrome on Mac", "Safari on iPad"]);
    // its page still opens, for its own rename and Sign out
    expect(items.all.find((item) => item.key === "web-chrome-bison")?.what).toBe("web");
    // a computer no entry stands for leaves it listed on its own, as before
    const base = sampleDevices("machine", NOW);
    const stray = machine({ logins: base.logins.map((login) => (login.grant === "web-chrome-bison" ? { ...login, machine: "no-such-computer" } : login)) });
    expect(stray.items.logins.map((item) => item.name).sort()).toEqual(["Chrome on Bison", "Chrome on Mac", "Safari on iPad"]);
  });

  it("holds an extension inside a computer's device even where no Mac is listed", () => {
    const { items } = machine({ macs: [] });
    const device = items.others.find((item) => item.key === "mac-app-sample");
    expect(device?.name).toBe("Sylo on Mac");
    expect(device?.parts?.map((part) => part.key)).toEqual(["ext-bison-sample", "web-chrome-bison"]);
  });

  it("never joins by name: a Mac and a device that say no machine, or two machines, stay two entries", () => {
    for (const mac of [
      host("no-machine", { state: "ready", label: "Sylo on Mac" }),
      host("other", { state: "ready", label: "Bison", machine: "b3RoZXItbWFjaGluZQ" }),
    ]) {
      const { items } = machine({ macs: [mac] });
      expect(items.all.some((item) => item.key === macKey(mac.hostId))).toBe(true);
      expect(items.all.some((item) => item.key === "mac-app-sample")).toBe(true);
    }
  });

  it("keeps the name the person gave the device, and an older link of the same computer as an entry of its own", () => {
    const state = sampleDevices("machine", NOW);
    const renamed = {
      ...state,
      devices: state.devices.map((device) => (device.machine === undefined ? device : { ...device, name: "Studio Mac", label: "Studio Mac" })),
    };
    const stale = host("stale-link", { state: "offline", label: undefined, machine: SAMPLE_MACHINE, linkedAt: NOW - 90 * DAY });
    const items = deviceItems({
      state: renamed,
      now: NOW,
      asking: { id: undefined, ask: vi.fn() },
      renaming: { id: undefined, ask: vi.fn() },
      mac: {
        macs: [BISON, stale],
        pausing: new Map(),
        work: { turn: false, runs: [] },
        failed: new Map(),
        syloName: "Max",
        pause: vi.fn(),
        stop: vi.fn(),
        forget: vi.fn(),
      },
    });
    expect(items.others.find((item) => item.aliases?.includes(macKey("bison-link")))?.name).toBe("Studio Mac");
    expect(items.all.some((item) => item.key === macKey("stale-link"))).toBe(true);
  });

  it("removes the device and then the link with one question, and the link only once the device is gone", async () => {
    const asked = machine({ asking: "mac-app-sample" });
    const bison = asked.items.others.find((item) => item.name === "Bison");
    expect(bison?.confirm).toMatchObject({
      title: "Remove Bison?",
      yes: { label: "Remove" },
      no: { label: "Cancel" },
    });
    expect(bison?.confirm?.body).toContain("the Mac leaves your account");
    expect(bison?.confirm?.body).toContain("if it's lost or stolen, removing it doesn't lock it out yet");
    expect(bison?.confirm?.body).toContain("Its Chrome extension stops working too.");
    expect(bison?.confirm?.body).not.toContain("stays linked");
    bison?.confirm?.yes.press();
    expect(asked.state.remove).toHaveBeenCalledWith("mac-app-sample");
    await vi.waitFor(() => expect(asked.forget).toHaveBeenCalledWith("bison-link"));
    // the Chrome extension on that computer ends with it, after the device is off the account, and no other login does
    await vi.waitFor(() => expect(asked.state.endAll).toHaveBeenCalledWith(["ext-bison-sample"]));
    expect(asked.state.end).not.toHaveBeenCalled();

    const dismissed = machine({ asking: "mac-app-sample", remove: () => Promise.resolve(false) });
    dismissed.items.others.find((item) => item.name === "Bison")?.confirm?.yes.press();
    await Promise.resolve();
    await Promise.resolve();
    expect(dismissed.forget).not.toHaveBeenCalled();
    expect(dismissed.state.endAll).not.toHaveBeenCalled();
  });

  it("ends the extension of a computer whose Mac has no device on the account too, in the same question", () => {
    const loose = host("bison-link", { state: "ready", since: NOW - HOUR, label: "Bison", machine: SAMPLE_MACHINE });
    const base = sampleDevices("machine", NOW);
    const { items, state, forget } = machine({
      macs: [loose],
      asking: macKey("bison-link"),
      devices: base.devices.filter((each) => each.machine === undefined),
    });
    const mac = items.others.find((item) => item.key === macKey("bison-link"));
    expect(mac?.confirm?.body).toContain("Its Chrome extension stops working too.");
    mac?.confirm?.yes.press();
    expect(forget).toHaveBeenCalledWith("bison-link");
    expect(state.endAll).toHaveBeenCalledWith(["ext-bison-sample"]);
  });

  it("says nothing of an extension for a computer that has none", () => {
    const { items } = machine({ macs: [BISON], asking: "mac-app-sample", logins: [] });
    const bison = items.others.find((item) => item.name === "Bison");
    expect(bison?.confirm?.body).not.toContain("Chrome extension");
  });

  it("removes exactly the device asked about when two have the same name, and never joins either to a Mac that names no computer", async () => {
    const base = sampleDevices("machine", NOW);
    const mac = base.devices.find((each) => each.machine !== undefined);
    if (mac === undefined) throw new Error("the sample has the desktop app's device");
    // two devices made before the app wrote a computer id: the same label, no machine
    const first = { ...mac, id: "mac-one", machine: undefined, added: NOW - 30 * DAY };
    const second = { ...mac, id: "mac-two", machine: undefined, added: NOW - 10 * DAY };
    const devices = [...base.devices.filter((each) => each.machine === undefined), first, second];
    const bare = host("bare-link", { state: "ready", since: NOW - HOUR, label: "Studio" });
    const run = (asking?: string) => machine({ macs: [bare], devices, logins: [], ...(asking === undefined ? {} : { asking }) });
    const listed = run().items.others.filter((item) => item.key === "mac-one" || item.key === "mac-two");
    // numbered in the order they joined the account, which does not change
    expect(listed.map((item) => [item.key, item.name]).sort()).toEqual([
      ["mac-one", "Sylo on Mac 1"],
      ["mac-two", "Sylo on Mac 2"],
    ]);
    expect(listed.every((item) => item.aliases === undefined)).toBe(true);
    expect(run().items.others.some((item) => item.key === macKey("bare-link"))).toBe(true);
    const asked = run("mac-two");
    expect(asked.items.others.find((item) => item.key === "mac-two")?.confirm).toMatchObject({ title: "Remove Sylo on Mac 2?" });
    expect(asked.items.others.find((item) => item.key === "mac-one")?.confirm).toBeUndefined();
    asked.items.others.find((item) => item.key === "mac-two")?.confirm?.yes.press();
    await vi.waitFor(() => expect(asked.state.remove).toHaveBeenCalledTimes(1));
    expect(asked.state.remove).toHaveBeenCalledWith("mac-two");
    expect(asked.forget).not.toHaveBeenCalled();
    expect(asked.state.endAll).not.toHaveBeenCalled();
  });

  it("is counted once", () => {
    const state = sampleDevices("machine", NOW);
    expect(countEntries(state, [BISON])).toBe(3);
    expect(countEntries(state, [])).toBe(3);
    expect(countEntries(state, [host("no-machine")])).toBe(4);
  });
});

describe("a computer that can sign in for you", () => {
  const items = () => {
    const pause = vi.fn();
    return deviceItems({
      state: sampleDevices("web", NOW),
      now: NOW,
      asking: { id: undefined, ask: vi.fn() },
      renaming: { id: undefined, ask: () => undefined },
      mac: { macs: [], pausing: new Map(), work: { turn: false, runs: [] }, failed: new Map(), syloName: "Max", pause, stop: () => undefined, forget: vi.fn() },
    });
  };
  const facts = (item: { facts: readonly { label: string; value: string }[] } | undefined) =>
    Object.fromEntries((item?.facts ?? []).map((fact) => [fact.label, fact.value]));

  it("devices_row_says_browser_keys_in_software: says a browser on its computer, keys in software opened with that computer's passkey, and that it can sign in for you", () => {
    const synced = items().others.find((item) => item.name === "Chrome on MacBook Pro" || item.name === "Chrome");
    const said = facts(synced);
    expect(said.Type).toBe("A browser on MacBook Pro");
    expect(said.Keys).toBe("In software, opened with that computer's passkey");
    expect(said.Can).toBe("Sign in for you with your saved logins");
    expect(said.Passkey).toBe("May be synced to your other computers");
    expect(said.Ends).toMatch(/24 days|in 24/);
    // a passkey that stays on its computer says so, and never claims to be synced
    const bound = facts(items().others.find((item) => item.name.startsWith("Edge")));
    expect(bound.Passkey).toBe("Stays on that computer");
    expect(bound.Keys).toBe(said.Keys);
  });

  it("says nothing of sync when its record doesn't say, and nothing of signing in when the join didn't ask for the Vault", () => {
    const said = Object.fromEntries(webFacts({ until: NOW + DAY, scopes: ["core"] }, undefined, NOW).map((fact) => [fact.label, fact.value]));
    expect(said.Type).toBe("A browser on a computer");
    expect(said.Passkey).toBeUndefined();
    expect(said.Can).toBeUndefined();
  });

  it("never says agent, assistant or bot, and has no em dash", () => {
    const text = JSON.stringify([...Object.values(ITEM_WORDS).filter((each) => typeof each === "string")]);
    expect(text).not.toMatch(/\b(agent|assistant|bot)s?\b/i);
    expect(text).not.toContain("\u2014");
  });
});
