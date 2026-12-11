// The signed-in verdict of a sign-in errand: a fresh load of the errand's site in the task's own tab, read twice, judged by positive evidence only.
// "Signed in" needs a control only a signed-in page shows: a sign-out control, or the account control that holds the person's own address. No account-like word is proof, since signed-out
// pages say "account" too (sign up, recovery, switch). A menu that may hold such a control is opened at most once, on the errand's own site, through the press judge.
// Only `probe` makes a `Verified`; the flow's `#finish` takes no other proof, so a stale menu, an absent sign-in button or a model's own read never does.
// Pure but for the calls it is given (load, look, open, wait). The Vault is never asked from here, nothing is typed, and no value, address or page text leaves it except as an `Observation`.

import { standingOf } from "@sylo/cli/challenge";
import { signInPageHost } from "@sylo/cli/sign-in-page";
import { FIELD_ROLES, type Observation, type ObservedNode, readObservation } from "@sylo/protocol/box/observation";
import { siteOfHost } from "@sylo/protocol/box/registrable-domain";
import { fieldKindOf, LINK_SENT, nameOf, siteOf } from "./page-kind.ts";
import { normalLabel } from "./signin-picks.ts";

declare const verifiedBrand: unique symbol;
/** The one proof that a sign-in ended signed in: made by `probe` alone (the type is not constructible anywhere else without a cast, which the type test refuses). */
export type Verified = "signed_in" & { readonly [verifiedBrand]: true };
/** What a fresh load of the site shows of the person's sign-in. */
export type Verdict = Verified | "signed_out" | "unknown";

/** Whether the probe found the person signed in: the only way to a `Verified`. */
export const isVerified = (verdict: Verdict): verdict is Verified => verdict === "signed_in";

/** A page as the box wrote it, and what it was read as. */
export interface Page {
  readonly text: string;
  readonly observation: Observation;
}

/** The things a probe does to the task's own tab. A call that fails answers `undefined` or false. */
export interface ProbeIo {
  /** Loads `url` in the task's own tab; false when the browser could not. */
  load(url: string): Promise<boolean>;
  /** The page as it is now, as the box writes it. */
  look(): Promise<string | undefined>;
  /** Opens one menu of `page` (a disclosure on the errand's own site): false when the press judge refuses it or the box could not. */
  open(node: ObservedNode, page: Page): Promise<boolean>;
  wait(ms: number): Promise<void>;
}

/** What the probe is asked: the errand's site (registrable domain) and the page the return reached, if it is one worth loading again. */
export interface ProbeTarget {
  readonly site: string;
  readonly landing?: string | undefined;
  /**
   * This errand itself read the site's page showing a way in (site_entry, site_fields, site_link_sent, or a start verdict of signed out on the site's own page in this browser), and a login
   * step of its own ran after that: the one condition under which a drawn page with no way in is read as signed in by its absence (`absence`). Otherwise the verdict is `unknown`. Set by the
   * flow from what the errand saw and did; never by a page.
   */
  readonly sawWayIn?: boolean | undefined;
  /**
   * The person's own handle or name for the site: their full name in Personal Info (`names`, as written; only a name of two words and `MIN_NAME_CHARS` counts, so a first
   * name alone never names a byline or a profile link) and whether a label is one the site's account control showed after a verified sign-in of theirs here (`learned`). A link or a button
   * named so is the account control of a signed-in page.
   */
  readonly account?: { readonly names: readonly string[]; readonly learned: (label: string) => boolean } | undefined;
}

/** What made the verdict: a control only a signed-in page shows (`cue`), the end of a way in the errand itself saw on a page that is drawn whole (`absence`), or neither (`none`). */
export type Basis = "cue" | "absence" | "none";
/** Which kind of way in made a verdict signed out: a sign-in or sign-up entry control, a sign-in field, the words that a link was sent, or none (any other verdict). */
export type OutCue = "entry" | "field" | "link_sent" | "none";

