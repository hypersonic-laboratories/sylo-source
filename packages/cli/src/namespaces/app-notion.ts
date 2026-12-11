// Notion's tools under `sylo app`, at the toolkit version its connector entry pins. Notion lets a connection see only the pages the person
// picked when they connected it, so what a search doesn't find may simply not be shared: the words say so, and how to share more.
import { CommandError } from "../command.ts";
import { isMcpAnswer, mcpPageWords, mcpSearchWords } from "./app-notion-mcp.ts";
import {
  mcpAddedWords,
  mcpAddPage,
  mcpAddRow,
  mcpAppend,
  mcpAppendedWords,
  mcpChangedWords,
  mcpComment,
  mcpCommentedWords,
  mcpReplace,
  mcpRowWords,
} from "./app-notion-write.ts";
import type { AppTools, ArgValues, Json } from "./app-tool.ts";
import { count, idOf, items, lines, lineWords, member, momentOf, oneLine, text } from "./app-tool.ts";
import { stripTexts } from "./mail-strip.ts";

/** A Notion id: a UUID, with or without its hyphens. */
const NOTION_ID = /^[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}$/i;
const SHARE_HOW =
  "To share a page, open it in Notion, choose ••• then Connections and add the connection; or connect Notion again in the app and pick the page.";
const SHARE_MORE = `Your Sylo sees only the Notion pages shared with it. ${SHARE_HOW}`;
/** What a search that finds nothing adds: a tag or a status is no page's title, it sits in the rows of a database. */
export const TAG_PATH = "A tag or status is in a database's rows: notion.search kind=database, then notion.query-database --arg match=<words>.";
const NOT_SHARED = "Notion has no such page the person shared with their Sylo.";
/** What a page Notion's own server won't give says: the person may not be able to open it, or the id is not a page's. */
const MCP_NO_PAGE = {
  code: "not_found",
  message: "Notion has no page with that id that the person can open.",
  hint: "Take the id from notion.search. If it still fails, say so plainly once.",
} as const;
const PAGE_ARG = { name: "page", type: "string", description: "The page's id, from notion.search or notion.children.", required: true, maxLength: 64 } as const;
/** The most blocks Notion takes in one append. */
const MOST_BLOCKS = 100;
const MOST_VALUE = 100;

function plain(parts: Json): string {
  return items(parts)
    .map((part) => text(member(part, "plain_text")) ?? "")
    .join("");
}

/** A page's or a database's title: the page's title property, or the database's own title, as plain text. */
function titleOf(result: Json): string {
  const own = member(result, "title");
  if (Array.isArray(own)) {
    return plain(own);
  }
  const properties = member(result, "properties");
  const values = typeof properties === "object" && properties !== null ? Object.values(properties) : [];
  const title = values.find((property) => member(property, "type") === "title");
  return plain(member(title, "title"));
}

/** What a search with no query that lists nothing says: nothing is shared, so the person is told once, plainly, and offered a retry. */
const NOTHING_SHARED = `Nothing is shared with their Sylo: no Notion page or database is visible. Tell the person so once, plainly, then how to share one, and offer to look again when they have; a page shared a moment ago can take a minute to show. ${SHARE_HOW}`;

/**
 * What a title search that finds nothing says. Notion's search reads titles only, so a fact inside a page is not found by it: the way on is to
 * list what is shared and read the likely pages, and only an empty list means nothing is shared.
 */
function missWords(values: ArgValues): string {
  const other = values.kind === "database" ? "kind=page" : "kind=database";
  return `Nothing has those words in its title. Notion's search reads titles only, never the text inside a page, so a number or a note inside one is not found this way. Before saying it isn't there, list what is shared with notion.search kind=all limit=25 and no query, read the pages whose titles could hold it with notion.read-page, and try a shorter word or ${other}. ${TAG_PATH}`;
}

function searchWords(data: Json, values: ArgValues): string {
  const found = items(member(data, "results")).slice(0, 25);
  if (found.length === 0) {
    if (values.query !== undefined) {
      return `${missWords(values)} ${SHARE_MORE}`;
    }
    return values.kind === "all"
      ? NOTHING_SHARED
      : `No ${values.kind === "database" ? "databases" : "pages"} listed. Run notion.search kind=all with no query once before saying nothing is shared. ${SHARE_MORE}`;
  }
  const listed = found.map((result, index) => {
    const title = titleOf(result);
    const kind = member(result, "object") === "page" ? "page" : "database";
    const edited = momentOf(member(result, "last_edited_time"));
    const id = idOf(member(result, "id"), NOTION_ID);
    return [
      `${index + 1}. ${oneLine(title, 200) || "(untitled)"} (${kind}${edited === undefined ? "" : `, edited ${edited}`})`,
      ...(id === undefined ? [] : [`   Id ${id}`]),
    ].join("\n");
  });
  const next = text(member(data, "next_cursor"));
  const kind = { database: "database", all: "result" }[String(values.kind)] ?? "page";
  const asked = values.query !== undefined;
  // Said where the count is, not only after the list: a model that reads the count and the titles stops there.
  const maybe = asked ? ". There may be more: Notion's search does not list every page" : "";
  const note = member(data, "has_more") === true ? ", with more available" : maybe;
  return `${found.length} ${kind}${found.length === 1 ? "" : "s"} found${note}.\n\n${listed.join("\n\n")}\n\n${[moreWords(data, next, found.length, asked, values.kind === "all"), SHARE_MORE].filter((part) => part !== "").join(" ")}`;
}

/** What follows a search's list: whether Notion has more and how to get it, or that its search is not exhaustive even when it has no more. */
function moreWords(data: Json, next: string | undefined, shown: number, asked: boolean, both: boolean): string {
  if (member(data, "has_more") !== true) {
    return asked
      ? 'Notion\'s search reads titles only and can miss pages: for "all", try one other word, or find a database with kind=database and look in it with notion.query-database and match, then say these are the ones found.'
      : "";
  }
  // Notion's cursor is the id of the last result, so it is shown and sent back only in the id form.
  if (idOf(next, NOTION_ID) !== undefined) {
    return `There may be more: this is only the first ${shown}. To see the next, run the same search with --arg cursor=${next}, or say the list is partial.`;
  }
  // A listing of both kinds has no cursor, since each kind's ends elsewhere: one kind at a time can go on.
  return `There may be more than these ${shown}: say the list is partial, or search with a more exact word${both ? ", or list one kind at a time with kind=page or kind=database" : ""}.`;
}

