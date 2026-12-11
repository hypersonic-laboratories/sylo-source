// `sylo web`: search the web through the host's search service, and read a public page as plain text through the guarded fetch, or in the
// browser box for a page that shows its text only once its scripts run.
import { boxCommandCode, fitsBoxArg, readBoxRead } from "@sylo/protocol/box/ops";
import { type Call, CommandError, defineCommand, defineNamespace, type Namespace } from "../command.ts";
import {
  type BrowserAnswer,
  type FileWordsRead,
  NEEDS_BROWSER,
  NO_BROWSER,
  type PageNoted,
  type PlaceHit,
  type SearchResult,
  type SyloContext,
} from "../context.ts";
import { FetchError, type FetchResult, fetchModelError } from "../guarded-fetch.ts";
import type { ModelError } from "../output.ts";
import { codePointLength } from "../text.ts";
import { type FetchStanding, fetchStanding } from "./fetch-standing.ts";
import { fileHead, kindWords, READ_FORMATS } from "./file-words.ts";
import { bodyKind, charsetOf, mediaType, type Readable, readable, scriptMarks } from "./readable.ts";

const MAX_TITLE = 200;
const MAX_SNIPPET = 300;
/** What a search may answer with: ten results of a full title and snippet and an address of ordinary length, and the lines that follow them. */
const SEARCH_ROOM = 7000;
// A site's name as a search filter takes it: labels of letters, digits and hyphens, at least two of them.
const SITE = /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;

export const webSearch = defineCommand(
  {
    namespace: "web",
    action: "search",
    summary: "Search the web and list the top results.",
    description: "Each result gives a page's title, its address and a short snippet; read a page in full with sylo web read.",
    gate: "read",
    flags: [
      { name: "query", type: "string", description: "What to search for.", required: true, maxLength: 400 },
      { name: "limit", type: "integer", description: "Most results to list.", min: 1, max: 10, default: 5 },
      { name: "site", type: "string", description: "Only results from this site, such as example.com.", maxLength: 253, maxItems: 3 },
    ],
    output: { maxChars: SEARCH_ROOM },
    examples: [
      { command: 'sylo web search --query "opening hours Museo del Prado"', description: "Search the whole web." },
      { command: 'sylo web search --query "opening hours" --site example.com --limit 3', description: "Three results from one site." },
    ],
  },
  async (flags, call: Call<SyloContext>) => {
    const sites = flags.site.map((site) => site.toLowerCase().replace(/\.$/, ""));
    if (!sites.every((site) => SITE.test(site))) {
      throw new CommandError({ code: "invalid_flag_value", message: "--site takes a site's name, such as example.com, without https:// or a path." });
    }
    const found = await call.ctx.search.search({ query: flags.query, limit: flags.limit, sites }, call.signal);
    const results = shapeResults(found, flags.limit);
    if (results.length === 0) {
      return "No results.";
    }
    notePages(
      call,
      results.map((page) => ({ url: page.url, title: page.title, read: false })),
    );
    const places = call.ctx.places === undefined ? "" : `\n${USE_PLACES}`;
    const notes = `\n\n${LEADS_ONLY}${places}`;
    return `${listResults(results, SEARCH_ROOM - codePointLength(notes))}${notes}`;
  },
);

