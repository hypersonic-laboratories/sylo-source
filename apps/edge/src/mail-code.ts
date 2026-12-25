// The emailed code for a sign-in's "Fill the emailed code" (connectors spec, rule 34): taken by your Sylo's own code from messages its look
// already read, never by the model. Pure: it fetches, keeps and logs nothing, and its caller seals the code at once (rule 36).
import { codesIn, isCodeMessage, linksIn, restHolds } from "@sylo/cli/mail-strip";
import { sharedApex } from "@sylo/protocol/box/registrable-domain";

/** How long before the submit a message may have arrived: the provider's clock and the server's apart. */
export const MAIL_CODE_BEFORE_MS = 30_000;
/**
 * How long before the submit a message may have arrived for a sign-in link: only the two clocks apart. A link's mail is sent because of the task's own
 * acting call, so one that stood in the inbox before it is no answer to it, and the mail a link was last opened from has fallen out of the window by the
 * time the task asks again (the look waits for a quiet inbox before it opens, and the task acts after).
 */
export const MAIL_LINK_BEFORE_MS = 5_000;
/** How long after the submit the look takes mail. */
export const MAIL_CODE_AFTER_MS = 10 * 60_000;

/** A message the look read, as `sylo mail read` reads it, not stripped. */
export interface LookedMessage {
  /** The one address of its `From` header. */
  readonly from: string;
  /** When the provider received it, in milliseconds since the Unix epoch (Gmail's `internalDate`). */
  readonly received: number;
  /** The provider's own id of it with its connection's, when it has one: two messages of one second from one sender with one subject are still two. */
  readonly id?: string | undefined;
  readonly subject: string;
  readonly text: string;
  /** Whether the provider filed it in spam; such mail counts only when its authentication passes (connectors spec, rule 35). */
  readonly spam?: boolean | undefined;
  /** The provider's own `Authentication-Results` header on it, when it has one. */
  readonly authentication?: string | undefined;
  /** The provider of the mailbox it was read from (`gmail` when absent): whose own header `authentication` is, which says how it is written. */
  readonly provider?: string | undefined;
  /**
   * The anchors (`{ label, target }`, bounded where the connector collected them) of its HTML part, when the connector read the HTML part.
   * Kept apart from `text`, which the look for a code reads; only the look for a link reads them, after the sender filter, and only as lines of the text it judges.
   */
  readonly anchors?: readonly { readonly label: string; readonly target: string }[] | undefined;
  /** Set by no one now and read by no one (a connector's test still names it). */
  readonly htmlOnly?: boolean | undefined;
}

/**
 * How each provider writes its own `Authentication-Results` header, by the provider's id: Gmail names its authentication server first (`mx.google.com`), so a line a
 * sender forged names another; Exchange (Outlook) names none and starts at its first result, and its reader gives the message's first header of the name, which
 * Exchange writes on receipt above any a sender wrote. A provider not here vouches for nothing.
 */
const OWN_AUTHENTICATION: Readonly<Record<string, { readonly server: string } | "first-result">> = Object.freeze({
  gmail: Object.freeze({ server: "mx.google.com" }),
  outlook: "first-result",
});

/**
 * The pieces of an `Authentication-Results` header (RFC 8601) at its top level: split at the `;` that stand outside comments (in parentheses,
 * which nest and take a backslash) and quoted strings, each piece's comments taken out, and its words split at white space outside quotes. As the
 * RFC writes it, the first word of the first piece is the authentication server and every other piece's first word is its `method=result`, the words
 * after it its properties. A `;` or a `dmarc=pass` inside a comment or a quoted value (a sender's own address is copied there) is therefore no result.
 */
function piecesOf(header: string): readonly (readonly string[])[] | undefined {
  const scan: Scan = { pieces: [[""]], depth: 0, quoted: false, at: 0 };
  for (; scan.at < header.length; scan.at += 1) {
    const char = header[scan.at] ?? "";
    if (scan.depth > 0) {
      inComment(scan, char);
    } else if (scan.quoted) {
      inQuote(scan, char, header[scan.at + 1] ?? "");
    } else {
      outside(scan, char);
    }
  }
  if (scan.depth > 0 || scan.quoted) {
    return undefined;
  }
  const pieces = scan.pieces.map((piece) => piece.filter((word) => word !== "").map((word) => word.toLowerCase()));
  return pieces[0]?.[0] === undefined ? undefined : pieces.filter((piece) => piece.length > 0);
}