function pageWords(data: Json, values: ArgValues): string {
  const body = lines(text(member(data, "markdown")) ?? "");
  const cut = member(data, "truncated") === true ? "\n\n(Notion gave only the start of this page.)" : "";
  return `Page ${String(values.page)}\n\n${body === "" ? "The page has no text." : body}${cut}`;
}

function addedWords(data: Json, values: ArgValues): string {
  const id = idOf(member(data, "id"), NOTION_ID);
  const which = id === undefined ? "" : ` (page ${id})`;
  return `Added the page ${oneLine(String(values.title), 200)} in Notion${which}. The person can change or remove it there.`;
}

/** A block's own text, whatever its type: the rich text under the member named for the type. */
function blockText(block: Json): string {
  const type = text(member(block, "type"));
  return type === undefined ? "" : plain(member(member(block, type), "rich_text"));
}

/** One entry of a page: a sub-page or sub-database with its id and last-edited time, or any other block as its type and text. */
function blockLine(block: Json, index: number): string {
  const type = text(member(block, "type")) ?? "block";
  if (type !== "child_page" && type !== "child_database") {
    const line = blockText(block);
    return `${index + 1}. ${type.replace(/_/g, " ")}${line.trim() === "" ? "" : `: ${oneLine(line, 160)}`}`;
  }
  const title = text(member(member(block, type), "title")) ?? "";
  const id = idOf(member(block, "id"), NOTION_ID);
  const edited = momentOf(member(block, "last_edited_time"));
  return [
    `${index + 1}. ${oneLine(title, 200) || "(untitled)"} (${type === "child_page" ? "page" : "database"}${edited === undefined ? "" : `, edited ${edited}`})`,
    ...(id === undefined ? [] : [`   Id ${id}`]),
  ].join("\n");
}

function childrenWords(data: Json): string {
  const blocks = items(member(data, "results")).slice(0, MOST_BLOCKS);
  if (blocks.length === 0) {
    return "The page has nothing on it.";
  }
  const more = member(data, "has_more") === true ? "\n\n(More follow; raise limit to see them.)" : "";
  return `${blocks.map((block, index) => blockLine(block, index)).join("\n")}${more}`;
}

const joined = (list: readonly (string | undefined)[]): string => list.filter((each) => each !== undefined).join(", ");
const nameOf = (each: Json): string | undefined => text(member(each, "name"));

/** How each type of property reads as plain text. A type not here (files, rollups, who made it) is left out of the rows. */
const READERS: Readonly<Record<string, (value: Json) => string | undefined>> = {
  title: plain,
  rich_text: plain,
  select: nameOf,
  status: nameOf,
  multi_select: (value) => joined(items(value).map(nameOf)),
  people: (value) => joined(items(value).map(nameOf)),
  number: (value) => (typeof value === "number" ? String(value) : undefined),
  checkbox: (value) => (value === true ? "yes" : "no"),
  date: (value) => {
    const start = text(member(value, "start"));
    const end = text(member(value, "end"));
    return start === undefined ? undefined : `${start}${end === undefined ? "" : ` to ${end}`}`;
  },
  url: text,
  email: text,
  phone_number: text,
  created_time: momentOf,
  last_edited_time: momentOf,
  unique_id: (value) => {
    const number = count(member(value, "number"));
    const prefix = text(member(value, "prefix"));
    return number === undefined ? undefined : `${prefix === undefined ? "" : `${prefix}-`}${number}`;
  },
  formula: (value) => {
    const inner = text(member(value, "type"));
    const result = inner === undefined ? undefined : member(value, inner);
    return typeof result === "string" || typeof result === "number" || typeof result === "boolean" ? String(result) : undefined;
  },
  relation: (value) => (items(value).length === 0 ? undefined : `${items(value).length} linked`),
};

/** One property's value as plain text, or undefined when it holds nothing. */
function propertyText(property: Json): string | undefined {
  const type = text(member(property, "type"));
  const shown = type === undefined || !Object.hasOwn(READERS, type) ? undefined : READERS[type]?.(member(property, type));
  return shown === undefined || shown.trim() === "" ? undefined : shown;
}

interface Row {
  readonly title: string;
  readonly id: string | undefined;
  readonly fields: readonly (readonly [string, string])[];
  /** Everything the row holds, lower case, for `match`. */
  readonly everything: string;
}

/** The types whose values are dates, ticks and links between rows, not words or digits someone wrote: they need no strip, and a date must not read as a code. A number can be a code, so it is read with the words. */
const STRUCTURED = new Set(["checkbox", "date", "created_time", "last_edited_time", "relation"]);

function rowOf(page: Json): Row {
  const properties = member(page, "properties");
  const entries = typeof properties === "object" && properties !== null ? Object.entries(properties) : [];
  const title = entries.find(([, property]) => member(property, "type") === "title");
  const shown = entries.flatMap(([each, property]) => {
    const value = member(property, "type") === "title" ? undefined : propertyText(property);
    return value === undefined ? [] : [{ column: each, value, words: !STRUCTURED.has(text(member(property, "type")) ?? "") }];
  });
  const spoken = shown.filter((each) => each.words);
  // The words of one row are read together, as a page's title and text are: the title, the column names and the values, so a column named
  // for a code hides the digits beside it. Only dates, ticks and links between rows are left as they are.
  const [heading = "", ...rest] = [
    title === undefined ? "" : (propertyText(title[1]) ?? ""),
    ...shown.map((each) => each.column),
    ...spoken.map((each) => each.value),
  ];
  const columns = rest.slice(0, shown.length);
  const written = rest.slice(shown.length);
  let next = 0;
  const fields = shown.map((each, index) => {
    const value = each.words ? (written[next++] ?? "") : each.value;
    return [oneLine(columns[index] ?? "", 40), oneLine(value, MOST_VALUE)] as const;
  });
  const everything = [heading, ...fields.map(([, value]) => value)].join(" ").toLowerCase();
  return { title: oneLine(heading, 200), id: idOf(member(page, "id"), NOTION_ID), fields, everything };
}

