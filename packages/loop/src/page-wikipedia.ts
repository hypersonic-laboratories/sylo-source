// A picture for a public page, from Wikipedia: when your Sylo's article pass finds a page about something anyone may look up (a place, an organisation,
// a work, a topic or a concept) with no picture, it asks Wikipedia's page-summary service for the page named by the title and takes its small
// thumbnail, the way a person picks a picture for the page. No model and no web search: one lookup by title, and a match accepted only when it is a
// confident one. Pure code over what the host read; nothing here fetches, stores or logs.
//
// - Which pages (`electPictures`). A page of one of `PICTURE_KINDS`, never a person's, a pet's, the person's own or their Sylo's; whose name is a public
//   one (`isPublicName`: no possessive, no word of the person's own or of family, no identifier, none of the people and pets their notes name); that no
//   left-out topic matches; that holds no picture; and that was not tried lately (`PICTURE_MISS_MS` for a miss, always for a hit).
// - The lookup (`summaryUrl`, `thumbnailUrl`, `infoUrl`). The title alone goes to `en.wikipedia.org`; the picture comes from `upload.wikimedia.org`, at
//   the path the summary named for its thumbnail, which `thumbnailUrl` re-checks (https, a thumbnail path, a JPEG), at a width Wikimedia serves. Nothing of the
//   person, no note and no other page, is in a request; the title is what goes, from the server and never the device.
// - The match (`confidentMatch`). A standard page, not a disambiguation page, whose title is the page's title and whose short description agrees with
//   the page's kind, with a JPEG thumbnail. Else there is no picture and the letter stays.
// - The credit (`creditOf`). Where the picture is from and under which licence, kept with it, for the page's sources.

import { parseAddress } from "@sylo/mepedia/address";
import { WEB_SOURCE_KINDS } from "@sylo/mepedia/article";
import { SYLO_PAGE_ADDRESS } from "@sylo/mepedia/seed";
import { GUIDE_ADDRESSES } from "@sylo/mepedia/seed-guide";
import { leftOutBy, subjectKey } from "@sylo/protocol/client/keeping";
import { MAX_PICTURE_BYTES } from "@sylo/protocol/client/pictures";
import { isYouPage } from "./page-gate.ts";
import { isPublicName } from "./page-public.ts";
import { CREDIT_AUTHOR_MAX, CREDIT_LICENCE_MAX, type PictureCredit } from "./picture-store.ts";
import type { Page } from "./store.ts";

/** The kinds of page given a picture from Wikipedia: subjects anyone may look up. Never a person, a pet, a project or a decision of the person's. */
export const PICTURE_KINDS: readonly string[] = WEB_SOURCE_KINDS;

/** The most pages one pass looks up (a lookup is the summary's request, a hit or a miss): the next pass takes the rest. */
export const PICTURES_A_PASS = 4;
/** How long a page that had no confident match is left alone before it is looked up again. */
export const PICTURE_MISS_MS = 30 * 24 * 60 * 60_000;
/** The whole of one page's lookup (its summary, its picture and its credit) may take this long. */
export const PICTURE_LOOKUP_MS = 6_000;
/** The most bytes of a summary, of a picture and of a credit that are read. A picture is cleaned to 32 768 at most and the cleaner refuses more, so no more is read. */
export const SUMMARY_MAX_BYTES = 64 * 1024;
export const THUMBNAIL_MAX_BYTES = MAX_PICTURE_BYTES;
export const INFO_MAX_BYTES = 64 * 1024;
/** The widths, in pixels, asked of Wikimedia, in turn: 250 is a size it serves and fits the picture's square; 120 when that is too many bytes. */
export const THUMBNAIL_WIDTHS: readonly number[] = Object.freeze([250, 120]);

/** The hosts a lookup may reach, on every hop. */
export const WIKIPEDIA_HOST = "en.wikipedia.org";
export const WIKIMEDIA_HOST = "upload.wikimedia.org";
/** The host the summary names a thumbnail on; never requested, only read. */
const THUMB_HOST = "thumb.wikimedia.org";

/** Whether an address is one a lookup may request: https, one of the two hosts, the default port, no credentials. Asked of every hop, redirects included. */
export function isAllowedAddress(address: string): boolean {
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    return false;
  }
  return (
    url.protocol === "https:" &&
    url.port === "" &&
    url.username === "" &&
    url.password === "" &&
    (url.hostname === WIKIPEDIA_HOST || url.hostname === WIKIMEDIA_HOST)
  );
}

