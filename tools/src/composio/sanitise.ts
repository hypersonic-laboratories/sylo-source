// Turns a tool's real answer into one fit to commit: every id, name, address, link and text replaced by a stable stand-in of the same shape,
// so the mappers read it as they would the real one. Each member is replaced by what its name says it holds; a string under a name this
// file doesn't know, or an original value still found in the result, refuses the whole answer rather than guess: nothing is written then.
import { createHmac, randomBytes } from "node:crypto";
import { isRecord } from "./api.ts";

/** Why an answer can't be committed, and where in it: the path names members only by names this file accepts, never content. */
export class Unsanitisable extends Error {
  override readonly name = "Unsanitisable";
  readonly at: string;

  constructor(at: string, why: string) {
    super(`${at}: ${why}`);
    this.at = at;
  }
}

type Kind = "id" | "enum" | "date" | "digits" | "text" | "person" | "email" | "url" | "path" | "range" | "cell";

const IDS = new Set([
  "id",
  "ids",
  "node_id",
  "sha",
  "etag",
  "eTag",
  "cTag",
  "@odata.etag",
  "cursor",
  "next_cursor",
  "nextPageToken",
  "rev",
  "content_hash",
  "parent",
  "parents",
]);
const ENUMS = new Set([
  "object",
  "kind",
  "type",
  ".tag",
  "mimeType",
  "mime_type",
  "state",
  "status",
  "majorDimension",
  "visibility",
  "role",
  "color",
  "view_style",
  "language",
  "timeZone",
  "time_zone",
  "timezone",
  "locale",
  "author_association",
  "state_reason",
  "fileExtension",
  "file_extension",
  "resource_type",
  "valueRenderOption",
  "key",
  "lang",
  "user_view_type",
  "spaces",
  "sortBy",
  "sortOrder",
  "viewType",
  "driveType",
  "scope",
]);
const DIGITS = new Set(["size", "version", "position", "quotaBytesUsed"]);
const TEXTS = new Set([
  "title",
  "name",
  "content",
  "description",
  "body",
  "markdown",
  "plain_text",
  "text",
  "notes",
  "summary",
  "snippet",
  "string",
  "label",
  "labels",
  "full_name",
  "display_name",
  "displayName",
  "given_name",
  "family_name",
  "givenName",
  "surname",
  "subject",
  "message",
  "comment",
  "default_branch",
  "bio",
  "company",
  "location",
  "headline",
  "preview",
  "caption",
  "alias",
  "filter",
  "query",
  "topics",
  "emoji",
  "originalFilename",
]);
const PEOPLE = new Set(["login", "username", "user_name"]);
const EMAILS = new Set(["email", "emailAddress", "email_address", "mail", "userPrincipalName", "upn"]);
const PATHS = new Set(["path", "path_display", "path_lower", "parent_path"]);
const RANGES = new Set(["range", "tableRange", "updatedRange"]);
const URL_NAMES = new Set(["self", "html", "permalink", "homepage", "@odata.context"]);
const CELLS = new Set(["values"]);
/** Members whose own names are the person's words (a Notion page's properties): renamed, but for these. */
const NAMED_BY_PERSON = new Set(["properties"]);
const KEPT_PROPERTY_NAMES = new Set(["title", "Name"]);