export const webRead = defineCommand(
  {
    namespace: "web",
    action: "read",
    summary: "Read a web page, or a document at an address, as plain text.",
    description: `Gives the page's title, its address after redirects and its readable text, without markup; a link's address follows its words in brackets, so you can read that page next. An address that holds a document (${READ_FORMATS}, up to 2 MB) gives its words. Only public http and https addresses. A page that shows its text only once its scripts run, or that answers with a bot check, is read in a browser, which takes longer.`,
    gate: "read",
    flags: [
      { name: "url", type: "string", description: "The page's full address, starting with https://.", required: true, maxLength: 2000 },
      { name: "also", type: "string", description: "Another page to read in the same call.", maxLength: 2000, maxItems: 2, hidden: true },
    ],
    output: { maxChars: 8000, paged: true },
    examples: [
      { command: "sylo web read --url https://example.com/opening-hours", description: "Read a page from the start." },
      { command: "sylo web read --url https://example.com/opening-hours --offset 8000", description: "Read on where the last part stopped." },
      { command: "sylo web read --url https://example.com/menu.pdf", description: "Read a PDF's words." },
    ],
  },
  async (flags, call: Call<SyloContext>) => {
    if (flags.also.length === 0) {
      return heard(call, flags.url, await readOne(flags.url, call));
    }
    const urls = [...new Set([flags.url, ...flags.also])];
    const share = Math.floor(READ_SHARE / urls.length);
    // The plain fetches run together; a page that needs the browser box waits its turn there, as one box takes one read at a time.
    let boxTurn: Promise<unknown> = Promise.resolve();
    const inBoxInTurn: InBox = (url, why, inner) => {
      const read = boxTurn.then(() => readInBrowser(url, why, inner));
      boxTurn = read.catch(() => undefined);
      return read;
    };
    // So does a file: opening one may inflate tens of megabytes, and three at once could pass what the object's memory holds.
    let fileTurn: Promise<unknown> = Promise.resolve();
    const inFileTurn: InTurn = (read) => {
      const done = fileTurn.then(read);
      fileTurn = done.catch(() => undefined);
      return done;
    };
    const pages = await Promise.all(
      urls.map(async (url, index) => {
        // Each page's read in the box is a call of its own, keyed by its place: the box answers a repeated key with its first result whatever address it names
        // (the browser-box spec, rule 18), and the same place keeps its key when the command is run again.
        const own: Call<SyloContext> = call.key === undefined ? call : { ...call, key: `${call.key}:${index + 1}` };
        try {
          const text = heard(call, url, await readOne(url, own, inBoxInTurn, inFileTurn));
          return `Page ${index + 1} of ${urls.length}: ${capShare(text, share)}`;
        } catch (error) {
          if (error instanceof CommandError) {
            return `Page ${index + 1} of ${urls.length}: ${url}\nerror ${error.error.code}: ${error.error.message}`;
          }
          throw error;
        }
      }),
    );
    return pages.join("\n\n");
  },
);

/** Puts the pages a command saw on its result (`SyloContext.notesPages`, the sources of a reply). */
function notePages(call: Call<SyloContext>, pages: readonly PageNoted[]): void {
  if (call.ctx.notesPages === true) {
    call.sources?.push(...pages);
  }
}

/** Notes a page read on the result (`SyloContext.notesPages`): the address and title its shown text opens with, only when the read succeeded. Returns the text as it is. */
function heard(call: Call<SyloContext>, url: string, text: string): string {
  const [head] = [...text.matchAll(/^(?:Title: ([^\n]*)\n)?Address: (\S+)/gu)];
  const [, title, address] = head ?? [];
  notePages(call, [{ url: address ?? url, title: title ?? "", read: true }]);
  return text;
}

type InBox = (url: string, why: ToTheBox, call: Call<SyloContext>) => Promise<string>;
/** Runs the reading of a file's words when its turn comes: at once for one read alone, after the file before it where a call reads several. */
type InTurn = (read: () => Promise<string>) => Promise<string>;

async function readOne(url: string, call: Call<SyloContext>, inBox: InBox = readInBrowser, inTurn: InTurn = (read) => read()): Promise<string> {
  // An address carries what is in it to its host, so one that holds the person's private details goes only to a site they chose.
  await call.ctx.outbound?.address(url, call.signal);
  let page: FetchResult;
  try {
    page = await call.ctx.fetch(url, { signal: call.signal, accept: ACCEPT });
  } catch (error) {
    if (error instanceof FetchError) {
      throw new CommandError(fetchModelError(error), { cause: error });
    }
    throw error;
  }
  const read = readPage(page, "links", true);
  if (read === NOT_A_PAGE) {
    return inTurn(() => readFile(page, call));
  }
  return typeof read === "string" ? read : await inBox(page.url, read, call);
}

/**
 * A fetched file that is no page, read as a document: the same bytes the guarded fetch brought (its size, time and redirect guards already passed), handed to
 * the host's reader, and its words shown as a page's are, outside content like them. A file past the fetch's size is read as far as it came, which a PDF
 * often allows; anything the reader has no words for says what the file is and what to do instead.
 */
