/**
 * The Computers tab's model: the tasks open now as tiles, then the linked computers and browsers each once, then the tasks that ended. Pure, so the
 * order and the words are tested (computers.test.ts).
 *
 *   const { tiles, devices, earlier } = computersOf({ name: "Dex", rows: taskRows(items, records), hosts });
 *
 * - A tile is an open task and where it runs: "Dex’s Browser" for the cloud's, "Chrome on Bison" for the person's own. Needs-you first (the one that
 *   has waited longest, so Take over opens the oldest), then the ones in your hands, then the ones working, newest first.
 * - Linked computers are grouped by computer, each once, by its own name (`distinctHosts`: a Mac linked twice is the one that is connected, else the
 *   newest, and a computer that has no name to show is "Mac", never "Your Mac"). A Mac is a row with the desktop app's state, and the Chromes the server
 *   says are on it (a `machine` they share, never a label or an address) sit inside it as "Chrome". A Windows PC's app is a computer as a Mac's is
 *   (`isComputerPlatform`): what is said of a Mac here is said of it, and one with no name to show is "PC". A Chrome with no app is a row named for the computer
 *   when its extension knows the name, with "Chrome" inside; when all it knows is the system ("Mac", "Windows") the row reads "Chrome on Mac". Your
 *   Sylo's own Computer in the cloud holds "Dex’s Browser" inside it, first in the list, always: when the account lists one (platform `cloud`) it says
 *   what that says, and a new account that lists none reads the same, "Idle".
 * - How a device stands is one word and a dot: Connected (green) or Disconnected (grey); a Mac that is locked or paused says so. Your Sylo's browser
 *   is Ready (it has no connection to lose) and a parked cloud computer is Idle, never Disconnected: it wakes when a task needs it.
 */
import { t } from "@lingui/core/macro";
import { computerWord, isComputerPlatform, type ListedHost } from "@sylo/protocol/client/frames";

import { heldElsewhereWord } from "../../core/browser/holder";
import { browserName, computerName, placeNamed } from "../../core/browser/names";
import { type ComputerNames, nameOfComputer } from "../../core/devices/computer-names";
import { chromeName } from "../../core/devices/words";

import { isOpen, type TaskRow } from "./browserRows";

/** What a row says under its name when it is the device in hand: Devices' own word for it. */
export const thisDevice = () => t`This device`;

/** What a linked row is: a Mac or a PC (with the Chromes on it), a Chrome alone, your Sylo's cloud computer, or its browser on its own. */
export type DeviceKind = "mac" | "chrome" | "computer";

/** Whether a device is reachable now: the dot's colour (on: green, off: grey). */
export type Link = "on" | "off";

/** The row inside a computer: its browser ("Chrome", "Dex’s Browser") and how it stands. */
export type DevicePart = { id: string; kind: "chrome" | "browser"; label: string; state: string; link: Link; tone?: TileTone };

export type DeviceRow = {
  id: string;
  kind: DeviceKind;
  /** "Bison", "Studio", "Chrome on Mac", "Dex’s Computer", "Dex’s Browser". */
  title: string;
  /** How it stands: "Connected", "Disconnected", "Ready". */
  state: string;
  /** The dot before the state. */
  link: Link;
  /** Whether it can't be used now: the row is drawn quiet. */
  disconnected: boolean;
  /** The browsers inside it; empty for a row that is one thing. */
  parts: readonly DevicePart[];
  /** This is the computer this app runs on: its app and its Chromes say this computer's `machine`. Every other row is another device, never this one's status. */
  here?: true;
  /** How the tasks open on it stand (the tile's tone), when any are: the row's `state` then says it in the tile's own word. Absent when nothing runs there. */
  tone?: TileTone;
};

/**
 * Whether two task rows draw the same tile: the fields a tile shows or acts on, never the object. The rows are rebuilt on every chat update (a token
 * streaming in), so a tile compares these and keeps its last drawing while they are alike.
 */