/** Where `piecesOf` has got to: the pieces (split at `;`) of words, how deep in comments, whether in a quoted string, and the position. */
interface Scan {
  readonly pieces: string[][];
  depth: number;
  quoted: boolean;
  at: number;
}

/** Adds text to the word being written, the last of the last piece. */
function append(scan: Scan, text: string): void {
  const piece = scan.pieces[scan.pieces.length - 1] ?? [];
  piece[piece.length - 1] = (piece[piece.length - 1] ?? "") + text;
}

// Inside a comment: parentheses nest and a backslash takes the next character; nothing of it is kept.
function inComment(scan: Scan, char: string): void {
  if (char === "\\") {
    scan.at += 1;
  } else if (char === "(") {
    scan.depth += 1;
  } else if (char === ")") {
    scan.depth -= 1;
  }
}

// Inside a quoted string: kept, with a backslash taking the next character, until the closing quote.
function inQuote(scan: Scan, char: string, next: string): void {
  if (char === "\\") {
    append(scan, next);
    scan.at += 1;
    return;
  }
  append(scan, char);
  scan.quoted = char !== '"';
}

// At the top level: a comment opens, a quote opens, `;` starts the next piece and white space the next word.
function outside(scan: Scan, char: string): void {
  if (char === "(") {
    scan.depth = 1;
  } else if (char === '"') {
    scan.quoted = true;
    append(scan, char);
  } else if (char === ";") {
    scan.pieces.push([""]);
  } else if (/\s/.test(char)) {
    const piece = scan.pieces[scan.pieces.length - 1] ?? [];
    if ((piece[piece.length - 1] ?? "") !== "") {
      piece.push("");
    }
  } else {
    append(scan, char);
  }
}

/** The domain under one of `sites` that a property value names (`example.com`, `@mail.example.com`), or undefined. */
function underSites(value: string | undefined, sites: readonly string[]): boolean {
  const domain = (value ?? "").replace(/^@/, "");
  return domain !== "" && sites.some((site) => domain === site || domain.endsWith(`.${site}`));
}

/**
 * Whether `provider` vouches the message came from the site: its own `Authentication-Results` header (the first, which the provider writes
 * itself, in the form `OWN_AUTHENTICATION` says) has a top-level result `dmarc=pass` with `header.from` under one of `sites`, or `dkim=pass` signed
 * (`header.d`, or `header.i` as Gmail writes it) by a domain under one of them (connectors spec, rule 35). A header another server wrote, none, an
 * unclosed comment or quote, or a result only inside a comment or a value, vouches for nothing.
 */
export function authenticatedFor(authentication: string | undefined, sites: readonly string[], provider = "gmail"): boolean {
  const pieces = piecesOf(authentication ?? "");
  const own = Object.hasOwn(OWN_AUTHENTICATION, provider) ? OWN_AUTHENTICATION[provider] : undefined;
  if (pieces === undefined || own === undefined) {
    return false;
  }
  const [first = [], ...rest] = pieces;
  let results: readonly (readonly string[])[];
  if (own === "first-result") {
    // No server named: the header opens with a result (`spf=pass ...`), and one that opens with a name is not Exchange's.
    if (!(first[0] ?? "").includes("=")) {
      return false;
    }
    results = pieces;
  } else if (first[0] === own.server) {
    results = rest;
  } else {
    return false;
  }
  return results.some(([result, ...properties]) => {
    const property = (name: string) => properties.find((each) => each.startsWith(`${name}=`))?.slice(name.length + 1);
    if (result === "dmarc=pass") {
      return underSites(property("header.from"), sites);
    }
    return result === "dkim=pass" && (underSites(property("header.d"), sites) || underSites(property("header.i"), sites));
  });
}

export interface MailCodeLook {
  /** The registrable domains of the sign-in request's `origin` and `top`, as the crypto core gives them. */
  readonly site: readonly string[];
  /** When the sign-in was submitted, in milliseconds since the Unix epoch. */
  readonly submit: number;
  /** How many characters the site's code field takes, when the request says. */
  readonly parts?: number | undefined;
  readonly messages: readonly LookedMessage[];
}

