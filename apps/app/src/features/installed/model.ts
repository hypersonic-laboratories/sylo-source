/**
 * What the Apps, skills & souls page and an item's page say that no registry carries: the plain words for each app that comes with Sylo (what it is, what it can and
 * cannot do), where a skill or soul came from, and where an app sits. Pure: no screen and no store.
 */
import { t } from "@lingui/core/macro";
import type { Href } from "expo-router";
import type { AppDef, PodSource } from "@/apps/registry";
import { sourceLine } from "@/apps/registry";
import type { Group } from "@/nav/apps";

export type Kind = "app" | "skill" | "soul";
export const KINDS: readonly Kind[] = ["app", "skill", "soul"];

/** The page's segments, as the `seg` parameter names them. */
export const SEGMENTS: Readonly<Record<string, Kind>> = { apps: "app", skills: "skill", souls: "soul" };
export const segmentOf = (kind: Kind): string => `${kind}s`;
export const kindOf = (seg: string | undefined): Kind => (seg !== undefined && Object.hasOwn(SEGMENTS, seg) ? (SEGMENTS[seg] as Kind) : "app");

/** What the item is called on its own page. */
export const kindWord = (kind: Kind): string => (kind === "app" ? t`App` : kind === "skill" ? t`Skill` : t`Soul`);

/** Where an item came from: "Built in" for what ships with Sylo, else the registry's own words. */
export const sourceWord = (source: PodSource | "builtin"): string => (source === "builtin" ? t`Built in` : sourceLine(source));

/** Where an app sits, in the words of Manage apps' groups. */
export function placeWord(group: Group | null): string | undefined {
  if (group === null) return undefined;
  return group === "tabbar" ? t`Tab bar` : group === "sidebar" ? t`Sidebar` : t`Not shown`;
}

export interface About {
  readonly about: string;
  readonly can: readonly string[];
  readonly cannot: readonly string[];
}

/** The words for an app that comes with Sylo, by the id Manage apps knows it by; none for an id this build does not know. */
export function builtinAppAbout(id: string): About | undefined {
  switch (id) {
    case "chat":
      return {
        about: t`The one conversation with your Sylo. Everything starts here, and it stays first in the bar.`,
        can: [t`Take your messages at any time, while work is running`, t`Show what your Sylo is doing as it goes`],
        cannot: [t`Be moved, hidden or uninstalled`],
      };
    case "things":
      return {
        about: t`Everything your Sylo has on: what is running, what finished and what needs a word from you.`,
        can: [t`Show running, waiting and finished work`, t`Let you steer or stop a task`],
        cannot: [t`Start work you did not ask for`, t`Be uninstalled`],
      };
    case "feed":
      return {
        about: t`A calm daily read of what matters to you, gathered by your Sylo.`,
        can: [t`Gather the sources and topics you chose`, t`Brief you once a day`],
        cannot: [t`Post anywhere for you`, t`Follow a source you did not pick`, t`Be uninstalled`],
      };
    case "ideas":
      return {
        about: t`Small jobs your Sylo could take off your plate, suggested from what it knows about you.`,
        can: [t`Suggest jobs`, t`Start one when you tap it`],
        cannot: [t`Start a job without you`, t`Be uninstalled`],
      };
    case "today":
      return {
        about: t`Your day at a glance: what is coming, what is due and what your Sylo has lined up.`,
        can: [t`Show your day from what you connected`, t`Open anything it lists`],
        cannot: [t`Change your calendar by itself`, t`Be uninstalled`],
      };
    case "library":
      return {
        about: t`Your files and notes, kept sealed. Your Sylo reads them only when you ask it to.`,
        can: [t`Keep and show your files and notes`, t`Let your Sylo find what you saved`],
        cannot: [t`Share a file without you`, t`Be uninstalled`],
      };
    case "mepedia":
      return {
        about: t`Everything your Sylo has learned about you, written for you to read and correct.`,
        can: [t`Show what your Sylo knows`, t`Let you edit or forget any of it`],
        cannot: [t`Share it with anyone`, t`Be uninstalled`],
      };
    case "remote":
      return {
        about: t`Reach the coding sessions on your own computer from here.`,
        can: [t`Show your computer's sessions`, t`Send a session your words`],
        cannot: [t`Run anything on a computer you did not connect`],
      };
    default:
      return undefined;
  }
}

/** The id the one soul of your Sylo's own is listed under. An installed soul may carry any id, so it is the soul's own only with its origin: `isOwnSoul`. */
export const OWN_SOUL = "own";

