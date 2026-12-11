/**
 * Sylo in your Chrome, as the app can tell it. Pure, so the stages and the choice of install are tested (model.test.ts).
 *
 * What is known, and from where:
 * - Whether Chrome is on this Mac: the Mac's own list of apps (the host that setup already runs, `hands_state`): Chrome is among the apps
 *   the person chose or the ones setup suggests only when it is installed. Where the window has no such list (Windows, Linux, a browser tab)
 *   this is `undefined`, never a guess, and the page doesn't claim Chrome is missing.
 * - Whether the extension is paired: only what the account says, and only about THIS computer. A paired extension is a Chrome `hands` link in
 *   Devices and a Chrome entry in the hosts list, which is online while Chrome is open with the extension on. Each Chrome host says the
 *   `machine` it runs on (client protocol, rule 825) and this computer's app says its own: only a Chrome with the same `machine` is this
 *   computer's. A Chrome on another computer, or one that says none, or this computer's id not being known yet, is never "connected" here.
 * - Whether the extension is added but not paired yet: the app's host, which already names the Sylo extension in the Chrome profiles so Chrome
 *   will start it for the pairing, says yes or no (`hands_state`'s `chromeExtension`, `found`). Where the window has no such answer, the
 *   person says it ("I added it") and the page then waits for the extension's own ask.
 */
import type { ListedHost } from "@sylo/protocol/client/frames";
import { extensionStoreUrl } from "@sylo/protocol/extension-store";

import { buildSettings } from "../../core/config/build-settings";
import { chromeName } from "../../core/devices/words";
import { chromeLabel, isChrome, isSystemName } from "../sylo/computers";

/** Where a person gets Chrome, for the Mac without it. */
export const GET_CHROME_URL = "https://www.google.com/chrome/";
/** The store page of the item a build for `environment` adds: its own environment's, or null where that has no item. */
export function storeUrlFor(environment: string | undefined): string | null {
  return extensionStoreUrl(environment) ?? null;
}
/**
 * The extension's page in the Chrome Web Store (anyone with this link can add it). Setup and Settings send the person
 * there; the by-hand steps (Developer mode) remain only for a build with no store page, i.e. `installOf(null)`. A build for an
 * environment with no item has none, and such a build has no Sylo in Chrome at all (`RELEASE.chromeExtension`).
 */
export const STORE_URL: string | null = storeUrlFor(buildSettings().env);

export type ChromeInstall = { readonly kind: "store"; readonly url: string } | { readonly kind: "unpacked" };

/** How the extension is added: from its store page where it has one, else by hand. Setup says which. */
export function installOf(store: string | null = STORE_URL): ChromeInstall {
  return store === null ? { kind: "unpacked" } : { kind: "store", url: store };
}

/**
 * no-chrome: Chrome isn't on this Mac · add: not added yet · waiting: the person added it, its code is the next thing · away: paired, but
 * Chrome is closed or the extension is off · connected: paired and online.
 */
export type ChromeStage = "no-chrome" | "add" | "waiting" | "away" | "connected";

export interface ChromeFacts {
  /** From the Mac's apps; undefined where this window can't tell. */
  readonly chromeInstalled: boolean | undefined;
  /** The account's hosts, as the chat last listed them. */
  readonly hosts: readonly (Pick<ListedHost, "platform" | "state" | "label"> & { readonly hostId?: string; readonly machine?: string })[];
  /** The account's Chrome links in Devices that haven't ended, by the computer's name, and each one's grant id (a Chrome host's `hostId`). */
  readonly links: readonly { readonly label: string | undefined; readonly id?: string; readonly machine?: string }[];
  /** The person said they added the extension. */
  readonly said: boolean;
  /** This computer's id, once its app is linked (`hands_state`'s `machine`): a Chrome host with the same `machine` is on this computer. */
  readonly machine?: string;
  /** The Mac's own answer: the Sylo extension is in this Chrome already, paired or not. */
  readonly found?: boolean;
}

/** The Chrome hosts of the account that run on this computer: the same `machine` as its app's. Where either is not said, none: never a guess. */
function hereHosts({ hosts, machine }: Pick<ChromeFacts, "hosts" | "machine">): ChromeFacts["hosts"] {
  return machine === undefined ? [] : hosts.filter((host) => isChrome(host) && host.machine === machine);
}

export function stageOf(facts: ChromeFacts): ChromeStage {
  const { chromeInstalled, links, said, found, machine } = facts;
  const here = hereHosts(facts);
  if (here.some((host) => host.state !== "offline")) return "connected";
  // a Chrome closed here: its host (offline hosts still say their computer), or its link in Devices when that says this computer or is that host's grant
  const linkHere =
    machine !== undefined && links.some((link) => link.machine === machine || here.some((host) => host.hostId !== undefined && host.hostId === link.id));
  if (here.length > 0 || linkHere) return "away";
  // an extension in the Chrome here is added, whether or not the person said so: the page goes on to wait for its ask
  if (said || found === true) return "waiting";
  return chromeInstalled === false ? "no-chrome" : "add";
}

