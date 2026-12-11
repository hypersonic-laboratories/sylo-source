import type { ListedHost } from "@sylo/protocol/client/frames";
import { describe, expect, it } from "vitest";
import { browserName, computerName } from "../../core/browser/names.ts";
import { BrowserTasks } from "../../core/browser/tasks.ts";
import { browserTaskRows } from "../chat/browser/live/items.ts";
import type { TaskRow } from "./browserRows.ts";
import { taskRows } from "./browserRows.ts";
import {
  awaitsStill,
  computersOf,
  distinctHosts,
  gridWidth,
  openInOrder,
  pausedStill,
  placeLine,
  rememberNames,
  type SeenNames,
  sameTile,
  TILE_GAP,
  type Tile,
  tileFace,
  tileGrid,
  toneOf,
  toneWord,
} from "./computers.ts";
import { useTaskThumbs } from "./taskThumbs.ts";

function row(runId: string, state: TaskRow["state"], at: number, extra: Partial<TaskRow> = {}): TaskRow {
  // a run says where it is (rule 766): the cloud's unless a test names a host or another place
  return { id: runId, runId, title: `Task ${runId}`, named: true, site: "", sites: [], state, line: "", at, inChat: true, place: "cloud", ...extra };
}

const mac = (over: Record<string, unknown> = {}): ListedHost =>
  ({ hostId: "mac-1", platform: "macos", state: "ready", since: 1, linkedAt: 1, label: "Studio Mac", ...over }) as ListedHost;
/** A Chrome as the hosts frame lists it: the platform `chrome`, and any link fields the server may add. */
const chrome = (over: Record<string, unknown> = {}): ListedHost =>
  ({ hostId: "chrome-1", platform: "chrome", state: "ready", since: 1, linkedAt: 1, label: "Work laptop", ...over }) as ListedHost;
/** Your Sylo's own computer in the cloud, as the hosts frame lists it: the platform `cloud`, with no name while it is parked. */
const box = (over: Record<string, unknown> = {}): ListedHost =>
  ({ hostId: "box-1", platform: "cloud", state: "offline", since: 1, linkedAt: 1, ...over }) as ListedHost;
/** The rows with the host each run's update named (run to host id), as the edge sends it for a task in a person's Chrome. */
const placed = (rows: TaskRow[], hosts: Record<string, string>): TaskRow[] =>
  rows.map((r) => (hosts[r.runId] === undefined ? r : { ...r, hostId: hosts[r.runId] }));

const devicesOf = (hosts: ListedHost[], extra: Partial<Parameters<typeof computersOf>[0]> = {}) =>
  computersOf({ name: "Dex", rows: [], hosts, ...extra }).devices;
/** A device row as the list shows it: its title and state, and what sits inside it. */
const shown = (hosts: ListedHost[], extra: Partial<Parameters<typeof computersOf>[0]> = {}) =>
  devicesOf(hosts, extra).map((d) => [d.title, d.state, ...d.parts.map((p) => `${p.label}: ${p.state}`)]);

