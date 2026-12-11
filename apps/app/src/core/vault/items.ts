// Vault items and fills as the values the crypto core takes (crypto objects spec, rules 122, 124 and 126): what the person typed made into an
// item's members, an item the core opened read back, the never-fill test, and a fill's contents for one sign-in request. No keys here: the core
// seals, opens and checks every one of them.
import { isOrigin } from "@sylo/protocol/origin";
import type { FillContents, SignInMethod, VaultItem, VaultItemContents } from "./keys.ts";

/** The vault security version this version reads and writes under (rule 120). */
export const SECURITY_VERSION = 1;
/** How long a fill may be used after the device sealed it: the most rule 126 allows (provisional). */
export const FILL_MS = 600_000;
/** The most origins a login names (rule 122). */
const MAX_ORIGINS = 16;
const MAX_USERNAME = 1024;
const MAX_PASSWORD = 1024;
const MAX_PROVIDER = 40;
const MAX_TITLE = 200;
const MAX_NOTE = 10_000;
const MAX_CODE = 64;
// Rule 122: no C0 or C1 control character (U+0000 to U+001F and U+007F to U+009F, Unicode's Cc), and a note may hold U+000A alone of them.
const CONTROL = /\p{Cc}/u;
const NOTE_CONTROL = /(?!\n)\p{Cc}/u;

/** What the person gives for a login: where it fills, and what it holds. */
export interface LoginFields {
  readonly origins: readonly string[];
  readonly username?: string;
  /** Absent for a site with no password: a login holds a username, a password or both (rule 122). */
  readonly password?: string;
  /** How the person signs in there; absent, as it was before this existed (a password login). */
  readonly method?: SignInMethod;
  /** Who the account is with, only for `social`. */
  readonly provider?: string;
  readonly title?: string;
  readonly note?: string;
}

/** The methods a person picks from, in the order a screen lists them. */
export const SIGN_IN_METHODS: readonly SignInMethod[] = ["social", "email", "passkey"];

/** A login as the core opened it: every member, the password among them, held only for the moment it is used. */
export interface OpenedLogin extends LoginFields {
  readonly kind: "login";
  readonly id: string;
  readonly version: number;
  readonly at: number;
}

/** A site the person never wants filled (rule 122): a host, which also covers its subdomains. */
export interface OpenedNeverFill {
  readonly kind: "never-fill";
  readonly id: string;
  readonly version: number;
  readonly at: number;
  readonly host: string;
}

export type OpenedItem = OpenedLogin | OpenedNeverFill;

function codePoints(text: string): number {
  return [...text].length;
}

/** Text of 1 to `max` code points with no control character (rule 122). */
export function isItemText(text: string, max: number): boolean {
  return text.length > 0 && codePoints(text) <= max && !CONTROL.test(text);
}

function isNote(text: string): boolean {
  return text.length > 0 && codePoints(text) <= MAX_NOTE && !NOTE_CONTROL.test(text);
}

/** Whether a password, a username, a title or a code is one an item or a fill may hold. */
export const fits = {
  username: (text: string) => isItemText(text, MAX_USERNAME),
  password: (text: string) => isItemText(text, MAX_PASSWORD),
  title: (text: string) => isItemText(text, MAX_TITLE),
  provider: (text: string) => isItemText(text, MAX_PROVIDER),
  code: (text: string) => isItemText(text, MAX_CODE),
} as const;

/**
 * The origin a person means by what they typed for a site (`netflix.com`, `https://www.netflix.com/login`, `http://forum.example.com`), as rule 124
 * writes one: `https://`, the host in lower case without a trailing dot, and its port unless 443 (or an `http` address's 80). An `http` address is
 * taken as `https` of the same host, as an import takes it (crypto objects rule 192, step 3): the box fills only `https`. Undefined for anything
 * else: another scheme, a user name, an IP address, or a host that isn't one (a Unicode name has to be typed as its `xn--` form).
 */