/** A page to look a picture up for. Content: `title`. */
export interface PictureCandidate {
  readonly page: { readonly id: string; readonly version: number };
  readonly title: string;
  /** One of `PICTURE_KINDS`. */
  readonly kind: string;
}

/**
 * The pages about the product itself, which are concepts and so look like public ones: your Sylo's page and the two every Mepedia starts with (what a
 * Sylo is, and what a pod is). Your Sylo has its own picture, and the others are ours to write, so none is looked up.
 */
const OWN_ADDRESSES: readonly string[] = Object.freeze([SYLO_PAGE_ADDRESS, ...GUIDE_ADDRESSES]);

/**
 * The pages to look a picture up for, from every page kept, under the left-out topics `leaveOut`: those that may be, hold no picture
 * (`held`, the pages' keys) and were not `tried`. The most recently changed first.
 */
export function electPictures(
  pages: readonly Page[],
  leaveOut: readonly string[],
  held: ReadonlySet<string>,
  tried: ReadonlySet<string>,
  beings: readonly string[],
): PictureCandidate[] {
  return pages
    .filter((page) => {
      const kind = parseAddress(page.address)?.type;
      return (
        kind !== undefined &&
        PICTURE_KINDS.includes(kind) &&
        !isYouPage(page) &&
        !OWN_ADDRESSES.includes(page.address) &&
        !held.has(page.id) &&
        !tried.has(page.id) &&
        !leftOutBy(leaveOut, [page.title]) &&
        isPublicName(page.title, beings)
      );
    })
    .toSorted((one, other) => other.at - one.at || (one.id < other.id ? -1 : 1))
    .map((page) => ({ page: { id: page.id, version: page.version }, title: page.title, kind: parseAddress(page.address)?.type ?? "" }));
}

/** The address of a title's summary: spaces are underscores, the rest percent-encoded. undefined for a title with nothing to look up. */
export function summaryUrl(title: string): string | undefined {
  const plain = title.replace(/\s+/gu, " ").trim();
  return plain === "" || plain.length > 120
    ? undefined
    : `https://${WIKIPEDIA_HOST}/api/rest_v1/page/summary/${encodeURIComponent(plain.replaceAll(" ", "_"))}`;
}

// ── The match ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

/** What the short description of a page of each kind says: the words that make a page of the kind. A kind with no words (a topic, a concept) is held to the person test and a being's words. */
const KIND_WORDS: Readonly<Record<string, RegExp>> = Object.freeze({
  place:
    /\b(?:city|town|village|hamlet|capital|country|nation|region|province|state|county|district|municipality|commune|borough|island|archipelago|peninsula|mountain|mountains|volcano|valley|river|lake|sea|ocean|bay|beach|coast|desert|forest|park|garden|square|street|avenue|neighbou?rhood|suburb|locality|settlement|territory|prefecture|canton|parish|landmark|castle|palace|temple|cathedral|church|mosque|monastery|bridge|tower|stadium|museum|airport|station|harbou?r|port|resort|campus|building|skyscraper|site|reserve|metropolis|metropolitan|unincorporated|community|continent|plateau|cape|strait|canyon|glacier|waterfall|cave|island nation|sovereign)\b/iu,
  org: /\b(?:company|corporation|business|brand|manufacturer|retailer|firm|enterprise|conglomerate|bank|airline|startup|organi[sz]ation|association|society|foundation|charity|institution|institute|agency|department|ministry|government|party|union|league|federation|committee|council|university|college|school|academy|hospital|club|team|band|group|ensemble|orchestra|choir|label|studio|publisher|newspaper|network|broadcaster|chain|restaurant|brewery|distillery|winery|cooperative|collective|consortium|alliance|movement|force|army|navy|police|service|laboratory|observatory|museum|library|church|order|fraternity|sorority|cartel|syndicate|duo|trio|quartet|boy band|girl group|rock band|pop group)\b/iu,
  work: /\b(?:film|movie|series|show|novel|book|poem|play|album|song|single|ep|opera|musical|painting|sculpture|artwork|game|video game|comic|manga|anime|short story|story|essay|documentary|sitcom|miniseries|trilogy|symphony|concerto|sonata|composition|mixtape|soundtrack|podcast|magazine|periodical|textbook|memoir|biography|screenplay|photograph|mural|installation|fresco|application|app|software|programme|program|website|operating system|encyclopedia|dictionary|treatise|manuscript|scripture|television|tv)\b/iu,
});