describe("the tiles", () => {
  it("puts the task that needs you first, then the one in your hands, then the working ones, newest first", () => {
    const open = openInOrder([row("w1", "live", 100), row("y", "yours", 50), row("w2", "live", 300), row("n", "waiting", 10), row("done", "done", 999)]);
    expect(open.map((r) => r.runId)).toEqual(["n", "y", "w2", "w1"]);
  });

  it("lists the tasks that have waited longest first among those that need you, so Take over opens the oldest", () => {
    expect(openInOrder([row("late", "waiting", 300), row("early", "waiting", 100)]).map((r) => r.runId)).toEqual(["early", "late"]);
  });

  it("says each task's state in a word, and never leaves one only to a colour", () => {
    expect([toneOf(row("a", "waiting", 1)), toneOf(row("b", "yours", 1)), toneOf(row("c", "live", 1))]).toEqual(["needs", "yours", "working"]);
    expect(["needs", "yours", "working"].map((t) => toneWord(t as "needs"))).toEqual(["Needs you", "You have control", "Working"]);
  });

  it("is one tile for each open task, whatever device it runs on, and the tasks that ended are earlier", () => {
    const rows = [row("a", "live", 1), row("b", "waiting", 2), row("c", "done", 3), row("d", "failed", 4), row("e", "live", 5, { hostId: "chrome-1" })];
    const { tiles, earlier } = computersOf({ name: "Dex", rows, hosts: [chrome()] });
    expect(tiles.map((t) => t.row.runId)).toEqual(["b", "e", "a"]);
    expect(earlier.map((r) => r.runId)).toEqual(["c", "d"]);
  });

  it("says where each one runs: Sylo’s Browser in the cloud, or the Chrome its host id names", () => {
    const rows = placed([row("cloud", "live", 1), row("own", "live", 2), row("gone", "live", 3)], { own: "chrome-1", gone: "nowhere" });
    const { tiles } = computersOf({ name: "Dex", rows, hosts: [chrome()] });
    expect(tiles.map((t) => [t.row.runId, t.place.kind, t.place.label])).toEqual([
      ["gone", "chrome", "Your Chrome"],
      ["own", "chrome", "Chrome on Work laptop"],
      ["cloud", "cloud", "Dex’s Browser"],
    ]);
  });

  it("keeps a task on a Chrome that is not listed in the person's Chrome, never in the cloud's browser", () => {
    const rows = placed([row("a", "live", 1)], { a: "chrome-9" });
    expect(computersOf({ name: "Dex", rows, hosts: [] }).tiles[0]?.place).toEqual({ kind: "chrome", label: "Your Chrome" });
    // Devices may still know the link's name
    expect(computersOf({ name: "Dex", rows, hosts: [], named: new Map([["chrome-9", "Work Mac"]]) }).tiles[0]?.place).toEqual({
      kind: "chrome",
      label: "Chrome on Work Mac",
    });
    // and it is still not waiting on a still that never comes
    expect(awaitsStill(rows[0] as TaskRow)).toBe(false);
  });

  it("names a Chrome on a Mac by the Mac, as the app names it, and a Chrome that knows only its system by that", () => {
    const rows = placed([row("a", "live", 1), row("b", "live", 2)], { a: "chrome-1", b: "chrome-2" });
    const hosts = [mac({ machine: "m-1", label: "Bison" }), chrome({ machine: "m-1", label: "Mac" }), chrome({ hostId: "chrome-2", label: "Windows" })];
    expect(computersOf({ name: "Dex", rows, hosts }).tiles.map((t) => t.place.label)).toEqual(["Chrome on Windows", "Chrome on Bison"]);
    // a Chrome that is closed lists no name: Devices' record gives it one, else it is "Your Chrome"
    const closed = [chrome({ state: "offline", label: undefined })];
    const one = placed([row("a", "waiting", 1)], { a: "chrome-1" });
    expect(computersOf({ name: "Dex", rows: one, hosts: closed, named: new Map([["chrome-1", "Work Mac"]]) }).tiles[0]?.place.label).toBe("Chrome on Work Mac");
    expect(computersOf({ name: "Dex", rows: one, hosts: closed }).tiles[0]?.place.label).toBe("Your Chrome");
  });

  it("keeps an open task that needs you in view even while the Chrome is not connected", () => {
    const { tiles } = computersOf({
      name: "Dex",
      rows: placed([row("n", "waiting", 1)], { n: "chrome-1" }),
      hosts: [chrome({ state: "offline", label: undefined })],
    });
    expect(tiles.map((t) => t.row.runId)).toEqual(["n"]);
  });

  it("puts a task in the cloud when its run says it is there, as before a Chrome was linked", () => {
    const { tiles } = computersOf({ name: "Dex", rows: [row("a", "live", 1), row("b", "waiting", 2)], hosts: [chrome()] });
    expect(tiles.map((t) => t.place.kind)).toEqual(["cloud", "cloud"]);
  });

  it("names Sylo's own browser only for a run whose place is the cloud: one with no host and no place is on a neutral tile (rule 766)", () => {
    const { place: _cloud, ...unsaid } = row("u", "live", 3);
    const { tiles, devices } = computersOf({
      name: "Dex",
      rows: [row("a", "live", 1), unsaid as TaskRow, row("c", "live", 2, { place: "chrome" })],
      hosts: [chrome()],
    });
    expect(tiles.map((t) => [t.row.runId, t.place.kind, t.place.label])).toEqual([
      ["u", "unknown", "The browser"],
      ["c", "chrome", "Your Chrome"],
      ["a", "cloud", "Dex’s Browser"],
    ]);
    expect(placeLine(tiles[0]?.place as Tile["place"], "bbc.com")).toBe("The browser on bbc.com");
    // the cloud's browser counts only the run that is in it, never the one with no place or the one in a Chrome
    expect(devices[0]?.parts[0]?.state).toBe("Working");
    const alone = computersOf({ name: "Dex", rows: [unsaid as TaskRow, row("c", "live", 2, { place: "chrome" })], hosts: [] });
    expect(alone.devices[0]?.parts[0]?.state).toBe("Ready");
    expect(JSON.stringify(alone.tiles.map((t) => t.place))).not.toContain("Dex’s Browser");
  });

  it("goes from a run's update to its tile: the run that names a Chrome is on that Chrome, the one that names none in the cloud", () => {
    const run = (runId: string, hostId?: string) =>
      ({
        runId,
        title: `Task ${runId}`,
        state: "running",
        startedAt: 1_000,
        kind: "browser",
        ...(hostId === undefined ? { place: "cloud" as const } : { hostId }),
      }) as const;
    const tasks = new BrowserTasks(() => 2_000);
    tasks.seen([run("in-chrome", "chrome-1"), run("in-cloud"), run("elsewhere", "gone")]);
    const { tiles } = computersOf({ name: "Dex", rows: taskRows(browserTaskRows(tasks.tasks, null)), hosts: [chrome()] });
    expect(tiles.map((t) => [t.row.runId, t.place.label]).sort()).toEqual([
      ["elsewhere", "Your Chrome"],
      ["in-chrome", "Chrome on Work laptop"],
      ["in-cloud", "Dex’s Browser"],
    ]);
  });

  it("tells a tile that needs drawing again from one a new row object only repeats", () => {
    const place = { kind: "cloud", label: "Dex’s Browser" };
    const a = { row: row("a", "live", 1), place };
    // the chat rebuilds the rows on every update: the same task is a new object
    expect(sameTile(a, { row: { ...a.row, line: "typing…", at: 2 }, place: { ...place } })).toBe(true);
    expect(sameTile(a, { row: { ...a.row, state: "waiting" }, place })).toBe(false);
    expect(sameTile(a, { row: { ...a.row, title: "Other" }, place })).toBe(false);
    expect(sameTile(a, { row: { ...a.row, handedOver: true }, place })).toBe(false);
    expect(sameTile(a, { row: { ...a.row, hostId: "chrome-1" }, place })).toBe(false);
    expect(sameTile(a, { row: a.row, place: { kind: "chrome", label: "Your Chrome" } })).toBe(false);
  });

  it("lays out two to a row, and three where the column is wide, with the gap between", () => {
    expect(tileGrid(358)).toEqual({ cols: 2, tile: Math.floor((358 - TILE_GAP) / 2) });
    expect(tileGrid(519).cols).toBe(2);
    expect(tileGrid(520)).toEqual({ cols: 3, tile: Math.floor((520 - 2 * TILE_GAP) / 3) });
    expect(tileGrid(0).tile).toBe(0);
  });

  it("lays the grid out for the width rounded down, so two columns fit on a fractional width such as 411.43 dp", () => {
    for (const measured of [379.6, 411.43, 358.5, 519.9, 520.2, 1279.99]) {
      const { cols, tile } = tileGrid(gridWidth(measured));
      expect(cols * tile + (cols - 1) * TILE_GAP).toBeLessThanOrEqual(measured);
    }
    // rounding up instead would have wrapped the second tile
    const rounded = tileGrid(Math.round(379.6));
    expect(rounded.cols * rounded.tile + (rounded.cols - 1) * TILE_GAP).toBeGreaterThan(379.6);
    expect(gridWidth(411.43)).toBe(411);
  });
});