/** `name (type)` for each column of a database's first row, so a filter can be written with the right type; then the command that adds a row to it. */
function columnsOf(page: Json, database: string): string {
  const properties = member(page, "properties");
  const entries = typeof properties === "object" && properties !== null ? Object.entries(properties).slice(0, 20) : [];
  const names = [...entries.map(([each]) => each)];
  const columns = entries.map(([raw, property], index) => {
    const name = oneLine(names[index] ?? "", 40);
    // Only a name that reads back as it is can be copied into a command; any other gets a placeholder.
    return { name, exact: name === raw && !/["$`\\;]/.test(raw), type: text(member(property, "type")) ?? "?" };
  });
  if (columns.length === 0) {
    return "";
  }
  const listed = columns.map((column) => `${column.name} (${column.type})`);
  const title = columns.find((column) => column.type === "title");
  const other =
    ["multi_select", "select", "status"].map((type) => columns.find((column) => column.type === type)).find((column) => column !== undefined) ??
    columns.find((column) => rowFormat(column.type) !== undefined);
  const titled =
    title === undefined || (title.exact && title.name === DEFAULT_TITLE_COLUMN) ? "" : ` --arg "title-column=${title.exact ? title.name : "<title column>"}"`;
  const set =
    other === undefined
      ? ""
      : ` --arg "set=${other.exact ? other.name : "<Column>"} (${other.type}): <${other.type === "multi_select" || other.type === "select" || other.type === "status" ? "option" : "value"}>"`;
  return `\nColumns: ${listed.join(", ")}.\nTo add a row: sylo app draft --tool notion.add-row --arg database=${database} --arg "title=<title>"${titled}${set}`;
}

function queryWords(data: Json, values: ArgValues): string {
  const pages = items(member(data, "results"));
  if (pages.length === 0) {
    return `No rows. ${SHARE_MORE}`;
  }
  const more = member(data, "has_more") === true;
  const rows = pages.map((page) => rowOf(page));
  const match = typeof values.match === "string" ? values.match.toLowerCase() : undefined;
  const kept = match === undefined ? rows : rows.filter((row) => row.everything.includes(match));
  const total = more ? `At least ${rows.length} rows; Notion returned the first ${rows.length}` : `${rows.length} ${rows.length === 1 ? "row" : "rows"}`;
  const head = match === undefined ? `${total}.` : `${total}; ${kept.length} ${kept.length === 1 ? "has" : "have"} that text in them.`;
  if (values.count === true) {
    return head;
  }
  const listed = kept
    .slice(0, typeof values.limit === "number" ? values.limit : 20)
    .map((row, index) =>
      [
        `${index + 1}. ${row.title || "(untitled)"}${row.fields.length === 0 ? "" : ` | ${row.fields.map(([name, value]) => `${name}: ${value}`).join("; ")}`}`,
        ...(row.id === undefined ? [] : [`   Id ${row.id}`]),
      ].join("\n"),
    );
  return `${head}${columnsOf(pages[0], idOf(values.database, NOTION_ID) ?? "<database id>")}\n\n${listed.join("\n")}`;
}

/** The cursor a search handed over, which is a Notion id; any other text is refused before anything is sent. */
function cursorOf(raw: string): string {
  if (!NOTION_ID.test(raw)) {
    throw new CommandError({
      code: "invalid_flag_value",
      message: "The argument cursor is the one a Notion search ended with, written as it was given.",
      hint: "Run the search again without cursor to see the first results.",
    });
  }
  return raw;
}

/** One kind's search. A cursor is one kind's last result, so it can't continue a listing of both. */
function searchArguments(values: ArgValues, filter: string): Readonly<Record<string, unknown>> {
  if (values.kind === "all" && values.cursor !== undefined) {
    throw new CommandError({
      code: "invalid_flag_value",
      message: "A listing of both pages and databases has no cursor to continue from.",
      hint: "Run the search with kind=page or kind=database to continue past the first results.",
    });
  }
  return {
    ...(values.query === undefined ? {} : { query: values.query }),
    filter_value: filter,
    page_size: values.limit,
    ...(values.cursor === undefined ? {} : { start_cursor: cursorOf(String(values.cursor)) }),
    ...(values.recent === true ? { timestamp: "last_edited_time", direction: "descending" } : {}),
  };
}

/**
 * The page search and the database search as one answer of at most `limit`: the most recently edited first when that was asked, else the two
 * kinds taken turn about. There is no cursor, since each kind's ends elsewhere; `has_more` says either kind, or the cap, left some out.
 */
function joinSearches(pages: Json, databases: Json, limit: number, recent: boolean): Json {
  const seen = new Set<string>();
  const unique = (list: readonly Json[]): Json[] =>
    list.filter((result) => {
      const id = text(member(result, "id"));
      if (id === undefined) {
        return true;
      }
      const fresh = !seen.has(id);
      seen.add(id);
      return fresh;
    });
  const first = unique(items(member(pages, "results")));
  const second = unique(items(member(databases, "results")));
  const edited = (result: Json): number => Date.parse(text(member(result, "last_edited_time")) ?? "") || 0;
  const turns = Array.from({ length: Math.max(first.length, second.length) }, (_, index) => [first[index], second[index]]).flat();
  const all = recent ? [...first, ...second].sort((a, b) => edited(b) - edited(a)) : turns.filter((result) => result !== undefined);
  return {
    object: "list",
    results: all.slice(0, limit),
    has_more: all.length > limit || member(pages, "has_more") === true || member(databases, "has_more") === true,
    next_cursor: null,
  };
}

/** Notion's filter, as the JSON the person's Sylo wrote, or a refusal that says what is wrong with it. */
function filterOf(raw: string): unknown {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    parsed = undefined;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new CommandError({
      code: "invalid_flag_value",
      message: "The argument filter is a Notion filter written as JSON, not words. To find rows by their words, use match.",
      hint: 'A filter looks like {"property":"Status","select":{"equals":"Done"}}. Run without filter to see the columns and types.',
    });
  }
  return parsed;
}

const TIMESTAMPS: Readonly<Record<string, string>> = {
  edited: "last_edited_time",
  last_edited_time: "last_edited_time",
  created: "created_time",
  created_time: "created_time",
};

/** `Due:asc,edited:desc` as Notion's sorts: a property's name, or the edit or creation time, then the direction. */
function sortsOf(raw: string): readonly unknown[] {
  return raw
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part !== "")
    .slice(0, 3)
    .map((part) => {
      const at = part.lastIndexOf(":");
      const direction =
        at >= 0 &&
        part
          .slice(at + 1)
          .trim()
          .toLowerCase()
          .startsWith("d")
          ? "descending"
          : "ascending";
      const column = (at < 0 ? part : part.slice(0, at)).trim();
      const timestamp = TIMESTAMPS[column.toLowerCase()];
      return timestamp === undefined ? { property: column, direction } : { timestamp, direction };
    });
}