export const isOwnSoul = (entry: { readonly kind: Kind; readonly id: string; readonly origin: "builtin" | "pod" }): boolean =>
  entry.kind === "soul" && entry.origin === "builtin" && entry.id === OWN_SOUL;

/** The route of an item's own page: an installed app's is its detail page (permissions, keys, activity), the rest are the item page. */
export function itemHref(entry: { readonly kind: Kind; readonly id: string; readonly origin: "builtin" | "pod" }): Href {
  if (entry.kind === "app" && entry.origin === "pod") return `/apps/${entry.id}?view=details` as Href;
  return `/settings/installed-item?kind=${entry.kind}&id=${encodeURIComponent(entry.id)}&origin=${entry.origin}` as Href;
}

/**
 * The apps this build ships that the person can add from here: addable, with nothing they wait on (Code needs a computer and is added from the Hub), and not
 * added yet. The Hub is the other way to add one, and shows it only once a signed head lists it.
 */
export const addableHere = (apps: readonly AppDef[], added: (id: string) => boolean): readonly AppDef[] =>
  apps.filter((app) => app.kind === "addable" && app.needs === undefined && !added(app.id));

/** A row of "Add to your apps": an app still to add, or one added a moment ago that stays (with its place and an Open) until the screen is next opened. */
export type AddRow = { readonly app: AppDef; readonly added: boolean };

export function addRows(apps: readonly AppDef[], added: (id: string) => boolean, justAdded: readonly string[]): readonly AddRow[] {
  const stayed = apps.filter((app) => app.kind === "addable" && app.needs === undefined && justAdded.includes(app.id) && added(app.id));
  const rows = [...addableHere(apps, added).map((app): AddRow => ({ app, added: false })), ...stayed.map((app): AddRow => ({ app, added: true }))];
  const order = new Map(apps.map((app, at) => [app.id, at]));
  return rows.sort((a, b) => (order.get(a.app.id) ?? 0) - (order.get(b.app.id) ?? 0));
}

/** Where an app just added went, in words that name a place a person can see: the bar when there was room, otherwise the drawer's apps list. */
export const addedLine = (group: Group | null): string => (group === "tabbar" ? t`On your bottom bar` : t`In your apps list`);

/**
 * Why an add is not on the record: `device_required`, the connection is a browser's companion and the app is not one it may add (it is a full device's word);
 * `not_ready`, nothing was sent (no sync yet, or the link is down); `not_answered`, it was sent and your Sylo has not shown it back in time (a record held for
 * keys is sent again on its own).
 */
export type AddRefusal = "device_required" | "not_ready" | "not_answered";

/** The words for a refused add, chosen by the reason and nothing else. */
export function addRefusalWords(reason: AddRefusal): string {
  switch (reason) {
    case "device_required":
      return t`Add this from Sylo on your phone or computer.`;
    case "not_ready":
      return t`Couldn’t add that yet. Check your connection and try again.`;
    case "not_answered":
      return t`Your Sylo hasn’t added it yet. It will show here when it does.`;
    default:
      return reason satisfies never;
  }
}

/**
 * What a press on Add leaves on the screen: a taken add keeps the app in `justAdded` (its row stays, with its place and an Open); a refused one says why
 * instead of looking like a press that did nothing. `bar` is what the record says would refuse an add of this app here.
 */
export const afterAdd = (
  taken: boolean,
  id: string,
  justAdded: readonly string[],
  bar: "device_required" | undefined,
): { readonly justAdded: readonly string[]; readonly refusal: AddRefusal | undefined } =>
  taken
    ? { justAdded: justAdded.includes(id) ? justAdded : [...justAdded, id], refusal: undefined }
    : { justAdded, refusal: bar === undefined ? "not_ready" : bar };

/** How long an Add may wait for the record to come back with the app before it stops spinning and says it did not take (a record held for keys answers when they arrive). */
export const ADD_WAIT_MS = 10_000;

/** The apps in `justAdded` the record still lacks: an Add that waits on them past `ADD_WAIT_MS` is given up on screen, whatever the record does later. */
export const stillWaiting = (justAdded: readonly string[], added: (id: string) => boolean): readonly string[] => justAdded.filter((id) => !added(id));

/** The list of apps without the ones just added, which "Add to your apps" shows with their place: no app is on the screen twice. */
export const hiddenWhileJustAdded = <T extends { readonly id: string; readonly kind: string }>(
  rows: readonly T[],
  justAdded: readonly string[],
): readonly T[] => rows.filter((row) => !(row.kind === "app" && justAdded.includes(row.id)));