describe("the linked computers", () => {
  it("is always Sylo’s Computer holding Sylo’s Browser, first, on a new account that lists no cloud computer as on any other", () => {
    expect(shown([])).toEqual([["Dex’s Computer", "Idle", "Dex’s Browser: Ready"]]);
    expect(devicesOf([])[0]).toMatchObject({ kind: "computer", link: "off", disconnected: false });
    expect(devicesOf([])[0]?.parts).toEqual([{ id: "cloud", kind: "browser", label: "Dex’s Browser", state: "Ready", link: "on" }]);
    // with a Mac and a Chrome beside it, still the first row, and the browser is never a row of its own
    const rows = devicesOf([mac({ machine: "m-1", label: "Bison" }), chrome({ machine: "m-1", label: "Bison" })]);
    expect(rows.map((d) => [d.title, d.kind])).toEqual([
      ["Dex’s Computer", "computer"],
      ["Bison", "mac"],
    ]);
    expect(rows.some((d) => d.title === "Dex’s Browser")).toBe(false);
  });

  it("holds your Sylo’s browser inside its Computer when the account lists one, and never calls a parked one Disconnected", () => {
    expect(shown([box({ state: "ready" })])).toEqual([["Dex’s Computer", "Connected", "Dex’s Browser: Ready"]]);
    expect(shown([box()])).toEqual([["Dex’s Computer", "Idle", "Dex’s Browser: Ready"]]);
    expect(devicesOf([box()])[0]).toMatchObject({ kind: "computer", disconnected: false });
    // the one computer only: a second is not listed again
    expect(devicesOf([box(), box({ hostId: "box-2" })])).toHaveLength(1);
  });

  it("names Sylo’s browser and computer one way everywhere, with a capital", () => {
    expect(browserName("Dex")).toBe("Dex’s Browser");
    expect(computerName("Dex")).toBe("Dex’s Computer");
    expect(devicesOf([box()])[0]?.title).toBe(computerName("Dex"));
  });

  it("is a row for a Mac with how it stands in a word: connected, locked, paused, disconnected, never asleep or a made-up reason", () => {
    expect(["ready", "locked", "paused", "offline"].map((state) => devicesOf([mac({ state })])[1]?.state)).toEqual([
      "Connected",
      "Locked",
      "Paused",
      "Disconnected",
    ]);
    expect(devicesOf([mac({ state: "offline", label: undefined })])[1]).toMatchObject({ title: "Mac", link: "off", disconnected: true });
  });

  it("puts the Chromes the server says are on a Mac inside its row, each with its own state", () => {
    const hosts = [mac({ machine: "m-1", label: "Bison", state: "offline" }), chrome({ machine: "m-1", label: "Bison" })];
    expect(shown(hosts)).toEqual([
      ["Dex’s Computer", "Idle", "Dex’s Browser: Ready"],
      ["Bison", "Disconnected", "Chrome: Connected"],
    ]);
  });

  it("is one row whichever the frame lists first, and the row is quiet only when the Mac is away", () => {
    const hosts = [chrome({ machine: "m-1" }), mac({ machine: "m-1", label: "Bison" })];
    expect(devicesOf(hosts).map((d) => [d.title, d.kind, d.parts.length])).toEqual([
      ["Dex’s Computer", "computer", 1],
      ["Bison", "mac", 1],
    ]);
    expect(devicesOf(hosts)[1]).toMatchObject({ disconnected: false, link: "on" });
  });

  it("lists every Chrome connected to a Mac in its row, told apart by the name each carries", () => {
    const hosts = [
      mac({ machine: "m-1", label: "Bison" }),
      chrome({ machine: "m-1", label: "Work laptop" }),
      chrome({ hostId: "chrome-2", machine: "m-1", label: "Studio" }),
    ];
    expect(devicesOf(hosts)[1]?.parts.map((p) => p.label)).toEqual(["Chrome (Work laptop)", "Chrome (Studio)"]);
  });

  it("tells two Chromes on one Mac with the same name apart by number", () => {
    const hosts = [
      mac({ machine: "m-1", label: "Bison" }),
      chrome({ machine: "m-1", label: "Work laptop" }),
      chrome({ hostId: "chrome-2", machine: "m-1", label: "Work laptop" }),
    ];
    expect(devicesOf(hosts)[1]?.parts.map((p) => p.label)).toEqual(["Chrome 1", "Chrome 2"]);
  });

  it("reads 'Mac' for a Mac the app has not named, with or without a Chrome on it", () => {
    expect(devicesOf([mac({ machine: "m-1", label: undefined }), chrome({ machine: "m-1", label: "Mac" })])[1]?.title).toBe("Mac");
    expect(devicesOf([mac({ label: undefined })])[1]?.title).toBe("Mac");
  });

  it("is a row for a Chrome with no app, named for the computer its extension knows, with Chrome inside", () => {
    expect(shown([chrome()])).toEqual([
      ["Dex’s Computer", "Idle", "Dex’s Browser: Ready"],
      ["Work laptop", "Connected", "Chrome: Connected"],
    ]);
  });

  it("reads 'Chrome on Mac' when all a Chrome knows is its system, and 'Your Chrome' when it knows nothing", () => {
    expect(devicesOf([chrome({ label: "Mac" })])[1]).toMatchObject({ title: "Chrome on Mac", state: "Connected", parts: [] });
    expect(devicesOf([chrome({ label: "Windows" })])[1]?.title).toBe("Chrome on Windows");
    expect(devicesOf([chrome({ label: "Computer" })])[1]?.title).toBe("Your Chrome");
    expect(devicesOf([chrome({ label: "this computer" })])[1]?.title).toBe("Your Chrome");
    expect(devicesOf([chrome({ state: "offline", label: undefined })])[1]).toMatchObject({
      title: "Your Chrome",
      state: "Disconnected",
      link: "off",
      disconnected: true,
    });
  });

  it("is named as Devices names it when it is offline and carries no name of its own, and by its rename over the grant's label", () => {
    const offline = chrome({ state: "offline", label: undefined });
    expect(devicesOf([offline], { named: new Map([["chrome-1", "Work Mac"]]) })[1]?.title).toBe("Work Mac");
    expect(devicesOf([offline], { named: new Map([["other", "Work Mac"]]) })[1]?.title).toBe("Your Chrome");
    // another link's record, or a record whose label happens to equal the host's, is not this one's
    expect(devicesOf([chrome()], { named: new Map([["chrome-1", "Studio Mac"]]) })[1]?.title).toBe("Studio Mac");
    expect(devicesOf([chrome()], { named: new Map([["chrome-2", "Studio Mac"]]) })[1]?.title).toBe("Work laptop");
    expect(devicesOf([chrome({ hostId: "chrome-2" })], { named: new Map([["chrome-1", "Studio Mac"]]) })[1]?.title).toBe("Work laptop");
  });

  it("says when a Chrome is locked or paused, as a Mac does", () => {
    expect(["locked", "paused"].map((state) => devicesOf([chrome({ state })])[1]?.state)).toEqual(["Locked", "Paused"]);
  });

  it("keeps two rows when the link is in doubt: another machine, or none said, and never merges on a label that matches", () => {
    const other = devicesOf([mac({ machine: "m-1" }), chrome({ machine: "m-2" })]);
    expect(other.map((d) => d.kind)).toEqual(["computer", "mac", "chrome"]);
    const none = devicesOf([mac(), chrome(), chrome({ hostId: "chrome-2", machine: "m-1" })]);
    expect(none.map((d) => d.kind)).toEqual(["computer", "mac", "chrome", "chrome"]);
    expect(devicesOf([mac({ label: "Bison" }), chrome({ label: "Bison" })]).map((d) => [d.kind, d.title, d.parts.length])).toEqual([
      ["computer", "Dex’s Computer", 1],
      ["mac", "Bison", 0],
      ["chrome", "Bison", 1],
    ]);
  });

  it("is a Mac and the Chrome inside it, and a Mac that is disconnected with its Chrome connected says each", () => {
    const hosts = [mac({ machine: "m", state: "offline", label: undefined }), chrome({ machine: "m", label: "Bison" })];
    expect(shown(hosts)[1]).toEqual(["Bison", "Disconnected", "Chrome: Connected"]);
    expect(devicesOf(hosts)[1]).toMatchObject({ link: "off", disconnected: true });
    expect(devicesOf(hosts)[1]?.parts[0]).toMatchObject({ link: "on" });
  });

  it("lists a Mac linked twice as one: the connected link, else the newest", () => {
    const old = mac({ hostId: "mac-old", machine: "m-1", state: "offline", label: undefined, linkedAt: 5 });
    const now = mac({ hostId: "mac-new", machine: "m-1", state: "offline", label: undefined, linkedAt: 9 });
    const ids = (hosts: ListedHost[]) => devicesOf(hosts).map((d) => d.id);
    expect(ids([old, now])).toEqual(["cloud-computer", "mac-new"]);
    expect(ids([now, old])).toEqual(["cloud-computer", "mac-new"]);
    expect(ids([mac({ hostId: "mac-live", machine: "m-1", linkedAt: 2 }), now])).toEqual(["cloud-computer", "mac-live"]);
  });

  it("keeps two Macs that say different machines, or none, as two", () => {
    const a = mac({ hostId: "a", machine: "m-1" });
    const b = mac({ hostId: "b", machine: "m-2" });
    const c = mac({ hostId: "c" });
    const d = mac({ hostId: "d" });
    expect(distinctHosts([a, b, c, d]).map((h) => h.hostId)).toEqual(["a", "b", "c", "d"]);
  });

  it("is a reported list: a Mac linked twice, the cloud computer and a Chrome on that Mac come to two computers, the Mac's with the Chrome in it", () => {
    const hosts = [
      mac({ hostId: "mac-old", machine: "m-1", state: "offline", label: undefined, linkedAt: 1 }),
      mac({ hostId: "mac-new", machine: "m-1", state: "offline", label: undefined, linkedAt: 2 }),
      box(),
      chrome({ machine: "m-1", label: "Bison" }),
    ];
    expect(shown(hosts)).toEqual([
      ["Dex’s Computer", "Idle", "Dex’s Browser: Ready"],
      ["Bison", "Disconnected", "Chrome: Connected"],
    ]);
  });

  it('names a Mac that went offline since it said its name; a reload, or a Mac never seen connected, says only "Mac"', () => {
    const seen: SeenNames = new Map();
    rememberNames(seen, [mac({ hostId: "mac-1", machine: "m-1", label: "Bison" })]);
    const gone = mac({ hostId: "mac-1", machine: "m-1", state: "offline", label: undefined });
    expect(devicesOf([gone], { seen })[1]?.title).toBe("Bison");
    // the same computer linked again (a new link, so a new host id) keeps the name its machine gave
    expect(devicesOf([mac({ hostId: "mac-2", machine: "m-1", state: "offline", label: undefined })], { seen })[1]?.title).toBe("Bison");
    // never joined by guess: another Mac, or one that reports no machine, is not given that name
    const other = mac({ hostId: "mac-3", machine: "m-9", state: "offline", label: undefined });
    const silent = mac({ hostId: "mac-4", state: "offline", label: undefined });
    expect(
      devicesOf([other, silent], { seen })
        .slice(1)
        .map((d) => d.title),
    ).toEqual(["Mac", "Mac"]);
    // nothing was seen (a fresh start with the Mac already offline): "Mac"; and a name now beats a name before
    expect(devicesOf([gone])[1]?.title).toBe("Mac");
    expect(devicesOf([mac({ label: "Studio" })], { seen })[1]?.title).toBe("Studio");
  });
});