export type MailCodeResult = { readonly ok: true; readonly code: string } | { readonly ok: false; readonly error: "no_mail" | "no_code" };

/** The look's word that the address the page said a code went to is none of the person's connections (rule 739): nothing was read. */
export class MailElsewhere extends Error {
  constructor() {
    super("No connection reads the address the code went to.");
    this.name = "MailElsewhere";
  }
}

/** The characters a page masks part of an address with (`m***@example.com`, `m••••@example.com`, `m…@example.com`): each run of them stands for any characters. */
const MASK = /[*•…]+/u;

/**
 * Whether `label`, a connection's own address, is the address a page said a code went to (`shown`, as the page shows it): the same address, case aside, or
 * the same with each masked run standing for any characters, none included (a page may mask a one-letter name). Only the mask characters are wildcards; everything else is matched as text. A shown
 * value that is not one address (no `@`, or white space) matches nothing.
 */
export function addressMatches(shown: string, label: string): boolean {
  const wanted = shown.trim().toLowerCase();
  const have = label.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+$/u.test(wanted) || !/^[^\s@]+@[^\s@]+$/u.test(have)) {
    return false;
  }
  if (!MASK.test(wanted)) {
    return wanted === have;
  }
  const pattern = wanted
    .split(new RegExp(MASK.source, "gu"))
    .map((part) => part.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&"))
    .join(".*");
  return new RegExp(`^${pattern}$`, "u").test(have);
}

export function mailCode(look: MailCodeLook): MailCodeResult {
  const sites = look.site.map((site) => site.toLowerCase());
  const fromSite = look.messages.filter(
    (message) =>
      message.received >= look.submit - MAIL_CODE_BEFORE_MS &&
      message.received <= look.submit + MAIL_CODE_AFTER_MS &&
      sentBy(message.from, sites) &&
      (message.spam !== true || authenticatedFor(message.authentication, sites, message.provider)),
  );
  if (fromSite.length === 0) {
    return { ok: false, error: "no_mail" };
  }
  // Mail the provider vouches for goes first: anyone can write the site's name in a `From`, and a later mail that only says so doesn't take the place of the site's own.
  const newest = fromSite.toSorted((a, b) => b.received - a.received);
  const vouched = newest.filter((message) => authenticatedFor(message.authentication, sites, message.provider));
  for (const message of [...vouched, ...newest]) {
    const code = onlyCode(message, look.parts);
    if (code !== undefined) {
      return { ok: true, code };
    }
  }
  return { ok: false, error: "no_code" };
}

/** When the message `mailCode` took its code from was received, for the same look: the look spends it, so no later look of the task takes it again (rule 739). */
export function mailCodeReceived(look: MailCodeLook, code: string): number | undefined {
  return look.messages
    .filter((message) => onlyCode(message, look.parts) === code)
    .reduce<number | undefined>((newest, message) => Math.max(newest ?? 0, message.received), undefined);
}

/**
 * The words that make a link no sign-in link whatever else it holds (connectors spec, rule 37): it resets or recovers, approves, confirms or allows something,
 * invites, accepts, deletes or cancels, activates, or unsubscribes. Read in the link's rest and in the words beside it, before any model reads the message.
 */
const REFUSED_LINK_WORDS = Object.freeze([
  "reset",
  "password",
  "passwd",
  "pwd",
  "recover",
  "recovery",
  "unsubscribe",
  "authorize",
  "activate",
  "activation",
  "approve",
  "approval",
  "confirm",
  "allow",
  "invite",
  "invitation",
  "accept",
  "delete",
  "cancel",
]);
/**
 * The words of an account change (an email change, a deletion, a payment) that make "confirm" beside a link refuse it: a sign-in mail often says `Confirm it is you`.
 * The link's own address keeps every refused word, "confirm" included.
 */
