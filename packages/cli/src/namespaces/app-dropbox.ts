// Dropbox's tools under `sylo app`, at the toolkit version its connector entry pins. Paths are the person's own words (a folder's name is
// anything they typed), so they are stripped as any text is; a new folder can be removed there, so making one is a draft.
import { CommandError } from "../command.ts";
import type { AppTools, ArgValues, Json } from "./app-tool.ts";
import { count, dayOf, idOf, items, member, oneLine, pathWords, text } from "./app-tool.ts";

/** A Dropbox id: `id:` and its letters. */
const DROPBOX_ID = /^id:[A-Za-z0-9_-]{1,64}$/;
/** A path the model writes: from the top, no part `.` or `..`, no line break. */
const PATH = /^\/(?!.*(?:^|\/)\.{1,2}(?:\/|$))[^\p{Cc}]{1,400}$/u;

function entryWords(entry: Json, prefix: string): string {
  const path = text(member(entry, "path_display")) ?? text(member(entry, "name")) ?? "";
  const folder = member(entry, ".tag") === "folder";
  const size = count(member(entry, "size"));
  const changed = dayOf(member(entry, "server_modified"));
  const facts = [folder ? "folder" : "file", ...(size === undefined ? [] : [`${size} bytes`]), ...(changed === undefined ? [] : [`changed ${changed}`])];
  return `${prefix}${oneLine(path, 300) || "(no name)"} (${facts.join(", ")})`;
}

function searchWords(data: Json, _values: ArgValues): string {
  const found = items(member(data, "matches")).slice(0, 30);
  return found.length === 0 ? "Nothing in Dropbox matches." : found.map((match, index) => entryWords(member(match, "metadata"), `${index + 1}. `)).join("\n");
}

function metadataWords(data: Json, _values: ArgValues): string {
  const entry = member(data, "metadata") ?? data;
  const id = idOf(member(entry, "id"), DROPBOX_ID);
  return `${entryWords(entry, "")}${id === undefined ? "" : `\nId ${id}`}`;
}

function createdWords(data: Json, values: ArgValues): string {
  const entry = member(data, "metadata") ?? data;
  const name = text(member(entry, "path_display")) ?? text(member(entry, "name")) ?? String(values.path);
  return `Made the folder ${oneLine(name, 300)} in Dropbox. The person can rename or remove it there.`;
}

/** The folder's path, refused before anything is sent unless it is one from the top. */
function checkedPath(values: ArgValues): string {
  const path = String(values.path);
  if (!PATH.test(path)) {
    throw new CommandError({ code: "invalid_flag_value", message: "The argument path is a path from the top, such as /Trips/Lisbon." });
  }
  return path;
}

export const DROPBOX_TOOLS: AppTools = {
  app: "dropbox",
  name: "Dropbox",
  version: "20261001_00",
  tools: [
    {
      name: "dropbox.search",
      class: "read",
      summary: "Find files and folders in the person's Dropbox by name or by what they hold.",
      args: [
        { name: "query", type: "string", description: "Words to find, such as passport scan.", required: true, maxLength: 200 },
        { name: "limit", type: "integer", description: "Most items to list.", min: 1, max: 30, default: 10 },
      ],
      output: { maxChars: 5000 },
      examples: [{ command: 'sylo app run --tool dropbox.search --arg "query=passport scan"', description: "Find the passport scan." }],
      mapper: "dropbox.search@1",
      arguments: (values) => ({ query: values.query, options: { max_results: values.limit } }),
      map: searchWords,
    },
    {
      name: "dropbox.item",
      class: "read",
      summary: "One Dropbox file's or folder's details, by its path.",
      args: [
        {
          name: "path",
          type: "string",
          description: "Its path from the top, as dropbox.search shows it, such as /Documents/lease.pdf.",
          required: true,
          maxLength: 400,
        },
      ],
      output: { maxChars: 1500 },
      examples: [{ command: "sylo app run --tool dropbox.item --arg path=/Documents/lease.pdf", description: "A file's details." }],
      mapper: "dropbox.item@1",
      arguments: (values) => ({ path: values.path }),
      map: metadataWords,
      failed: { code: "not_found", message: "Dropbox has nothing at that path the person can see.", hint: "Take a path from dropbox.search." },
    },
    {
      name: "dropbox.add-folder",
      class: "draft",
      reaches: "self",
      summary: "Make a folder in the person's Dropbox.",
      description: "A name in use gets a number added. The person can rename or remove it there.",
      args: [{ name: "path", type: "string", description: "The new folder's path from the top, such as /Trips/Lisbon.", required: true, maxLength: 400 }],
      output: { maxChars: 500 },
      examples: [{ command: "sylo app draft --tool dropbox.add-folder --arg path=/Trips/Lisbon", description: "A folder for the trip." }],
      mapper: "dropbox.add-folder@1",
      // Every folder of the path: Dropbox may make the ones above the new folder when they are not there, and each is a name like any other.
      written: (values) => pathWords(values.path),
      destination: { arg: "path", label: "The folder", readable: true },
      arguments: (values) => ({ path: checkedPath(values), autorename: true }),
      map: createdWords,
      failed: { code: "invalid_flag_value", message: "Dropbox couldn't make a folder at that path.", hint: "Give a path from the top, such as /Trips/Lisbon." },
    },
  ],
};