/**
 * What a short description of a person says, of any page: a birth or a death, a role only a person has. Words that a place, an organisation or a work
 * uses of itself ("host city", "media player", "general store", "boy band", "fan fiction") are not here, so these are refused for every kind.
 */
const PERSON_ROLES =
  // biome-ignore lint/security/noSecrets: a list of words, not a secret.
  "born|died|actor|actress|singer|songwriter|rapper|musician|composer|pianist|guitarist|drummer|footballer|athlete|boxer|wrestler|politician|president|prime minister|minister|senator|governor|mayor|king|queen|prince|princess|emperor|monarch|writer|author|poet|novelist|playwright|journalist|painter|sculptor|photographer|director|producer|screenwriter|comedian|presenter|businessman|businesswoman|entrepreneur|investor|lawyer|judge|physician|doctor|scientist|physicist|chemist|biologist|mathematician|philosopher|economist|historian|professor|engineer|inventor|astronaut|soldier|admiral|activist|saint|bishop|pope|priest|monk|prophet|patriarch|apostle|youtuber|streamer|influencer|chef|cyclist|swimmer|runner|skier|golfer|racing driver|cricketer|television host|talk show host|tv host|radio host|head|leader|archbishop|cardinal|chairman|chairwoman|chairperson|founder|cofounder|co-founder|executive|ceo|personality|conservationist|philanthropist|socialite|spokesperson|diplomat|ambassador|commissioner|chancellor|premier|dictator|tsar|sultan|caliph|pharaoh|duke|duchess|baron|countess";
const PERSON_ROLE = new RegExp(`\\b(?:${PERSON_ROLES})\\b`, "iu");
/** A birth or a death in the way Wikipedia writes it: "(born 1956)", "(b. 1956)", "(d. 2020)", "1956 births", "1956 deaths". */
const PERSON_DATES = /\((?:born|b\.|d\.|died)\s+[^)]{0,40}\d{3,4}[^)]{0,40}\)|\b\d{3,4}\s+(?:births|deaths)\b/iu;
/** A lifespan, "(1960-2020)" (a hyphen, an en dash or an em dash): a person's; but a band's or a series' run too ("rock band (1960-1970)"). */
const LIFESPAN = /\(\s*\d{3,4}\s*[–—-]\s*\d{3,4}\s*\)/u;
/** A run of years that follows a noun for a group or a work, which has years and not a life. Any kind may have one: your Sylo may file a band as an interest. */
const RUN_OF =
  /\b(?:band|group|duo|trio|quartet|ensemble|orchestra|choir|series|show|sitcom|drama|film|miniseries|programme|program|company|club|team|league|party|magazine|newspaper|label|game|comic|movement|album|festival|tour|era|dynasty|empire|kingdom)\s*\(\s*\d{3,4}\s*[–—-]\s*\d{3,4}\s*\)/iu;
/** What a page of a kind with no words (a topic, a concept) is refused for as well: what only a person, a pet or a character is called. */
const BEING_WORDS =
  /\b(?:player|host|model|general|officer|man|woman|boy|girl|person|people|surname|given name|family name|name|character|fictional|pet|dog|cat|horse|breed)\b/iu;

/** Whether a short description agrees with the page's kind and is no person's: the person test is made for every kind. */
function agrees(description: string, kind: string): boolean {
  const words = KIND_WORDS[kind];
  return !isPersonal(description) && (words === undefined ? !BEING_WORDS.test(description) : words.test(description));
}

/** Whether a short description is a person's, by the person test every kind is held to. */
function isPersonal(description: string): boolean {
  return PERSON_ROLE.test(description) || PERSON_DATES.test(description) || (LIFESPAN.test(description) && !RUN_OF.test(description));
}

const DISAMBIGUATION = /\b(?:disambiguation|topics? referred to|may refer to|list of|index of)\b/iu;

/** A title as two spellings of one name are told apart: the subject key, a leading "the" and every mark but letters and digits taken out. */
export function titleKey(title: string): string {
  return subjectKey(title)
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .replace(/^the /u, "")
    .trim();
}

