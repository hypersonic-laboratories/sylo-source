/**
 * What Settings → Devices draws: one list of everything on the account that can be opened, read from the device list's own view
 * (features/pairing/device-list.ts, so Rename, Remove and End are its real presses) and from the Macs your Sylo works on (features/yourmac),
 * each as an item with a short row and a page of facts. Pure, so the words and the merge are tested (device-items.test.ts).
 *
 *   const list = deviceItems({ state, macs, now, asking, renaming, name, ... });
 *   list.mine        this device: its own block at the top
 *   list.others      the other devices and the Macs, new first, then by when each was last used
 *   list.logins      Sylo signed in on the web, one per browser
 *   list.extensions  the Chrome extension's links that are on no computer above
 *
 * - The row says one short line ("Yesterday · San Francisco"); the rest is on the item's page. A phone's raw model code is never a title
 *   (core/pairing/model-name.ts reads it before it gets here), and its system is a fact of its own.
 * - One entry per computer. The Mac your Sylo works on and the desktop app's own device on it are joined when both say the same `machine`
 *   (client protocol, rule 825; the device's sealed record carries it): one name, its facts, then its Pause, Coding sessions, Rename and Remove.
 *   Never joined by name: where either side has no machine, they stay two entries. Two Macs that give the same name are told apart by when each
 *   was linked, and in order when that is the same too.
 * - A Chrome extension's link and Sylo signed in on the web are told apart by the grant's kind (`isChrome`), never by its name: each reads what it is,
 *   has its own icon, and says what stops when it is removed. An extension that says the same `machine` as a computer sits inside that computer's page.
 */

import { plural, t } from "@lingui/core/macro";
import type { ListedHost } from "@sylo/protocol/client/frames";
import type { DevicesState } from "@/core/devices/use-devices";
import { extensionName, webLoginName } from "../../core/devices/words.ts";
import { DESKTOP_APPS, splitLabel } from "../../core/pairing/model-name.ts";
import { countryName } from "../../core/pairing/words.ts";
import {
  type Asking,
  ago,
  ahead,
  type DeviceKind,
  type DeviceListView,
  type DeviceRowView,
  deviceListView,
  type LoginRowView,
  type RenameView,
} from "../pairing/device-list";
import { isPc, type MacWork, macRow, type Pausing } from "../yourmac/model";

export interface Fact {
  readonly label: string;
  readonly value: string;
}

export interface ItemAction {
  readonly label: string;
  readonly press: () => void;
  readonly isBusy?: boolean;
  /** What a screen reader hears beyond the label. */
  readonly hint?: string;
}

/** What it asks before it goes: its question, and the two answers. */
export interface ItemConfirm {
  readonly title: string;
  readonly body: string;
  readonly yes: { readonly label: string; readonly press: () => void };
  readonly no: { readonly label: string; readonly press: () => void };
}

/** The icon an item has: what the device is, or the browser it is. */
export type Mark = DeviceKind | "chrome" | "safari" | "firefox" | "edge" | "extension";

/** A device or a Mac (a computer), Sylo signed in on the web, or a Chrome extension's link: which words its page uses. */
export type ItemKind = "device" | "mac" | "web" | "extension";

/** A Chrome extension's link that sits inside the computer it runs on: a row on that computer's page, which opens the link's own page. */
export interface ItemPart {
  readonly key: string;
  readonly name: string;
  readonly meta: string;
  readonly kind: Mark;
}

export interface DeviceItem {
  /** What the item's page is addressed by. */
  readonly key: string;
  /** Other keys that open the same page: a computer joined from a device and a Mac is opened by either. */
  readonly aliases?: readonly string[];
  readonly kind: Mark;
  readonly what: ItemKind;
  readonly name: string;
  readonly isThis: boolean;
  readonly isNew: boolean;
  /** The row's one quiet line: when, and the city. */
  readonly meta: string;
  /** The words on its page. */
  readonly facts: readonly Fact[];
  readonly rename?: RenameView;
  /** What else its page offers before Remove (a Mac's Pause and Stop). */
  readonly actions: readonly ItemAction[];
  /** Remove (a device or a Mac), Sign out (Sylo on the web) or Remove (an extension). */
  readonly main?: ItemAction;
  readonly confirm?: ItemConfirm;
  /** A quiet line under its commands. */
  readonly note?: string;
  /** Why the last Pause or Remove of a Mac didn't go. */
  readonly problem?: string;
  /** For ordering by use. */
  readonly lastUse?: number;
  /** When it joined the account: what two of one name are numbered by, which never changes. */
  readonly since?: number;
  /** The computer it runs on, when it says (client protocol, rule 825): what joins entries of one computer. */
  readonly machine?: string;
  /** What can tell it from another of its name, best first (a browser: the city it signed in from, then the device that approved it); never a guess at which computer. */
  readonly apart?: readonly (string | undefined)[];
  /** The Chrome extension links on this computer. */
  readonly parts?: readonly ItemPart[];
}

