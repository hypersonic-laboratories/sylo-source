/**
 * The registry (apps spec, rules 1 to 3): the apps this build ships, written once, each with its id, name, kind, namespace, needs and default place.
 * Every screen, menu and check reads it, so an app the build doesn't ship appears nowhere. An app whose build flag (`RELEASE.apps.<id>`) is off is
 * compiled out of the build and out of this list, never hidden at run time.
 *
 *   import { APPS, appById } from '@/apps/registry';
 *
 * The core never imports from an app's folder (`apps/app/src/apps/<id>/`); it, and the nav, read this list and the record (./record.ts). A lint rule
 * keeps the line (tools/biome/apps-folders.grit).
 */
import { t } from "@lingui/core/macro";
import type { AppPlace } from "@sylo/protocol/client/apps";

import { RELEASE } from "../release";

/** What an app needs before its namespace joins the catalogue (apps spec, rule 1's Needs column). */
export type AppNeed = "code-host";

/** One app of the registry. */
export interface AppDef {
  /** The app's id, a name of 1 to 24 code points (rule 1): the one the record lists. */
  readonly id: string;
  /** What the person sees it called. */
  readonly name: string;
  /** A built-in app is every person's, hidden never removed; an addable one is off until added (rule 1). */
  readonly kind: "built-in" | "addable";
  /** The command namespace it adds while added (rule 9); none for most. */
  readonly namespace?: string;
  /** What must hold for the namespace to be offered; the person's Sylo checks it, the screens may say it. */
  readonly needs?: AppNeed;
  /** Where the default record puts it, and where Add puts a built-in app a record lacks (rule 7). An addable app is placed by Add (rule 8). */
  readonly place: AppPlace;
  /**
   * The app lists its own things in the sidebar while it is on show (it provides them from its screen's module, nav/app-sidebar.ts `provideSidebar`): the
   * sidebar then draws its section, never the apps list and the side chats. Remote's sessions. Mepedia is placed in the sidebar too but has no list of its own.
   */
  readonly ownSidebar?: true;
}

// The seven first-party rows of rule 1, in the default record's order. A row is in the build only while its flag is on.
const ROWS: readonly (AppDef & { readonly shipped: boolean })[] = [
  {
    id: "chat",
    get name() {
      return t`Main chat`;
    },
    kind: "built-in",
    place: "tab",
    shipped: RELEASE.apps.chat,
  },
  {
    id: "ideas",
    get name() {
      return t`Ideas`;
    },
    kind: "built-in",
    place: "tab",
    shipped: RELEASE.apps.ideas,
  },
  {
    id: "feed",
    get name() {
      return t`Feed`;
    },
    kind: "built-in",
    place: "tab",
    shipped: RELEASE.apps.feed,
  },
  {
    id: "tasks",
    get name() {
      return t`Tasks`;
    },
    kind: "built-in",
    place: "tab",
    shipped: RELEASE.apps.tasks,
  },
  {
    id: "library",
    get name() {
      return t`Drive`;
    },
    kind: "built-in",
    place: "tab",
    shipped: RELEASE.apps.library,
  },
  {
    id: "mepedia",
    get name() {
      return t`Mepedia`;
    },
    kind: "built-in",
    place: "sidebar",
    shipped: RELEASE.apps.mepedia,
  },
  {
    id: "remote",
    get name() {
      return t`Code`;
    },
    kind: "addable",
    namespace: "remote",
    needs: "code-host",
    place: "sidebar",
    ownSidebar: true,
    shipped: RELEASE.apps.remote,
  },
  {
    id: "music",
    get name() {
      return t`Music`;
    },
    kind: "addable",
    namespace: "music",
    place: "tab",
    shipped: RELEASE.apps.music,
  },
];

/** The apps this build ships, in the default record's order. */
// The name is a getter (read when drawn, in the language then on screen), so the copy keeps the row's descriptors where a spread would freeze it.
export const APPS: readonly AppDef[] = ROWS.filter((row) => row.shipped).map((row) => {
  const { shipped: _, ...descriptors } = Object.getOwnPropertyDescriptors(row);
  return Object.defineProperties({}, descriptors) as AppDef;
});

/**
 * Code was Remote. The record and the Hub name the app `remote` (a wire id older builds read), so that stays its id there; `code` is the name the app's own
 * code and links use, and resolves to the same app wherever an id is looked up.
 */
const ALIASES: Readonly<Record<string, string>> = { code: "remote" };

export const aliasedAppId = (id: string): string => ALIASES[id] ?? id;

/** The app this build ships under `id`, or undefined for an id it doesn't ship (a newer app, kept in the record and shown nowhere, rule 7). */
export function appById(id: string): AppDef | undefined {
  const own = aliasedAppId(id);
  return APPS.find((app) => app.id === own);
}

/** The built-in apps this build ships, in order: the ones every record lists (rule 4, item 4). */
export function builtInIds(): readonly string[] {
  return APPS.filter((app) => app.kind === "built-in").map((app) => app.id);
}

/** The addable apps this build ships: the ones the Hub offers (rule 8). */
export function addableApps(): readonly AppDef[] {
  return APPS.filter((app) => app.kind === "addable");
}

// Pod apps and the Hub's tool apps (the bundle standard) join the registry here: one door for every screen and rule that reads which apps exist.
export * from "./pod-apps";
export * from "./pod-dev-seed";
export * from "./pod-head";