/** Hosts a link may keep; any other becomes example.com. Their paths are rewritten all the same. */
const HOSTS = new Set([
  "www.notion.so",
  "notion.so",
  "github.com",
  "api.github.com",
  "docs.google.com",
  "drive.google.com",
  "www.googleapis.com",
  "tasks.googleapis.com",
  "sheets.googleapis.com",
  "onedrive.live.com",
  "graph.microsoft.com",
  "www.dropbox.com",
  "dropbox.com",
  "app.todoist.com",
  "todoist.com",
]);
/** Path segments that are an API's or a site's own words, kept in links; any other segment is rewritten. */
const SEGMENTS = new Set([
  "api",
  "app",
  "v1",
  "v1.0",
  "v2",
  "v3",
  "repos",
  "users",
  "orgs",
  "issues",
  "pull",
  "pulls",
  "comments",
  "labels",
  "events",
  "document",
  "documents",
  "spreadsheets",
  "presentation",
  "d",
  "edit",
  "view",
  "file",
  "files",
  "folders",
  "drive",
  "drives",
  "items",
  "root",
  "children",
  "me",
  "u",
  "0",
  "lists",
  "tasks",
  "task",
  "project",
  "projects",
  "home",
  "s",
  "scl",
  "fi",
  "fo",
  "$metadata",
]);
/** A due date's words that say nothing of the person, kept as they are. */
const DUE_WORDS = /^(?:today|tomorrow|yesterday|no date|every (?:day|week|month|year|weekday|morning|evening)|next week)$/i;