export interface DeviceItems {
  readonly mine: DeviceItem | undefined;
  readonly others: readonly DeviceItem[];
  /** Sylo signed in on the web. */
  readonly logins: readonly DeviceItem[];
  /** The Chrome extension's links that are on no computer in `mine` or `others`. */
  readonly extensions: readonly DeviceItem[];
  /** Every item a page can open, the extensions inside a computer included. */
  readonly all: readonly DeviceItem[];
  /** What the list view says besides the rows: a problem reading it. */
  readonly problem: string | undefined;
  /** The device list's view: its state (loading, unavailable, removed, ready) and what marks rows seen. */
  readonly view: DeviceListView;
}

/**
 * Every word the Devices page writes that the list view doesn't. Getters, not constants: each is read when a screen draws, so a change of language shows at once.
 */
export const ITEM_WORDS = Object.freeze({
  get title() {
    return t`Devices`;
  },
  get lede() {
    return t`Phones, computers, the browsers signed in to Sylo on the web, and Chrome extensions.`;
  },
  get mine() {
    return t`This device`;
  },
  get others() {
    return t`Other devices`;
  },
  get logins() {
    return t`Signed in on the web`;
  },
  get loginsNote() {
    return t`Each is a browser where you signed in to Sylo on the web.`;
  },
  get noLogins() {
    return t`Sylo isn't signed in on the web in any browser.`;
  },
  get extensions() {
    return t`Chrome extensions`;
  },
  get extensionsNote() {
    return t`Each lets Sylo use your own Chrome.`;
  },
  get extensionsInside() {
    return t`Chrome extension`;
  },
  get removeDevice() {
    return t`Remove from account`;
  },
  get removeMac() {
    return t`Remove this Mac`;
  },
  get removePc() {
    return t`Remove this PC`;
  },
  get signOutWeb() {
    return t`Sign out of this browser`;
  },
  get removeExtension() {
    return t`Remove this extension`;
  },
  get cancel() {
    return t`Cancel`;
  },
  get remove() {
    return t`Remove`;
  },
  get signOut() {
    return t`Sign out`;
  },
  get removeExtensionYes() {
    return t`Remove extension`;
  },
  confirmMac: (sylo: string) => t`${sylo} stops working there at once. To link it again, set it up in Sylo on the Mac.`,
  confirmMachine: (sylo: string) =>
    t`${sylo} stops working there at once, and the Mac leaves your account. It keeps your account's keys, so if it's lost or stolen, removing it doesn't lock it out yet. To use it again, set it up in Sylo on the Mac. You'll confirm it's you first.`,
  confirmMacExtension: (count: number) => plural(count, { one: "Its Chrome extension stops working too.", other: "Its Chrome extensions stop working too." }),
  macNote: (sylo: string) => t`To change what ${sylo} can do there, use Sylo on the Mac.`,
  confirmPc: (sylo: string) => t`${sylo} stops working there at once. To link it again, set it up in Sylo on the PC.`,
  confirmMachinePc: (sylo: string) =>
    t`${sylo} stops working there at once, and the PC leaves your account. It keeps your account's keys, so if it's lost or stolen, removing it doesn't lock it out yet. To use it again, set it up in Sylo on the PC. You'll confirm it's you first.`,
  pcNote: (sylo: string) => t`To change what ${sylo} can do there, use Sylo on the PC.`,
  webTitle: (label: string | undefined) => {
    const where = label ?? t`this browser`;
    return t`Sign out of ${where}?`;
  },
  webBody: (label: string | undefined) => {
    const where = label ?? t`this browser`;
    return t`Sylo in ${where} will be signed out. To use it there again, sign in to Sylo on the web.`;
  },
  webNote: (label: string | undefined) => {
    const where = label ?? t`this browser`;
    return t`Sylo is signed in on the web in ${where}.`;
  },
  extensionTitle: (label: string | undefined) => (label === undefined ? t`Remove the Chrome extension?` : t`Remove the Chrome extension on ${label}?`),
  extensionBody: (label: string | undefined) =>
    label === undefined
      ? t`Sylo will no longer use your Chrome. To use it again, link the extension from Chrome.`
      : t`Sylo will no longer use Chrome on ${label}. To use it again, link the extension from Chrome.`,
  extensionNote: (label: string | undefined) =>
    label === undefined ? t`Lets Sylo use your Chrome for what you ask it to do.` : t`Lets Sylo use Chrome on ${label} for what you ask it to do.`,
  get webKeys() {
    return t`In software, opened with that computer's passkey`;
  },
  get webSynced() {
    return t`May be synced to your other computers`;
  },
  get webBound() {
    return t`Stays on that computer`;
  },
  get webCan() {
    return t`Sign in for you with your saved logins`;
  },
  get pause() {
    return t`Pause your Mac`;
  },
  get pausePc() {
    return t`Pause your PC`;
  },
  get pausing() {
    return t`Pausing…`;
  },
  pauseHint: (sylo: string) => t`Stops ${sylo} there at once. Only you can resume it, on the Mac.`,
  pauseHintPc: (sylo: string) => t`Stops ${sylo} there at once. Only you can resume it, on the PC.`,
  stopHint: (sylo: string) => t`Stops what ${sylo} is doing on it now`,
  get stop() {
    return t`Stop`;
  },
  get codingSessions() {
    return t`Coding sessions`;
  },
  /** A long name moves under the icon, and the page is titled by what it is. */
  get titleOf() {
    return { device: t`Device`, mac: t`Mac`, web: t`Web sign-in`, extension: t`Chrome extension` };
  },
});

