// What kind of page a sign-in errand is looking at, by its content and its host, never by its path alone. Pure: an observation in, one fixed kind out.
// Page text only classifies. It never picks the site, the way in or the account: `signin-errand.ts` decides what a kind means.

import { accountRowAddress, isIdentityHost } from "@sylo/protocol/box/identity-pages";
import { FIELD_ROLES, type Observation, type ObservedNode } from "@sylo/protocol/box/observation";
import { siteOfHost } from "@sylo/protocol/box/registrable-domain";

/** The kinds of page, the same words the record writes (`LINE_SETS.page.kind`). */
export const PAGE_KINDS = [
  "site_signed_in_cues",
  "site_entry",
  "site_fields",
  "site_link_sent",
  "site_other",
  "chooser",
  "consent",
  "identifier",
  "password",
  "loading",
  "check",
  "other",
] as const;
export type PageKind = (typeof PAGE_KINDS)[number];

/** The kinds a field of a sign-in page can be, in the order the box's own classification is tried. */
export type FieldKind = "password" | "code" | "identifier";
export const KIND_ORDER: readonly FieldKind[] = Object.freeze(["password", "code", "identifier"] as const);

export interface FieldCandidate {
  readonly node: ObservedNode;
  readonly kind: FieldKind | undefined;
}

export const nameOf = (node: ObservedNode): string => (node.name ?? "").trim();

/** The page says a sign-in link (or code) was emailed. */
export const LINK_SENT =
  /(?:sent|emailed|mailed) (?:you |it )?(?:a |an |the )?(?:sign[- ]?in |login |log[- ]?in |magic |verification )?link|check your (?:e-?mail|inbox)|click the link/iu;
/** A control or words that only a signed-in page shows. */
export const SIGNED_IN_CUE = /^(?:sign|log)[ -]?out\b|\blog ?out\b|\bsign[ -]?out\b/iu;
/** The site's own sign-in entry, by the control's whole name; never another company's ("Continue with Google" does not start with these words). */
export const ENTRY_WORDS = /^(?:sign[ -]?in|log[ -]?in|sign[ -]?up or log[ -]?in)\b/iu;
const CONTINUE_WORDS = /^(?:continue|allow)\b/iu;

/** The kind the box's own marks give a field of the page. */
export function fieldKindOf(node: ObservedNode): FieldKind | undefined {
  if (node.role === "password" || node.states.includes("fills-password")) {
    return "password";
  }
  if (node.states.includes("fills-code")) {
    return "code";
  }
  return node.states.includes("fills-username") ? "identifier" : undefined;
}

/** The fields to try on a page, the box's marks in order (password-class, code, identifier); a box that marks none gets its text fields in page order. */
export function fieldCandidates(observation: Observation, submitted: boolean): FieldCandidate[] {
  const fields = observation.nodes.filter(
    (node) => node.ref !== undefined && FIELD_ROLES.has(node.role) && !node.states.includes("disabled") && !node.states.includes("readonly"),
  );
  const marked = fields.flatMap((node) => {
    const kind = fieldKindOf(node);
    return kind === undefined ? [] : [{ node, kind }];
  });
  if (marked.length > 0) {
    return KIND_ORDER.flatMap((kind) => marked.filter((each) => each.kind === kind));
  }
  // (after a submit, a page that marks no field is not a sign-in page any more: its search box is none to try)
  return submitted ? [] : fields.filter((node) => node.role === "textbox" || node.role === "searchbox").map((node) => ({ node, kind: undefined }));
}

/** A button or link of the page whose name starts with `words`. */
export const presses = (node: ObservedNode, words: RegExp): boolean => (node.role === "button" || node.role === "link") && words.test(nameOf(node));

/**
 * A path that names an account list ("accountchooser", "oauthchooseaccount", "account-picker"). It never makes a page a chooser (rows do); it only says that a page with no row
 * yet is a chooser still drawing, so a field it shows meanwhile is not a sign-in field.
 */
const CHOOSER_WORDS = /account-?(?:chooser|picker)|choose-?account/iu;

/**
 * Whether the page is at a sign-in host of an identity provider (Google, Apple or Microsoft, by host and nothing in its path): the pages the errand treats as the provider's stage. A site's own
 * `/oauth/authorize` page is not one, so a page of another site cannot take the errand's provider stage by its path or its query.
 */
export function atProviderHost(address: string): boolean {
  return URL.canParse(address) && isIdentityHost(new URL(address).hostname);
}

/** The site of an address (its registrable domain, or the bare address of a shared host), or the host when there is none; undefined for an address that does not read. */
export function siteOf(address: string): string | undefined {
  if (!URL.canParse(address)) {
    return undefined;
  }
  const { hostname } = new URL(address);
  return siteOfHost(hostname) ?? hostname;
}

export interface PageKindOptions {
  /** The page's standing against the task (`standingOf`): a check for people is a `check`, a page with nothing on it yet is `loading`. */
  readonly standing?: "check" | "blank" | "block" | undefined;
  /** The attempt already submitted something (a page that marks no field then has none to try). */
  readonly submitted?: boolean;
}

/** At an identity provider's host: account rows make a chooser whatever the path, else its field or its Continue or Allow control says what it is. */
function providerKind(page: Observation, fields: readonly FieldCandidate[]): PageKind {
  const rows = page.nodes.filter((node) => accountRowAddress(node.role, node.name) !== undefined).length;
  const continues = page.nodes.some((node) => presses(node, CONTINUE_WORDS));
  // (a consent page that names the signed-in account holds one row and a Continue: that is no list to pick from; two or more rows are a list whatever else the page holds)
  if (rows > 1 || (rows === 1 && !continues)) {
    return "chooser";
  }
  if (rows === 0 && URL.canParse(page.url) && CHOOSER_WORDS.test(new URL(page.url).pathname)) {
    return "loading";
  }
  if (fields.length > 0) {
    return fields.some((field) => field.kind === "password") ? "password" : "identifier";
  }
  if (continues) {
    return "consent";
  }
  return "other";
}

/** A page of the errand's own site: its fields, its words that a link was sent, its sign-out control, or its sign-in entry. */
function siteKind(page: Observation, fields: readonly FieldCandidate[]): PageKind {
  const words = page.nodes.map(nameOf);
  if (fields.length > 0) {
    return "site_fields";
  }
  if (words.some((word) => LINK_SENT.test(word))) {
    return "site_link_sent";
  }
  if (words.some((word) => SIGNED_IN_CUE.test(word))) {
    return "site_signed_in_cues";
  }
  return page.nodes.some((node) => presses(node, ENTRY_WORDS)) ? "site_entry" : "site_other";
}

/**
 * The kind of `page` for the errand of `errandSite`: a page of an identity provider (a sign-in host of Google, Apple or Microsoft) by its account rows, its fields and its Continue control; a page of the
 * errand's own site by its fields, its words and its controls; any other page `other`. A check for people is `check`; a page that lists nothing is `loading`.
 */
export function pageKind(page: Observation, errandSite: string | undefined, options: PageKindOptions = {}): PageKind {
  if (options.standing === "check") {
    return "check";
  }
  if (options.standing === "blank" || page.nodes.length === 0) {
    return "loading";
  }
  const fields = fieldCandidates(page, options.submitted === true);
  if (atProviderHost(page.url)) {
    return providerKind(page, fields);
  }
  return errandSite === undefined || siteOf(page.url) === errandSite ? siteKind(page, fields) : "other";
}