async function readFile(page: FetchResult, call: Call<SyloContext>): Promise<string> {
  const instead = call.ctx.browser === NO_BROWSER ? TO_A_BROWSER_TASK : IN_THIS_BROWSER;
  const type = mediaType(page.contentType);
  const reader = call.ctx.fileWords;
  if (reader === undefined) {
    throw new CommandError(OTHER_FILE);
  }
  const read = await reader.read(page.body, fileName(page.url), type);
  if (!read.ok) {
    throw new CommandError(noWords(read.code, type, page.truncated, instead));
  }
  const longer = page.truncated ? FILE_LONGER : WORDS_LONGER;
  const notes = page.truncated || read.truncated ? [fileHead(read), longer] : [fileHead(read)];
  return shown({ title: undefined, url: page.url, notes, text: read.text });
}

/** The last part of an address's path, as a file's name: it only tells a reader that a file with no other sign is plain text. */
function fileName(url: string): string {
  try {
    return decodeURIComponent(new URL(url).pathname.split("/").pop() ?? "");
  } catch {
    return "";
  }
}

/** Where no document reader stands behind the read (a host without one, the feed's reader): a file is only said to be no page. */
const OTHER_FILE: ModelError = Object.freeze({
  code: "not_allowed",
  message: "sylo web read reads web pages and text, and this address holds another kind of file.",
});
const FILE_LONGER = "The file is larger than sylo web read takes; this is what its start holds.";
const WORDS_LONGER = "The file holds more words than sylo web read takes; this is its start.";
const READS = `sylo web read reads pages, text, and ${READ_FORMATS}.`;

/** Why a file gave no words, in our own words: what it is by its declared kind (never the type as the site wrote it), and what to do instead. */
function noWords(code: Exclude<FileWordsRead, { readonly ok: true }>["code"], type: string, cut: boolean, instead: string): ModelError {
  if (code === "no_text") {
    return { code: "not_allowed", message: "The file has no text to read: it may be scanned pages or pictures.", hint: instead };
  }
  if (code === "not_allowed_type") {
    return { code: "not_allowed", message: `This address holds ${kindWords(type)}, not a page. ${READS}`, hint: instead };
  }
  if (cut) {
    return { code: "limit_reached", message: "The file is larger than sylo web read takes (2 MB), and what came of it can't be read.", hint: instead };
  }
  return { code: "unavailable", message: "The file couldn't be read as text: it may be damaged, locked or too large inside.", hint: instead };
}

/** The characters one call's pages share, so reading two or three pages together costs no more than reading one. */
const READ_SHARE = 7000;

export const WEB: Namespace<SyloContext> = defineNamespace({ name: "web", summary: "Search and read the web." }, [webSearch, webRead]);

/** The most places one search lists, the most a map shows (rule 1098). */
const PLACES_MOST = 6;

/** What code says last in a list of places: the map is drawn from them, so the reply holds the words alone (the client protocol, rule 1102). */
const PLACES_DRAWN = "These are drawn on a map under your reply. Name the ones you recommend; write no map, table or page of them.";

/** Hours sit beside each place, and a booking ask can read them as a free table: the answer says what they are. */
const HOURS_ARE_NOT_TABLES = "Hours say when a place is open, not that a table is free: a table and its times show on its booking page.";