/** A row's "when": as `when`, a little shorter ("20 min ago"), so a row's one line fits at phone width. */
function soon(at: number, now: number): string {
  const minutes = Math.floor((now - at) / 60_000);
  return minutes >= 2 && minutes < 60 ? t`${minutes} min ago` : when(at, now);
}

/** How long ago, in a few plain words: "Yesterday", "3 weeks ago". */
export function when(at: number, now: number): string {
  const days = Math.floor((now - at) / 86_400_000);
  const weeks = Math.floor(days / 7);
  const words = days >= 14 ? t`${weeks} weeks ago` : ago(at, now);
  return `${words.charAt(0).toUpperCase()}${words.slice(1)}`;
}

type Place = { readonly city?: string; readonly region?: string; readonly country: string };

function known(place: Place | undefined): place is Place {
  return place !== undefined && place.country !== "XX" && place.country !== "T1";
}

/** City and region, the country only where nothing else is known: what a page says. */
function whereWords(place: Place | undefined): string | undefined {
  if (!known(place)) return undefined;
  const parts = [place.city, place.region].filter((part): part is string => part !== undefined && part !== "");
  return parts.length === 0 ? countryName(place.country) : parts.join(", ");
}

function join(parts: readonly (string | undefined)[]): string {
  return parts.filter((part): part is string => part !== undefined && part !== "").join(" · ");
}

const typeWord = (platform: "ios" | "android" | "windows" | "macos" | "linux" | "web" | "terminal"): string => {
  switch (platform) {
    case "ios":
      return t`iPhone or iPad`;
    case "android":
      return t`Android`;
    case "windows":
      return t`Windows computer`;
    case "macos":
      return t`Mac`;
    case "linux":
      return t`Linux computer`;
    case "web":
      return t`Browser device`;
    case "terminal":
      return t`Terminal`;
  }
};
/** What the desktop app's own row is, by its name on each system ("Sylo on Windows"): an app, not the computer or a browser. */
const DESKTOP_TYPES: ReadonlyMap<string, () => string> = new Map([
  [DESKTOP_APPS.macos, () => t`Mac app`],
  [DESKTOP_APPS.windows, () => t`Windows app`],
  [DESKTOP_APPS.linux, () => t`Linux app`],
]);

/** The fact labels the merge of a device and its Mac compares by: the same words in the same language as the labels it reads, never the English. */
export const factLabel = {
  where: () => t`Where`,
  status: () => t`Status`,
  type: () => t`Type`,
  system: () => t`System`,
};
const removeTitle = (name: string): string => t`Remove ${name}?`;
const DESKTOP_MARKS: ReadonlyMap<string, Mark> = new Map([
  [DESKTOP_APPS.macos, "mac"],
  [DESKTOP_APPS.windows, "windows"],
  [DESKTOP_APPS.linux, "linux"],
]);

/** The browser a label names ("Chrome on Mac", "Safari on iPhone"), as an icon; a browser no icon is made for is the plain browser. */
export function browserMark(label: string | undefined): Mark {
  const first = (label ?? "").trim();
  if (/^(?:Headless )?Chrome\b/.test(first)) return "chrome";
  if (/^Safari\b/.test(first)) return "safari";
  if (/^Firefox\b/.test(first)) return "firefox";
  if (/^Edge\b/.test(first)) return "edge";
  return "browser";
}

export interface MacInput {
  readonly macs: readonly ListedHost[];
  readonly pausing: Pausing;
  readonly work: MacWork;
  readonly failed: ReadonlyMap<string, "pause" | "forget">;
  readonly pause: (hostId: string) => void;
  readonly stop: (work: MacWork) => void;
  readonly forget: (hostId: string) => void;
  /** What the person calls their Sylo, as a sentence starts with it. */
  readonly syloName: string;
  /** Where the Mac's coding sessions open, in a build that has them. */
  readonly coding?: () => void;
}

