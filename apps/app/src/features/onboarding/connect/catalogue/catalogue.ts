/**
 * The catalogue of apps Settings → Connectors lists under the connectors this build connects itself: every toolkit Composio has, as one short row each
 * (./catalogue-rows.ts, recorded by scripts/record-composio-catalogue.mjs; the app asks Composio nothing). A row is a name, the site its icon is
 * asked of, one of a few groups, and how a person signs in to it through Composio.
 *
 * Words only, no drawing, so the filters and the search are tested without a screen (./catalogue.test.ts).
 */
import { t } from "@lingui/core/macro";

import { CATALOGUE, catalogueId } from "@sylo/connectors/catalogue";

/** The groups the catalogue is cut into, in the order the filter shows them. */
export type CatalogueGroup =
  | "mail"
  | "chat"
  | "notes"
  | "work"
  | "dev"
  | "sales"
  | "marketing"
  | "money"
  | "shop"
  | "people"
  | "data"
  | "ai"
  | "media"
  | "life"
  | "more";

export const CATALOGUE_GROUPS: readonly CatalogueGroup[] = [
  "mail",
  "chat",
  "notes",
  "work",
  "dev",
  "sales",
  "marketing",
  "money",
  "shop",
  "people",
  "data",
  "ai",
  "media",
  "life",
  "more",
];

export const CATALOGUE_TITLES: Readonly<Record<CatalogueGroup, string>> = {
  get mail() {
    return t`Email and calendar`;
  },
  get chat() {
    return t`Chat and calls`;
  },
  get notes() {
    return t`Notes and files`;
  },
  get work() {
    return t`Projects and tasks`;
  },
  get dev() {
    return t`Developer tools`;
  },
  get sales() {
    return t`Sales and contacts`;
  },
  get marketing() {
    return t`Marketing`;
  },
  get money() {
    return t`Money and accounting`;
  },
  get shop() {
    return t`Shops and websites`;
  },
  get people() {
    return t`Support and people`;
  },
  get data() {
    return t`Data and research`;
  },
  get ai() {
    return t`AI tools`;
  },
  get media() {
    return t`Design and media`;
  },
  get life() {
    return t`Life and more`;
  },
  get more() {
    return t`Other`;
  },
};

/** How a person signs in to a toolkit through Composio: its own app (`managed`), an MCP server's open registration (`open`), a key they paste (`key`), or an app of ours (`own`). */
export type CatalogueAccess = "managed" | "open" | "key" | "own";
const ACCESS: Readonly<Record<string, CatalogueAccess>> = { m: "managed", d: "open", k: "key", o: "own" };

export type CatalogueApp = {
  /** Composio's slug of the toolkit. */
  id: string;
  /** The id a connect names: the slug with its `_` written `-`, which a Connect card and `connect_account` use. */
  connector: string;
  name: string;
  /** The site its icon is asked of. */
  host: string;
  group: CatalogueGroup;
  access: CatalogueAccess;
  /** The row's name and group in lower case with accents gone, which a search reads. */
  haystack: string;
};

const plain = (text: string): string => text.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

let memo: readonly CatalogueApp[] | undefined;

/** Every app of the catalogue, in the order Composio lists them, which puts the well known first. */
export function catalogue(): readonly CatalogueApp[] {
  memo ??= CATALOGUE.map((row) => ({
    id: row.slug,
    connector: catalogueId(row.slug),
    name: row.name,
    host: row.host,
    group: row.group as CatalogueGroup,
    access: ACCESS[row.access] ?? "own",
    haystack: plain(`${row.name} ${row.slug}`.replaceAll("_", " ")),
  }));
  return memo;
}

let byConnector: ReadonlyMap<string, CatalogueApp> | undefined;

/** The app whose connector id is `connector`, or undefined for one the catalogue does not have (a curated connector, or a row since removed). */
export function catalogueAppOf(connector: string): CatalogueApp | undefined {
  byConnector ??= new Map(catalogue().map((app) => [app.connector, app]));
  return byConnector.get(connector);
}

/** The site an app's icon is asked of: one place that says what a connector id looks like, for every list and sheet that draws it. */
export function siteOf(connector: string): string | undefined {
  return catalogueAppOf(connector)?.host;
}

/** The groups that have an app, with how many each has, in order. */
export function groupCounts(apps: readonly CatalogueApp[] = catalogue()): { group: CatalogueGroup; count: number }[] {
  const counts = new Map<CatalogueGroup, number>();
  for (const app of apps) counts.set(app.group, (counts.get(app.group) ?? 0) + 1);
  return CATALOGUE_GROUPS.flatMap((group) => (counts.has(group) ? [{ group, count: counts.get(group) ?? 0 }] : []));
}

/** The apps a search keeps (every word of it in the name), the ones whose name starts with it first; all of `apps` when it is empty. */
export function searchCatalogue(apps: readonly CatalogueApp[], query: string): readonly CatalogueApp[] {
  const words = plain(query).split(/\s+/).filter(Boolean);
  if (words.length === 0) return apps;
  const kept = apps.filter((app) => words.every((word) => app.haystack.includes(word)));
  const first = words[0] ?? "";
  const starts = (app: CatalogueApp) => app.haystack.startsWith(first);
  return [...kept.filter(starts), ...kept.filter((app) => !starts(app))];
}

/** How many of a group show before Show all, and how many more each Show more adds. */
export const PREVIEW = 8;
export const PAGE = 40;