describe("which of the linked computers is this device", () => {
  const here = (hosts: ListedHost[], machine: string | undefined) =>
    devicesOf(hosts, machine === undefined ? {} : { machine }).map((d) => [d.title, d.here === true]);

  it("marks the computer whose app says this computer's machine, with the Chromes inside it, and no other", () => {
    const hosts = [
      mac({ hostId: "mac-1", machine: "m-here", label: "Studio" }),
      chrome({ hostId: "c-1", machine: "m-here", label: "Studio" }),
      mac({ hostId: "mac-2", machine: "m-other", label: "MacBook Air" }),
    ];
    expect(here(hosts, "m-here")).toEqual([
      ["Dex’s Computer", false],
      ["Studio", true],
      ["MacBook Air", false],
    ]);
  });

  it("never gives this device's mark to a Chrome on another computer, even when it is the only Chrome", () => {
    const hosts = [mac({ machine: "m-here", label: "Studio" }), chrome({ hostId: "c-2", machine: "m-other", label: "MacBook Air" })];
    expect(here(hosts, "m-here")).toEqual([
      ["Dex’s Computer", false],
      ["Studio", true],
      ["MacBook Air", false],
    ]);
  });

  it("marks a Chrome of its own row only when it says this computer's machine", () => {
    expect(here([chrome({ machine: "m-here", label: "Studio" })], "m-here")[1]).toEqual(["Studio", true]);
    expect(here([chrome({ label: "Studio" })], "m-here")[1]).toEqual(["Studio", false]);
  });

  it("marks nothing while this computer's own id is not known: never a guess, never by name", () => {
    const hosts = [mac({ machine: "m-here", label: "Studio" }), chrome({ machine: "m-here", label: "Studio" })];
    expect(here(hosts, undefined).every(([, mine]) => mine === false)).toBe(true);
  });
});