/**
 * Whether a Chrome of the account that is connected or known (online or away) runs on this computer: its host says the same `machine` as this
 * computer's app. Where either is not said (the app is not linked, an older host), it is not known to be here, so never a guess.
 */
export function chromeIsHere(facts: Pick<ChromeFacts, "hosts" | "machine">): boolean {
  return hereHosts(facts).length > 0;
}

/**
 * What the permission list's Browser access row offers at a stage: nothing once the extension is paired (done, even with Chrome closed), Connect
 * once it is added and waits for its code, else Add.
 */
export function browserRowOf(stage: ChromeStage): "done" | "connect" | "add" {
  return stage === "connected" || stage === "away" ? "done" : stage === "waiting" ? "connect" : "add";
}

/**
 * "Chrome on Work laptop": the name the person gave the computer, from Devices (their rename wins) or the host. The link is the one whose grant id
 * is the host's `hostId`; with no such match the host's own label, then the first link's.
 */
export function connectedName(facts: Pick<ChromeFacts, "hosts" | "links" | "machine">): string {
  // this computer's Chrome, never another's (where this computer's id isn't said, as before: the first Chrome there is, for a page that has none yet)
  const chromes = facts.machine === undefined ? facts.hosts.filter(isChrome) : hereHosts(facts);
  const host = chromes.find((each) => each.state !== "offline") ?? chromes[0];
  const own = host?.hostId === undefined ? undefined : facts.links.find((each) => each.id === host.hostId)?.label;
  return chromeName(own ?? host?.label ?? facts.links.find((each) => facts.machine === undefined || each.machine === facts.machine)?.label);
}

/**
 * Where the account's Chrome is connected when it is not on this computer: the name of the computer an online Chrome runs on (Devices' name for it,
 * else the host's own; undefined when that says only the system, "Mac", or nothing), so the Browser access row can say it quietly beside its Add.
 * Undefined when this computer has a Chrome of its own, when none of the others is online, or when this computer's id is not known (whether a
 * Chrome is elsewhere can't be said then). A Chrome that says no computer is told here too: it is not this one's, since this one has none connected.
 */
export function elsewhereOf(facts: Pick<ChromeFacts, "hosts" | "links" | "machine">): { readonly name: string | undefined } | undefined {
  if (facts.machine === undefined || hereHosts(facts).length > 0) return undefined;
  const host = facts.hosts.find((each) => isChrome(each) && each.state !== "offline");
  if (host === undefined) return undefined;
  const known = new Map(facts.links.flatMap((link) => (link.id === undefined || link.label === undefined ? [] : [[link.id, link.label] as const])));
  const label = host.hostId === undefined ? host.label : chromeLabel({ hostId: host.hostId, label: host.label }, known);
  const name = label?.trim();
  return { name: name === undefined || name === "" || isSystemName(name) ? undefined : name };
}

/** Setup's own Chrome page: the permission list is drawn there too, where the Settings dialog is not reachable. */
export const CHROME_SETUP_PATH = "/where/chrome";
/** The pairing link's own route: it redirects to the approving screen when this device is signed in and the app is open. */
export const PAIRING_LINK_PATH = "/p";

/** The stage Sylo in Chrome's page last showed (use-chrome.ts publishes it while a page that draws it is up); undefined when none is. */
let shownStage: ChromeStage | undefined;
export const publishStage = (stage: ChromeStage | undefined): void => {
  shownStage = stage;
};
export const stageShown = (): ChromeStage | undefined => shownStage;

/**
 * Where a code the Sylo extension handed the app is shown, or null where it can't be yet. Once the app is open, the pairing screens take it. During
 * setup every route but the walk's is shut by the router's gate, so while the walk is at the computer's pages (step `where`) its own Chrome page takes
 * it, whichever of them the person was on when it came, but only when that page will take one: it draws the code's approval at the stage `waiting`
 * (the person said they added it, which a code proves), not once this computer's own Chrome is connected or away (another computer's never counts), nor when it is
 * not known which stage the page is at, nor in a build with no Chrome page. At any earlier step the code waits, since the person has not got there and
 * is not moved to it.
 */
export function routeForCode(appOpen: boolean, step: string, stage: ChromeStage | undefined, chromeHere: boolean): string | null {
  if (appOpen) {
    return PAIRING_LINK_PATH;
  }
  const takes = chromeHere && step === "where" && (stage === "add" || stage === "waiting" || stage === "no-chrome");
  return takes ? CHROME_SETUP_PATH : null;
}