const ACCOUNT_CHANGE_WORDS = Object.freeze([
  "change",
  "changed",
  "changing",
  "payment",
  "payments",
  "billing",
  "card",
  "charge",
  "purchase",
  "remove",
  "removal",
  "deletion",
  "close",
  "closing",
  "closure",
  "deactivate",
  "deactivation",
  "disconnect",
  "unlink",
  "revoke",
  "terminate",
  "leave",
  "new email",
  "new address",
  "new phone",
  "subscription",
  "order",
  "transfer",
]);
/** The words of a footer line (unsubscribe, preferences, app stores, privacy and the like): a link beside one does not count toward the most links a model is asked to pick from. */
const FOOTER_WORDS = Object.freeze([
  "unsubscribe",
  "preferences",
  "preference",
  "app store",
  "google play",
  "privacy",
  "terms of service",
  "terms of use",
  "view in browser",
  "view online",
  "download the app",
  "contact us",
]);
/** The members of an OAuth callback, in the query or the fragment: a link carrying one signs the box in to the account the sender chose, not the person's own. */
const CALLBACK_MEMBERS = Object.freeze(["code", "state", "access_token", "id_token"]);
/** The most links of one message a model is asked to pick from, and the most characters of its words it reads. */
const MAX_LINKS = 8;
const MAX_JUDGED_CHARS = 1_500;
const MAX_LABEL_CHARS = 80;

/** One link of a message that could be the sign-in link: its number among them, as written, and the words beside it. */
export interface LinkCandidate {
  readonly n: number;
  readonly link: string;
  /** The words beside the link, with every link and every long token taken out: what a model reads of it, never the address. */
  readonly label: string;
}

/** A message from the site, in the window, that holds links which pass the checks code makes (https, on the site, no refused word): what is left is a model's to judge. */
export interface LinkMessage {
  /** Names the message within a look, from what the provider read of it; never its text. */
  readonly key: string;
  readonly received: number;
  /** The subject and text as a model may read them: every link a number or removed, every code and long token hidden, cut short. */
  readonly subject: string;
  readonly text: string;
  readonly candidates: readonly LinkCandidate[];
}

export interface MailLinkLook extends Omit<MailCodeLook, "parts"> {
  /** Mail received before this is not taken: the mail a link was last opened from, and what came before it. */
  readonly after?: number | undefined;
}

export type MailLinksResult = { readonly ok: true; readonly messages: readonly LinkMessage[] } | { readonly ok: false; readonly error: "no_mail" | "no_code" };

/**
 * What the checks did to the links of the messages from the site, as whole numbers for the record (never a link, a word or an address): each link found is counted once, at the
 * first check that refused it (`off_site`: not https or not on the site, `refused_word`: a word of the refused kind in its address or beside it, `callback`: a callback member), and a
 * message dropped for holding more than the most links a model is asked to pick from counts once in `over_cap`.
 */
export interface LinkFilterCounts {
  readonly links: number;
  readonly off_site: number;
  readonly refused_word: number;
  readonly callback: number;
  readonly over_cap: number;
  readonly html_only: number;
}

/** No message looked at. */
export const NO_FILTER_COUNTS: LinkFilterCounts = Object.freeze({ links: 0, off_site: 0, refused_word: 0, callback: 0, over_cap: 0, html_only: 0 });

/** The sum of two counts of a look, so the record names what every poll of it did. */
export function addFilterCounts(a: LinkFilterCounts, b: LinkFilterCounts): LinkFilterCounts {
  return {
    links: a.links + b.links,
    off_site: a.off_site + b.off_site,
    refused_word: a.refused_word + b.refused_word,
    callback: a.callback + b.callback,
    over_cap: a.over_cap + b.over_cap,
    html_only: a.html_only + b.html_only,
  };
}

/** What a model is asked to judge of one message: the site, the message as redacted, and the numbered words beside its links. Never an address or a token. */
export interface LinkJudgement {
  readonly site: string;
  readonly subject: string;
  readonly text: string;
  readonly links: readonly { readonly n: number; readonly label: string }[];
}

/**
 * The messages that could hold the sign-in link a site emailed (operation `mail_link`, connectors spec, rule 37): of the messages rule 34's steps keep, from
 * the site, in the window, after `after`, and authenticated as the site's own (every message a link comes from, spam or not), those holding at least one
 * link that is https, on the site's own host, carries no OAuth callback member and has no refused word in its address or beside it. It decides nothing among
 * them: two messages are no one's choice, and which link of one signs the person in is for the judge (`LinkJudgement`).
 */