/** Lab only, with the `places` capability: the places near an address, which code holds and draws on a map. */
export const webPlaces = defineCommand(
  {
    namespace: "web",
    action: "places",
    summary: "Find places near an address and draw them on a map.",
    description:
      "Lists real places (name, kind, price, address, hours, phone, site) nearest to --near, or to the person's own place when it is left out, and says first where it searched. They are held for this turn and drawn on a map under your reply by code: name the ones you recommend in your words and write no map, table or page of them. If --near cannot be placed, say a street address or a city.",
    gate: "read",
    flags: [
      { name: "query", type: "string", description: "The kind of place, such as wine bars or ramen.", required: true, maxLength: 200 },
      {
        name: "near",
        type: "string",
        description: "A street address or a city; the person's own place when left out. For a day they'll be elsewhere, the city they'll be in.",
        maxLength: 200,
      },
      { name: "limit", type: "integer", description: "Most places to list.", min: 1, max: PLACES_MOST, default: PLACES_MOST },
    ],
    output: { maxChars: 3000 },
    examples: [
      { command: 'sylo web places --query "wine bars" --near "775 Filbert St, San Francisco"', description: "Wine bars near an address." },
      { command: 'sylo web places --query "coffee"', description: "Coffee near the person's own place." },
    ],
  },
  async (flags, call: Call<SyloContext>) => {
    const places = call.ctx.places;
    if (places === undefined) {
      throw new CommandError({ code: "unavailable", message: "Place search isn't set up here." });
    }
    const found = await places.find({ query: flags.query, ...(flags.near === undefined ? {} : { near: flags.near }), limit: flags.limit }, call.signal);
    const where = `Near ${oneLine(found.near)}${found.own ? ", their own place (--near was left out)" : ""}:`;
    if (found.places.length === 0) {
      return `${where} no places found. Try other words, or a wider --near such as a city.`;
    }
    const hours = found.places.some((place) => place.hours !== undefined) ? `\n\n${HOURS_ARE_NOT_TABLES}` : "";
    return `${where}\n\n${found.places.map(formatPlace).join("\n\n")}${hours}\n\n${PLACES_DRAWN}`;
  },
);

function formatPlace(place: PlaceHit): string {
  const kind = [place.category, place.price].filter((part) => part !== undefined && part !== "").join(", ");
  const lines = [`${place.handle}. ${oneLine(place.name)}${kind === "" ? "" : ` (${kind})`}`, `   ${oneLine(place.address)}`];
  const more = [place.hours === undefined ? "" : `hours ${oneLine(place.hours)}`, place.phone ?? "", place.site ?? ""].filter((part) => part !== "");
  return (more.length === 0 ? lines : [...lines, `   ${more.join(" | ")}`]).join("\n");
}

/** `web` in a mode that carries the `places` capability: the same, with `places`. Absent from every other mode's catalogue. */
export const WEB_WITH_PLACES: Namespace<SyloContext> = defineNamespace({ name: "web", summary: "Search the web and nearby places; read pages." }, [
  webSearch,
  webPlaces,
  webRead,
]);

// Lab only: a snippet that looked like an answer was cited without its page opened, so the list itself says what a link in the reply needs.
const LEADS_ONLY =
  "These are leads, not sources. Before you link a page, open it: only the pages you will cite, one per fact, together in one call (sylo web read --url <first> --also <second>), none twice.";

// Lab, with the `places` capability: a search for a place to go reads places better than pages, and code draws them.
const USE_PLACES =
  "If your answer names places to go, stay at or meet at (restaurants, hotels, things to do, a trip's stops, a meeting spot), show them on a map: sylo web places for a kind of place near somewhere, or a Map of them with full addresses (sylo ui show --component map).";

const ACCEPT = "text/html,application/xhtml+xml,application/xml;q=0.9,application/json;q=0.9,text/plain;q=0.8,*/*;q=0.5";

/** The provider's results cleaned for the model: http and https addresses only, each once, titles and snippets on one line and capped. */
export function shapeResults(results: readonly SearchResult[], limit: number): SearchResult[] {
  const seen = new Set<string>();
  const shaped: SearchResult[] = [];
  for (const result of results) {
    const url = webAddress(result.url);
    if (url === undefined || seen.has(url) || shaped.length === limit) {
      continue;
    }
    seen.add(url);
    const title = cap(oneLine(result.title), MAX_TITLE);
    shaped.push({ title: title === "" ? new URL(url).hostname : title, url, snippet: cap(oneLine(result.snippet), MAX_SNIPPET) });
  }
  return shaped;
}

/**
 * The results as a numbered list within `room` characters: whole results only, so a long list never stops in the middle of one, and when some did not
 * fit (addresses can be long) a last line says how many and how to see them. The first result is always shown.
 */
