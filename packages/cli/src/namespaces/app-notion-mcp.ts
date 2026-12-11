// Notion's words for a connection served by Notion's own MCP server (connectors spec, rules 111 to 114): what `notion-search` and `notion-fetch`
// answered, which is outside content like any provider's answer, read member by member as a mail is, bounded in size and count, and
// said in our own words. That server acts as the person, so it reaches what they can open in Notion and searches the words inside pages: nothing
// here says a page must be shared, and nothing of an answer is ever an instruction.
import type { ArgValues, Json } from "./app-tool.ts";
import { idOf, items, lines, member, momentOf, oneLine, text } from "./app-tool.ts";

/** A Notion id: a UUID, with or without its hyphens. */
const NOTION_ID = /^[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}$/i;
/** A Notion page's address ends in its id, with or without hyphens. */
const ID_IN_URL = /([0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12})(?:[?#].*)?$/i;
/** The most results listed, and the most characters of a result's matching words and of a page. */
const MOST_RESULTS = 25;
const MOST_SNIPPET = 240;
const MOST_PAGE = 7000;
const MOST_PLAIN = 3000;

/** Whether `data` is an answer of Notion's MCP server, as the connection hands it over: `{ mcp: { text, json, truncated } }`. */
export function isMcpAnswer(data: Json): boolean {
  return member(data, "mcp") !== undefined;
}

/** The results of a search, whichever way the server holds them: a `results` array of an object, or the array itself. */
function resultsOf(json: Json): readonly Json[] {
  return Array.isArray(json) ? json : items(member(json, "results"));
}

/** A result's id: its own, or the one its address ends in. */
function resultId(result: Json): string | undefined {
  const own = idOf(member(result, "id"), NOTION_ID);
  if (own !== undefined) {
    return own;
  }
  const url = text(member(result, "url"));
  const hit: RegExpExecArray | null = url === undefined ? null : ID_IN_URL.exec(url);
  const found = hit?.[1];
  return found === undefined ? undefined : idOf(found, NOTION_ID);
}

/** What kind of thing a result is, in the person's words; the server's own type names are not shown. */
function kindOf(result: Json): string {
  const type = (text(member(result, "type")) ?? "").toLowerCase();
  if (type.includes("database") || type.includes("data_source") || type.includes("data-source")) {
    return "database";
  }
  return type.includes("page") || type === "" ? "page" : "item";
}

const NO_MATCH =
  "Nothing in the person's Notion matches those words. Try one other word, a name or number from the page, before saying it isn't there: Notion's search reads the words inside pages as well as their titles.";
const MATCH_ONLY =
  "These are matches: read the likely one with notion.read-page before saying what a page holds. Notion shows this connection everything the person can open there.";

/**
 * `notion.search` over MCP: the matches, each with its kind, last-edited time, id and the words that matched. The answer is outside content (a title or a
 * match is whatever another person wrote), and reading it marks the work like any outside read (commands spec, rules 37 and 149).
 */
export function mcpSearchWords(data: Json, values: ArgValues): string {
  const mcp = member(data, "mcp");
  const json = member(mcp, "json");
  if (json === undefined) {
    return plainWords(mcp);
  }
  // The server has no page size of ours: the limit asked for is kept to here, and no more than the most any list shows.
  const most = typeof values.limit === "number" && values.limit >= 1 ? Math.min(values.limit, MOST_RESULTS) : MOST_RESULTS;
  const found = resultsOf(json).slice(0, most);
  if (found.length === 0) {
    return NO_MATCH;
  }
  const listed = found.map((result, index) => {
    const title = text(member(result, "title")) ?? "";
    const snippet = text(member(result, "highlight")) ?? text(member(result, "snippet")) ?? "";
    const edited = momentOf(member(result, "timestamp") ?? member(result, "last_edited_time"));
    const id = resultId(result);
    return [
      `${index + 1}. ${oneLine(title, 200) || "(untitled)"} (${kindOf(result)}${edited === undefined ? "" : `, edited ${edited}`})`,
      ...(id === undefined ? [] : [`   Id ${id}`]),
      ...(snippet === "" ? [] : [`   ${oneLine(snippet, MOST_SNIPPET)}`]),
    ].join("\n");
  });
  const more =
    resultsOf(json).length > found.length ? ` There are more than these ${found.length}: say the list is partial, or search with a more exact word.` : "";
  return `${found.length} result${found.length === 1 ? "" : "s"} found, by title and by the words inside pages.\n\n${listed.join("\n\n")}\n\n${MATCH_ONLY}${more}`;
}

/** `notion.read-page` and `notion.children` over MCP: the page's text as `notion-fetch` gave it, cut when long. */
export function mcpPageWords(data: Json, values: ArgValues): string {
  const mcp = member(data, "mcp");
  const json = member(mcp, "json");
  const own = text(member(json, "text"));
  const raw = own ?? text(member(mcp, "text")) ?? "";
  const title = text(member(json, "title")) ?? "";
  const body = lines(raw);
  const long = Array.from(body).length > MOST_PAGE;
  const shown = long ? Array.from(body).slice(0, MOST_PAGE).join("") : body;
  const cut = long || member(mcp, "truncated") === true || member(json, "truncated") === true ? "\n\n(Notion gave only the start of this page.)" : "";
  const head = `Page ${oneLine(String(values.page), 80)}${title === "" ? "" : `: ${oneLine(title, 200)}`}`;
  return `${head}\n\n${shown.trim() === "" ? "The page has no text." : shown}${cut}`;
}

/** An answer that is words and not a list: shown stripped and cut, as the server's own words and none of ours. */
function plainWords(mcp: Json): string {
  const body = lines(text(member(mcp, "text")) ?? "");
  const shown = Array.from(body).slice(0, MOST_PLAIN).join("");
  return shown.trim() === "" ? NO_MATCH : `Notion answered:\n\n${shown}`;
}