export function mailLinks(look: MailLinkLook): MailLinksResult {
  return mailLinksCounted(look).result;
}

/** `mailLinks`, with the counts of what each check did to the links of the messages from the site (`LinkFilterCounts`): what a look that took no link names in the record. */
export function mailLinksCounted(look: MailLinkLook): { readonly result: MailLinksResult; readonly counts: LinkFilterCounts } {
  const sites = look.site.map((site) => site.toLowerCase());
  const fromSite = look.messages.filter(
    (message) =>
      message.received >= Math.max(look.submit - MAIL_LINK_BEFORE_MS, look.after ?? 0) &&
      message.received <= look.submit + MAIL_CODE_AFTER_MS &&
      sentBy(message.from, sites) &&
      authenticatedFor(message.authentication, sites, message.provider),
  );
  if (fromSite.length === 0) {
    return { result: { ok: false, error: "no_mail" }, counts: NO_FILTER_COUNTS };
  }
  let counts = NO_FILTER_COUNTS;
  const messages = fromSite.flatMap((message): LinkMessage[] => {
    const { candidates, counts: each, extra } = examineLinks(message, sites);
    counts = addFilterCounts(counts, each);
    return candidates.length === 0 || candidates.length > MAX_LINKS ? [] : [linkMessage(message, candidates, extra)];
  });
  return { result: messages.length === 0 ? { ok: false, error: "no_code" } : { ok: true, messages }, counts };
}

/**
 * The links of a message that pass the checks, each once, in the order they stand (the words beside each are not yet judged), what each check did to the ones that did not, and,
 * the lines of the HTML anchors the text lacked (`extra`, which `linkMessage` joins to the text it gives the judge). This runs only on mail from the site that
 * authenticated: nothing a stranger sent is read by a pattern before then.
 */
function examineLinks(
  message: LookedMessage,
  sites: readonly string[],
): { readonly candidates: LinkCandidate[]; readonly counts: LinkFilterCounts; readonly extra: readonly string[] } {
  const inText = [...linksIn(message.subject), ...linksIn(message.text)];
  const extra = (message.anchors?.length ?? 0) > 0 ? extraLines(inText, message.anchors ?? []) : [];
  const text = withLines(message.text, extra);
  const found = [...new Map((extra.length === 0 ? inText : [...inText, ...linksIn(extra.join("\n"))]).map((each) => [each.link, each])).values()];
  const allLinks = found.map((each) => each.link);
  const lines = text.split(/\r?\n/);
  const lineOf = lineIndexOf(lines);
  let offSite = 0;
  let refused = 0;
  let callback = 0;
  const passed = found
    .flatMap(({ link, host, rest }) => {
      if (!(link.startsWith("https://") && onSite(host, sites))) {
        offSite += 1;
        return [];
      }
      if (restHolds(rest, REFUSED_LINK_WORDS)) {
        refused += 1;
        return [];
      }
      if (carriesCallback(link)) {
        callback += 1;
        return [];
      }
      const beside = wordsBeside(lines, lineOf.get(link) ?? -1, link, allLinks);
      if (beside.refused) {
        refused += 1;
        return [];
      }
      return [{ n: 0, link, label: beside.label }];
    })
    .map((each, index) => ({ ...each, n: index + 1 }));
  // Footer lines do not count toward the most links: a message over it with its footers left out gives what is left; one under it keeps every link as before.
  const kept = passed.filter((each) => !restHolds(each.label, FOOTER_WORDS));
  const overCap = kept.length > MAX_LINKS;
  const candidates = passed.length > MAX_LINKS && !overCap ? kept.map((each, index) => ({ ...each, n: index + 1 })) : passed;
  const htmlOnly = extra.length > 0;
  return {
    candidates,
    counts: { links: found.length, off_site: offSite, refused_word: refused, callback, over_cap: overCap ? 1 : 0, html_only: htmlOnly ? 1 : 0 },
    extra,
  };
}