describe("the linked computers agree with the tiles", () => {
  /** The words a device row and its browsers say, beside the words the tiles for the same rows say. */
  const stand = (rows: TaskRow[], hosts: ListedHost[] = []) => {
    const { tiles, devices } = computersOf({ name: "Dex", rows, hosts });
    return {
      tiles: tiles.map((t) => toneWord(toneOf(t.row))),
      devices: devices.map((d) => [d.title, d.state, ...d.parts.map((p) => `${p.label}: ${p.state}`)]),
    };
  };

  it("says Working under the Computer and its Browser while a task runs there, where the grid says Working", () => {
    const { tiles, devices } = stand([row("a", "live", 1)]);
    expect(tiles).toEqual(["Working"]);
    expect(devices[0]).toEqual([computerName("Dex"), "Working", `${browserName("Dex")}: Working`]);
  });

  it("counts the tasks when more than one works in the same browser", () => {
    expect(stand([row("a", "live", 1), row("b", "live", 2)]).devices[0]).toEqual([computerName("Dex"), "2 working", `${browserName("Dex")}: 2 working`]);
  });

  it("says Needs you when any task there waits for the person, and You have control while they hold it", () => {
    expect(stand([row("a", "live", 1), row("b", "waiting", 2)]).devices[0]).toEqual([computerName("Dex"), "Needs you", `${browserName("Dex")}: Needs you`]);
    expect(stand([row("a", "live", 1), row("b", "yours", 2)]).devices[0]).toEqual([
      computerName("Dex"),
      "You have control",
      `${browserName("Dex")}: You have control`,
    ]);
  });

  it("says Held on another screen when every task they hold there is held from another screen, and You have control when any is theirs here", () => {
    const away = (id: string, at: number) => row(id, "yours", at, { elsewhere: true });
    expect(stand([away("a", 1)]).devices[0]).toEqual([computerName("Dex"), "Held on another screen", `${browserName("Dex")}: Held on another screen`]);
    expect(stand([away("a", 1), row("b", "yours", 2)]).devices[0]?.[1]).toBe("You have control");
  });

  it("says Idle and Ready only when nothing runs there, and for a task that ended", () => {
    expect(stand([]).devices[0]).toEqual([computerName("Dex"), "Idle", `${browserName("Dex")}: Ready`]);
    expect(stand([row("a", "done", 1), row("b", "failed", 2)]).devices[0]).toEqual([computerName("Dex"), "Idle", `${browserName("Dex")}: Ready`]);
  });

  it("keeps the cloud's rows to the cloud's tasks and a Chrome's to the tasks its host id names", () => {
    const rows = [row("a", "live", 1), row("b", "waiting", 2, { hostId: "chrome-1" })];
    const { devices } = stand(rows, [chrome({ machine: "m-1", label: "Bison" }), mac({ machine: "m-1", label: "Bison" })]);
    expect(devices).toEqual([
      [computerName("Dex"), "Working", `${browserName("Dex")}: Working`],
      ["Bison", "Needs you", "Chrome: Needs you"],
    ]);
  });

  it("says it for a Chrome with no app, and not for a Chrome that has no task", () => {
    const hosts = [chrome({ hostId: "chrome-1", label: "Work laptop" }), chrome({ hostId: "chrome-2", label: "Studio" })];
    const { devices } = stand([row("a", "live", 1, { hostId: "chrome-2" })], hosts);
    expect(devices.slice(1)).toEqual([
      ["Work laptop", "Connected", "Chrome: Connected"],
      ["Studio", "Working", "Chrome: Working"],
    ]);
  });

  it("keeps an offline Mac Disconnected while its online Chrome works, and an offline Chrome Disconnected whatever task it holds", () => {
    const away = [mac({ hostId: "mac-1", machine: "m-1", label: "Bison", state: "offline" }), chrome({ machine: "m-1", label: "Bison" })];
    const working = [row("a", "live", 1, { hostId: "chrome-1" })];
    const { devices } = stand(working, away);
    expect(devices[1]).toEqual(["Bison", "Disconnected", "Chrome: Working"]);
    const row1 = computersOf({ name: "Dex", rows: working, hosts: away }).devices[1];
    expect([row1?.link, row1?.tone, row1?.parts[0]?.tone]).toEqual(["off", undefined, "working"]);

    // a Chrome that is itself offline, alone or inside an online Mac, says so and has no tone: its task is the tile's to show
    expect(stand(working, [chrome({ label: "Work laptop", state: "offline" })]).devices[1]).toEqual(["Work laptop", "Disconnected", "Chrome: Disconnected"]);
    const inside = [mac({ machine: "m-1", label: "Bison" }), chrome({ machine: "m-1", label: "Bison", state: "offline" })];
    const shownInside = computersOf({ name: "Dex", rows: working, hosts: inside }).devices[1];
    expect([shownInside?.state, shownInside?.parts[0]?.state, shownInside?.parts[0]?.tone, shownInside?.parts[0]?.link]).toEqual([
      "Connected",
      "Disconnected",
      undefined,
      "off",
    ]);
  });

  it("still reads Working under a cloud computer that is listed offline (it wakes for a task)", () => {
    expect(stand([row("a", "live", 1)], [box({ state: "offline" })]).devices[0]).toEqual([computerName("Dex"), "Working", `${browserName("Dex")}: Working`]);
  });

  it("takes its colour from the same tone as the tile", () => {
    const { devices } = computersOf({ name: "Dex", rows: [row("a", "waiting", 1)], hosts: [] });
    expect(devices[0]?.tone).toBe("needs");
    expect(devices[0]?.parts[0]?.tone).toBe("needs");
    expect(computersOf({ name: "Dex", rows: [], hosts: [] }).devices[0]?.tone).toBeUndefined();
  });
});