export function sameTile(a: { row: TaskRow; place: { kind: string; label: string } }, b: { row: TaskRow; place: { kind: string; label: string } }): boolean {
  const [x, y] = [a.row, b.row];
  return (
    x.id === y.id &&
    x.runId === y.runId &&
    x.title === y.title &&
    x.site === y.site &&
    x.state === y.state &&
    x.hostId === y.hostId &&
    x.handedOver === y.handedOver &&
    x.elsewhere === y.elsewhere &&
    a.place.kind === b.place.kind &&
    a.place.label === b.place.label
  );
}

/** Where a task runs: your Sylo's browser in the cloud, a Chrome of the person's own, or "the browser" while its run has not said which (rule 766). */
export type Place = { kind: "cloud" | "chrome" | "unknown"; label: string };

/**
 * Where a task runs, as one line: a task in the person's own Chrome reads "Chrome on Mac on bbc.com", as the takeover's header does, so the device phrase leads and
 * a narrow tile cuts the site at its end. The cloud's browser is named alone.
 */
export function placeLine(place: { readonly kind: "cloud" | "chrome" | "unknown"; readonly label: string }, site: string | undefined): string {
  return place.kind !== "cloud" && site ? `${place.label} on ${site}` : place.label;
}

/** An open task and where it runs. */
export type Tile = { row: TaskRow; place: Place };

/**
 * Whether a still of the task's page is on its way: a task in the cloud's browser that is working, or waiting on a question (it is pictured once). Not
 * a task in the person's own Chrome (its view is sealed, it has none), nor one the person holds or has been handed the browser of (the box takes no
 * still of a page they may be typing on, rule 870): a tile that waits for one that never comes shows its place instead of shimmering as loading.
 */
export function awaitsStill(row: Pick<TaskRow, "state" | "hostId" | "handedOver">): boolean {
  return row.hostId === undefined && isOpen(row) && row.state !== "yours" && row.handedOver !== true;
}

/**
 * Whether a tile's picture is the page as it stands though no new one will come: a task that waits for the person (a question, or the browser handed
 * over: the page does not change, and the box takes none of a page they may be typing on) or that they hold. It keeps the last still it had, drawn as it
 * was and marked "Needs you" where it is waiting, never faded as if it had gone stale.
 */
export function pausedStill(row: Pick<TaskRow, "state" | "handedOver">): boolean {
  return row.state === "yours" || row.state === "waiting" || row.handedOver === true;
}

/** What a tile's picture is: the still, the bones while one is on its way (for a few seconds), "Needs you" where the person is wanted and there is no page to show, or the place the task runs. */
export type TileFace = "still" | "bones" | "needs" | "place";

/**
 * A still when there is one; else the bones while one is coming and the wait is not over; else, for a task that needs the person, a plain "Needs you" (a
 * task that handed the browser over before it ever had a still); else the place, so a tile never shimmers for good.
 */
export function tileFace({ uri, loading, waited, needs = false }: { uri: string | undefined; loading: boolean; waited: boolean; needs?: boolean }): TileFace {
  if (uri !== undefined) return "still";
  if (loading && !waited) return "bones";
  return needs ? "needs" : "place";
}

/** The gap between tiles, and how many sit in a row: two, and three where the column is wide. */
export const TILE_GAP = 12;
const THREE_UP = 520;

/** The width the grid is laid out for, from the one measured: whole dp, rounded down, so the tiles never add up to more than the column (411.43 dp gives 411). */
export function gridWidth(measured: number): number {
  return Math.floor(measured);
}

/** The columns of the grid and each tile's width for a column `width` wide (the whole tile, ring included). */
export function tileGrid(width: number): { cols: number; tile: number } {
  const cols = width >= THREE_UP ? 3 : 2;
  return { cols, tile: Math.max(0, Math.floor((width - TILE_GAP * (cols - 1)) / cols)) };
}

/** How a task stands, in the word its tile carries, and the colour that word has. */
export type TileTone = "needs" | "yours" | "working";

export function toneOf(row: Pick<TaskRow, "state">): TileTone {
  return row.state === "waiting" ? "needs" : row.state === "yours" ? "yours" : "working";
}

export function toneWord(tone: TileTone, elsewhere = false): string {
  return tone === "needs" ? t`Needs you` : tone === "yours" ? (elsewhere ? heldElsewhereWord() : t`You have control`) : t`Working`;
}