/** The part of a summary a match is made from, as the host read it from the service's answer. */
export interface Summary {
  readonly type?: unknown;
  readonly title?: unknown;
  readonly description?: unknown;
  readonly thumbnail?: { readonly source?: unknown } | null;
  readonly content_urls?: { readonly desktop?: { readonly page?: unknown } | null } | null;
}

/** A match that is confident: the Wikipedia page it is, and the address of its thumbnail as served. */
export interface WikipediaMatch {
  /** The article's address, `https://en.wikipedia.org/wiki/…`. */
  readonly page: string;
  /** The article's title as the summary gave it. */
  readonly title: string;
  /** The thumbnail's address, a JPEG at a width Wikimedia serves, with the file's name. */
  readonly thumbnail: string;
  readonly file: string;
}

/** A thumbnail path: `/wikipedia/commons/thumb/a/ab/Name.jpg/NNNpx-Name.jpg` (or `/wikipedia/en/`), a JPEG, nothing after. */
const THUMBNAIL = /^\/wikipedia\/(?:commons|en)\/thumb\/[0-9a-f]\/[0-9a-f]{2}\/([^/?#]{1,200}\.(?:jpe?g|JPE?G))\/([0-9]{1,4})px-([^/?#]{1,200})$/u;
/** The path of a file itself, with nothing scaled: `/wikipedia/en/e/ea/Name.jpg`. */
const UNSCALED = /^\/wikipedia\/(commons|en)\/([0-9a-f])\/([0-9a-f]{2})\/([^/?#]{1,200}\.(?:jpe?g|JPE?G))$/u;
const ARTICLE = /^https:\/\/en\.wikipedia\.org\/wiki\/[^\s?#<>"'`\\[\]|]{1,200}$/u;

/** The address of the same thumbnail at `width` pixels; undefined when `source` is not a JPEG thumbnail on Wikimedia's host that a summary may name. */
export function thumbnailUrl(source: string, width: number): { readonly url: string; readonly file: string } | undefined {
  let url: URL;
  try {
    url = new URL(source);
  } catch {
    return undefined;
  }
  // the summary names its thumbnails on `thumb.wikimedia.org`, with tracking parameters; the same path is served, at any width, from the upload host
  const named = url.hostname === WIKIMEDIA_HOST || url.hostname === THUMB_HOST;
  if (url.protocol !== "https:" || !named || url.port !== "" || url.username !== "" || url.password !== "" || source.includes("#")) {
    return undefined;
  }
  if (!Number.isInteger(width) || width < 1 || width > 4000) {
    return undefined;
  }
  // a file smaller than the summary's thumbnail width is named as the file itself (a single's cover is 300 pixels): the same file at `width` is served from the thumb path
  const whole = url.pathname.match(UNSCALED);
  if (whole !== null) {
    const [, wiki = "", one = "", two = "", file = ""] = whole;
    return { url: `https://${WIKIMEDIA_HOST}/wikipedia/${wiki}/thumb/${one}/${two}/${file}/${width}px-${file}`, file: decodeFile(file) };
  }
  const found = url.pathname.match(THUMBNAIL);
  const [, name = "", , again = ""] = found ?? [];
  if (found === null || name !== again) {
    return undefined;
  }
  return { url: `https://${WIKIMEDIA_HOST}${url.pathname.replace(/\/[0-9]{1,4}px-/u, `/${width}px-`)}`, file: decodeFile(name) };
}

function decodeFile(name: string): string {
  try {
    return decodeURIComponent(name);
  } catch {
    return name;
  }
}

/**
 * The match for a page, or none: a standard page (not a disambiguation page, not without an extract) whose title is the page's title, whose
 * short description agrees with the page's kind and is not a person's, with a JPEG thumbnail and an article address. A guess is no match.
 */
export function confidentMatch(summary: unknown, page: Pick<PictureCandidate, "title" | "kind">): WikipediaMatch | undefined {
  return PICTURE_KINDS.includes(page.kind) ? matchOf(summary, page.title, page.kind) : undefined;
}

/**
 * The match for an article a page names itself as a source: the same checks, but for the short description agreeing with a kind, which the page's
 * citing the article stands for. A person's article is still no match (a being's picture is the person's to give, and a source is not that).
 */
export function citedMatch(summary: unknown, title: string): WikipediaMatch | undefined {
  return matchOf(summary, title, undefined);
}

function matchOf(summary: unknown, title: string, kind: string | undefined): WikipediaMatch | undefined {
  if (typeof summary !== "object" || summary === null) {
    return undefined;
  }
  const { type, title: found, description, thumbnail, content_urls: urls } = summary as Summary;
  if (type !== "standard" || typeof found !== "string" || typeof description !== "string" || description === "" || description.length > 400) {
    return undefined;
  }
  if (titleKey(found) !== titleKey(title) || titleKey(found) === "" || DISAMBIGUATION.test(description) || DISAMBIGUATION.test(found)) {
    return undefined;
  }
  if (kind === undefined ? isPersonal(description) : !agrees(description, kind)) {
    return undefined;
  }
  const source = thumbnail !== null && typeof thumbnail === "object" ? thumbnail.source : undefined;
  const article = urls?.desktop?.page;
  if (typeof source !== "string" || typeof article !== "string" || !ARTICLE.test(article)) {
    return undefined;
  }
  const first = thumbnailUrl(source, THUMBNAIL_WIDTHS[0] ?? 250);
  return first === undefined ? undefined : { page: article, title: found, thumbnail: source, file: first.file };
}

/** The namespaces of the wiki whose pages are no article. */
const NOT_ARTICLE = /^(?:Special|File|Category|Talk|Template|Help|Wikipedia|Portal|User|Draft|Media|Module|MediaWiki)(?:[ _]talk)?:/iu;

/**
 * The title of the English Wikipedia article an address names (`https://en.wikipedia.org/wiki/Semi-Charmed_Life`), as the service is asked for it;
 * undefined for any other address, host, port or namespace, or a title that can't be asked about alone.
 */
export function citedArticleTitle(address: string): string | undefined {
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    return undefined;
  }
  if (
    url.protocol !== "https:" ||
    url.hostname !== WIKIPEDIA_HOST ||
    url.port !== "" ||
    url.username !== "" ||
    url.password !== "" ||
    !url.pathname.startsWith("/wiki/")
  ) {
    return undefined;
  }
  let title: string;
  try {
    title = decodeURIComponent(url.pathname.slice("/wiki/".length)).replaceAll("_", " ").trim();
  } catch {
    return undefined;
  }
  return title === "" || title.length > 120 || NOT_ARTICLE.test(title) || !PLAIN_TITLE.test(title) ? undefined : title;
}

// ── The categories ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

/** A title that can be asked about alone: none of what separates titles in the service's query, or can't be in a title, and no control character. */
const PLAIN_TITLE = /^[^\p{Cc}\p{Cf}|#<>[\]{}]{1,120}$/u;
/** The categories that make a page a person's: the living (and those who may be), the missing, a birth or a death in any year, decade, century or millennium, and a year not known. */
const PERSON_CATEGORY =
  /^Category:(?:Living people|Possibly living people|Missing people|\d{1,4}s?(?: BC)? (?:births|deaths)|\d{1,2}(?:st|nd|rd|th)-(?:century|millennium)(?: BC)? (?:births|deaths)|(?:Year|Date) of (?:birth|death) (?:missing|unknown|uncertain)(?: \(living people\))?)$/iu;

/** The address of an article's categories, from the service Wikipedia's own pages ask: the title alone. undefined for a title that can't be asked about alone. */
export function categoriesUrl(title: string): string | undefined {
  const plain = title.replace(/\s+/gu, " ").trim();
  if (!PLAIN_TITLE.test(plain)) {
    return undefined;
  }
  const query = [
    "action=query",
    `titles=${encodeURIComponent(plain.replaceAll(" ", "_"))}`,
    "prop=categories",
    "cllimit=max",
    "format=json",
    "formatversion=2",
  ];
  return `https://${WIKIPEDIA_HOST}/w/api.php?${query.join("&")}`;
}

/** A title as the service gives it back: underscores are spaces, white space is one space, the first letter a capital. */
function normalTitle(title: string): string {
  const plain = title.replace(/[\s_]+/gu, " ").trim();
  return `${plain.charAt(0).toUpperCase()}${plain.slice(1)}`;
}

/**
 * Whether the service's answer for an article's categories says it is a person's: `person` when it is in a category only a person's page is in
 * (a living person, or any year's births or deaths), `not` when the answer is for this article, whole, and has none, and `unsure` for any answer
 * that can't be told: the wrong page, a page the service has not got, an answer cut short (more categories than were read), or one of a shape not known.
 * Only `not` is a page that may be given a picture.
 */
export function personByCategories(info: unknown, title: string): "person" | "not" | "unsure" {
  const answer = info as { query?: { pages?: unknown }; continue?: unknown } | null;
  const pages = answer?.query?.pages;
  if (answer === null || typeof answer !== "object" || answer.continue !== undefined || !Array.isArray(pages) || pages.length !== 1) {
    return "unsure";
  }
  const found = pages[0] as { title?: unknown; missing?: unknown; invalid?: unknown; special?: unknown; categories?: unknown } | null;
  if (
    typeof found?.title !== "string" ||
    normalTitle(found.title) !== normalTitle(title) ||
    found.missing !== undefined ||
    found.invalid !== undefined ||
    found.special !== undefined
  ) {
    return "unsure";
  }
  if (found.categories === undefined) {
    return "not";
  }
  if (!Array.isArray(found.categories)) {
    return "unsure";
  }
  const named = found.categories.map((one) =>
    typeof (one as { title?: unknown } | null)?.title === "string" ? String((one as { title: string }).title) : undefined,
  );
  if (named.includes(undefined)) {
    return "unsure";
  }
  return named.some((category) => category !== undefined && PERSON_CATEGORY.test(category)) ? "person" : "not";
}

// ── The credit ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

/** The address of the file's licence and author, from the service Wikipedia's own pages ask: the file's name, nothing else, `File:` in front. */
export function infoUrl(file: string): string | undefined {
  const name = file.replace(/\s+/gu, "_");
  // `|` separates titles in the service's `titles=`, and the rest can't be in a file's name: a name with any is asked about no file
  if (name === "" || name.length > 200 || /[\p{Cc}\p{Cf}|#<>[\]{}]/u.test(name)) {
    return undefined;
  }
  const query = [
    "action=query",
    `titles=${encodeURIComponent(`File:${name}`)}`,
    "prop=imageinfo",
    "iiprop=extmetadata",
    // biome-ignore lint/security/noSecrets: the names of two metadata fields, not a secret.
    `iiextmetadatafilter=${encodeURIComponent("LicenseShortName|Artist")}`,
    "format=json",
    "formatversion=2",
  ].join("&");
  return `https://${WIKIPEDIA_HOST}/w/api.php?${query}`;
}

/** Markup and white space taken out of a value the file's page gave, cut to `most` code points; empty when nothing plain is left. */
function plainText(value: unknown, most: number): string {
  if (typeof value !== "string") {
    return "";
  }
  const plain = value
    .replace(/<[^>]*>/gu, " ")
    .replace(/&(?:amp|lt|gt|quot|#39|#x27|nbsp);/gu, " ")
    .replace(/[\p{Cc}\p{Cf}\u2028\u2029|"<>[\]]/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
  return Array.from(plain).slice(0, most).join("").trim();
}

/** A file's title as the service gives it back: underscores are spaces, white space is one space, the first letter a capital. */
function fileTitle(name: string): string {
  const plain = name
    .replace(/^File:/iu, "")
    .replace(/[\s_]+/gu, " ")
    .trim();
  return `File:${plain.charAt(0).toUpperCase()}${plain.slice(1)}`;
}

/**
 * The credit for a picture from the file's page: its licence is required (a picture with none named is not taken), its author kept when named. The
 * page answered must be the file's own: a title that is not the file's is no credit for this picture.
 */
export function creditOf(info: unknown, match: Pick<WikipediaMatch, "page" | "file">): PictureCredit | undefined {
  const pages = (info as { query?: { pages?: unknown } } | null)?.query?.pages;
  const found =
    Array.isArray(pages) && pages.length === 1
      ? (pages[0] as { title?: unknown; imageinfo?: { extmetadata?: Record<string, { value?: unknown } | undefined> }[] })
      : undefined;
  if (typeof found?.title !== "string" || !/^File:/iu.test(found.title) || fileTitle(found.title) !== fileTitle(match.file)) {
    return undefined;
  }
  const metadata = found.imageinfo?.[0]?.extmetadata;
  const licence = plainText(metadata?.LicenseShortName?.value, CREDIT_LICENCE_MAX);
  if (licence === "") {
    return undefined;
  }
  const author = plainText(metadata?.Artist?.value, CREDIT_AUTHOR_MAX);
  return { page: match.page, licence, ...(author === "" ? {} : { author }) };
}