export function originFrom(typed: string): string | undefined {
  let rest = typed.trim().toLowerCase();
  let plain = false;
  if (rest.startsWith("https://")) {
    rest = rest.slice("https://".length);
  } else if (rest.startsWith("http://")) {
    rest = rest.slice("http://".length);
    plain = true;
  } else if (/^[a-z][a-z0-9+.-]*:\/\//.test(rest)) {
    return undefined;
  }
  const end = rest.search(/[/?#]/);
  const authority = end === -1 ? rest : rest.slice(0, end);
  if (authority.includes("@")) {
    return undefined;
  }
  const colon = authority.lastIndexOf(":");
  const host = (colon === -1 ? authority : authority.slice(0, colon)).replace(/\.$/, "");
  const port = colon === -1 ? "" : authority.slice(colon + 1);
  const origin = `https://${host}${port === "" || port === "443" || (plain && port === "80") ? "" : `:${port}`}`;
  return isOrigin(origin) ? origin : undefined;
}

/** An origin's host: what a card names the site by, and what never-fill sites are matched on. */
export function hostOf(origin: string): string {
  const host = origin.slice("https://".length);
  const colon = host.indexOf(":");
  return colon === -1 ? host : host.slice(0, colon);
}

/** The host a person means by what they typed for a site they never want filled, or undefined (as `originFrom`). */
export function hostFrom(typed: string): string | undefined {
  const origin = originFrom(typed);
  return origin === undefined ? undefined : hostOf(origin);
}

/** Whether a never-fill item for `listed` covers `host`: it is that host, or ends with `.` followed by it (rule 122). */
export function covers(listed: string, host: string): boolean {
  return host === listed || host.endsWith(`.${listed}`);
}

/** The members of `members` that are set. */
export function present<T extends object>(members: T): { [K in keyof T]?: Exclude<T[K], undefined> } {
  return Object.fromEntries(Object.entries(members).filter(([, value]) => value !== undefined)) as { [K in keyof T]?: Exclude<T[K], undefined> };
}

/** Whether a login's words each fit their rule (rule 122): the ones it has, and at least a username or a password. */
function wordsFit({ username, password, title, note }: LoginFields): boolean {
  if (username === undefined && password === undefined) {
    return false;
  }
  return (
    (username === undefined || fits.username(username)) &&
    (password === undefined || fits.password(password)) &&
    (title === undefined || fits.title(title)) &&
    (note === undefined || isNote(note))
  );
}

/** Whether a login's way in is one rule 122 allows: a known method, and a provider only for `social`. */
function signInFits({ method, provider }: LoginFields): boolean {
  if (method !== undefined && !SIGN_IN_METHODS.includes(method)) {
    return false;
  }
  return provider === undefined || (method === "social" && fits.provider(provider));
}

/** A login's own members (rule 122), its origins sorted and without repeats, or undefined when one of them breaks its rule. */
export function loginContents(fields: LoginFields): VaultItemContents | undefined {
  const origins = [...new Set(fields.origins)].sort();
  if (origins.length === 0 || origins.length > MAX_ORIGINS || !origins.every(isOrigin) || !wordsFit(fields) || !signInFits(fields)) {
    return undefined;
  }
  const { username, password, method, provider, title, note } = fields;
  return { kind: "login", origins, ...present({ username, password, method, provider, title, note }) };
}

/** A never-fill site's own member (rule 122), or undefined for a host that isn't one. */
export function neverFillContents(host: string): VaultItemContents | undefined {
  return isOrigin(`https://${host}`) ? { kind: "never-fill", host } : undefined;
}

/** An item the core opened (it checked its rules and its address), as the app holds it. */
export function itemOf(item: VaultItem): OpenedItem {
  if (item.kind === "never-fill") {
    return { kind: "never-fill", id: item.item, version: item.version, at: item.at, host: item.host };
  }
  const { username, password, method, provider, title, note } = item;
  return {
    kind: "login",
    id: item.item,
    version: item.version,
    at: item.at,
    origins: item.origins,
    ...(password === null ? {} : { password }),
    ...(method === null ? {} : { method }),
    ...(provider === null ? {} : { provider }),
    ...(username === null ? {} : { username }),
    ...(title === null ? {} : { title }),
    ...(note === null ? {} : { note }),
  };
}

/** What one fill seals (rule 126): for the request's frame origin and page, until `exp`; a login's `item` when it came from the vault. */
export type FillInput =
  | {
      readonly kind: "login";
      readonly origin: string;
      readonly top: string;
      readonly exp: number;
      readonly username?: string;
      /** A login with no password fills its username alone. */
      readonly password?: string;
      readonly item?: string;
    }
  | { readonly kind: "code"; readonly origin: string; readonly top: string; readonly exp: number; readonly code: string };

/** A fill's contents for `seal_fill`: the members but `v`, `type`, `key`, `fill` and `pad`, which the core adds. This version writes one origin. */
export function fillContents(input: FillInput): FillContents {
  const base = { origins: [input.origin], top: input.top, exp: input.exp };
  if (input.kind === "code") {
    return { kind: "code", ...base, code: input.code };
  }
  return {
    kind: "login",
    ...base,
    ...(input.username === undefined ? {} : { username: input.username }),
    ...(input.password === undefined ? {} : { password: input.password }),
    ...(input.item === undefined ? {} : { item: input.item }),
  };
}