/** What a line starts with, and the kind of block it makes; the first that fits wins. */
const LINE_KINDS: readonly (readonly [RegExp, string])[] = [
  [/^(?:[-*]\s+)?\[[ xX]\]\s+(.*)$/, "to_do"],
  [/^###\s+(.*)$/, "heading_3"],
  [/^##\s+(.*)$/, "heading_2"],
  [/^#\s+(.*)$/, "heading_1"],
  [/^[-*]\s+(.*)$/, "bulleted_list_item"],
  [/^[0-9]{1,3}[.)]\s+(.*)$/, "numbered_list_item"],
  [/^>\s+(.*)$/, "quote"],
];

/** The most a checked to-do's text may hold: Notion refuses more in one piece of rich text, and the checked form is not split for us. */
const MOST_RICH_TEXT = 2000;

/** One line as a block of Composio's simple form, which also reads **bold**, *italic* and `code` in the line; a checked to-do needs the whole block. */
function blockOf(line: string): unknown {
  for (const [start, type] of LINE_KINDS) {
    const found: RegExpExecArray | null = start.exec(line);
    if (found !== null) {
      const content = found[1] ?? "";
      const checked = type === "to_do" && /\[[xX]\]/.test(line);
      return {
        content_block: checked
          ? { type, to_do: { checked, rich_text: [{ type: "text", text: { content: content.slice(0, MOST_RICH_TEXT) } }] } }
          : { content, block_property: type },
      };
    }
  }
  return { content_block: { content: line, block_property: "paragraph" } };
}

/** The lines of `raw`, one a block, from 1 to Notion's 100: a typed \n stands for a line break a command line cannot hold. */
function linesOf(raw: string): readonly string[] {
  const real = raw.replace(/\r\n?/g, "\n");
  // A command line cannot hold a line break, so a typed \n stands for one, unless the text already has real ones (a path like C:\notes then stays).
  const written = (real.includes("\n") ? real : real.replace(/\\n/g, "\n")).split("\n");
  const kept = written.map((line) => line.trim()).filter((line) => line !== "");
  if (kept.length === 0 || kept.length > MOST_BLOCKS) {
    throw new CommandError({
      code: "invalid_flag_value",
      message: `The argument text takes from 1 to ${MOST_BLOCKS} lines.`,
      hint: "One line is one block. Start a line with # for a heading, - for a bullet, 1. for a numbered item, [ ] for a to-do, > for a quote.",
    });
  }
  return kept;
}

/** Each line of `raw` as one Notion block: a heading, a list item, a to-do, a quote or a paragraph. */
function blocksOf(raw: string): readonly unknown[] {
  return linesOf(raw).map(blockOf);
}

/** The lines that make a list: a run of them is one list, and any other line is a block of its own that a blank line sets apart. */
const LIST_LINE = /^(?:[-*]\s+|[0-9]{1,3}[.)]\s+|\[[ xX]\]\s+)/;

/** The same lines as Markdown for Notion's own server: a to-do as `- [ ]`, lists kept together, every other block set apart by a blank line. */
function markdownOf(raw: string): string {
  const rows = linesOf(raw).map((line) => {
    const todo: RegExpExecArray | null = /^(?:[-*]\s+)?\[([ xX])\]\s+(.*)$/.exec(line);
    return todo === null ? line : `- [${todo[1] === " " ? " " : "x"}] ${todo[2] ?? ""}`;
  });
  return rows.reduce((out, row, index) => {
    const before = rows[index - 1];
    const together = before !== undefined && LIST_LINE.test(before) && LIST_LINE.test(row);
    return index === 0 ? row : `${out}${together ? "\n" : "\n\n"}${row}`;
  }, "");
}

/** The title column's name when none is given: Notion's own default for a new database. */
const DEFAULT_TITLE_COLUMN = "Name";
/** The most columns a row is given besides its title, and the longest a name or an option is (Notion's own limits). */
const MOST_COLUMNS = 10;
const MOST_NAME = 100;
const MOST_OPTIONS = 20;
const SET_HINT = "Write each as Column (type): value, copying name and type from the Columns line of notion.query-database; separate columns with ;";

function badRow(message: string, hint = SET_HINT): CommandError {
  return new CommandError({ code: "invalid_flag_value", message, hint });
}

/** One option name of a select, a status or a multi-select: a name Notion would show, without the commas that separate several. */
function optionName(raw: string, column: string): string {
  const name = raw.trim();
  if (name === "" || [...name].length > MOST_NAME) {
    throw badRow(`${column} takes an option name of 1 to ${MOST_NAME} characters.`, "Use the option name as notion.query-database shows it in its rows.");
  }
  return name;
}

/** The option of a select or a status: one name, since a comma would be several. */
function oneOption(value: string, column: string): string {
  if (value.includes(",")) {
    throw badRow(
      `${column} takes one option and ${value.trim().slice(0, 40)} has a comma.`,
      `For several options give the column as ${column} (multi_select): a, b. Check its type in the Columns line.`,
    );
  }
  return optionName(value, column);
}

/** How each type of column the tool sets writes its value in Composio's form: always a string, or a refusal that names the fix. */
const ROW_TYPES: Readonly<Record<string, (value: string, column: string) => string>> = {
  select: oneOption,
  status: oneOption,
  multi_select: (value, column) => {
    const names = [...new Set(value.split(",").map((each) => optionName(each, column)))];
    if (names.length > MOST_OPTIONS) {
      throw badRow(`${column} takes at most ${MOST_OPTIONS} options.`);
    }
    return names.join(",");
  },
  rich_text: (value, column) => {
    if ([...value].length > 2000) {
      throw badRow(`${column} takes at most 2000 characters; put longer text in the text argument.`);
    }
    return value.trim();
  },
  url: (value, column) => {
    const url = value.trim();
    if (!/^https?:\/\/[^\s]+$/i.test(url)) {
      throw badRow(`${column} takes a web address starting with http:// or https://.`);
    }
    return url;
  },
  email: (value, column) => {
    const email = value.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      throw badRow(`${column} takes an email address.`);
    }
    return email;
  },
  phone_number: (value, column) => {
    const phone = value.trim();
    if (!/^[+()\-.\d\s]{3,30}$/.test(phone)) {
      throw badRow(`${column} takes a phone number: digits, spaces and + ( ) - . only.`);
    }
    return phone;
  },
  number: (value, column) => {
    const number = value.trim();
    if (!/^-?[0-9]{1,15}(?:\.[0-9]{1,10})?$/.test(number)) {
      throw badRow(`${column} takes a number such as 12 or 3.5.`);
    }
    return number;
  },
  checkbox: (value, column) => {
    const answer = value.trim().toLowerCase();
    if (!["true", "yes", "false", "no"].includes(answer)) {
      throw badRow(`${column} takes yes or no.`);
    }
    return answer === "true" || answer === "yes" ? "True" : "False";
  },
  date: (value, column) => {
    const day = /^[0-9]{4}-[0-9]{2}-[0-9]{2}(?:T[0-9:.]{5,12}(?:Z|[+-][0-9]{2}:[0-9]{2})?)?$/;
    const parts = value.split("/").map((each) => each.trim());
    if (parts.length > 2 || !parts.every((each) => day.test(each) && Number.isFinite(Date.parse(each)))) {
      throw badRow(`${column} takes a date such as 2026-11-10, or two dates joined by / for a range.`);
    }
    return parts.join("/");
  },
};