/** The lines (`<words>: <https address>`) of the HTML anchors whose target is no link the text holds (a whole target, by an exact lookup: a link of which the target is only a part is another link). */
function extraLines(inText: readonly { readonly link: string }[], anchors: readonly { readonly label: string; readonly target: string }[]): string[] {
  const held = new Set(inText.map((each) => each.link));
  return anchors.filter((anchor) => !held.has(anchor.target)).map((anchor) => `${wordsOfLabel(anchor.label) || "Link"}: ${anchor.target}`);
}

/**
 * The words of an anchor's label (already cut to its bound where the connector collected it) that are no link and no address: split at white space once, and of each word the part
 * before its first `://`, `www.` or `@` kept, so `Reset:https://x.example/` still reads `Reset`. One pass, no pattern that can backtrack.
 */
function wordsOfLabel(label: string): string {
  return label
    .split(/\s+/)
    .map((word) => {
      const lower = word.toLowerCase();
      const cuts = [lower.indexOf("://"), lower.indexOf("www."), lower.indexOf("@")].filter((at) => at >= 0);
      return cuts.length === 0 ? word : word.slice(0, Math.min(...cuts));
    })
    .filter((word) => word !== "")
    .join(" ");
}

/** `text` with `lines` after it, a blank line between (the message's own text when there are none). */
function withLines(text: string, lines: readonly string[]): string {
  return lines.length === 0 ? text : `${text}${text === "" ? "" : "\n\n"}${lines.join("\n")}`;
}

/** For each link, the index of the first line that holds it, in one pass over the lines (a link is found by the same reader that found it, not by a substring of another). */
function lineIndexOf(lines: readonly string[]): Map<string, number> {
  const at = new Map<string, number>();
  lines.forEach((line, index) => {
    for (const { link } of linksIn(line)) {
      if (!at.has(link)) {
        at.set(link, index);
      }
    }
  });
  return at;
}

/** The words beside a link, as a model reads them, and whether they refuse it. The refused words are read over the whole words beside the link, before they are cut short. */
function wordsBeside(lines: readonly string[], at: number, link: string, links: readonly string[]): { readonly label: string; readonly refused: boolean } {
  const whole = labelOf(lines, at, link, links);
  return { label: Array.from(whole).slice(-MAX_LABEL_CHARS).join(""), refused: refusedBesideWords(whole) };
}

/** Whether the words beside a link refuse it: a refused word, or "confirm" with a word of an account change. Format characters (a zero-width space) are not read as a gap in a word. */
function refusedBesideWords(label: string): boolean {
  const plain = label.replace(/\p{Cf}/gu, "");
  return (
    restHolds(
      plain,
      REFUSED_LINK_WORDS.filter((word) => word !== "confirm"),
    ) ||
    (restHolds(plain, ["confirm"]) && restHolds(plain, ACCOUNT_CHANGE_WORDS))
  );
}

/** Whether a link's query or fragment holds a member of an OAuth callback. */
function carriesCallback(link: string): boolean {
  try {
    const { searchParams, hash } = new URL(link);
    // A fragment may be a query of its own, with or without a path before it (`#/done?code=x` and `#access_token=x`).
    const inFragment = new URLSearchParams(hash.slice(1).includes("?") ? hash.slice(hash.indexOf("?") + 1) : hash.slice(1));
    return CALLBACK_MEMBERS.some((member) => searchParams.has(member) || inFragment.has(member));
  } catch {
    return true;
  }
}

/**
 * `text` with what a model never reads of a person's mail hidden (connectors spec, rule 37): every address, every link written with no scheme (`www.`, or a host with
 * a path, a query or a fragment), and every run that could be a token or a code however it is cased: 8 or more characters holding a digit, 10 or more that mix
 * upper and lower case after the first letter, and 16 or more of any kind.
 */