const RANK: Record<TileTone, number> = { needs: 0, yours: 1, working: 2 };

/** The open tasks in the order the tiles show them. */
export function openInOrder(rows: readonly TaskRow[]): TaskRow[] {
  return rows.filter(isOpen).sort((a, b) => RANK[toneOf(a)] - RANK[toneOf(b)] || (toneOf(a) === "needs" ? a.at - b.at : b.at - a.at));
}

/** What the open tasks on one browser say, in the tile's own words: the most pressing tone among them and the word for it. */
export type Busy = { tone: TileTone; state: string };

/**
 * How a browser stands when tasks run on it, read from the same rows the grid draws (`toneOf`, `toneWord`), so a row and a tile can never disagree:
 * "Needs you" where any waits for the person, else "You have control", else "Working" (counted when more than one). Nothing runs: undefined, and
 * the row says how it is connected.
 */
export function busyOf(rows: readonly Pick<TaskRow, "state" | "elsewhere">[]): Busy | undefined {
  const tone = rows.map(toneOf).sort((a, b) => RANK[a] - RANK[b])[0];
  if (tone === undefined) return undefined;
  // the person's hold reads as another screen's only when every task they hold here is held from another screen
  const elsewhere = tone === "yours" && rows.filter((row) => row.state === "yours").every((row) => row.elsewhere === true);
  return { tone, state: tone === "working" && rows.length > 1 ? workingCount(rows.length) : toneWord(tone, elsewhere) };
}

const workingCount = (n: number) => t`${n} working`;

/** How a device stands, in a word: connected, locked, paused, or not reachable (a Mac asleep, its app not running, a Chrome closed). */
function hostState(state: ListedHost["state"]): string {
  switch (state) {
    case "ready":
      return t`Connected`;
    case "locked":
      return t`Locked`;
    case "paused":
      return t`Paused`;
    case "offline":
      return t`Disconnected`;
  }
}

/** Your Sylo's browser has no connection to lose; a parked cloud computer wakes on demand. */
const browserState = () => t`Ready`;
const parkedState = () => t`Idle`;

const linkOf = (host: Pick<ListedHost, "state">): Link => (host.state === "offline" ? "off" : "on");

/** Whether a listed host is a person's Chrome. The platform is read as text: it is `chrome` for the extension's link, `macos` or `windows` for the app's. */
export function isChrome(host: Pick<ListedHost, "platform">): boolean {
  const platform: string = host.platform;
  return platform === "chrome";
}

/** Whether a listed host is one of the person's computers running the Sylo app: a Mac, or a Windows PC. */
function isMac(host: Pick<ListedHost, "platform">): boolean {
  return isComputerPlatform(host.platform);
}

/** Whether a listed host is your Sylo's own computer in the cloud: the box's code host (platform `cloud`), no Mac and no browser. */
export function isCloudComputer(host: Pick<ListedHost, "platform">): boolean {
  const platform: string = host.platform;
  return platform === "cloud";
}

/**
 * Each device once. A Mac that was linked more than once (the app set up again, a new link beside the old) is listed once per link, all saying the
 * same `machine`: the one that is connected stays, else the newest link. A Mac that says no machine, a Chrome and the cloud computer are never
 * merged (a person has one cloud computer: the first listed). Devices keeps every link, so an old one can still be removed there.
 */
export function distinctHosts(hosts: readonly ListedHost[]): ListedHost[] {
  const best = new Map<string, ListedHost>();
  for (const host of hosts) {
    if (!isMac(host) || host.machine === undefined) continue;
    const held = best.get(host.machine);
    if (held === undefined || rank(host) > rank(held)) best.set(host.machine, host);
  }
  const cloud = hosts.find(isCloudComputer);
  return hosts.filter((host) => (isMac(host) && host.machine !== undefined ? best.get(host.machine) === host : isCloudComputer(host) ? host === cloud : true));
}

/** A link's claim to be the Mac: connected first, then the newest. */
function rank(host: ListedHost): number {
  return (host.state === "offline" ? 0 : 1e15) + host.linkedAt;
}