export interface DeviceItemsInput {
  readonly state: DevicesState;
  readonly now: number;
  readonly asking: Asking;
  readonly renaming: Asking;
  readonly mac?: MacInput;
}

/** What a Mac is called: the name it gave, or "Mac" ("PC") for one asleep (an offline host is listed without its name). */
function macName(host: ListedHost): string {
  return host.label ?? (isPc(host) ? t`PC` : t`Mac`);
}

/** What the item builders need besides the input: the grants of the Chrome links to end with the computer whose item has this key (known once the list is folded). */
type Ctx = DeviceItemsInput & { readonly mac: MacInput; readonly endsWith: (key: string) => readonly string[] };

function macItem(host: ListedHost, input: Ctx): DeviceItem {
  const { now, asking, mac, state } = input;
  const row = macRow(host, { now, pausing: mac.pausing, work: mac.work });
  const key = macKey(host.hostId);
  const name = macName(host);
  const asked = asking.id === key;
  // a Windows PC's app is held as a Mac's is, in a PC's words
  const pc = isPc(host);
  const actions: ItemAction[] = [];
  if (row.pause) {
    actions.push({
      label: row.pause.busy ? ITEM_WORDS.pausing : pc ? ITEM_WORDS.pausePc : ITEM_WORDS.pause,
      press: () => mac.pause(host.hostId),
      isBusy: row.pause.busy,
      hint: pc ? ITEM_WORDS.pauseHintPc(mac.syloName) : ITEM_WORDS.pauseHint(mac.syloName),
    });
  }
  if (row.stop) {
    const work = row.stop;
    actions.push({ label: ITEM_WORDS.stop, press: () => mac.stop(work), hint: ITEM_WORDS.stopHint(mac.syloName) });
  }
  if (mac.coding) {
    actions.push({ label: ITEM_WORDS.codingSessions, press: mac.coding });
  }
  const failed = mac.failed.get(host.hostId);
  return {
    key,
    kind: pc ? "windows" : "mac",
    what: "mac",
    name,
    isThis: false,
    isNew: false,
    meta: row.line,
    facts: [
      { label: factLabel.status(), value: row.line },
      { label: factLabel.type(), value: typeWord(pc ? "windows" : "macos") },
      { label: t`Linked`, value: when(host.linkedAt, now) },
    ],
    actions,
    main: { label: pc ? ITEM_WORDS.removePc : ITEM_WORDS.removeMac, press: () => asking.ask(key) },
    ...(asked
      ? {
          confirm: {
            title: removeTitle(name),
            body: pc ? ITEM_WORDS.confirmPc(mac.syloName) : ITEM_WORDS.confirmMac(mac.syloName),
            yes: {
              label: ITEM_WORDS.remove,
              press: () => {
                asking.ask(undefined);
                mac.forget(host.hostId);
                const links = input.endsWith(key);
                if (links.length > 0) state.endAll(links);
              },
            },
            no: { label: ITEM_WORDS.cancel, press: () => asking.ask(undefined) },
          },
        }
      : {}),
    note: pc ? ITEM_WORDS.pcNote(mac.syloName) : ITEM_WORDS.macNote(mac.syloName),
    ...(failed === undefined ? {} : { problem: notReached(failed, pc) }),
    // a Mac that is awake is in use now; one asleep was last in use when it went to sleep
    lastUse: host.state === "offline" ? host.since : now,
    since: host.linkedAt,
    ...(host.machine === undefined ? {} : { machine: host.machine }),
  };
}

/** Why a Pause or Remove of a computer didn't go. */
function notReached(failed: "pause" | "forget", pc: boolean): string {
  if (pc) return failed === "pause" ? t`Not connected, so your PC wasn’t paused.` : t`Not connected, so your PC wasn’t removed.`;
  return failed === "pause" ? t`Not connected, so your Mac wasn’t paused.` : t`Not connected, so your Mac wasn’t removed.`;
}

/** The route id of a Mac: a device id is base64url and a host id is a token, so a prefix keeps the two from meeting. */
export function macKey(hostId: string): string {
  return `mac:${hostId}`;
}

/** Rename starts from the name the person reads ("Galaxy Z Fold3"), not the label it is stored with ("Galaxy Z Fold3 on Android 16"). */
function named(rename: RenameView, name: string): RenameView {
  return rename.editing === undefined ? rename : { ...rename, editing: { ...rename.editing, start: name } };
}