export function listResults(results: readonly SearchResult[], room: number): string {
  const kept: string[] = [];
  let used = 0;
  for (const [index, result] of results.entries()) {
    const entry = formatResult(result, index);
    const cost = codePointLength(entry) + 2;
    if (kept.length > 0 && used + cost > room - LEFT_OUT_ROOM) {
      break;
    }
    kept.push(entry);
    used += cost;
  }
  const listed = kept.join("\n\n");
  return kept.length === results.length
    ? listed
    : `${listed}\n\nShowed ${kept.length} of ${results.length} results; the rest did not fit. For those, search again with narrower words or --site.`;
}

/** Kept free for the line that says some results did not fit. */
const LEFT_OUT_ROOM = 120;

function formatResult(result: SearchResult, index: number): string {
  const lines = [`${index + 1}. ${result.title}`, `   ${result.url}`];
  return (result.snippet === "" ? lines : [...lines, `   ${result.snippet}`]).join("\n");
}

function webAddress(value: string): string | undefined {
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:" ? url.href : undefined;
  } catch {
    return undefined;
  }
}

function oneLine(text: string): string {
  return text.replace(/[\s\p{Cc}]+/gu, " ").trim();
}

function cap(text: string, max: number): string {
  return codePointLength(text) <= max
    ? text
    : `${Array.from(text)
        .slice(0, max - 1)
        .join("")}…`;
}

/** A page cut to its share of a several-page read says so, and how to get the rest. */
function capShare(text: string, max: number): string {
  return codePointLength(text) <= max ? text : `${cap(text, max - CUT_NOTE.length)} ${CUT_NOTE}`;
}

/** The most links of one page whose address is shown after their words. */
const LINKS_SHOWN = 60;
const CUT_NOTE = "(cut to share the read; read this page alone for more)";
const LONGER = "The page is longer than sylo web read takes; this is its start.";
const INTERNAL: ModelError = Object.freeze({ code: "internal_error", message: "The command failed unexpectedly." });
/**
 * Where a read the browser couldn't do now goes instead of a retry that holds the person's reply: a browser task, which works in the
 * background, gets a second try at starting the box, has the person's logins and can hand a bot check to them. Fixed words only.
 */
const TO_A_BROWSER_TASK =
  'Read it in a browser task instead, and tell them so: sylo task start --browser --title "Reading <site>" --brief "Open <address> and find <what they asked for>."';
/** The same inside a browser task, which starts none but opens pages itself (the commands spec, rule 83). */
const IN_THIS_BROWSER = "Open it with sylo browser open instead.";

/**
 * Why a fetched page is read in the browser box: what the read answers when the box can't take it, the note a read there carries, and for a check or a
 * refusal the words before the route a page that still shows it takes.
 */
interface ToTheBox {
  readonly plain: ModelError;
  readonly note: string;
  readonly still?: string;
}

const A_SHELL: ToTheBox = Object.freeze({ plain: NEEDS_BROWSER, note: "Read in a browser, as the page shows its text only there." });
const STILL = "If the text below is still the check:";

/**
 * A check for people or a bot protection's refusal the plain fetch met (`fetchStanding`, by the response's structure), which the box's Chrome often
 * passes, as it runs the check's scripts and is no plain fetch.
 */
function checkOrRefusal(standing: FetchStanding): ToTheBox | undefined {
  if (standing.refused !== undefined) {
    return {
      plain: { code: "not_allowed", message: `The site's bot protection (${standing.refused}) refused the plain fetch.` },
      note: `Read in a browser, as the site's bot protection (${standing.refused}) refused a plain fetch.`,
      still: STILL,
    };
  }
  if (standing.check !== undefined) {
    return {
      plain: { code: "not_allowed", message: `The site answered with a check for people (${standing.check}) instead of the page.` },
      note: `Read in a browser, as the site answered a plain fetch with a check for people (${standing.check}).`,
      still: STILL,
    };
  }
  return undefined;
}

/** What a fetched page reads as, by its words alone (no link's address, no document's words): never raw markup, and a fixed error for anything that isn't a readable page, a shell or a bot check included. */
export function describePage(page: FetchResult): string {
  const read = readPage(page);
  if (read === NOT_A_PAGE) {
    throw new CommandError(OTHER_FILE);
  }
  if (typeof read !== "string") {
    throw new CommandError(read.plain);
  }
  return read;
}