describe("a task's thumbnail", () => {
  it("is kept in memory for the task, dropped with it, and gone with the chat", () => {
    const { set, drop, reset } = useTaskThumbs.getState();
    set("r1", "data:image/jpeg;base64,AA");
    set("r2", "data:image/jpeg;base64,BB");
    expect(useTaskThumbs.getState().thumbs).toEqual({ r1: "data:image/jpeg;base64,AA", r2: "data:image/jpeg;base64,BB" });
    drop("r1");
    expect(Object.keys(useTaskThumbs.getState().thumbs)).toEqual(["r2"]);
    reset();
    expect(useTaskThumbs.getState().thumbs).toEqual({});
  });
});

describe("which tiles wait for a still", () => {
  it("only a task in the cloud's browser whose page the box will picture: working, or waiting on a question", () => {
    expect(awaitsStill(row("a", "live", 1))).toBe(true);
    expect(awaitsStill(row("a", "waiting", 1))).toBe(true);
    // the person's own Chrome has no still, and nor has a browser handed to the person or held by them: the tile shows its place, it does not shimmer as loading
    expect(awaitsStill(row("a", "live", 1, { hostId: "chrome-1" }))).toBe(false);
    expect(awaitsStill(row("a", "waiting", 1, { handedOver: true }))).toBe(false);
    expect(awaitsStill(row("a", "yours", 1))).toBe(false);
    // an ended task is no tile at all
    expect(awaitsStill(row("a", "done", 1))).toBe(false);
  });

  it("shows the bones only while a still is on its way and the wait is not over, then the place; a still always wins", () => {
    expect(tileFace({ uri: undefined, loading: true, waited: false })).toBe("bones");
    expect(tileFace({ uri: undefined, loading: true, waited: true })).toBe("place");
    expect(tileFace({ uri: undefined, loading: false, waited: false })).toBe("place");
    expect(tileFace({ uri: "data:image/jpeg;base64,AA", loading: true, waited: false })).toBe("still");
    expect(tileFace({ uri: "data:image/jpeg;base64,AA", loading: false, waited: true })).toBe("still");
    // a task that needs the person and has no page to show says so; with a page, or while one is on its way, the page or the bones stand
    expect(tileFace({ uri: undefined, loading: false, waited: false, needs: true })).toBe("needs");
    expect(tileFace({ uri: undefined, loading: true, waited: true, needs: true })).toBe("needs");
    expect(tileFace({ uri: undefined, loading: true, waited: false, needs: true })).toBe("bones");
    expect(tileFace({ uri: "data:image/jpeg;base64,AA", loading: false, waited: true, needs: true })).toBe("still");
    expect(tileFace({ uri: undefined, loading: false, waited: false, needs: false })).toBe("place");
  });

  it("keeps the last still of a task that waits for the person or that they hold, never fading it as stale", () => {
    expect(pausedStill(row("a", "waiting", 1, { handedOver: true }))).toBe(true);
    expect(pausedStill(row("a", "yours", 1))).toBe(true);
    // a question the task waits on has a page that does not change: it is pictured once, so the still it has is the page as it stands
    expect(pausedStill(row("a", "waiting", 1))).toBe(true);
    // a task that works is pictured every few seconds, so its still ages
    expect(pausedStill(row("a", "live", 1))).toBe(false);
  });
});