/** The computer a browser's label names ("Chrome on MacBook Pro" is on "MacBook Pro"); undefined for a label that names none. */
function computerOf(label: string): string | undefined {
  const at = label.lastIndexOf(" on ");
  const computer = at > 0 ? label.slice(at + 4).trim() : "";
  return computer === "" ? undefined : computer;
}

/**
 * A web device's facts (crypto objects spec, rule 259; backend API spec, rule 152): a browser on a computer, its keys in software and opened with that
 * computer's passkey, whether the passkey may sync (from the join proof's flag, never "not synced" from a clear sync state), what it can do for the
 * person, and when it ends.
 */
export function webFacts(
  web: { readonly until: number; readonly synced?: boolean; readonly scopes: readonly string[] },
  system: string | undefined,
  now: number,
): readonly Fact[] {
  return [
    { label: factLabel.type(), value: system === undefined ? t`A browser on a computer` : t`A browser on ${system}` },
    { label: t`Keys`, value: ITEM_WORDS.webKeys },
    ...(web.synced === undefined ? [] : [{ label: t`Passkey`, value: web.synced ? ITEM_WORDS.webSynced : ITEM_WORDS.webBound }]),
    ...(web.scopes.includes("vault") ? [{ label: t`Can`, value: ITEM_WORDS.webCan }] : []),
    { label: t`Ends`, value: ahead(web.until, now) },
  ];
}

function deviceItem(row: DeviceRowView, state: DevicesState, now: number): DeviceItem {
  const device = state.devices.find((each) => each.id === row.key);
  const byId = new Map(state.devices.map((each) => [each.id, each]));
  const approver = device?.addedBy === undefined ? undefined : splitLabel(byId.get(device.addedBy)?.name ?? "").name;
  const { name, system } = splitLabel(row.name);
  const added = device?.added;
  const web = device?.web;
  return {
    key: row.key,
    // the desktop app is a computer however it registered: one made before it registered as its system registered as the web
    kind: DESKTOP_MARKS.get(name) ?? row.kind,
    what: "device",
    name,
    isThis: row.isThis,
    isNew: row.isNew,
    // what matters on one line at phone width: the place and the rest are on its page
    meta: join([row.isNew ? t`New` : undefined, row.isThis ? ITEM_WORDS.mine : device?.lastUse === undefined ? undefined : soon(device.lastUse, now)]),
    facts: [
      ...(web === undefined
        ? [
            // the system says what it is when the label gives one; otherwise the type does
            system === undefined
              ? { label: factLabel.type(), value: DESKTOP_TYPES.get(name)?.() ?? (device?.platform === undefined ? t`Device` : typeWord(device.platform)) }
              : { label: factLabel.system(), value: system },
          ]
        : webFacts(web, computerOf(row.name), now)),
      { label: t`Last used`, value: row.isThis ? t`Now, on this device` : device?.lastUse === undefined ? t`Not yet` : when(device.lastUse, now) },
      ...(whereWords(device?.place) === undefined ? [] : [{ label: t`Where`, value: whereWords(device?.place) ?? "" }]),
      ...(added === undefined ? [] : [{ label: t`Added`, value: when(added, now) }]),
      ...(approver === undefined || approver === "" ? [] : [{ label: t`Approved on`, value: approver }]),
    ],
    // a browser given chats: taking them back is its own command, before Remove, and asks first (device-list.ts `takeChatsOf`)
    actions: row.takeChats === undefined ? [] : [{ label: row.takeChats.label, press: row.takeChats.press, isBusy: row.takeChats.isBusy }],
    ...(row.rename === undefined ? {} : { rename: named(row.rename, name) }),
    ...(row.remove === undefined
      ? {}
      : { main: { label: row.remove.isBusy ? row.remove.label : ITEM_WORDS.removeDevice, press: row.remove.press, isBusy: row.remove.isBusy } }),
    ...(row.confirm === undefined ? {} : { confirm: { title: row.confirm.title, body: row.confirm.body, yes: row.confirm.yes, no: row.confirm.no } }),
    ...(device?.lastUse === undefined ? {} : { lastUse: device.lastUse }),
    ...(added === undefined ? {} : { since: added }),
    ...(device?.machine === undefined ? {} : { machine: device.machine }),
  };
}

/** The best of the links one computer has: the one that is connected, else the newest (the Computers tab's rule). */
function bestLink<T extends { readonly host: ListedHost }>(links: readonly T[]): T | undefined {
  const rank = (host: ListedHost) => (host.state === "offline" ? 0 : 1e15) + host.linkedAt;
  return [...links].sort((a, b) => rank(b.host) - rank(a.host))[0];
}