/** What `readPage` answers for a body that is no text: a file, which `sylo web read` hands to the document reader. */
const NOT_A_PAGE = Symbol("not a page");

/**
 * What `sylo web read` shows of a fetched page: never raw markup, and a fixed error for anything that isn't a readable page. A page whose
 * text only a browser shows, a check for people or a bot protection's refusal goes to the browser box instead, with why.
 */
function readPage(page: FetchResult, shows: "words" | "links" = "words", advice = false): string | ToTheBox | typeof NOT_A_PAGE {
  const body = decodeBody(page);
  const kind = body.includes("\u0000") ? undefined : bodyKind(page.contentType, body);
  const { url, status, headers } = page;
  const checked = checkOrRefusal(fetchStanding({ url, status, ...(headers === undefined ? {} : { headers }), ...(kind === "html" ? { html: body } : {}) }));
  if (checked !== undefined) {
    return checked;
  }
  statusError(page, advice);
  if (kind === undefined) {
    return NOT_A_PAGE;
  }
  const html = kind === "html" ? readable(kind, body) : undefined;
  if (html !== undefined && needsBrowser(html, body)) {
    return A_SHELL;
  }
  // For `sylo web read` the page is read a second time: the checks above judge it by its words alone, and the shown text also says where its links go.
  const content = html !== undefined && shows === "links" ? readable("html", body, { base: page.url, max: LINKS_SHOWN }) : (html ?? readable(kind, body));
  return shown({ title: content.title, url: page.url, notes: page.truncated ? [LONGER] : [], text: content.text });
}

function shown(page: { readonly title: string | undefined; readonly url: string; readonly notes: readonly string[]; readonly text: string }): string {
  const head = [...(page.title === undefined || page.title === "" ? [] : [`Title: ${cap(page.title, MAX_TITLE)}`]), `Address: ${page.url}`, ...page.notes];
  return `${head.join("\n")}\n\n${page.text === "" ? "The page has no readable text." : page.text}`;
}

/**
 * Reads a page in the browser box (the browser-box spec's `read`), in a context of its own with none of the person's logins: the address
 * the plain fetch reached, which passed its checks, and only an https one, as the box opens no other. Where the box can't take the page
 * (another address, no box where this Sylo runs, a page it won't read), the read answers as it would without a box.
 */
async function readInBrowser(url: string, why: ToTheBox, call: Call<SyloContext>): Promise<string> {
  if (!fitsBoxArg("read", "url", url)) {
    throw new CommandError(why.plain);
  }
  const instead = call.ctx.browser === NO_BROWSER ? TO_A_BROWSER_TASK : IN_THIS_BROWSER;
  let answer: BrowserAnswer;
  try {
    answer = await call.ctx.browserReads.read(url, { signal: call.signal, key: call.key === undefined ? undefined : `${call.key}:read` });
  } catch (error) {
    // Told apart by identity, as the host throws that very object.
    if (error instanceof CommandError && error.error === NEEDS_BROWSER) {
      throw new CommandError(why.plain, { cause: error });
    }
    if (isBoxDown(error)) {
      throw new CommandError({ ...error.error, hint: instead }, { cause: error });
    }
    throw error;
  }
  if (answer.outcome !== "done") {
    throw new CommandError(readError(answer, why, instead));
  }
  const read = readBoxRead(answer.text);
  if (read === undefined) {
    throw new CommandError(INTERNAL);
  }
  const notes = [why.note, ...(why.still === undefined ? [] : [`${why.still} ${instead}`]), ...(read.more > 0 ? [LONGER] : [])];
  return shown({ title: read.title, url: read.url, notes, text: readable("text", read.text).text });
}

/** A box the host couldn't start, that didn't come up in time or was busy with a task; a host with no box (`NEEDS_BROWSER`) is told apart first. */
function isBoxDown(error: unknown): error is CommandError {
  return error instanceof CommandError && (error.error.code === "browser_unreachable" || error.error.code === "unavailable");
}