/** The writer of a type, for the types the tool sets alone: an inherited name such as constructor is none. */
function rowFormat(type: string): ((value: string, column: string) => string) | undefined {
  return Object.hasOwn(ROW_TYPES, type) ? ROW_TYPES[type] : undefined;
}

/** What starts the next column of a `set`: its name, its type in brackets and a colon, so a ; inside a value stays in it. */
const NEXT_COLUMN = /;\s*(?=[^;]+?\([a-z_]{1,20}\)\s*:)/;
/** The type is the first bracketed type followed by a colon, so a column named with other brackets or a colon still reads. */
const COLUMN = /^(.+?)\s*\(([a-z_]{1,20})\)\s*:\s*([\s\S]*)$/;

interface RowProperty {
  readonly name: string;
  readonly type: string;
  readonly value: string;
}

/** `Tags (multi_select): Paint This; Done (checkbox): no` as Composio's property list: each a name, a type and a string value, checked before anything is sent. */
function propertiesOf(raw: string, titleColumn: string): RowProperty[] {
  const seen = new Set<string>([titleColumn]);
  return raw
    .split(NEXT_COLUMN)
    .map((entry) => entry.trim())
    .filter((entry) => entry !== "")
    .map((entry) => {
      const [, name = "", type = "", value = ""] = entry.match(COLUMN) ?? [];
      if (type === "") {
        throw badRow(`${oneLine(entry, 40)} isn't Column (type): value.`);
      }
      const column = name.trim();
      const format = rowFormat(type);
      if (column === "" || [...column].length > MOST_NAME) {
        throw badRow("A column's name is 1 to 100 characters.");
      }
      if (format === undefined) {
        throw badRow(
          type === "title" ? `The title goes in the title argument, not in set.` : `${column} is a ${type} column, which this tool can't set.`,
          `Set only: ${Object.keys(ROW_TYPES).join(", ")}. The title goes in title; others can be added in Notion.`,
        );
      }
      if (seen.has(column)) {
        throw badRow(`The column ${column} is given twice.`);
      }
      seen.add(column);
      return { name: column, type, value: format(value, column) };
    });
}

/** The page body of a new row: each line a block in Composio's simple form (a checked to-do is a to-do), up to Notion's 100. */
function rowBlocks(raw: string): readonly unknown[] {
  return blocksOf(raw).map((block) => {
    const inner = (block as { content_block: { type?: string; to_do?: { rich_text: { text: { content: string } }[] } } }).content_block;
    return inner.type === "to_do" ? { content: inner.to_do?.rich_text[0]?.text.content ?? "", block_property: "to_do" } : inner;
  });
}

const titleColumnOf = (values: ArgValues): string => String(values["title-column"] ?? DEFAULT_TITLE_COLUMN);

/** The columns `set` names besides the title, checked as `propertiesOf` checks them. */
const columnsSet = (values: ArgValues): readonly RowProperty[] => (values.set === undefined ? [] : propertiesOf(String(values.set), titleColumnOf(values)));

function rowArguments(values: ArgValues): Readonly<Record<string, unknown>> {
  const titleColumn = titleColumnOf(values);
  const properties = [
    { name: titleColumn, type: "title", value: String(values.title).trim() },
    ...(values.set === undefined ? [] : propertiesOf(String(values.set), titleColumn)),
  ];
  if (properties.length > MOST_COLUMNS + 1) {
    throw badRow(`A row takes at most ${MOST_COLUMNS} columns besides its title.`);
  }
  return {
    database_id: values.database,
    properties,
    ...(values.text === undefined ? {} : { child_blocks: rowBlocks(String(values.text)) }),
  };
}

/** A row as a held call shows it: its title, each column it sets by the column's name, and its text. */
function rowFields(values: ArgValues): readonly { readonly name: string; readonly value: string }[] {
  const titleColumn = titleColumnOf(values);
  let columns: { readonly name: string; readonly value: string }[] = [];
  try {
    columns = values.set === undefined ? [] : propertiesOf(String(values.set), titleColumn).map((each) => ({ name: each.name, value: each.value }));
  } catch {
    // A set the tool can't read is refused when it is made; shown, it is the one field it was given.
    columns = [{ name: "Columns", value: String(values.set) }];
  }
  return [{ name: titleColumn, value: String(values.title) }, ...columns, ...(values.text === undefined ? [] : [{ name: "Text", value: String(values.text) }])];
}