/**
 * The desktop app's device on a computer and the Mac your Sylo works on there, as one entry: the device's facts (where, added, last used,
 * approved on), then the Mac's controls. Its name is the one the person gave the device, else the name the Mac gives. One question removes both.
 */
function mergeMachine(device: DeviceItem, linked: { readonly host: ListedHost; readonly item: DeviceItem }, input: Ctx): DeviceItem {
  const { asking, mac, state } = input;
  const mine = linked.item;
  // a name the person gave the device is theirs; the app's own default gives way to the name the Mac has
  const name = DESKTOP_TYPES.has(device.name) ? mine.name : device.name;
  const status = mine.facts.find((fact) => fact.label === factLabel.status());
  const rest = device.facts.filter((fact) => fact.label !== factLabel.system() && fact.label !== factLabel.type());
  const order = [t`Where`, t`Added`, t`Last used`, t`Approved on`];
  const asked = asking.id === device.key;
  const removing = device.main?.isBusy === true;
  const failed = mine.problem;
  const pc = isPc(linked.host);
  return {
    ...device,
    aliases: [mine.key],
    kind: pc ? "windows" : "mac",
    what: "mac",
    name,
    meta: join([device.isNew ? t`New` : undefined, mine.meta]),
    facts: [...(status === undefined ? [] : [status]), ...order.flatMap((label) => rest.filter((fact) => fact.label === label))],
    actions: mine.actions,
    ...(device.rename === undefined ? {} : { rename: named(device.rename, name) }),
    ...(device.main === undefined
      ? {}
      : {
          main: {
            label: removing ? device.main.label : pc ? ITEM_WORDS.removePc : ITEM_WORDS.removeMac,
            press: () => asking.ask(device.key),
            isBusy: removing,
          },
        }),
    ...(asked && device.main !== undefined
      ? {
          confirm: {
            title: removeTitle(name),
            body: pc ? ITEM_WORDS.confirmMachinePc(mac.syloName) : ITEM_WORDS.confirmMachine(mac.syloName),
            yes: {
              label: ITEM_WORDS.remove,
              press: () => {
                asking.ask(undefined);
                // the computer's link goes once the device is off the account: a dismissed presence check removes neither
                // and the Chrome links on it end once that has gone through; one that does not is said as the list's problem, and undoes nothing
                void Promise.resolve(state.remove(device.key)).then((removed) => {
                  if (removed !== true) return;
                  mac.forget(linked.host.hostId);
                  const links = input.endsWith(device.key);
                  if (links.length > 0) state.endAll(links);
                });
              },
            },
            no: { label: ITEM_WORDS.cancel, press: () => asking.ask(undefined) },
          },
        }
      : {}),
    note: mine.note,
    ...(failed === undefined ? {} : { problem: failed }),
    lastUse: Math.max(device.lastUse ?? 0, mine.lastUse ?? 0),
    since: device.since ?? mine.since,
  };
}

function loginItem(row: LoginRowView, state: DevicesState, now: number, asking: Asking): DeviceItem {
  const login = state.logins.find((each) => each.grant === row.key);
  const isChrome = row.isChrome;
  const label = login?.label;
  const endsValue = login === undefined ? undefined : login.ended === undefined ? ahead(login.exp, now) : t`Ended`;
  const last = login?.isOpen === true ? t`Open now` : login?.lastUse === undefined ? t`Not used yet` : when(login.lastUse, now);
  const sooner = login?.lastUse === undefined ? "" : soon(login.lastUse, now).toLowerCase();
  const usedRow = login?.isOpen === true ? t`Open now` : login?.lastUse === undefined ? t`Not used yet` : t`Used ${sooner}`;
  const approvedBy = login?.by === undefined ? undefined : state.devices.find((each) => each.id === login.by)?.name;
  const asked = asking.id === row.key;
  const ask = row.end === undefined ? undefined : () => asking.ask(row.key);
  const end = row.end;
  const copy = isChrome
    ? {
        main: ITEM_WORDS.removeExtension,
        confirm: { title: ITEM_WORDS.extensionTitle(label), body: ITEM_WORDS.extensionBody(label), yes: ITEM_WORDS.removeExtensionYes },
        note: ITEM_WORDS.extensionNote(label),
      }
    : {
        main: ITEM_WORDS.signOutWeb,
        confirm: { title: ITEM_WORDS.webTitle(label), body: ITEM_WORDS.webBody(label), yes: ITEM_WORDS.signOut },
        note: ITEM_WORDS.webNote(label),
      };
  return {
    key: row.key,
    kind: isChrome ? "extension" : browserMark(label),
    what: isChrome ? "extension" : "web",
    name: isChrome ? extensionName(label) : webLoginName(label),
    isThis: false,
    isNew: row.isNew,
    meta: join([row.isNew ? t`New` : undefined, usedRow]),
    facts: [
      { label: factLabel.type(), value: isChrome ? t`Chrome extension` : t`Sylo on the web` },
      ...(label === undefined ? [] : [{ label: isChrome ? t`Computer` : t`Browser`, value: label }]),
      { label: t`Last used`, value: last },
      ...(endsValue === undefined ? [] : [{ label: t`Ends`, value: endsValue }]),
      ...(row.by === undefined || approvedBy === undefined ? [] : [{ label: t`Approved on`, value: splitLabel(approvedBy).name }]),
      ...(row.place === undefined ? [] : [{ label: t`Where`, value: row.place }]),
    ],
    actions: [],
    ...(row.rename === undefined ? {} : { rename: row.rename }),
    ...(end === undefined || ask === undefined ? {} : { main: { label: end.isBusy ? end.label : copy.main, press: ask, isBusy: end.isBusy } }),
    ...(asked && end !== undefined
      ? {
          confirm: {
            title: copy.confirm.title,
            body: copy.confirm.body,
            yes: {
              label: copy.confirm.yes,
              press: () => {
                asking.ask(undefined);
                end.press();
              },
            },
            no: { label: ITEM_WORDS.cancel, press: () => asking.ask(undefined) },
          },
        }
      : {}),
    note: copy.note,
    ...(login?.lastUse === undefined ? {} : { lastUse: login.lastUse }),
    since: login?.at ?? 0,
    ...(login?.machine === undefined ? {} : { machine: login.machine }),
    ...(isChrome ? {} : { apart: [login?.place?.city || undefined, approvedBy === undefined ? undefined : splitLabel(approvedBy).name] }),
  };
}

