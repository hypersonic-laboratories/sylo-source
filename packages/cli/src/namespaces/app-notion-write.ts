// Notion's writing tools over its own MCP server (connectors spec, rules 111 and 116): the arguments `notion-create-pages`, `notion-update-page` and
// `notion-create-comment` take, built from our tools' own arguments alone, and the words of what they answered. Every answer is outside content:
// only an id, in the form Notion's ids have, is taken from it. Nothing of the server's own text is shown.
import { CommandError } from "../command.ts";
import type { ArgValues, Json } from "./app-tool.ts";
import { idOf, member, oneLine, text } from "./app-tool.ts";

/** A Notion id: a UUID, with or without its hyphens. */
const NOTION_ID = /^[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}$/i;
/** A Notion page's address ends in its id. */
const ID_IN_URL = /([0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12})(?:[?#].*)?$/i;

/** A column of a database row, as `set` gives it: its name, its type and its value in the form our other backend takes. */
export interface RowColumn {
  readonly name: string;
  readonly type: string;
  readonly value: string;
}

/** The server keeps a page's own `id` and `url` apart from a database's columns of those names: those are written with this prefix. */
function columnKey(name: string): string {
  return /^(?:id|url)$/i.test(name) ? `userDefined:${name}` : name;
}

/**
 * A column name the server reads as an instruction and not a name: `date:<column>:start` and `userDefined:<name>` are how it takes a date and a clashing
 * id or url, and `place:<column>:...` is how it takes a place column.
 */
const RESERVED_COLUMN = /^(?:date|place|userDefined):/i;

/**
 * One column as the server writes it: a checkbox as `__YES__` or `__NO__`, a date as its start, end and whether it has a time, a number as one. The
 * words of a title and of a text column are written as plain words (`plainMarkdown`), as a body is; the other types take a value that was checked
 * against its type, or an option's name, which the server matches to the database's own and is never Markdown.
 */
export function mcpColumn(column: RowColumn): Readonly<Record<string, string | number | readonly string[]>> {
  if (RESERVED_COLUMN.test(column.name) || (column.type === "date" && column.name.includes(":"))) {
    throw new CommandError({
      code: "invalid_flag_value",
      message: `${oneLine(column.name, 40)} can't be a column name here.`,
      hint: "Copy the column's name as the database shows it. A name that starts with date:, place: or userDefined:, or a date column's name with a colon, can't be set.",
    });
  }
  const key = columnKey(column.name);
  switch (column.type) {
    case "title":
    case "rich_text":
      return { [key]: plainMarkdown(column.value) };
    case "checkbox":
      return { [key]: column.value === "True" ? "__YES__" : "__NO__" };
    case "number":
      return { [key]: Number(column.value) };
    case "multi_select":
      return { [key]: column.value.split(",").filter((each) => each !== "") };
    case "date": {
      const [start = "", end] = column.value.split("/");
      return {
        [`date:${column.name}:start`]: start,
        ...(end === undefined ? {} : { [`date:${column.name}:end`]: end }),
        [`date:${column.name}:is_datetime`]: start.includes("T") || end?.includes("T") === true ? 1 : 0,
      };
    }
    default:
      return { [key]: column.value };
  }
}

/**
 * Words as plain Markdown for the server, in a body and in a title or a text column: a `\` and a `<` are written as themselves, so the text can never be read as one of the server's tags. Its
 * Markdown moves an existing page under a new parent for `<page url=...>`, a database for `<database url=...>`, and mentions a member for
 * `<mention-user ...>`, so what the model types is never allowed to open one (rule 116).
 */
export function plainMarkdown(raw: unknown): string {
  return String(raw).replace(/[<\\]/g, (each) => `\\${each}`);
}

/** A body as Markdown: a command line cannot hold a line break, so a typed \n stands for one, unless the text already has real ones (a path like C:\notes then stays). */
function markdownText(raw: unknown): string {
  const real = String(raw).replace(/\r\n?/g, "\n");
  return plainMarkdown(real.includes("\n") ? real : real.replace(/\\n/g, "\n"));
}

/** `notion-create-pages` for a page under `parent`, a page the person can open: the title, and its text as Markdown when given. */
export function mcpAddPage(values: ArgValues): Readonly<Record<string, unknown>> {
  return {
    parent: { page_id: values.parent },
    pages: [{ properties: { title: plainMarkdown(values.title) }, ...(values.text === undefined ? {} : { content: markdownText(values.text) }) }],
    allow_async: false,
  };
}

/** `notion-create-pages` for a row of a database: the title in its title column, the other columns beside it, and the body when given. */
export function mcpAddRow(values: ArgValues, titleColumn: string, columns: readonly RowColumn[]): Readonly<Record<string, unknown>> {
  const properties = Object.assign({}, mcpColumn({ name: titleColumn, type: "title", value: String(values.title).trim() }), ...columns.map(mcpColumn));
  return {
    parent: { database_id: values.database },
    pages: [{ properties, ...(values.text === undefined ? {} : { content: markdownText(values.text) }) }],
    allow_async: false,
  };
}

/** `notion-update-page` adding `content` at the end of a page, leaving what is there. */
export function mcpAppend(values: ArgValues, content: string): Readonly<Record<string, unknown>> {
  return { page_id: values.page, command: "insert_content", content: plainMarkdown(content), position: { type: "end" }, allow_async: false };
}

/** A tag of the server's Markdown that stands for another page, a database or a person: what a change to the text may not span or write. */
const PAGE_TAG = /<\/?(?:page|database|mention)/i;

/**
 * `notion-update-page` replacing one exact piece of a page's text. The piece to find may not hold a tag of another page, a database or a person,
 * so a change can't span a child page and leave it out (which would trash it), and what replaces it is plain words (`plainMarkdown`).
 */
export function mcpReplace(values: ArgValues): Readonly<Record<string, unknown>> {
  if (PAGE_TAG.test(String(values.find))) {
    throw new CommandError({
      code: "invalid_flag_value",
      message: "The text to find can't include a page, database or mention tag.",
      hint: "Find a plain piece of the page's own words, and not a link to another page. Tell the person once if the change needs more.",
    });
  }
  return {
    page_id: values.page,
    command: "update_content",
    content_updates: [{ old_str: values.find, new_str: plainMarkdown(values.replace) }],
    allow_deleting_content: false,
    allow_async: false,
  };
}

/**
 * `notion-create-comment` on a page. The text is plain words: a `<` is written as itself and not as the start of a mention, so a comment never
 * mentions or notifies anyone, which is what keeps it a change in the person's own account (rule 116).
 */
export function mcpComment(values: ArgValues): Readonly<Record<string, unknown>> {
  return { page_id: values.page, markdown: plainMarkdown(values.text) };
}

/** The id of the page a write made or changed: the answer's own, or the one its address ends in; none when it has none in Notion's form. */
function madeId(json: Json): string | undefined {
  const first = Array.isArray(member(json, "pages")) ? (member(json, "pages") as Json[])[0] : json;
  const own = idOf(member(first, "id"), NOTION_ID) ?? idOf(member(json, "page_id"), NOTION_ID);
  if (own !== undefined) {
    return own;
  }
  const url = text(member(first, "url"));
  const hit: RegExpExecArray | null = url === undefined ? null : ID_IN_URL.exec(url);
  const found = hit?.[1];
  return found === undefined ? undefined : idOf(found, NOTION_ID);
}

/** Whether the server queued the write instead of doing it: it says so with an `async_task`, and the page may not show it for a moment. */
function queued(json: Json): boolean {
  return member(json, "async_task") !== undefined || member(json, "object") === "async_task";
}

/** The suffix for a write the server accepted but is still applying. */
const STILL_APPLYING = " Notion is still applying it, so it may take a moment to show.";

function jsonOf(data: Json): Json {
  return member(member(data, "mcp"), "json");
}

/** What `notion.add-page` says over MCP. */
export function mcpAddedWords(data: Json, values: ArgValues): string {
  const json = jsonOf(data);
  const id = madeId(json);
  return `Added the page ${oneLine(String(values.title), 200)} in Notion${id === undefined ? "" : ` (page ${id})`}. The person can change or remove it there.${queued(json) ? STILL_APPLYING : ""}`;
}

/** What `notion.add-row` says over MCP, naming the columns it set. */
export function mcpRowWords(data: Json, values: ArgValues, columns: readonly RowColumn[]): string {
  const json = jsonOf(data);
  const id = madeId(json);
  const set = columns.length === 0 ? "" : `, with ${columns.map((each) => `${oneLine(each.name, 40)}: ${oneLine(each.value, 80)}`).join("; ")}`;
  return `Added the row ${oneLine(String(values.title), 200)} to the database in Notion${id === undefined ? "" : ` (page ${id})`}${set}. The person can change or remove it there.${queued(json) ? STILL_APPLYING : ""}`;
}

/** What `notion.append` says over MCP. */
export function mcpAppendedWords(data: Json, values: ArgValues, lines: number): string {
  return `Added ${lines} line${lines === 1 ? "" : "s"} to the end of the page (page ${oneLine(String(values.page), 80)}). The person can change it in Notion.${queued(jsonOf(data)) ? STILL_APPLYING : ""}`;
}

/** What `notion.update-page` says over MCP. */
export function mcpChangedWords(data: Json, values: ArgValues): string {
  return `Changed the text on the page (page ${oneLine(String(values.page), 80)}). The person can change it back in Notion.${queued(jsonOf(data)) ? STILL_APPLYING : ""}`;
}

/** What `notion.comment` says over MCP. */
export function mcpCommentedWords(_data: Json, values: ArgValues): string {
  return `Commented on the page (page ${oneLine(String(values.page), 80)}). The person can remove it in Notion.`;
}