describe("where a task runs, as the tile says it", () => {
  it("reads a task in the person's own Chrome as one line, the device then the site, and the cloud's browser alone", () => {
    expect(placeLine({ kind: "chrome", label: "Chrome on Mac" }, "the-internet.herokuapp.com")).toBe("Chrome on Mac on the-internet.herokuapp.com");
    expect(placeLine({ kind: "chrome", label: "Chrome on Mac" }, undefined)).toBe("Chrome on Mac");
    expect(placeLine({ kind: "chrome", label: "Chrome on Mac" }, "")).toBe("Chrome on Mac");
    expect(placeLine({ kind: "cloud", label: "Dex’s Browser" }, "bbc.com")).toBe("Dex’s Browser");
  });
});

describe("a computer is called what the person named it", () => {
  const names = new Map([["m-1", "Cody MacBook"]]);

  it("is the device's name in Devices, not the one the Mac says of itself, in the row and the tile", () => {
    expect(shown([mac({ machine: "m-1", label: "Jack’s MacBook Pro" })], { names }).map((d) => d[0])).toContain("Cody MacBook");
    expect(shown([mac({ machine: "m-1", label: "Jack’s MacBook Pro" })], { names }).flat()).not.toContain("Jack’s MacBook Pro");
  });

  it("names a Mac that is offline, which says no name of its own, and keeps the name Devices gave through a rename", () => {
    expect(shown([mac({ machine: "m-1", state: "offline", label: undefined })], { names }).map((d) => d[0])).toContain("Cody MacBook");
    expect(shown([mac({ machine: "m-1", label: "Studio Mac" })], { names: new Map([["m-1", "Renamed again"]]) }).map((d) => d[0])).toContain("Renamed again");
  });

  it("leaves a Mac that no device names, or that names no machine, as it calls itself", () => {
    expect(shown([mac({ machine: "m-9" })], { names }).map((d) => d[0])).toContain("Studio Mac");
    expect(shown([mac()], { names }).map((d) => d[0])).toContain("Studio Mac");
  });
});