/**
 * The names this device has been told while a host was connected, by its host id and by its `machine`: a host's label is the person's content, which
 * the server keeps only while the host's connection is open and lists no more once it drops (client protocol, rule 79), so a Mac that went offline
 * while the app was open is still called what it said. Nothing is stored: a reload forgets them, and an offline Mac alone is then "Mac" (no link
 * record or device list holds a Mac's name). Never joined by label: a name is kept for the link that said it, or the machine that link reported.
 */
export type SeenNames = Map<string, string>;

/** Takes the names of the hosts that give one now. */
export function rememberNames(seen: SeenNames, hosts: readonly ListedHost[]): void {
  for (const host of hosts) {
    if (host.label === undefined || !isMac(host)) continue;
    seen.set(host.hostId, host.label);
    if (host.machine !== undefined) seen.set(`machine:${host.machine}`, host.label);
  }
}

/**
 * The name of a Mac: the one the person gave its device (`names`, by the computer's `machine`: Devices' rename is written there, so every screen reads it
 * the same), else the name it gives now, else the one it gave while connected, else none.
 */
function macName(host: ListedHost, seen?: ReadonlyMap<string, string>, names?: ComputerNames): string | undefined {
  const own = host.label ?? seen?.get(host.hostId) ?? (host.machine === undefined ? undefined : seen?.get(`machine:${host.machine}`));
  return nameOfComputer(host.machine, own, names);
}

/**
 * The name of a linked Chrome: Devices' record label for its link when there is one (the person's own word, and their rename), else the label the
 * host entry carries, which is the grant's. A Chrome host's `hostId` is its grant's id (base64url), the key of Devices' logins, so the match is
 * by that id and never by the label. The grant itself is never rewritten by a rename: the record overlays it here, as a device that holds the
 * verified grant must (backend API spec, rule 144) for the person's own devices.
 */
export function chromeLabel(host: Pick<ListedHost, "hostId" | "label">, known?: ReadonlyMap<string, string>): string | undefined {
  return known?.get(host.hostId) ?? host.label;
}

/** What the extension calls a computer when no app names it: the system's word (popup-model.ts `platformName`), or its own "this computer". */
const SYSTEM_NAME = /^(mac|windows|linux|chromeos|computer|this computer)$/i;

/** Whether a Chrome's label names no one computer but only says which system it runs on. */
export function isSystemName(label: string | undefined): boolean {
  return label !== undefined && SYSTEM_NAME.test(label.trim());
}

/** A Chrome inside a computer's row is just "Chrome". */
const CHROME = "Chrome";

/** Where a Chrome is, by the one word its extension has for the computer: "Chrome on Bison", "Chrome on Mac"; "Your Chrome" when it has none to give. */
function chromePlace(label: string | undefined): string {
  const text = label?.trim().toLowerCase();
  return text === undefined || text === "" || text === "computer" || text === "this computer" ? chromeName(undefined) : chromeName(label);
}

function chromePart(host: ListedHost, label: string, busy?: Busy): DevicePart {
  return withBusy({ id: host.hostId, kind: "chrome", label, state: hostState(host.state), link: linkOf(host) }, busy);
}

/** The tasks open on these browsers, as the one standing a row over them shows: the browsers' own, joined. */
type BusyAt = (hostId: string | undefined) => readonly TaskRow[];

/**
 * What tasks running on a browser add to its row. A Mac or Chrome that is not reachable keeps saying so ("Disconnected", a grey dot): a task still
 * open on it is the tile's to show, never a "Working" on a row that is drawn quiet. Your Sylo's cloud computer is the exception (`reachable`): it
 * wakes for a task, so it reads Working whatever it was listed as.
 */
const withBusy = <T extends { state: string; link: Link }>(row: T, busy: Busy | undefined, reachable: boolean = row.link === "on"): T =>
  busy === undefined || !reachable ? row : { ...row, state: busy.state, tone: busy.tone };

/** Whether the server says these two are one computer: both entries carry the same `machine`. */
function linked(a: ListedHost, b: ListedHost): boolean {
  return a.machine !== undefined && a.machine === b.machine;
}

/**
 * Each Mac and the Chromes the server says are on it (a Mac has as many browsers as the person connected there). A Chrome that more than one
 * Mac claims, or that none names, is left out: any doubt leaves it a row of its own.
 */
