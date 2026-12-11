// The read calls the maintainers' Composio commands make, one per read tool of `sylo app`: their arguments in our own terms, taken through
// the tool's own `arguments`, and for a tool that reads one item, the item from what the tool before it found. Reads only: nothing here
// drafts, sends or changes anything in an app.
import { APP_TOOLS } from "@sylo/cli/app";
import type { AppTool, AppTools, ArgValues } from "@sylo/cli/app-tool";
import { readArgs } from "@sylo/cli/app-tool";
import { isRecord } from "./api.ts";

/** What a search asks for when the maintainer names nothing: an item of that name in each test account makes every read find something. */
export const DEFAULT_QUERY = "Sylo test";

/** The answers of the calls made so far in a run, by tool. */
export type Found = ReadonlyMap<string, unknown>;

export interface PlannedRead {
  readonly app: AppTools;
  readonly tool: AppTool;
  /** Our `--arg` pairs for the call, or none where what it reads wasn't found. */
  pairs(found: Found, query: string): string[] | undefined;
}

type PairsOf = (found: Found, query: string) => string[] | undefined;

const query: PairsOf = (_, words) => [`query=${words}`];
const none: PairsOf = () => [];

/** The first string or number a member called `member` holds anywhere in a tool's answer, depth first, of an object `where` accepts. */
export function firstMember(data: unknown, member: string, where: (item: Readonly<Record<string, unknown>>) => boolean = () => true): string | undefined {
  if (typeof data !== "object" || data === null) {
    return undefined;
  }
  const own = isRecord(data) ? data[member] : undefined;
  if (isRecord(data) && ((typeof own === "string" && own !== "") || typeof own === "number") && where(data)) {
    return String(own);
  }
  for (const value of Object.values(data)) {
    const found = firstMember(value, member, where);
    if (found !== undefined) {
      return found;
    }
  }
  return undefined;
}

const fromId =
  (source: string, arg: string, where?: (item: Readonly<Record<string, unknown>>) => boolean): PairsOf =>
  (found) => {
    const id = firstMember(found.get(source), "id", where);
    return id === undefined ? undefined : [`${arg}=${id}`];
  };

/** A GitHub issue's owner, repository and number, from the search's first item. */
const issue: PairsOf = (found) => {
  const url = firstMember(found.get("github.search"), "repository_url");
  const number = firstMember(found.get("github.search"), "number");
  const parts = url === undefined ? undefined : /\/repos\/([^/]+)\/([^/]+)$/.exec(url);
  return parts?.[1] === undefined || parts[2] === undefined || number === undefined ? undefined : [`owner=${parts[1]}`, `repo=${parts[2]}`, `number=${number}`];
};

/** A GitHub repository's owner and name, from the search's first item. */
const repository: PairsOf = (found, words) => issue(found, words)?.filter((pair) => !pair.startsWith("number="));

const PAIRS: Readonly<Record<string, PairsOf>> = {
  "notion.search": query,
  "notion.read-page": fromId("notion.search", "page", (item) => item.object === "page"),
  "notion.children": fromId("notion.search", "page", (item) => item.object === "page"),
  "notion.query-database": fromId("notion.search", "database", (item) => item.object === "database"),
  "todoist.tasks": none,
  "todoist.projects": none,
  "github.repos": none,
  "github.search": () => ["query=is:issue author:@me"],
  "github.pulls": repository,
  "github.commits": repository,
  "github.read-issue": issue,
  "google-drive.find": query,
  "google-drive.file": fromId("google-drive.find", "file"),
  "google-docs.search": query,
  "google-docs.read": fromId("google-docs.search", "document"),
  "google-sheets.search": query,
  "google-sheets.read": (found) => {
    const id = firstMember(found.get("google-sheets.search"), "id");
    return id === undefined ? undefined : [`sheet=${id}`, "range=A1:F20"];
  },
  "google-tasks.lists": none,
  "google-tasks.tasks": fromId("google-tasks.lists", "list"),
  "onedrive.search": query,
  "onedrive.item": fromId("onedrive.search", "item"),
  "dropbox.search": query,
  "dropbox.item": (found) => {
    const path = firstMember(found.get("dropbox.search"), "path_display");
    return path === undefined ? undefined : [`path=${path}`];
  },
  "slack.channels": query,
};

/** Every read tool of every app, in the order the calls are made: a tool that reads one item after the one that finds it. */
export function plannedReads(apps: readonly AppTools[] = APP_TOOLS): PlannedRead[] {
  return apps.flatMap((app) =>
    app.tools
      .filter((tool) => tool.class === "read")
      .map((tool) => {
        const pairs = PAIRS[tool.name];
        if (pairs === undefined) {
          throw new Error(`${tool.name} is a read tool with no planned call: add it to tools/src/composio/plan.ts`);
        }
        return { app, tool, pairs };
      }),
  );
}

/** The call's values in our terms (defaults filled, checked as `sylo app` checks them) and the tool's own arguments built from them. */
export function callOf(tool: AppTool, pairs: readonly string[]): { readonly values: ArgValues; readonly arguments: Readonly<Record<string, unknown>> } {
  const values = readArgs(tool, pairs);
  return { values, arguments: tool.arguments(values) };
}