describe("a linked PC", () => {
  /** A Windows PC's desktop app, as the hosts frame lists it: a device host as a Mac's is, on the platform `windows`. */
  const pc = (over: Record<string, unknown> = {}): ListedHost =>
    ({ hostId: "pc-1", platform: "windows", state: "ready", since: 1, linkedAt: 1, label: "Desk", ...over }) as ListedHost;

  // breaks if the list keeps only `macos` hosts: a linked PC then has no row at all
  it("is a row of its own, as a Mac is, with how it stands in a word", () => {
    expect(shown([pc()])).toEqual([
      ["Dex’s Computer", "Idle", "Dex’s Browser: Ready"],
      ["Desk", "Connected"],
    ]);
    expect(devicesOf([pc({ state: "paused" })])[1]?.state).toBe("Paused");
  });

  // breaks if a computer with no name to show is always "Mac"
  it("reads 'PC' when it has no name to show, never 'Mac'", () => {
    expect(devicesOf([pc({ state: "offline", label: undefined })])[1]).toMatchObject({ title: "PC", link: "off", disconnected: true });
  });

  // breaks if only a Mac's row takes the Chromes the server says are on it
  it("holds the Chrome the server says is on it, and a task there is placed on the PC by its name", () => {
    // the extension on a PC knows only its system's word, so the PC's own name is the one that names the row
    const hosts = [pc({ machine: "m-pc", label: "Desk" }), chrome({ machine: "m-pc", label: "Windows" })];
    expect(shown(hosts)).toEqual([
      ["Dex’s Computer", "Idle", "Dex’s Browser: Ready"],
      ["Desk", "Connected", "Chrome: Connected"],
    ]);
    expect(devicesOf(hosts)[1]?.id).toBe("pc-1");
    const tiles = computersOf({ name: "Dex", rows: placed([row("r1", "live", 1)], { r1: "chrome-1" }), hosts }).tiles;
    expect(tiles.map((tile) => tile.place.label)).toEqual(["Chrome on Desk"]);
  });

  // breaks if links are merged by `machine` only for Macs: a PC set up twice would show twice
  it("is listed once when it was linked twice, by the connected link", () => {
    const hosts = [
      pc({ hostId: "pc-old", machine: "m-pc", state: "offline", label: undefined, linkedAt: 1 }),
      pc({ hostId: "pc-new", machine: "m-pc", linkedAt: 2 }),
    ];
    expect(distinctHosts(hosts).map((host) => host.hostId)).toEqual(["pc-new"]);
  });

  // breaks if only a Mac's name is kept for when it goes offline
  it("keeps the name it said while connected once it goes offline", () => {
    const seen: SeenNames = new Map();
    rememberNames(seen, [pc({ machine: "m-pc", label: "Desk" })]);
    expect(devicesOf([pc({ machine: "m-pc", state: "offline", label: undefined })], { seen })[1]?.title).toBe("Desk");
  });

  // breaks if this device's mark is looked for among the Macs alone: the PC this window runs on is then never "This device"
  it("is marked as this device when its app says this computer's machine", () => {
    expect(devicesOf([pc({ machine: "m-pc" })], { machine: "m-pc" })[1]?.here).toBe(true);
  });
});
