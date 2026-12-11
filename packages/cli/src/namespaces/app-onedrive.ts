// OneDrive's tools under `sylo app`, at the toolkit version its connector entry pins. A new folder stays in the person's OneDrive and can be
// removed there, so making one is a draft.
import { CommandError } from "../command.ts";
import type { AppTools, ArgValues, Json } from "./app-tool.ts";
import { count, dayOf, idOf, items, member, oneLine, pathWords, text } from "./app-tool.ts";

/** A OneDrive item id: personal accounts write `<drive>!<n>`, work accounts a long letter-and-digit string. */
const ONEDRIVE_ID = /^[A-Za-z0-9!_-]{1,128}$/;
/** A folder's path from the top, with no `.` or `..` among its folders. */
const ONEDRIVE_PATH = /^\/(?!.*(?:^|\/)\.{1,2}(?:\/|$))[^\p{Cc}]{0,400}$/u;

/** The parent folder, refused before anything is sent (before the check of their words too) unless it is a path from the top or an item's id. */
function checkedParent(values: ArgValues): string | undefined {
  const parent = values.parent;
  if (parent === undefined) {
    return undefined;
  }
  const given = String(parent);
  if (!(ONEDRIVE_PATH.test(given) || ONEDRIVE_ID.test(given))) {
    throw new CommandError({
      code: "invalid_flag_value",
      message: "The argument parent is a folder's path from the top, such as /Documents, or its id from onedrive.search.",
    });
  }
  return given;
}

function sizeWords(size: number | undefined): string | undefined {
  if (size === undefined) {
    return undefined;
  }
  if (size < 1024 * 1024) {
    return `${Math.max(1, Math.round(size / 1024))} KB`;
  }
  return `${(size / (1024 * 1024)).toFixed(1)} MB`;
}

/** One item: its name, whether it is a folder (with how many inside) or a file (with its size), its last change and id. */
function itemWords(item: Json, prefix: string): string {
  const name = text(member(item, "name")) ?? "";
  const folder = member(item, "folder");
  const inside = count(member(folder, "childCount"));
  const size = sizeWords(count(member(item, "size")));
  const kind = folder === undefined ? ["file", ...(size === undefined ? [] : [size])] : ["folder", ...(inside === undefined ? [] : [`${inside} inside`])];
  const changed = dayOf(member(item, "lastModifiedDateTime"));
  const id = idOf(member(item, "id"), ONEDRIVE_ID);
  return [
    `${prefix}${oneLine(name, 200) || "(no name)"} (${[...kind, ...(changed === undefined ? [] : [`changed ${changed}`])].join(", ")})`,
    ...(id === undefined ? [] : [`${prefix === "" ? "" : "   "}Id ${id}`]),
  ].join("\n");
}

function searchWords(data: Json, _values: ArgValues): string {
  const found = items(member(data, "value")).slice(0, 30);
  return found.length === 0 ? "Nothing in OneDrive matches." : found.map((item, index) => itemWords(item, `${index + 1}. `)).join("\n\n");
}

function createdWords(data: Json, values: ArgValues): string {
  const name = text(member(data, "name")) ?? String(values.name);
  const id = idOf(member(data, "id"), ONEDRIVE_ID);
  return `Made the folder ${oneLine(name, 200)} in OneDrive${id === undefined ? "" : ` (folder ${id})`}. The person can rename or remove it there.`;
}

export const ONEDRIVE_TOOLS: AppTools = {
  app: "onedrive",
  name: "OneDrive",
  version: "20261013_00",
  tools: [
    {
      name: "onedrive.search",
      class: "read",
      summary: "Find files and folders in the person's OneDrive by their words.",
      description: "Matches names, details and what files hold.",
      args: [
        { name: "query", type: "string", description: "Words to find, such as insurance.", required: true, maxLength: 200 },
        { name: "limit", type: "integer", description: "Most items to list.", min: 1, max: 30, default: 10 },
      ],
      output: { maxChars: 5000 },
      examples: [{ command: "sylo app run --tool onedrive.search --arg query=insurance", description: "Files about insurance." }],
      mapper: "onedrive.search@1",
      arguments: (values) => ({ q: values.query, top: values.limit }),
      map: searchWords,
    },
    {
      name: "onedrive.item",
      class: "read",
      summary: "One OneDrive file's or folder's details.",
      args: [{ name: "item", type: "string", description: "The item's id, from onedrive.search.", required: true, maxLength: 128 }],
      output: { maxChars: 1500 },
      examples: [{ command: "sylo app run --tool onedrive.item --arg item=AAAA0000AAAA0000!101", description: "An item's details." }],
      mapper: "onedrive.item@1",
      arguments: (values) => ({ item_id: values.item }),
      map: (data, _values) => itemWords(data, ""),
      failed: { code: "not_found", message: "OneDrive has no item of that id the person can see.", hint: "Take an id from onedrive.search." },
    },
    {
      name: "onedrive.add-folder",
      class: "draft",
      reaches: "self",
      summary: "Make a folder in the person's OneDrive.",
      description: "Under a folder's path when given, such as /Documents, otherwise at the top. A name in use gets a number added.",
      args: [
        { name: "name", type: "string", description: "The folder's name.", required: true, maxLength: 200 },
        { name: "parent", type: "string", description: "The folder to make it in, by path from the top, such as /Documents.", maxLength: 400 },
      ],
      output: { maxChars: 500 },
      examples: [
        { command: 'sylo app draft --tool onedrive.add-folder --arg "name=Trip 2026" --arg parent=/Documents', description: "A folder for the trip." },
      ],
      mapper: "onedrive.add-folder@1",
      // The name, and every folder of a parent given as a path: nothing proves the app makes none of them that is not there, and a folder's id writes none.
      written: (values) => [String(values.name), ...pathWords(checkedParent(values))],
      // A path names itself; an id is shown by no read of the app, so a write under one is held with no line.
      destination: { arg: "parent", label: "In the folder", readable: (value) => value.startsWith("/") },
      arguments: (values) => ({ name: values.name, parent_folder: checkedParent(values) ?? "/", conflict_behavior: "rename" }),
      map: createdWords,
    },
  ],
};