const KEY = /^[A-Za-z0-9_.$@+-][A-Za-z0-9_.$@:+/-]{0,63}$/;
const ENUM_VALUE = /^[A-Za-z0-9_.#/+: -]{0,100}$/;
const DATE_VALUE = /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/;
const DATE_NAME = /(?:[tT]ime|_at|At|[dD]ate|^updated$|^created$|^completed$|^due$|[mM]odified)$/;
const ID_NAME = /(?:_id|Id|_ids|Ids|ID|_uid|Hash|Checksum)$/;
const URL_NAME = /(?:urls?|Urls?|URLs?|links?|Links?|href)$/;
const A1 = /^(?:(?:'[^']*'|[^!]*)!)?([A-Z]{0,3}[0-9]*(?::[A-Z]{0,3}[0-9]*)?)$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ID_PREFIX = /^(?:id|rev|ns):/;
/** Originals this short can turn up by chance in a stand-in or a member's name: not looked for in the result. */
const MIN_LEAK = 5;

/**
 * One recording's stand-ins: the same original value always gets the same stand-in, across every answer of the run, so an id a search found
 * is the id a read of it names. Stand-ins of ids are keyed by a secret of the run, so none can be traced back to the original.
 */
export class Sanitiser {
  readonly #secret: Buffer;
  readonly #texts = new Map<string, string>();
  readonly #people = new Map<string, string>();
  readonly #emails = new Map<string, string>();
  readonly #replaced = new Set<string>();
  /** Member names and codes kept as they came. */
  readonly #codes = new Set<string>();

  constructor(secret: Buffer = randomBytes(32)) {
    this.#secret = secret;
  }

  /** `data` with every value replaced as its member's name says, or `Unsanitisable`; checked for any original left in it. */
  answer(data: unknown): unknown {
    const result = this.#value(data, "$", undefined);
    const written = JSON.stringify(result);
    // An original that is also an API's own word here (Notion's title property has the id "title") is no leak of the person's.
    for (const original of this.#replaced) {
      if (original.length >= MIN_LEAK && !SEGMENTS.has(original) && !this.#codes.has(original) && written.includes(original)) {
        throw new Unsanitisable("$", "an original value is still in the result");
      }
    }
    for (const address of written.match(/[^\s"'<>()@]+@[^\s"'<>()@]+/g) ?? []) {
      if (!/^person-[0-9]+@example\.com$/.test(address) && !address.startsWith("@")) {
        throw new Unsanitisable("$", "an email address is still in the result");
      }
    }
    return result;
  }

  /** The stand-in of an id, as an argument a call was made with names it. */
  id(value: string): string {
    return this.#id(value);
  }

  /** The stand-in of a person's login. */
  person(value: string): string {
    return this.#mapped(this.#people, value, (n) => `user-${n}`);
  }

  /** The stand-in of a text. */
  text(value: string): string {
    return this.#text(value);
  }

  /** The stand-in of a path, each of its names as a text. */
  path(value: string): string {
    return this.#path(value, false);
  }

  #value(value: unknown, at: string, key: string | undefined): unknown {
    if (Array.isArray(value)) {
      return value.map((item, index) => this.#value(item, `${at}[${index}]`, key));
    }
    if (isRecord(value)) {
      return this.#record(value, at, key);
    }
    if (typeof value === "number") {
      const kind = key === undefined ? undefined : kindOf(key);
      return kind === "id" || kind === "cell" ? this.#number(value) : value;
    }
    if (typeof value !== "string") {
      return value;
    }
    if (key === undefined) {
      throw new Unsanitisable(at, "a string outside any member");
    }
    return this.#string(value, at, key);
  }

  #record(value: Readonly<Record<string, unknown>>, at: string, key: string | undefined): Record<string, unknown> {
    const renamed = key !== undefined && NAMED_BY_PERSON.has(key);
    // A map of links by name (Drive's exportLinks): every value in it is a link, whatever its name.
    const links = key !== undefined && kindOf(key) === "url";
    const out: Record<string, unknown> = {};
    let property = 0;
    for (const [name, inner] of Object.entries(value)) {
      let kept = name;
      if (renamed && !KEPT_PROPERTY_NAMES.has(name)) {
        property += 1;
        this.#replaced.add(name);
        kept = `Property ${property}`;
      } else if (KEY.test(name)) {
        this.#codes.add(name);
      } else {
        throw new Unsanitisable(at, "a member whose name isn't one an API would use");
      }
      out[kept] = this.#value(inner, `${at}.${kept}`, links ? "url" : name);
    }
    return out;
  }

  #string(value: string, at: string, key: string): string {
    if (value === "") {
      return value;
    }
    const kind = kindOf(key);
    switch (kind) {
      case "enum":
        if (!ENUM_VALUE.test(value) || value.includes("@")) {
          throw new Unsanitisable(at, "a value its member's name says is a code, but isn't one");
        }
        this.#codes.add(value);
        return value;
      case "date":
        if (!DATE_VALUE.test(value)) {
          throw new Unsanitisable(at, "a value its member's name says is a date, but isn't one");
        }
        return value;
      case "digits":
        if (!/^[0-9]{1,20}$/.test(value)) {
          throw new Unsanitisable(at, "a value its member's name says is a number, but isn't one");
        }
        return value;
      case "id":
        return this.#id(value);
      case "text":
        return key === "string" && DUE_WORDS.test(value) ? value : this.#text(value);
      case "person":
        return this.person(value);
      case "email":
        return this.#mapped(this.#emails, value, (n) => `person-${n}@example.com`);
      case "url":
        return this.#url(value);
      case "path":
        return this.#path(value, key === "path_lower");
      case "range":
        return this.#range(value, at);
      case "cell":
        return this.#text(value);
      default:
        throw new Unsanitisable(at, "a string under a member this sanitiser doesn't know: add its name to tools/src/composio/sanitise.ts");
    }
  }

  #text(value: string): string {
    const dot = value.search(/\.[A-Za-z0-9]{1,5}$/);
    const extension = dot < 0 ? "" : value.slice(dot);
    const base = value.slice(0, value.length - extension.length);
    const stand = this.#mapped(this.#texts, base, (n) => `Text ${n}`);
    return `${stand}${extension}`;
  }

  #mapped(map: Map<string, string>, value: string, make: (n: number) => string): string {
    let stand = map.get(value);
    if (stand === undefined) {
      stand = make(map.size + 1);
      map.set(value, stand);
    }
    this.#replaced.add(value);
    return stand;
  }

  /** An id of the same shape: each part between separators mapped alone, hex kept hex, a UUID's version and variant kept. */
  #id(value: string): string {
    const prefix = ID_PREFIX.test(value) ? value.slice(0, value.indexOf(":") + 1) : "";
    const rest = value.slice(prefix.length);
    const uuid = UUID.test(rest);
    const parts = rest.split(/([-_./:!%=+~])/);
    const mapped = parts.map((part, index) => {
      if (index % 2 === 1 || part === "") {
        return part;
      }
      if (uuid && (index === 4 || index === 6)) {
        return part.slice(0, 1) + this.#shape(part.slice(1), `${value}#${index}`, true);
      }
      return this.#shape(part, `${value}#${index}`, /^[0-9a-f]+$/.test(part) || /^[0-9A-F]+$/.test(part));
    });
    this.#replaced.add(rest);
    return prefix + mapped.join("");
  }

  #shape(part: string, salt: string, hex: boolean): string {
    const digest = createHmac("sha256", this.#secret).update(salt).digest();
    let out = "";
    for (let index = 0; index < part.length; index += 1) {
      const char = part.charAt(index);
      const byte = digest[index % digest.length] ?? 0;
      if (hex && /[0-9a-f]/.test(char)) {
        out += (byte % 16).toString(16);
      } else if (hex && /[0-9A-F]/.test(char)) {
        out += (byte % 16).toString(16).toUpperCase();
      } else if (/[0-9]/.test(char)) {
        out += String(byte % 10);
      } else if (/[a-z]/.test(char)) {
        out += String.fromCharCode(97 + (byte % 26));
      } else if (/[A-Z]/.test(char)) {
        out += String.fromCharCode(65 + (byte % 26));
      } else {
        out += char;
      }
    }
    return out;
  }

  #number(value: number): number {
    if (!Number.isFinite(value)) {
      return value;
    }
    const digits = String(Math.trunc(Math.abs(value)));
    const shaped = this.#shape(digits, `n:${digits}`, false).replace(/^0/, "1");
    return Math.sign(value || 1) * Number(shaped);
  }

  /** A web link keeps a known host and its API's own path words; anything else a link member holds (git@, git://) becomes one stand-in. */
  #url(value: string): string {
    let url: URL | undefined;
    try {
      url = new URL(value);
    } catch {
      url = undefined;
    }
    if (url === undefined || (url.protocol !== "https:" && url.protocol !== "http:")) {
      this.#replaced.add(value);
      return `https://example.com/${this.#id(value.replace(/[^A-Za-z0-9]+/g, "-"))}`;
    }
    const host = HOSTS.has(url.hostname) ? url.hostname : "example.com";
    const path = url.pathname
      .split("/")
      .map((segment) => (segment === "" || SEGMENTS.has(segment) ? segment : this.#id(decodeSegment(segment))))
      .join("/");
    this.#replaced.add(value);
    return `https://${host}${path}`;
  }

  #path(value: string, lower: boolean): string {
    const path = value
      .split("/")
      .map((segment) => (segment === "" ? segment : this.#text(segment)))
      .join("/");
    return lower ? path.toLowerCase() : path;
  }

  #range(value: string, at: string): string {
    if (!A1.test(value)) {
      throw new Unsanitisable(at, "a value its member's name says is a range, but isn't one");
    }
    // Cells in A1 notation never hold "!", so what follows the last one is the cells, whatever the sheet's name holds.
    const cells = value.slice(value.lastIndexOf("!") + 1);
    return value.includes("!") ? `Sheet1!${cells}` : cells;
  }
}

function kindOf(key: string): Kind | undefined {
  if (CELLS.has(key)) {
    return "cell";
  }
  if (IDS.has(key) || ID_NAME.test(key)) {
    return "id";
  }
  if (ENUMS.has(key)) {
    return "enum";
  }
  if (DIGITS.has(key)) {
    return "digits";
  }
  if (EMAILS.has(key)) {
    return "email";
  }
  if (PEOPLE.has(key)) {
    return "person";
  }
  if (PATHS.has(key)) {
    return "path";
  }
  if (RANGES.has(key)) {
    return "range";
  }
  if (URL_NAMES.has(key) || URL_NAME.test(key)) {
    return "url";
  }
  if (TEXTS.has(key)) {
    return "text";
  }
  return DATE_NAME.test(key) ? "date" : undefined;
}

function decodeSegment(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}