/**
 * Two of one name, of any kind, are told apart by number in the order they joined the account (which does not change): "Mac 1" and "Mac 2". Browsers that
 * carry facts to tell them apart (`apart`) are told by the first fact every one of them has and no two share: "Chrome on Mac · Berlin".
 */
export function tellApart(items: readonly DeviceItem[]): DeviceItem[] {
  const numbered = new Map<string, string>();
  const byName = new Map<string, DeviceItem[]>();
  for (const item of items) {
    byName.set(item.name, [...(byName.get(item.name) ?? []), item]);
  }
  for (const same of byName.values()) {
    if (same.length > 1) {
      const fact = distinguishing(same);
      [...same]
        .sort((a, b) => (a.since ?? 0) - (b.since ?? 0) || a.key.localeCompare(b.key))
        .forEach((item, index) => numbered.set(item.key, fact === undefined ? `${item.name} ${index + 1}` : `${item.name} · ${fact(item)}`));
    }
  }
  return items.map((item) => {
    const name = numbered.get(item.key);
    if (name === undefined) return item;
    // the question before Remove names the device the page is titled by
    return { ...item, name, ...(item.confirm?.title === removeTitle(item.name) ? { confirm: { ...item.confirm, title: removeTitle(name) } } : {}) };
  });
}

/** The fact, by position in `apart`, that every item of `same` has and no two share; undefined when none does. */
function distinguishing(same: readonly DeviceItem[]): ((item: DeviceItem) => string) | undefined {
  const width = Math.max(0, ...same.map((item) => item.apart?.length ?? 0));
  for (let at = 0; at < width; at++) {
    const facts = same.map((item) => item.apart?.[at]);
    if (facts.every((fact): fact is string => fact !== undefined && fact !== "") && new Set(facts).size === facts.length) {
      return (item) => item.apart?.[at] ?? "";
    }
  }
  return undefined;
}

/** New first, then the most recently used: what an account's list reads best as. */
function byUse(items: readonly DeviceItem[]): DeviceItem[] {
  const rank = (item: DeviceItem) => (item.isNew ? 1 : 0);
  return [...items].sort((a, b) => rank(b) - rank(a) || (b.lastUse ?? 0) - (a.lastUse ?? 0));
}

/** A browser signed in on the web that runs on the computer whose page holds it: a row on that page, which opens the browser's own page. */
function webPart(web: DeviceItem): ItemPart {
  return { key: web.key, name: web.name, meta: web.meta, kind: web.kind };
}

/** The extension links that run on `anchor`'s computer as the rows inside its page. */
function partsOf(extensions: readonly DeviceItem[]): readonly ItemPart[] {
  return extensions.map((each) => ({
    key: each.key,
    name: extensions.length > 1 ? each.name : ITEM_WORDS.extensionsInside,
    meta: each.meta,
    kind: each.kind,
  }));
}

/** How many entries the account has: the devices and the Macs, a Mac and its device on one computer counted once. */
export function countEntries(state: Pick<DevicesState, "devices">, macs: readonly Pick<ListedHost, "machine">[]): number {
  const joined = new Set<string>();
  for (const device of state.devices) {
    if (device.machine !== undefined && macs.some((host) => host.machine === device.machine)) joined.add(device.machine);
  }
  return state.devices.length + macs.length - joined.size;
}