function rowWords(data: Json, values: ArgValues): string {
  const id = [member(data, "id"), member(member(data, "data"), "id")].map((each) => idOf(each, NOTION_ID)).find((each) => each !== undefined);
  const set = values.set === undefined ? [] : propertiesOf(String(values.set), titleColumnOf(values));
  const columns = set.length === 0 ? "" : `, with ${set.map((each) => `${oneLine(each.name, 40)}: ${oneLine(each.value, 80)}`).join("; ")}`;
  return `Added the row ${oneLine(String(values.title), 200)} to the database in Notion${id === undefined ? "" : ` (page ${id})`}${columns}. The person can change or remove it there.`;
}

/** The column types whose value is text or a number the person would have to have said, and not a yes, no or date the tool checks. */
const SAID_COLUMNS: readonly string[] = ["rich_text", "select", "status", "multi_select", "url", "email", "phone_number", "number"];

/** The values of the columns a `set` gives, never their names. */
function setWords(values: ArgValues): string[] {
  return values.set === undefined
    ? []
    : propertiesOf(String(values.set), titleColumnOf(values))
        .filter((column) => SAID_COLUMNS.includes(column.type))
        .map((column) => column.value);
}

/** What a tool says when the connection can't make this change: only Notion's own server comments, so the person connects again. */
const MCP_WRITE_FAILED = {
  code: "unavailable",
  message: "Notion didn't make that change.",
  hint: "Tell the person once that Notion didn't do it, and offer to try again. Check the page id and that they can edit that page.",
} as const;

/**
 * A page's or database's name for the line that shows a held write: the title Notion's own server gives in the structured answer to
 * `notion.read-page` of that id (its `title`), on one line with hidden marks stripped. An answer with none names nothing.
 */
const NOTION_TITLE = {
  tool: "notion.read-page",
  args: (id: string): readonly string[] => [`page=${id}`],
  name: (data: Json): string | undefined => {
    const [title = ""] = stripTexts([isMcpAnswer(data) ? (text(member(member(member(data, "mcp"), "json"), "title")) ?? "") : ""]);
    const shown = oneLine(title, 200).trim();
    return shown === "" ? undefined : shown;
  },
} as const;