export interface Probed {
  readonly verdict: Verdict;
  /** How many reads were taken after the load (the record's `reads`: every read, the patient ones and an opened menu's included). */
  readonly reads: number;
  readonly basis: Basis;
  readonly outCue: OutCue;
  /** A read showed the words of a page that says a sign-in link was emailed. */
  readonly linkSent: boolean;
  /** The last read, for what goes on at the page. */
  readonly last: Page | undefined;
  /**
   * The labels of the account control this verdict was read from, best first, as written (memory only: never logged or kept as text; `SignInPicks` keeps hashes): the control that holds the
   * person's address, the account menu's own button when it reads as a handle, and the handle-like items an opened account menu showed that the page before it did not. Never a word of the
   * page's own content.
   */
  readonly accountLabels?: readonly string[];
  /** Two reads after the load were of the errand's own site, drawn, and showed no way in, and still decided nothing: the page is read whole and the verdict is `unknown` for want of any positive cue. */
  readonly clean?: true;
}

/** The page is given a moment after its load (and after a menu opens), and the two clean reads are this far apart. */
export const PROBE_SETTLE_MS = 1_000;
export const PROBE_GAP_MS = 1_500;
/**
 * A read that shows a way in is read again every `PROBE_PATIENCE_STEP_MS` until a read shows none, or `PROBE_PATIENCE_MS` have passed since the load: a single-page app draws its signed-out
 * page until its session call returns, so an early read is no verdict. Only then is the page signed out.
 */
export const PROBE_PATIENCE_STEP_MS = 2_000;
export const PROBE_PATIENCE_MS = 8_000;
/** Reads that could not be taken or read do not wait forever: this many reads of one probe, then unknown. */
const MAX_READS = 10;
/** A page drawn whole, for the absence of a way in to mean something: at least this many controls. */
export const DRAWN_CONTROLS = 12;
/** Absence is judged on a clean read this long after the load, and the two before it: a single-page app may still be drawing its signed-out state at the first two reads. */
export const ABSENCE_AT_MS = 4_000;
/**
 * Words of a page that is a step of signing in (a link or code was emailed, a code is asked for, a link is to be opened): any of them on the page vetoes absence, whatever else it shows. Used for
 * that veto alone; it changes no other reading of a page.
 */