function hideSecrets(text: string): string {
  return text
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g, "[address hidden]")
    .replace(/\bwww\.[^\s<>"')\]]+|\b[a-z0-9][a-z0-9-]*(?:\.[a-z0-9-]+)+[/?#][^\s<>"')\]]*/gi, "[other link]")
    .replace(/[A-Za-z0-9\-_.=~%]{8,}/g, (run) => (couldBeToken(run) ? "[hidden]" : run));
}

/** Whether a run of word characters could be a token or a code: a digit in 8 or more, a mix of cases in 10 or more, or 16 or more of anything. */
function couldBeToken(run: string): boolean {
  const rest = run.slice(1);
  return /[0-9]/.test(run) || run.length >= 16 || (run.length >= 10 && /[a-z]/.test(rest) && /[A-Z]/.test(rest));
}

/**
 * The words beside a link: its line before it (or after it when nothing stands before it, or the line before when the link stands alone), with every link taken
 * out, brackets and a trailing colon off, and a long token hidden.
 */
function labelOf(lines: readonly string[], at: number, link: string, links: readonly string[]): string {
  const clean = (words: string): string =>
    hideSecrets(links.reduce((kept, each) => kept.replaceAll(each, " "), words))
      .replace(/[[\](){}<>*_"]/g, " ")
      .replace(/\s+/g, " ")
      .replace(/[:\-\u2013\u2014|>]+\s*$/u, "")
      .trim();
  const line = lines[at] ?? "";
  const place = line.indexOf(link);
  const before = clean(line.slice(0, Math.max(0, place)));
  const after = clean(line.slice(place + link.length));
  const above = at > 0 ? clean(lines.slice(0, at).findLast((each) => clean(each) !== "") ?? "") : "";
  return [before, after, above].find((each) => each !== "") ?? "";
}

function linkMessage(message: LookedMessage, candidates: readonly LinkCandidate[], extra: readonly string[]): LinkMessage {
  const numbered = new Map(candidates.map((each) => [each.link, each.n]));
  const redact = (text: string): string => {
    const all = [...linksIn(text)].toSorted((a, b) => b.link.length - a.link.length);
    const linked = all.reduce((kept, { link }) => kept.replaceAll(link, numbered.has(link) ? `[link ${numbered.get(link)}]` : "[other link]"), text);
    const coded = [...codesIn(linked)].reverse().reduce((kept, found) => `${kept.slice(0, found.start)}[code hidden]${kept.slice(found.end)}`, linked);
    return Array.from(hideSecrets(coded)).slice(0, MAX_JUDGED_CHARS).join("");
  };
  return {
    key: message.id ?? `${message.received}:${message.from}:${message.subject}`,
    received: message.received,
    subject: redact(message.subject),
    text: redact(withLines(message.text, extra)),
    candidates,
  };
}

/**
 * Whether `host` is one of `sites` or under one. A shared host's own address (`substack.com`), whose every tenant is another owner, is a site of its
 * own: only it and its `www.` are on it, never a tenant's host, so a link to someone else's page under it is off site.
 */
function onSite(host: string, sites: readonly string[]): boolean {
  return isHost(host) && sites.some((site) => host === site || (sharedApex(site) === site ? host === `www.${site}` : host.endsWith(`.${site}`)));
}

/** The one code a code message holds, counted by its characters and, with `parts`, only those of that length; undefined for none or several. */
function onlyCode(message: LookedMessage, parts: number | undefined): string | undefined {
  if (!isCodeMessage(message.subject, message.text)) {
    return undefined;
  }
  const codes = new Set(
    [...codesIn(message.subject), ...codesIn(message.text)].map((found) => found.code).filter((code) => parts === undefined || code.length === parts),
  );
  const [only] = codes;
  return codes.size === 1 ? only : undefined;
}

/**
 * Whether `address` comes from one of `sites`: its domain is a host (the crypto objects spec, rule 124) that is a site or a subdomain of one.
 * The sites are the core's login sites already (registrable domains, or a customer's own host on a shared host), so no public suffix is worked out here.
 */
function sentBy(address: string, sites: readonly string[]): boolean {
  const at = address.lastIndexOf("@");
  const domain = at === -1 ? "" : address.slice(at + 1).toLowerCase();
  return isHost(domain) && sites.some((site) => domain === site || domain.endsWith(`.${site}`));
}

const LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

function isHost(domain: string): boolean {
  const labels = domain.split(".");
  return (
    domain.length <= 253 && labels.length >= 2 && labels.length <= 127 && labels.every((label) => LABEL.test(label)) && !/^[0-9]+$/.test(labels.at(-1) ?? "")
  );
}