export function deviceItems(input: DeviceItemsInput): DeviceItems {
  const { state, now, asking, renaming } = input;
  const view = deviceListView(state, now, asking, renaming);
  const rows = view.state === "ready" ? view : undefined;
  const { mac } = input;
  // the Chrome links that end with a computer, by the key of the entry that holds them: known once the list is folded, read when the person presses Remove
  const endsWith = new Map<string, string[]>();
  const withMac = mac === undefined ? undefined : { ...input, mac, endsWith: (key: string) => endsWith.get(key) ?? [] };
  const devices = (rows?.devices ?? []).map((row) => deviceItem(row, state, now));
  const links = withMac === undefined ? [] : withMac.mac.macs.map((host) => ({ host, item: macItem(host, withMac) }));
  // a computer is one entry: its device and the best link of its Mac, joined by `machine` alone
  const joined = new Set<string>();
  const computers = devices.map((device) => {
    const best =
      withMac === undefined || device.machine === undefined
        ? undefined
        : bestLink(links.filter((link) => link.host.machine === device.machine && !joined.has(link.host.hostId)));
    if (best === undefined || withMac === undefined) return device;
    joined.add(best.host.hostId);
    return mergeMachine(device, best, withMac);
  });
  const loose = links.filter((link) => !joined.has(link.host.hostId)).map((link) => link.item);
  const logins = (rows?.logins ?? []).map((row) => loginItem(row, state, now, asking));
  const webs = logins.filter((item) => item.what === "web");
  const chromes = logins.filter((item) => item.what === "extension");
  // an extension that says the computer it runs on sits inside that computer's page: the first entry with that machine, a device before a bare Mac
  const anchors = new Map<string, DeviceItem>();
  for (const item of [...computers, ...bestFirst(loose)]) {
    if (item.machine !== undefined && !anchors.has(item.machine)) anchors.set(item.machine, item);
  }
  const folded = new Map<string, DeviceItem[]>();
  const alone: DeviceItem[] = [];
  // a browser signed in to Sylo on the web that said its computer (client protocol, rule 1103) sits inside that computer's page too
  const placedWebs = new Map<string, DeviceItem[]>();
  const apartWebs: DeviceItem[] = [];
  for (const web of webs) {
    const anchor = web.machine === undefined ? undefined : anchors.get(web.machine);
    if (anchor === undefined) apartWebs.push(web);
    else placedWebs.set(anchor.key, [...(placedWebs.get(anchor.key) ?? []), web]);
  }
  for (const chrome of chromes) {
    const anchor = chrome.machine === undefined ? undefined : anchors.get(chrome.machine);
    if (anchor === undefined) alone.push(chrome);
    else folded.set(anchor.key, [...(folded.get(anchor.key) ?? []), chrome]);
  }
  for (const [key, inside] of folded)
    endsWith.set(
      key,
      inside.map((each) => each.key),
    );
  const holding = (item: DeviceItem): DeviceItem => {
    const inside = folded.get(item.key);
    const browsers = placedWebs.get(item.key);
    const held = inside === undefined ? item : withExtensions(item, inside);
    return browsers === undefined ? held : { ...held, parts: [...(held.parts ?? []), ...browsers.map(webPart)] };
  };
  const all = [...computers, ...loose].map(holding);
  const mine = all.find((each) => each.isThis);
  const others = byUse(tellApart(all.filter((each) => !each.isThis)));
  const shown = tellApart(apartWebs);
  const extensions = tellApart(alone);
  return {
    mine,
    others,
    logins: shown,
    extensions,
    all: [
      ...(mine ? [mine] : []),
      ...others,
      ...shown,
      ...extensions,
      ...chromes.filter((each) => !alone.includes(each)),
      ...webs.filter((each) => !apartWebs.includes(each)),
    ],
    problem: rows?.problem,
    view,
  };
}

function bestFirst(items: readonly DeviceItem[]): DeviceItem[] {
  return [...items].sort((a, b) => (b.lastUse ?? 0) - (a.lastUse ?? 0));
}

/** `item` with the extension links inside it, and that they end with it said before its Remove. */
function withExtensions(item: DeviceItem, inside: readonly DeviceItem[]): DeviceItem {
  const confirm = item.confirm;
  return {
    ...item,
    parts: partsOf(inside),
    ...(confirm === undefined || item.what !== "mac"
      ? {}
      : { confirm: { ...confirm, body: `${confirm.body} ${ITEM_WORDS.confirmMacExtension(inside.length)}` } }),
  };
}