function pairsOf(hosts: readonly ListedHost[]): Map<string, ListedHost[]> {
  const macs = hosts.filter(isMac);
  const pairs = new Map<string, ListedHost[]>();
  for (const chrome of hosts.filter(isChrome)) {
    const owners = macs.filter((m) => linked(m, chrome));
    const only = owners[0];
    if (owners.length === 1 && only) pairs.set(only.hostId, [...(pairs.get(only.hostId) ?? []), chrome]);
  }
  return pairs;
}

/** Several Chromes inside one computer are told apart by the name each carries, else by number; one is just "Chrome". */
function partLabels(chromes: readonly ListedHost[], known?: ReadonlyMap<string, string>): string[] {
  const labels = chromes.map((chrome) => {
    const label = chromeLabel(chrome, known);
    return chromes.length > 1 && label !== undefined && !isSystemName(label) ? `${CHROME} (${label})` : CHROME;
  });
  return labels.map((label, at) => (labels.indexOf(label) !== labels.lastIndexOf(label) ? `${CHROME} ${at + 1}` : label));
}

/** A Mac's row: the app's own state, and each Chrome the server says is on that computer inside it. */
function macRow(
  mac: ListedHost,
  chromes: readonly ListedHost[],
  at: BusyAt,
  known?: ReadonlyMap<string, string>,
  seen?: ReadonlyMap<string, string>,
  names?: ComputerNames,
): DeviceRow {
  const named = chromes.map((c) => chromeLabel(c, known)).find((label) => label !== undefined && !isSystemName(label));
  const labels = partLabels(chromes, known);
  return withBusy(
    {
      id: mac.hostId,
      kind: "mac",
      title: macName(mac, seen, names) ?? named ?? computerWord(mac.platform),
      state: hostState(mac.state),
      link: linkOf(mac),
      disconnected: mac.state === "offline",
      parts: chromes.map((chrome, i) => chromePart(chrome, labels[i] ?? CHROME, busyOf(at(chrome.hostId)))),
    },
    // (the head takes the tasks of the Chromes that can be reached: an offline Chrome's task is no work its Mac is doing)
    busyOf(chromes.filter((chrome) => chrome.state !== "offline").flatMap((chrome) => at(chrome.hostId))),
  );
}

/**
 * A Chrome with no app: a row named for the computer when its extension knows it, with "Chrome" inside; with only the system's word, or no word (a Chrome
 * that is closed lists none), a row that reads "Chrome on Mac" or "Your Chrome" and holds nothing.
 */
function chromeRow(host: ListedHost, at: BusyAt, known?: ReadonlyMap<string, string>): DeviceRow {
  const label = chromeLabel(host, known);
  const named = label !== undefined && label.trim() !== "" && !isSystemName(label);
  const busy = busyOf(at(host.hostId));
  return withBusy(
    {
      id: host.hostId,
      kind: "chrome",
      title: named ? label : chromePlace(label),
      state: hostState(host.state),
      link: linkOf(host),
      disconnected: host.state === "offline",
      parts: named ? [chromePart(host, CHROME, busy)] : [],
    },
    busy,
  );
}

/**
 * Your Sylo's computer in the cloud, with its browser inside it, always: the computer says Connected, or Idle while it is parked or when the account lists
 * none yet (a new account has never woken one); the browser is Ready. The cloud is Sylo's Computer holding Sylo's Browser whether or not the server lists
 * it, so a new account reads the same as an old one.
 */
function cloudRows(host: ListedHost | undefined, name: string, tasks: readonly TaskRow[]): DeviceRow {
  const link: Link = host === undefined ? "off" : linkOf(host);
  const busy = busyOf(tasks);
  const part: DevicePart = { id: "cloud", kind: "browser", label: browserName(name), state: browserState(), link: "on" };
  return withBusy(
    {
      id: host?.hostId ?? "cloud-computer",
      kind: "computer",
      title: computerName(name),
      state: host === undefined || host.state === "offline" ? parkedState() : hostState(host.state),
      link,
      disconnected: false,
      parts: [withBusy(part, busy)],
    },
    busy,
    true,
  );
}