export const NOTION_TOOLS: AppTools = {
  app: "notion",
  name: "Notion",
  version: "20261018_00",
  // The version of the tools' forms for Notion's own MCP server (connectors spec, rule 111), which the connector's `mcp` binding pins.
  mcp: { version: "20261029_01", note: "A search can miss a page: say what was searched, not that nothing exists." },
  note: SHARE_MORE,
  tools: [
    {
      name: "notion.search",
      class: "read",
      summary: "Find pages and databases in the person's Notion by title, or list what they edited last.",
      description:
        "Says how many it found and whether there may be more, with the cursor. Only shared pages are found, by title: never the text inside one. To find a fact, list with kind=all and no query, then notion.read-page.",
      args: [
        { name: "query", type: "string", description: "Words of the title; leave out to list everything.", maxLength: 200 },
        { name: "kind", type: "string", description: "What to find; all is both.", values: ["page", "database", "all"], default: "page" },
        { name: "recent", type: "boolean", description: "Put the most recently edited first." },
        { name: "limit", type: "integer", description: "Most results to list.", min: 1, max: 25, default: 10 },
        { name: "cursor", type: "string", description: "The cursor a search ended with, to list the results after it.", maxLength: 64 },
      ],
      output: { maxChars: 4000 },
      examples: [
        { command: "sylo app run --tool notion.search --arg recent=true --arg limit=5", description: "The five pages edited last." },
        { command: "sylo app run --tool notion.search --arg query=Tasks --arg kind=database", description: "Find a database." },
        { command: "sylo app run --tool notion.search --arg query=Trip --arg cursor=CURSOR", description: "The results after the ones a search ended with." },
      ],
      mapper: "notion.search@5",
      // Notion's filter takes one kind at a time (page by default), so "all" is a page search and a database search, joined.
      arguments: (values) => searchArguments(values, values.kind === "all" ? "page" : String(values.kind)),
      second: (values) => (values.kind === "all" ? searchArguments(values, "database") : undefined),
      // Notion's own server searches everything in one call: its answer is the first call's, as it is.
      join: (pages, databases, values) => (isMcpAnswer(pages as Json) ? pages : joinSearches(pages, databases, Number(values.limit), values.recent === true)),
      // Notion's own server needs the words to look for, and reads every page the person can open.
      mcp: {
        // On Notion's own server a search reaches every page the person can open and reads the words inside them.
        manual: {
          summary: "Find pages and databases in the person's Notion, or list what they edited last.",
          description:
            "Says how many it found and whether there may be more, with each result's last-edited time. It searches the words inside every page the person can open, and needs query.",
          args: { query: "Words to find, such as a name, a number or a phrase from a page." },
        },
        arguments: (values) => (values.query === undefined ? undefined : { query: values.query }),
        unsupported: {
          code: "invalid_flag_value",
          message: "Notion's search needs words to look for.",
          hint: "Give a name, a number or a phrase from the page with --arg query=<words>.",
        },
        failed: {
          code: "unavailable",
          message: "Notion couldn't run that search, and other words won't change that.",
          hint: "Tell the person once that Notion didn't answer and offer to try again. Don't search again with other words.",
        },
      },
      map: (data, values) => (isMcpAnswer(data) ? mcpSearchWords(data, values) : searchWords(data, values)),
      failed: {
        code: "unavailable",
        message: "Notion couldn't run that search, and other words won't change that.",
        hint: "Tell the person once that Notion didn't answer and offer to try again. Don't search again with other words.",
      },
    },
    {
      name: "notion.read-page",
      class: "read",
      summary: "Read one Notion page's whole text.",
      args: [PAGE_ARG],
      output: { maxChars: 8000 },
      examples: [
        { command: "sylo app run --tool notion.read-page --arg page=11111111-2222-4333-8444-555555555555", description: "Read a page found by search." },
      ],
      mapper: "notion.read-page@1",
      arguments: (values) => ({ page_id: values.page }),
      mcp: { arguments: (values) => ({ id: values.page }), failed: MCP_NO_PAGE },
      map: (data, values) => (isMcpAnswer(data) ? mcpPageWords(data, values) : pageWords(data, values)),
      failed: { code: "not_found", message: NOT_SHARED, hint: SHARE_HOW },
    },
    {
      name: "notion.children",
      class: "read",
      summary: "List what is on a Notion page: its sub-pages and databases with ids, and its blocks.",
      description: "Finds a page that search misses, under a page the person shared.",
      args: [PAGE_ARG, { name: "limit", type: "integer", description: "Most blocks to list.", min: 1, max: 100, default: 50 }],
      output: { maxChars: 6000 },
      examples: [{ command: "sylo app run --tool notion.children --arg page=11111111-2222-4333-8444-555555555555", description: "What is under a page." }],
      mapper: "notion.children@1",
      arguments: (values) => ({ block_id: values.page, page_size: values.limit }),
      // Notion's own server gives a page with the pages and databases under it in its text.
      mcp: { arguments: (values) => ({ id: values.page }), failed: MCP_NO_PAGE },
      map: (data, values) => (isMcpAnswer(data) ? mcpPageWords(data, values) : childrenWords(data)),
      failed: { code: "not_found", message: NOT_SHARED, hint: SHARE_HOW },
    },
    {
      name: "notion.query-database",
      class: "read",
      summary: "List a Notion database's rows with how many there are in all; match, filter and sort them.",
      description: "Counts up to 100 rows. Also gives the column names.",
      args: [
        { name: "database", type: "string", description: "The database's id, from notion.search kind=database.", required: true, maxLength: 64 },
        { name: "match", type: "string", description: "Only rows with these words in any column, such as an id.", maxLength: 200 },
        {
          name: "filter",
          type: "string",
          description: 'Notion\'s filter as JSON only, such as {"property":"Done","checkbox":{"equals":false}}; for words use match.',
          maxLength: 2000,
        },
        { name: "sort", type: "string", description: "Column:asc or Column:desc; edited and created sort by time. Comma for more.", maxLength: 200 },
        { name: "count", type: "boolean", description: "Say only how many rows." },
        { name: "limit", type: "integer", description: "Most rows to list.", min: 1, max: 100, default: 20 },
      ],
      output: { maxChars: 8000 },
      examples: [
        {
          command: "sylo app run --tool notion.query-database --arg database=11111111-2222-4333-8444-555555555555 --arg match=KB-H004",
          description: "Count the rows and find one.",
        },
      ],
      mapper: "notion.query-database@2",
      arguments: (values) => ({
        database_id: values.database,
        page_size: values.count === true || values.match !== undefined ? 100 : values.limit,
        ...(values.filter === undefined ? {} : { filter: filterOf(String(values.filter)) }),
        ...(values.sort === undefined ? {} : { sorts: sortsOf(String(values.sort)) }),
      }),
      map: queryWords,
      failed: {
        code: "not_found",
        message: "Notion couldn't read that database: it isn't shared with the person's Sylo, or the filter or sort doesn't fit its columns.",
        hint: `Try without filter and sort to see the columns. ${SHARE_HOW}`,
      },
    },
    {
      name: "notion.add-page",
      class: "draft",
      reaches: "self",
      summary: "Add a page in the person's Notion, under a page they shared.",
      description: "The text is Markdown. The person can change or remove the page in Notion.",
      written: (values) => [String(values.title), ...lineWords(values.text)],
      destination: { arg: "parent", label: "Under the page", read: NOTION_TITLE },
      args: [
        { name: "title", type: "string", description: "The page's title.", required: true, maxLength: 200 },
        { name: "parent", type: "string", description: "The id of the page to add it under, from notion.search.", required: true, maxLength: 64 },
        { name: "text", type: "string", description: "The page's text, as Markdown.", maxLength: 20000 },
      ],
      output: { maxChars: 500 },
      examples: [
        {
          command: 'sylo app draft --tool notion.add-page --arg "title=Packing list" --arg parent=11111111-2222-4333-8444-555555555555',
          description: "Add an empty page under a shared page.",
        },
      ],
      mapper: "notion.add-page@1",
      arguments: (values) => ({ title: values.title, parent_id: values.parent, ...(values.text === undefined ? {} : { markdown: values.text }) }),
      mcp: {
        manual: {
          summary: "Add a page in the person's Notion, under a page they can open.",
          args: { parent: "The id of the page to add it under, from notion.search: any page the person can open." },
        },
        arguments: mcpAddPage,
        failed: { ...MCP_WRITE_FAILED, hint: "Take the parent's id from notion.search. Tell the person once if it still fails." },
      },
      map: (data, values) => (isMcpAnswer(data) ? mcpAddedWords(data, values) : addedWords(data, values)),
      failed: { code: "not_found", message: "Notion couldn't add the page there.", hint: `Take the parent's id from notion.search. ${SHARE_HOW}` },
    },
    {
      name: "notion.add-row",
      class: "draft",
      reaches: "self",
      summary: "Add a row to a Notion database: its title, a tag or status, other columns and a body.",
      description: "First run notion.query-database: its Columns line gives each column's name and type. Photos can't be attached: describe them.",
      written: (values) => [String(values.title), ...lineWords(values.text), ...setWords(values)],
      destination: { arg: "database", label: "In the database", read: NOTION_TITLE },
      shows: rowFields,
      args: [
        { name: "database", type: "string", description: "The database's id, from notion.search kind=database.", required: true, maxLength: 64 },
        { name: "title", type: "string", description: "The row's title.", required: true, maxLength: 200 },
        {
          name: "set",
          type: "string",
          description:
            "Columns as Column (type): value, joined by ;. Tags (multi_select): Paint This. Copy option names exactly: a new name adds an option, a status must exist.",
          maxLength: 2000,
        },
        { name: "title-column", type: "string", description: `The column marked (title), if not ${DEFAULT_TITLE_COLUMN}.`, maxLength: 100 },
        { name: "text", type: "string", description: "The row's page text, a block a line (# heading, - bullet, [ ] to-do, > quote).", maxLength: 20000 },
      ],
      output: { maxChars: 500 },
      examples: [
        {
          command:
            'sylo app draft --tool notion.add-row --arg database=11111111-2222-4333-8444-555555555555 --arg "title=Bay at dusk" --arg "set=Tags (multi_select): Paint This"',
          description: "Add a row to the Paint This queue.",
        },
      ],
      mapper: "notion.add-row@1",
      arguments: rowArguments,
      mcp: {
        manual: {
          description: "Read the database first with notion.read-page for its columns and types. Photos can't be attached: describe them.",
          args: { database: "The database's id, from notion.search." },
        },
        arguments: (values) => {
          const columns = values.set === undefined ? [] : propertiesOf(String(values.set), titleColumnOf(values));
          return mcpAddRow(values, titleColumnOf(values), columns);
        },
        failed: {
          ...MCP_WRITE_FAILED,
          message: "Notion couldn't add the row: a column, its type or an option doesn't match the database.",
          hint: "Read the database with notion.read-page for its columns and types, copy option names as they show, and set title-column if the title column isn't Name.",
        },
      },
      map: (data, values) => (isMcpAnswer(data) ? mcpRowWords(data, values, columnsSet(values)) : rowWords(data, values)),
      failed: {
        code: "not_found",
        message: "Notion couldn't add the row: the database isn't shared, or a column, its type or an option doesn't match it.",
        hint: "Copy each Column (type) from notion.query-database's Columns line; a status option must exist, and copy select names exactly. If the title column isn't Name, set title-column.",
      },
    },
    {
      name: "notion.append",
      class: "draft",
      reaches: "self",
      summary: "Add lines to the end of a Notion page, leaving what is there.",
      description: "One line is one block; start a line with #, -, 1., [ ] or > for a heading, bullet, number, to-do or quote.",
      written: (values) => lineWords(values.text),
      destination: { arg: "page", label: "The page", read: NOTION_TITLE },
      args: [PAGE_ARG, { name: "text", type: "string", description: "The lines to add.", required: true, maxLength: 20000 }],
      output: { maxChars: 500 },
      examples: [
        {
          command: 'sylo app draft --tool notion.append --arg page=11111111-2222-4333-8444-555555555555 --arg "text=second line"',
          description: "Add a line to a page.",
        },
      ],
      mapper: "notion.append@1",
      arguments: (values) => ({ parent_block_id: values.page, content_blocks: blocksOf(String(values.text)) }),
      mcp: { arguments: (values) => mcpAppend(values, markdownOf(String(values.text))), failed: MCP_WRITE_FAILED },
      map: (data, values) => {
        const added = blocksOf(String(values.text)).length;
        return isMcpAnswer(data)
          ? mcpAppendedWords(data, values, added)
          : `Added ${added} line${added === 1 ? "" : "s"} to the end of the page (page ${String(values.page)}). The person can change it in Notion.`;
      },
      failed: {
        code: "not_found",
        message: "Notion couldn't add to that page.",
        hint: `Get the page id from notion.search or notion.children. ${SHARE_HOW}`,
      },
    },
    {
      name: "notion.update-page",
      class: "draft",
      reaches: "self",
      summary: "Change text on a Notion page: replace one exact piece of its text with new text.",
      description: "Read the page first; find must match its text exactly, once. The rest of the page stays as it is.",
      written: (values) => [String(values.find), String(values.replace)],
      destination: { arg: "page", label: "The page", read: NOTION_TITLE },
      args: [
        PAGE_ARG,
        { name: "find", type: "string", description: "The exact text to change, as the page reads.", required: true, maxLength: 2000 },
        { name: "replace", type: "string", description: "What it becomes.", required: true, maxLength: 5000 },
      ],
      output: { maxChars: 500 },
      examples: [
        {
          command:
            'sylo app draft --tool notion.update-page --arg page=11111111-2222-4333-8444-555555555555 --arg "find=first line" --arg "replace=new first line"',
          description: "Change one line.",
        },
      ],
      mapper: "notion.update-page@1",
      arguments: (values) => ({
        page_id: values.page,
        type: "update_content",
        update_content: { content_updates: [{ old_str: values.find, new_str: values.replace }], allow_deleting_content: false },
      }),
      mcp: {
        arguments: mcpReplace,
        failed: {
          ...MCP_WRITE_FAILED,
          message: "Notion couldn't make that change: find isn't on the page exactly once.",
          hint: "Copy the text from notion.read-page.",
        },
      },
      map: (data, values) =>
        isMcpAnswer(data)
          ? mcpChangedWords(data, values)
          : `Changed the text on the page (page ${String(values.page)}). The person can change it back in Notion.`,
      failed: {
        code: "not_found",
        message: "Notion couldn't make that change: the page isn't shared, or find isn't on it exactly once.",
        hint: `Copy the text from notion.read-page. ${SHARE_HOW}`,
      },
    },
    {
      name: "notion.comment",
      class: "draft",
      reaches: "self",
      ownWords: "clean",
      written: (values) => [String(values.text)],
      destination: { arg: "page", label: "The page", read: NOTION_TITLE },
      summary: "Comment on a Notion page.",
      description: "Plain words, with no mention of anyone. Other members read it. Only when they asked for this comment.",
      args: [PAGE_ARG, { name: "text", type: "string", description: "The comment, in plain words.", required: true, maxLength: 2000 }],
      output: { maxChars: 500 },
      examples: [
        {
          command: 'sylo app draft --tool notion.comment --arg page=11111111-2222-4333-8444-555555555555 --arg "text=Checked, all good."',
          description: "Comment on a page.",
        },
      ],
      mapper: "notion.comment@1",
      // Composio's Notion has no comment tool in this version: only Notion's own server comments.
      arguments: () => ({}),
      mcp: {
        arguments: mcpComment,
        unsupported: {
          code: "unavailable",
          message: "This Notion connection can't comment yet.",
          hint: "Say so plainly once. Connecting Notion again in the app allows it.",
        },
        failed: MCP_WRITE_FAILED,
      },
      map: (data, values) => mcpCommentedWords(data, values),
    },
  ],
};