// Our own words for what the box answered (the browser-box spec, rule 63), with nothing the box returned. What may go better in a browser task
// goes there; a site that couldn't be reached at all, a page the box won't read and an internal error don't.
function readError(answer: Exclude<BrowserAnswer, { readonly outcome: "done" }>, why: ToTheBox, instead: string): ModelError {
  const boxCode = answer.outcome === "lost" ? undefined : answer.code;
  const code = answer.outcome === "lost" ? boxCommandCode("read", "lost") : boxCommandCode("read", answer.outcome, answer.code);
  if (code === "browser_unreachable") {
    return { code, message: "The browser couldn't be reached, so the page wasn't read.", hint: instead };
  }
  if (code === "internal_error") {
    return INTERNAL;
  }
  switch (boxCode) {
    case "unsupported":
      return why.plain;
    case "load_failed":
      return { code: "unavailable", message: "The site couldn't be reached from the browser.", hint: "Check the address, or try again in a moment." };
    case "budget":
      return { code: "unavailable", message: "The page didn't finish loading in the browser in time.", hint: instead };
    default:
      return { code: "unavailable", message: "The browser couldn't read the page just now.", hint: instead };
  }
}

// A refusal ended the work with one try, and the reply said so without any other route. The hint names the cheap one.
const REFUSED_TRY_ELSEWHERE =
  "Try one other route before you answer: sylo web search for another page that carries it, or sylo task start --browser for this page. Then say it refused and what else you tried.";

/** A site that answers a plain fetch with a refusal or a server error is acted on by a browser task, which goes on in their Chrome if its own browser fails. */
function taskHint(page: Pick<FetchResult, "status" | "url">, advice: boolean): string | undefined {
  const refused = page.status === 403 || page.status === 429 || page.status >= 500;
  return advice && refused ? `To act on this site, a task does it in a browser: sylo task start --url ${page.url}.` : undefined;
}

/** `advice`: the model's own reads, whose refusals say where to go next; a read made for the feed states the fact alone. */
function statusError(page: Pick<FetchResult, "status" | "url">, advice: boolean): void {
  const { status } = page;
  if (status >= 200 && status < 300) {
    return;
  }
  if (status === 404 || status === 410) {
    throw new CommandError({ code: "not_found", message: `The site has no page at that address (${status}).` });
  }
  const task = taskHint(page, advice);
  if (status === 401 || status === 403) {
    const message = `The site refused to show the page (${status}).`;
    const hint = [advice ? REFUSED_TRY_ELSEWHERE : undefined, task].filter((words) => words !== undefined).join(" ");
    throw new CommandError({ code: "not_allowed", message, ...(hint === "" ? {} : { hint }) });
  }
  if (status === 429) {
    throw new CommandError({
      code: "limit_reached",
      message: "The site is limiting requests (429).",
      hint: `Try again later, or another site.${task === undefined ? "" : ` ${task}`}`,
    });
  }
  throw new CommandError({
    code: "unavailable",
    message: `The site answered with status ${status} instead of the page.`,
    ...(task === undefined ? {} : { hint: task }),
  });
}

function decodeBody(page: FetchResult): string {
  const label = charsetOf(page.contentType);
  let decoder: TextDecoder;
  try {
    decoder = new TextDecoder(label);
  } catch {
    // A charset this runtime can't decode: UTF-8 shows most of a Latin page, with U+FFFD in place of what it can't read.
    decoder = new TextDecoder();
  }
  return decoder.decode(page.body);
}

/** Text shorter than this, on a page with a script, is an app's empty shell: the shells sampled read as 0 to 18 characters. */
const SHELL_TEXT = 40;
/** Text this long is the page's own, whatever its scripts add: the shells sampled with more than a few words read as 140 to 300 characters. */
const SHORT_TEXT = 1000;

/**
 * Whether a fetched HTML page shows its text only once its scripts run, so the plain fetch read an empty shell, told by its markup alone: a script
 * and next to no text, or a short text beside a noscript that holds words or a script's empty mount node. Never a page whose text the plain fetch read well.
 */
export function needsBrowser(content: Readable, body: string): boolean {
  if (content.text.length >= SHORT_TEXT) {
    return false;
  }
  const marks = scriptMarks(body);
  return marks.noscriptText || (marks.scripts > 0 && (content.text.length < SHELL_TEXT || marks.emptyMount));
}