/** The tiles, the linked computers, and the tasks that ended. A task with a `hostId` is in the person's own Chrome ("Your Chrome" when that Chrome is not listed); with none, in the cloud's browser. */
export function computersOf({
  name,
  rows,
  hosts: listed,
  named,
  seen,
  names,
  machine,
}: {
  name: string;
  rows: readonly TaskRow[];
  hosts: readonly ListedHost[];
  /** The computer's name Devices holds for each Chrome link, by the link's host id: it names a Chrome that is offline. */
  named?: ReadonlyMap<string, string>;
  /** The names Macs gave while they were connected (`rememberNames`), for one that is offline now. */
  seen?: ReadonlyMap<string, string>;
  /** What the person calls each computer, by its `machine` (Devices' record labels, `computerNames`): it outranks the name a Mac gives of itself, so a rename shows here too. */
  names?: ComputerNames;
  /** This computer's id, once its app is linked (`hands_state`'s `machine`): a row whose host says the same one is marked as this device. Never guessed: with none, no row is. */
  machine?: string;
}) {
  const hosts = distinctHosts(listed);
  const pairs = pairsOf(hosts);
  const macOf = new Map<string, ListedHost>();
  for (const mac of hosts.filter(isMac)) for (const chrome of pairs.get(mac.hostId) ?? []) macOf.set(chrome.hostId, mac);
  const chromes = new Map(hosts.filter(isChrome).map((host) => [host.hostId, host]));
  const placeOf = (row: TaskRow): Place => {
    // a task its run says is in the person's own Chrome is on a tile of it even while no host is known for it; the cloud's browser is named only for a run whose
    // place is `cloud`, and a run that has not said where it is gets the neutral "the browser" (rule 766, words in core/browser/names.ts `placeNamed`)
    if (row.hostId === undefined) {
      if (row.place === "chrome") return { kind: "chrome", label: chromePlace(undefined) };
      return row.place === "cloud"
        ? { kind: "cloud", label: placeNamed("cloud", name) }
        : { kind: "unknown", label: placeNamed(undefined, name, undefined, true) };
    }
    const chrome = chromes.get(row.hostId);
    // a task on a Chrome the server does not list (unlinked, or not reported yet) still runs in the person's own Chrome, never in the cloud's browser
    if (chrome === undefined) return { kind: "chrome", label: chromePlace(named?.get(row.hostId)) };
    const mac = macOf.get(chrome.hostId);
    const own = mac === undefined ? undefined : macName(mac, seen, names);
    return { kind: "chrome", label: chromePlace(own ?? chromeLabel(chrome, named)) };
  };
  const tiles: Tile[] = openInOrder(rows).map((row) => ({ row, place: placeOf(row) }));

  // the open tasks on each browser (the cloud's under `undefined`), the same rows the tiles draw: a row's state is read from them, never kept apart
  const onHost = new Map<string | undefined, TaskRow[]>();
  for (const { row } of tiles) onHost.set(row.hostId, [...(onHost.get(row.hostId) ?? []), row]);
  const at: BusyAt = (hostId) => onHost.get(hostId) ?? [];

  const joined = new Set([...pairs.values()].flatMap((list) => list.map((c) => c.hostId)));
  const devices: DeviceRow[] = [];
  const cloud = hosts.find(isCloudComputer);
  devices.push(
    cloudRows(
      cloud,
      name,
      tiles.filter((tile) => tile.place.kind === "cloud").map((tile) => tile.row),
    ),
  );
  for (const host of hosts) {
    if (joined.has(host.hostId) || isCloudComputer(host)) continue;
    // a computer is this device when its host, or a Chrome inside it, says this computer's machine (never by name)
    const isHere = (...of: readonly ListedHost[]) => machine !== undefined && of.some((each) => each.machine === machine);
    if (isMac(host)) {
      const inside = pairs.get(host.hostId) ?? [];
      const row = macRow(host, inside, at, named, seen, names);
      devices.push(isHere(host, ...inside) ? { ...row, here: true } : row);
    } else if (isChrome(host)) {
      const row = chromeRow(host, at, named);
      devices.push(isHere(host) ? { ...row, here: true } : row);
    }
  }
  return { tiles, devices, earlier: rows.filter((r) => !isOpen(r)) };
}