const STEP_WORDS =
  /\b(?:we(?:'|\u2019)?ve sent|we sent|(?:has|have) been sent|was sent|sent (?:you |an? |a )?(?:e-?mail|link|code|message)|check your (?:e-?mail|inbox|mail|spam|junk)|open it to continue|(?:sign|log)[ -]?in link|magic link|one[ -]?time (?:code|password|link)|(?:verification|confirmation|security|login) code|enter (?:the|your) (?:\d+[ -]digit )?code|resend)\b/iu;
const isStepPage = (page: Observation): boolean => page.nodes.some((node) => STEP_WORDS.test(nameOf(node)));

/** A path that is a step of signing in or out, or a one-time link, not a place of the site: the root is loaded instead. */
const STEP_PATH =
  /sign[-_ ]?in|sign[-_ ]?up|log[-_ ]?in|register|auth|callback|session|verify|oauth|log[-_ ]?out|sign[-_ ]?out|log[-_ ]?off|confirm|token|magic|invite|unsubscribe|activate|reset|check[-_ ]?(?:your[-_ ])?(?:e-?mail|inbox|mail)|e-?mail[-_ ]?sent|link[-_ ]?sent|inbox|otp|passwordless/iu;

/** The address to load: the page the return reached when it is the site's own page with no query or fragment (a callback's code is never replayed), else the site's root. */
export function landingOf(site: string, landing?: string): string {
  if (landing !== undefined && URL.canParse(landing)) {
    const url = new URL(landing);
    if (url.protocol === "https:" && siteOf(landing) === site) {
      return url.search === "" && url.hash === "" && !STEP_PATH.test(url.pathname) ? `${url.origin}${url.pathname}` : `${url.origin}/`;
    }
  }
  return `https://${site}/`;
}

/**
 * Whether a page is a site's own sign-in page that is safe to load again (`signInPageHost`: https, default port, no user, query or fragment, a sign-in name at the end of the path, never a
 * sign-out, a callback or a one-time link) on `site`. The page the probe left, which the flow goes back to (`landingOf` loads the root for these).
 */
export function isSignInPage(site: string, address: string | undefined): boolean {
  const host = signInPageHost(address);
  // The same site as the errand's, by the one site function: a login host of the site is the site's (`accounts.example.com`), and a tenant of a shared host is its own site, never the shared host's.
  return host !== undefined && (siteOfHost(host) ?? host) === (siteOfHost(site) ?? site);
}

/** A control's name as the words read it: zero-width and bidirectional marks out (a site may put them inside a word), one space between words. */
const plain = (node: ObservedNode): string =>
  nameOf(node)
    .replace(/[\u00ad\u200b-\u200f\u2060\u2066-\u2069\ufeff]/gu, "")
    .replace(/\s+/gu, " ");
/** The same, lower case, with the punctuation that ends it off ("Log out." is "log out"). */
const spoken = (node: ObservedNode): string =>
  plain(node)
    .toLowerCase()
    .replace(/[\s.!:;,]+$/u, "");

// ---- a way in: any of these anywhere in a control's name means the page offers to sign in or sign up
const ENTRY_SIGN = /\b(?:sign[ -]?(?:in|on|up)|log[ -]?(?:in|on)|login|logon|register|registration)\b/iu;
const ENTRY_JOIN = /\b(?:get started|join (?:now|free|for free|today|us)|become a member)\b/iu;
// ("Open account menu" is a disclosure, not a bank's "Open an account")
const ENTRY_CREATE =
  /\b(?:create (?:an? |your |new |a free |free )*(?:account|profile)|open (?:an? |a free |your )?(?:free )?account(?! (?:menu|options|settings|dropdown)))\b/iu;
const ENTRY_PROVIDER = /\b(?:continue|connect) with (?:google|apple|microsoft|facebook|github|discord|linkedin|twitter|x|email)\b/iu;
const ENTRY_INTL =
  /\b(?:anmelden|einloggen|registrieren|iniciar sesi[oó]n|reg[ií]strate|connexion|se connecter|s['’ ]inscrire|accedi|registrati|entrar)\b|ログイン|로그인|회원가입|登录|注册/iu;
const isEntryName = (name: string): boolean =>
  ENTRY_SIGN.test(name) || ENTRY_JOIN.test(name) || ENTRY_CREATE.test(name) || ENTRY_PROVIDER.test(name) || ENTRY_INTL.test(name);

const isControl = (role: string): boolean => role === "button" || role === "link" || role === "menuitem" || role === "tab";
const controls = (page: Observation): ObservedNode[] => page.nodes.filter((node) => isControl(node.role));

/** Whether a page shows a way to sign in: a field the box marks as an identifier, a password or a code, the words that a link was sent, or a control that offers a way in; and which kind first. */
function showsSignedOut(page: Observation): { readonly out: boolean; readonly linkSent: boolean; readonly cue: OutCue } {
  const linkSent = page.nodes.some((node) => LINK_SENT.test(nameOf(node)));
  const field = page.nodes.some((node) => FIELD_ROLES.has(node.role) && fieldKindOf(node) !== undefined);
  const entry = controls(page).some((node) => isEntryName(plain(node)));
  const cue = outCueOf(linkSent, field, entry);
  return { out: cue !== "none", linkSent, cue };
}

/** The kind of way in that counts first: the words of a sent link, then a field, then an entry control. */
function outCueOf(linkSent: boolean, field: boolean, entry: boolean): OutCue {
  if (linkSent) {
    return "link_sent";
  }
  if (field) {
    return "field";
  }
  return entry ? "entry" : "none";
}

// ---- positive evidence: a control only a signed-in page shows
/** A sign-out control by its whole name ("Log out", "Sign out of all devices"): never a sentence that mentions it ("How to sign out", "Log out safely: tips"). */
const SIGN_OUT = /^(?:sign|log)[ -]?(?:out|off)(?: (?:of|from) [^?]{1,40})?$/iu;
const MAX_SIGN_OUT_WORDS = 6;
/** The account control that holds the person's own address (the Google shape "Google Account: Name (addr)"); "Account: Guest" holds none. */
const ACCOUNT_ADDRESS = /^(?:\p{L}+ ){0,2}account: .*\S@\S+\.\p{L}{2,}/iu;

const strong = (node: ObservedNode): boolean =>
  (node.role === "button" || node.role === "link" || node.role === "menuitem") && !node.states.includes("disabled");
const isSignOut = (node: ObservedNode): boolean => {
  const name = spoken(node);
  return strong(node) && !name.includes("?") && name.split(" ").length <= MAX_SIGN_OUT_WORDS && SIGN_OUT.test(name);
};
const isAddress = (node: ObservedNode): boolean => strong(node) && ACCOUNT_ADDRESS.test(plain(node));
const showsSignOut = (page: Observation): boolean => page.nodes.some(isSignOut);
/** A name of the person's counts only whole: two words or more and this many characters, so a first name alone, which any byline or profile link may carry, is none. */
export const MIN_NAME_CHARS = 7;
const isFullName = (name: string): boolean => normalLabel(name).split(" ").length >= 2 && normalLabel(name).length >= MIN_NAME_CHARS;
/** A link or button named for the person's full name or for the label the site showed for their account (`ProbeTarget.account`). */
const isOwnAccount = (node: ObservedNode, account: ProbeTarget["account"]): boolean => {
  if (account === undefined || !strong(node) || node.role === "menuitem") {
    return false;
  }
  const name = normalLabel(plain(node));
  return name !== "" && (account.names.some((each) => isFullName(each) && normalLabel(each) === name) || account.learned(plain(node)));
};
const showsProof = (page: Observation, account: ProbeTarget["account"]): boolean =>
  page.nodes.some((node) => isSignOut(node) || isAddress(node) || isOwnAccount(node, account));

/** The most labels one verdict offers to be learned, the account's own first. */
const MAX_OFFERED_LABELS = 6;
/** A control's name that reads as a handle ("jackkim", "jack_k", "Jack Kim"): one to three words of letters, digits and . _ - only, a letter in it, at most 30 characters. */
const HANDLE = /^(?=.*\p{L})[\p{L}\p{N}._-]+(?: [\p{L}\p{N}._-]+){0,2}$/u;
/** Words of a site's own navigation and menus, which no person is called. */
const GENERIC_NAV =
  /^(?:home|search|menu|notifications?|messages?|settings|profile|my profile|view profile|your profile|help|log|post|new|create|upload|more|cart|bag|inbox|activity|following|explore|discover|dashboard|account|my account|billing|pricing|docs|documentation|blog|support|feed|friends|favou?rites|saved|orders|lists|films|members|journal|shop|store|about|contact|terms|privacy|apps)$/u;

/** Whether a control's name may be learned as the account control's label: handle-like, and no sign-out, entry, menu or navigation word. */
function learnable(node: ObservedNode): boolean {
  const name = plain(node);
  return (
    strong(node) &&
    name.length <= 30 &&
    HANDLE.test(name) &&
    !isSignOut(node) &&
    !isEntryName(name) &&
    !MENU_NAME.test(spoken(node)) &&
    !MENU_GENERIC.test(spoken(node)) &&
    !GENERIC_NAV.test(spoken(node))
  );
}

/** The labels of the controls that hold the person's address, as written: the account control of a page that names them. */
const addressLabels = (page: Observation): string[] => page.nodes.filter(isAddress).map((node) => plain(node));

/**
 * The labels an opened account menu offers to be learned: the menu's own button when it reads as a handle, then the handle-like items the menu showed that the page before it did not. Only an
 * account menu is read so (a site menu holds the site's navigation, whose words are no one's); the page's own content is never read.
 */
function menuLabels(menu: ObservedNode, before: Observation, opened: Observation): string[] {
  const seen = new Set(before.nodes.map((node) => normalLabel(plain(node))));
  const items = opened.nodes.filter(
    (node) => (node.role === "link" || node.role === "button" || node.role === "menuitem") && !seen.has(normalLabel(plain(node))) && learnable(node),
  );
  return [...(learnable(menu) ? [menu] : []), ...items].map((node) => plain(node));
}

// ---- the one menu that may be opened
const MENU_NAME =
  /^(?:(?:open|show|toggle) (?:the )?)?(?:(?:my|your) )?(?:account|profile|user|avatar|member)(?: (?:menu|options|settings|dropdown|picture|photo|image))?$/u;
const MENU_GENERIC = /^(?:(?:open|toggle|show) )?(?:main |site |navigation )?menu$/u;

/** The disclosure to open: the first collapsed button or link of the page named for the account's menu, else the first named for a site menu; none when there is none. Links with no state are never pressed. */
function menuOf(page: Observation): ObservedNode | undefined {
  const closed = page.nodes.filter(
    (node) => (node.role === "button" || node.role === "link") && node.states.includes("collapsed") && !node.states.includes("disabled"),
  );
  return closed.find((node) => MENU_NAME.test(spoken(node))) ?? closed.find((node) => MENU_GENERIC.test(spoken(node)));
}

const verified = "signed_in" as Verified;

/** The reads of one probe, as far as it has come. */
interface Reading {
  readonly pages: Page[];
  reads: number;
  /** Milliseconds waited since the load: the probe's own clock, so a patient probe is the same under any test or fake wait. */
  elapsed: number;
}

async function take(io: ProbeIo, reading: Reading): Promise<Page | undefined> {
  const text = await io.look();
  reading.reads += 1;
  const read = text === undefined ? undefined : readObservation(text);
  const page = text !== undefined && read?.ok === true ? { text, observation: read.observation } : undefined;
  if (page !== undefined) {
    reading.pages.push(page);
  }
  return page;
}

async function pause(io: ProbeIo, reading: Reading, ms: number): Promise<void> {
  reading.elapsed += ms;
  await io.wait(ms);
}

const conclude = (
  reading: Reading,
  verdict: Verdict,
  basis: Basis = "none",
  outCue: OutCue = "none",
  clean = false,
  labels: readonly string[] = [],
): Probed => ({
  verdict,
  reads: reading.reads,
  basis: isVerified(verdict) ? basis : "none",
  outCue: verdict === "signed_out" ? outCue : "none",
  linkSent: reading.pages.some((page) => showsSignedOut(page.observation).linkSent),
  last: reading.pages.at(-1),
  ...(clean ? { clean: true as const } : {}),
  ...(isVerified(verdict) && labels.length > 0 ? { accountLabels: [...new Set(labels)].slice(0, MAX_OFFERED_LABELS) } : {}),
});

/** One menu opened (through `io.open`) and read once: a way in there is signed out, a sign-out control there signed in, anything else, or a page of another site, unknown. */
async function openedVerdict(
  target: ProbeTarget,
  io: ProbeIo,
  reading: Reading,
  menu: ObservedNode,
  page: Page,
): Promise<{ readonly verdict: Verdict; readonly cue: OutCue; readonly labels: readonly string[] }> {
  if (!(await io.open(menu, page))) {
    return { verdict: "unknown", cue: "none", labels: [] };
  }
  await pause(io, reading, PROBE_SETTLE_MS);
  const opened = await take(io, reading);
  if (opened === undefined || siteOf(opened.observation.url) !== target.site) {
    return { verdict: "unknown", cue: "none", labels: [] };
  }
  const out = showsSignedOut(opened.observation);
  if (out.out) {
    return { verdict: "signed_out", cue: out.cue, labels: [] };
  }
  if (!showsSignOut(opened.observation)) {
    return { verdict: "unknown", cue: "none", labels: [] };
  }
  // (what an account menu that showed a sign-out control names the person by: the control that holds their address, the menu's button and the handle-like items it showed, in that order)
  const accountMenu = MENU_NAME.test(spoken(menu));
  return {
    verdict: verified,
    cue: "none",
    labels: [
      ...addressLabels(page.observation),
      ...addressLabels(opened.observation),
      ...(accountMenu ? menuLabels(menu, page.observation, opened.observation) : []),
    ],
  };
}

/** The address with its fragment and a trailing slash off: "the same URL" the probe loaded. */
const addressKey = (address: string): string => {
  if (!URL.canParse(address)) {
    return address;
  }
  const url = new URL(address);
  // (the registrable domain, not the origin: a bare domain that redirects to its www is the same page)
  return `${siteOf(address) ?? url.host}${url.pathname.replace(/\/+$/u, "")}${url.search}`;
};

/**
 * Absence of a way in, as evidence of the person's sign-in (only where the errand itself saw this site's way in, `sawWayIn`): the page is the one loaded, of the errand's site, drawn whole
 * (`DRAWN_CONTROLS` or more controls), with no field, no entry control, no words that a link was sent, and it does not stand as a block or a check. A signed-out site draws its sign-in
 * entry, so a whole page without one, after the errand saw the entry there, is the page of a person who is in.
 */
function absent(target: ProbeTarget, loaded: string, page: Page): boolean {
  const observation = page.observation;
  return (
    target.sawWayIn === true &&
    siteOf(observation.url) === target.site &&
    addressKey(observation.url) === addressKey(loaded) &&
    controls(observation).length >= DRAWN_CONTROLS &&
    !showsSignedOut(observation).out &&
    !isStepPage(observation) &&
    standingOf(observation) === undefined
  );
}

/**
 * The reads after the load, patient: a read that shows a way in is read again every `PROBE_PATIENCE_STEP_MS` until a read shows none, or `PROBE_PATIENCE_MS` have passed since the load (words
 * that a link was sent are a page of their own, signed out at once); a read that shows none is confirmed by a second, `PROBE_GAP_MS` later. The verdict when the way in stayed, or the reads
 * would not come; undefined when the last two reads are clean.
 */
async function watch(io: ProbeIo, reading: Reading): Promise<Probed | undefined> {
  await pause(io, reading, PROBE_SETTLE_MS);
  let clean = 0;
  while (reading.reads < MAX_READS) {
    const page = await take(io, reading);
    const out = page === undefined ? undefined : showsSignedOut(page.observation);
    clean = page !== undefined && out?.out !== true ? clean + 1 : 0;
    if (clean >= 2) {
      return undefined;
    }
    if (out?.out === true && (out.linkSent || reading.elapsed >= PROBE_PATIENCE_MS)) {
      return conclude(reading, "signed_out", "none", out.cue);
    }
    await pause(io, reading, out?.out === true ? Math.min(PROBE_PATIENCE_STEP_MS, PROBE_PATIENCE_MS - reading.elapsed) : PROBE_GAP_MS);
  }
  return conclude(reading, "unknown");
}

/** The verdict of the last two reads, which showed no way in: by a cue, by the one menu opened, or by absence. */
async function judge(target: ProbeTarget, io: ProbeIo, reading: Reading, loaded: string): Promise<Probed> {
  const [first, second] = reading.pages.slice(-2);
  const onSite = (one: Page): boolean => siteOf(one.observation.url) === target.site;
  if (first === undefined || second === undefined || !onSite(first) || !onSite(second)) {
    return conclude(reading, "unknown");
  }
  if (showsProof(first.observation, target.account) && showsProof(second.observation, target.account)) {
    return conclude(reading, verified, "cue", "none", false, addressLabels(second.observation));
  }
  // (nothing decided by a cue: one disclosure of the errand's own page, opened through the press judge, and read once)
  const menu = menuOf(second.observation);
  const opened = menu === undefined ? undefined : await openedVerdict(target, io, reading, menu, second);
  if (opened !== undefined && opened.verdict !== "unknown") {
    return conclude(reading, opened.verdict, "cue", opened.cue, false, opened.labels);
  }
  // (from here the page was read whole twice on the errand's own site, with no way in and no cue: whatever the verdict, it was not for want of a read)
  // (no cue: the end of a way in the errand itself saw, on both reads and on one at the `ABSENCE_AT_MS` mark, when the page is the one loaded and whole; a menu opened onto another site
  // leaves it unknown)
  const lastRead = reading.pages.at(-1);
  if (lastRead === undefined || !onSite(lastRead) || !absent(target, loaded, first) || !absent(target, loaded, second)) {
    return conclude(reading, "unknown", "none", "none", lastRead !== undefined && onSite(lastRead));
  }
  if (reading.elapsed < ABSENCE_AT_MS) {
    await pause(io, reading, ABSENCE_AT_MS - reading.elapsed);
  }
  const late = await take(io, reading);
  return late !== undefined && absent(target, loaded, late) ? conclude(reading, verified, "absence") : conclude(reading, "unknown", "none", "none", true);
}

/**
 * Loads the errand's site in the task's own tab and reads it; the verdict is of the reads after that load and no earlier one (an open menu on an old page cannot count).
 * Patient reads first (`watch`): `signed_out` when a way in stayed. `signed_in` (basis `cue`) when the last two reads are of the errand's site and each shows a sign-out control or the account
 * control that holds an address. When that decides nothing, one menu that may hold a sign-out control is opened (once) and read again. Failing that, `signed_in` (basis `absence`) where the
 * errand itself saw the site's way in and both reads are a whole page without one (`absent`). Anything else is `unknown`.
 */
export async function probe(target: ProbeTarget, io: ProbeIo): Promise<Probed> {
  const reading: Reading = { pages: [], reads: 0, elapsed: 0 };
  const loaded = landingOf(target.site, target.landing);
  if (!(await io.load(loaded))) {
    return conclude(reading, "unknown");
  }
  return (await watch(io, reading)) ?? (await judge(target, io, reading, loaded));
}
