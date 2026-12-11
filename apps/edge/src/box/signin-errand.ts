// The sign-in errand: one per site and run, started once, that owns the order of a sign-in. It knows the site, the way in the person named and the browser, and it
// is the only thing that decides which step comes next and whether the Vault may be asked for a login. Pure and with no I/O: a page's facts in, the next step and the errand's new state out.
// The flow (`signin-flow.ts`) keeps its page machinery (reads, fills, presses, holders, mail) and does what a step says; nothing a page says chooses the site, the way in or the account.

import type { Observation, ObservedNode } from "@sylo/protocol/box/observation";
import type { Binding } from "./named-site.ts";
import { ENTRY_WORDS, fieldKindOf, nameOf, type PageKind, presses } from "./page-kind.ts";

/** The providers a way in can name, one fixed word each (the words `--with` takes). */
export const PROVIDERS = ["google", "apple", "microsoft", "facebook", "github", "discord", "linkedin", "x"] as const;
export type Provider = (typeof PROVIDERS)[number];
export const isProvider = (word: unknown): word is Provider => typeof word === "string" && (PROVIDERS as readonly string[]).includes(word);

/** The stages of an errand, in their fixed order. */
export const STAGES = ["verify_start", "entry", "way", "provider", "site_steps", "verify_end"] as const;
export type Stage = (typeof STAGES)[number];
/** The way in, decided once per errand (the record's `way pick`). */
export type WayPick = "named" | "before" | "vault" | "own_email" | "asked";
/**
 * How the errand's site was bound (the record's `site_bound`): a host their words type, a brand their words name, or the call's own site when their words name none. The type has
 * no member for a refusal or a question, so no code path can write one: a call whose site their words contradict never starts an errand (`bindSite` answers `mismatch` to the task alone).
 */
export type SiteBound = Binding;
/** Where the errand works came to be (the record's `where_from`): their words name their Chrome, the default (Sylo's own browser, none named), no cloud box at home, or a move to their Chrome. */
export type WhereFrom = "words" | "default" | "no_box" | "move";

/**
 * The door a sign-in attempt came in by (the record's `door`): a `signin --site` call, a bare `signin` on the page the task is on, a `fill` or a fill of a link, or a refused
 * typing call at a sign-in field. Every one of them joins the run's errand (`#errandFor` of the box's tasks); none starts an attempt of its own.
 */
export const DOORS = ["signin_site", "signin_bare", "fill", "fill_link", "typed"] as const;
export type Door = (typeof DOORS)[number];

/** What every sign-in door hands the flow to start its errand: the site, how their words bound it, where the errand's browser came from, the `--with` word and the door. */
export interface ErrandStart {
  /** The site the errand is for: the one their words bind (`bindSite`), which is their typed address when the call named another. */
  readonly site: string;
  /** The site the call itself named, which is the attempt's where lab's errand does not apply (the default mode has none). */
  readonly calledSite?: string | undefined;
  readonly bound: SiteBound;
  readonly whereFrom?: WhereFrom | undefined;
  readonly ownBrief?: boolean | undefined;
  readonly with?: string | undefined;
  /** The door the attempt came in by (the record's `door`). */
  readonly door?: Door | undefined;
  /** An attempt that goes on where it stood (one kept across a restart): its errand does not begin again and starts in the site's own steps. Never set by a door. */
  readonly resumes?: true | undefined;
}

/** Whether their words ask for their own Chrome ("my Chrome", "in Chrome"): the word as a whole. */
export const namesChrome = (words: readonly string[]): boolean => words.some((each) => /\bchrome\b/iu.test(each));

/**
 * Where the errand's browser comes from, read from their words once when it starts: their Chrome with `words` naming it, Sylo's own browser as the `default` when they name
 * none, their Chrome with `no_box` where no cloud box exists (the person's computer is the only browser). The record's `where` says the browser the run is in; the move to their Chrome is
 * its own word (`movedToChrome`).
 */
export function whereFromOf(input: { readonly namesChrome: boolean; readonly home: boolean }): WhereFrom {
  if (input.home) {
    return "no_box";
  }
  return input.namesChrome ? "words" : "default";
}

/** The most `signin` calls for one site in one run, and the most Sylo's own work on it, all calls together. A call past either is answered with the last outcome line. */
export const MAX_ERRAND_ATTEMPTS = 3;
export const ERRAND_CAP_MS = 6 * 60_000;
/** The most presses of the site's own sign-in entry, and the most reads of a provider page that is still loading or of a provider's return that has not come. */
export const MAX_ENTRY_PRESSES = 2;
export const MAX_PROVIDER_LOOKS = 6;
/** The reads of one identifier or password page in a row before the errand acts on it: a chooser still drawing may show a field of its own for a moment. */
export const STABLE_READS = 2;

export interface Errand {
  /** The site the person asked to be signed in to (registrable domain). Never reset from a page. */
  readonly site: string;
  /** The provider the person's own words named (`--with`, through `namesProvider`), or none. */
  readonly via: Provider | undefined;
  /** How the site was bound: every lab errand has a bound site, there is no errand of the provider stage alone. */
  readonly bound: SiteBound;
  /** The door the attempt came in by. */
  readonly door: Door | undefined;
  readonly where: "cloud" | "chrome";
  readonly whereFrom: WhereFrom;
  /** Diagnostic only, read by nothing: whether the run's brief was the person's own with nothing from outside in view, so the record measures how often it would have refused. */
  readonly ownBrief: boolean | undefined;
  readonly stage: Stage;
  /** The provider whose button the errand pressed, or none. */
  readonly provider: Provider | undefined;
  readonly way: WayPick | undefined;
  readonly entries: number;
  /** The move to their Chrome was asked for (whatever it answered). */
  readonly moveTried: boolean;
  /** A page of an identity host was read (the provider's pages are stages of this errand, never a new attempt). */
  readonly sawProvider: boolean;
  /** How many reads in a row found the same kind of provider page (`STABLE_READS`), and how many found a page that is still loading or not yet back. */
  /** The account rows of a provider's chooser the errand pressed. */
  readonly picks: number;
  readonly sameKind: { readonly kind: PageKind; readonly reads: number } | undefined;
  readonly looks: number;
}

export function newErrand(input: {
  readonly site: string;
  readonly via?: Provider | undefined;
  readonly bound: SiteBound;
  readonly door?: Door | undefined;
  readonly where: "cloud" | "chrome";
  readonly whereFrom?: WhereFrom | undefined;
  readonly ownBrief?: boolean | undefined;
}): Errand {
  return {
    site: input.site,
    via: input.via,
    bound: input.bound,
    door: input.door,
    where: input.where,
    whereFrom: input.whereFrom ?? "default",
    ownBrief: input.ownBrief,
    stage: "verify_start",
    provider: undefined,
    way: undefined,
    entries: 0,
    moveTried: false,
    sawProvider: false,
    picks: 0,
    sameKind: undefined,
    looks: 0,
  };
}

/** What the errand reads of the page it is on: facts only, computed by the flow from the observation and the person's own state. */
export interface Facts {
  readonly kind: PageKind;
  /** The page's site is the errand's. */
  readonly onSite: boolean;
  /** The page is at an identity provider (`atIdentityPage`). */
  readonly identity: boolean;
  /** The site the provider page returns to (`returnSiteOf`), if it names one. */
  readonly returnSite: string | undefined;
  /** The providers whose "Continue with" button the page offers, by the button's name. */
  readonly offers: readonly Provider[];
  /** The provider that signed in to this site last time, from `SignInPicks`. */
  readonly before: Provider | undefined;
}

/** A step the flow takes, one of a fixed set. */
export type Step =
  | { readonly do: "probe"; readonly at: "start" | "end" }
  | { readonly do: "press_entry" }
  | { readonly do: "press_provider"; readonly provider: Provider }
  | { readonly do: "site_steps" }
  | { readonly do: "pick" }
  | { readonly do: "consent" }
  | { readonly do: "wait" }
  | { readonly do: "move" }
  | { readonly do: "ask_way"; readonly ways: readonly Provider[] }
  | { readonly do: "stop"; readonly why: "consent_other_site" | "provider_page" | "no_way_in" | "no_return" | "moved_site" | "provider_no_session" };

export interface Next {
  readonly step: Step;
  readonly errand: Errand;
}

const to = (errand: Errand, changes: Partial<Errand>, step: Step): Next => ({ errand: { ...errand, ...changes }, step });

/**
 * The provider's page by its kind: the errand's own account pick, consent for its own site, or, where the provider has no session, the move to their Chrome once (cloud), then a stop that says so
 * (`provider_no_session`). The provider's own login is never the Vault's to fill: no step of the errand asks for it.
 */
function providerStep(errand: Errand, facts: Facts): Next {
  const reads = errand.sameKind?.kind === facts.kind ? errand.sameKind.reads + 1 : 1;
  const base: Partial<Errand> = { stage: "provider", sawProvider: true, sameKind: { kind: facts.kind, reads } };
  switch (facts.kind) {
    case "chooser":
      return to(errand, { ...base, looks: 0, picks: errand.picks + 1 }, { do: "pick" });
    case "consent":
      // (a consent is pressed only for the errand's own site: a lookalike's request returns elsewhere)
      return facts.returnSite === errand.site ? to(errand, base, { do: "consent" }) : to(errand, base, { do: "stop", why: "consent_other_site" });
    case "identifier":
    case "password": {
      if (reads < STABLE_READS) {
        return to(errand, base, { do: "wait" });
      }
      // The provider shows no session in this browser: their Chrome, once, else a stop that asks them to sign in there. Never the Vault.
      if (errand.where === "cloud" && !errand.moveTried) {
        return to(errand, { ...base, moveTried: true }, { do: "move" });
      }
      return to(errand, base, { do: "stop", why: "provider_no_session" });
    }
    case "loading":
    case "other": {
      if (errand.looks >= MAX_PROVIDER_LOOKS) {
        return to(errand, base, { do: "stop", why: "provider_page" });
      }
      return to(errand, { ...base, looks: errand.looks + 1 }, { do: "wait" });
    }
    default:
      return to(errand, base, { do: "stop", why: "provider_page" });
  }
}

/** The entry stage: the way in is decided here, once. The provider the person named, or the one used before, when the page offers its button; else the site's own fields; else its entry; else a question. */
function entryStep(errand: Errand, facts: Facts): Next {
  const wanted: readonly [Provider | undefined, WayPick][] = [
    [errand.via, "named"],
    [facts.before, "before"],
  ];
  for (const [provider, why] of wanted) {
    if (provider !== undefined && facts.offers.includes(provider)) {
      return to(errand, { stage: "way", way: why, provider, looks: 0 }, { do: "press_provider", provider });
    }
  }
  if (facts.kind === "site_fields" || facts.kind === "site_link_sent") {
    return to(errand, { stage: "site_steps", way: errand.way ?? "vault" }, { do: "site_steps" });
  }
  if (facts.kind === "site_entry" && errand.entries < MAX_ENTRY_PRESSES) {
    return to(errand, { entries: errand.entries + 1 }, { do: "press_entry" });
  }
  if (facts.offers.length > 0) {
    return to(errand, { stage: "way", way: "asked" }, { do: "ask_way", ways: facts.offers });
  }
  if (facts.kind === "site_signed_in_cues") {
    return to(errand, { stage: "site_steps" }, { do: "site_steps" });
  }
  // (a page still drawing after the open shows no way in yet: read again, a few times, before the errand gives up)
  return errand.looks < MAX_PROVIDER_LOOKS ? to(errand, { looks: errand.looks + 1 }, { do: "wait" }) : to(errand, {}, { do: "stop", why: "no_way_in" });
}

/** The page is the errand's own site, after the provider's pages or before them. */
function siteStep(errand: Errand, facts: Facts): Next {
  switch (errand.stage) {
    case "verify_start":
      return to(errand, { stage: "entry" }, { do: "probe", at: "start" });
    case "verify_end":
    case "site_steps":
      return to(errand, {}, { do: "site_steps" });
    case "provider":
    case "way":
      if (errand.sawProvider) {
        // back at the site from the provider: its own steps (password, code, link) and the verdict
        return to(errand, { stage: "site_steps", looks: 0 }, { do: "site_steps" });
      }
      return errand.looks >= MAX_PROVIDER_LOOKS ? to(errand, {}, { do: "stop", why: "no_return" }) : to(errand, { looks: errand.looks + 1 }, { do: "wait" });
    case "entry":
      return entryStep(errand, facts);
  }
}

/**
 * What the errand does on this page. A page at an identity host is a stage of the errand whatever its path, never a new attempt; a page that is neither that nor the errand's site ends
 * the errand's attempt (the flow's `#movedSite`). Stages only move forward through the fixed order.
 */
export function next(errand: Errand, facts: Facts): Next {
  if (facts.identity) {
    return providerStep(errand, facts);
  }
  if (!facts.onSite) {
    // (the errand's own first step loads the bound site itself: the page the call left open is the call's, and the site is the one their words bound, so it is no reason to stop)
    return errand.stage === "verify_start" ? to(errand, { stage: "entry" }, { do: "probe", at: "start" }) : to(errand, {}, { do: "stop", why: "moved_site" });
  }
  return siteStep(errand, facts);
}

/**
 * The only gate in front of a Vault ask from the flow (`#request`): the errand's own site and nothing else. A provider's login is never the Vault's, whatever page it is
 * on, whatever the errand did before it, and whether or not an attempt is bound to a site.
 */
export function mayAsk(errand: Errand, pageSite: string | undefined): boolean {
  return pageSite !== undefined && pageSite === errand.site;
}

/**
 * The page the errand took for the site's form has no field the box gives a place for (the flow's Vault offer was refused on it): the errand is at its entry stage again (its way, once chosen, stays), so
 * the next read of the page as the site's entry presses the site's own sign-in control (`MAX_ENTRY_PRESSES` as before) and the way in is decided once the form that shows comes. A stage only
 * goes back here and in `movedToChrome`.
 */
export const unfillablePage = (errand: Errand): Errand => ({ ...errand, stage: "entry", looks: 0 });

/** The errand goes on in their Chrome (the move worked): it starts again at the verify stage there, with nothing carried from the cloud browser's pages. */
export function movedToChrome(errand: Errand): Errand {
  return {
    ...errand,
    where: "chrome",
    whereFrom: "move",
    stage: "verify_start",
    provider: undefined,
    entries: 0,
    sawProvider: false,
    picks: 0,
    sameKind: undefined,
    looks: 0,
  };
}

/** The errand moved to `stage` (a stage never goes back, except by `movedToChrome`). */
export function inStage(errand: Errand, stage: Stage): Errand {
  return STAGES.indexOf(stage) > STAGES.indexOf(errand.stage) ? { ...errand, stage } : errand;
}

// ---- the site's own button for a provider

/** What a site's button names each provider by (a link or a button). */
const NAME_OF: Readonly<Record<Provider, string>> = Object.freeze({
  google: "google",
  apple: "apple",
  microsoft: "microsoft",
  facebook: "facebook",
  github: "github",
  discord: "discord",
  linkedin: "linkedin",
  x: "(?:x|twitter)",
});
/** The words of a control that names `provider` as the way in with a way-in verb: "with" and the name ("Continue with Google", "Sign in with your Google account"). */
const verbWords = (provider: Provider): RegExp => {
  const prefix = String.raw`(?:(?:continue|sign[ -]?in|log[ -]?in|login|sign[ -]?up|register)(?: up)?\s*(?:with|using|via|through)\s+(?:your\s+|a\s+|an\s+)?)`;
  return new RegExp(String.raw`^${prefix}${NAME_OF[provider]}(?:\s+(?:account|id))?\s*[.!]?$`, "iu");
};
/** The provider's name alone as a control's whole name ("Google"): a bare "X" is a letter, not the company, so it names x only as "Twitter". */
const bareWords = (provider: Provider): RegExp => new RegExp(String.raw`^${provider === "x" ? "twitter" : NAME_OF[provider]}\s*[.!]?$`, "iu");

/** Whether the page shows a way to sign in: a field the box marks for a sign-in, or the site's own sign-in entry. A footer or an app-store badge on a page with neither is no way in. */
const showsSignIn = (page: Observation): boolean =>
  page.nodes.some((node) => fieldKindOf(node) !== undefined || (node.ref !== undefined && presses(node, ENTRY_WORDS)));

/**
 * The site's own button or link for `provider`, chosen by code from the page's controls by the provider's name; never one whose name says more than the provider and the way in. A control that
 * says the way-in verb ("Continue with Google") counts as a button or a link. The bare provider name counts only as a button, and only on a page that also shows a sign-in field or entry:
 * a bare "Apple" or "Google" link in a footer, or a store badge on a signed-in page, is no offer.
 */
export function providerButton(page: Observation, provider: Provider): ObservedNode | undefined {
  const verb = verbWords(provider);
  const bare = bareWords(provider);
  let signIn: boolean | undefined;
  return page.nodes.find((node) => {
    if (node.ref === undefined || (node.role !== "button" && node.role !== "link") || node.states.includes("disabled")) {
      return false;
    }
    const name = nameOf(node);
    if (verb.test(name)) {
      return true;
    }
    if (node.role !== "button" || !bare.test(name)) {
      return false;
    }
    signIn ??= showsSignIn(page);
    return signIn;
  });
}

/** The providers whose button the page offers. */
export function providersOffered(page: Observation): readonly Provider[] {
  return PROVIDERS.filter((provider) => providerButton(page, provider) !== undefined);
}

// ---- the caps

export interface Ledger {
  /** The calls made for the site in the run, and the work each took (ms, counted as it ends). */
  calls: number;
  ms: number;
  /** The last outcome line told for it. */
  last: string | undefined;
  /** The line a stop that a retry cannot change told (`isTerminal`): the next door for the site in the run is answered with it and starts nothing. */
  terminal?: string | undefined;
  /** When the run's attempt sent the site's sign-in mail (its own email typed and submitted, or the site's code or link way pressed) whose link or code was not used since (`MAIL_ONCE_MS`). */
  mailSentAt?: number | undefined;
}

export const newLedger = (): Ledger => ({ calls: 0, ms: 0, last: undefined });

/** Whether a call for the site may start: 3 calls and 6 minutes of Sylo's own work per site per run, and no stop that a retry cannot change (`terminal`). */
export const mayStart = (ledger: Ledger): boolean => ledger.terminal === undefined && ledger.calls < MAX_ERRAND_ATTEMPTS && ledger.ms < ERRAND_CAP_MS;

/** How long one sign-in mail of a site stands in a run before a second may be asked for: ten minutes, the time the mail look reads a mail for (`MAIL_CODE_AFTER_MS`). */
export const MAIL_ONCE_MS = 10 * 60_000;

/** Whether the run may send the site's sign-in mail now: none was sent in the last `MAIL_ONCE_MS`, or the one sent was used (a used mail clears `mailSentAt`). */
export const maySendMail = (ledger: Ledger | undefined, now: number): boolean => ledger?.mailSentAt === undefined || now - ledger.mailSentAt >= MAIL_ONCE_MS;

/**
 * The stops a retry cannot change: the box refused the link it was given (the next link would be refused the same way), the mail could not say which link, the
 * saved login was refused, the site did not take the email or username, a consent was for another site, and the same page came again. The next door for the site in the run is answered
 * with the stop's own line and sends no second mail. A chooser's press that failed is not one: the next door (`--as` with the person's answer) may press it, and is never answered with
 * the chooser's question again. A code the site did not take is not one either: a new code may be asked for.
 */
export function isTerminal(reason: string, why: string): boolean {
  return (
    reason === "wrong_password" ||
    reason === "name_refused" ||
    (reason === "no_way_in" && ["link", "link_ambiguous", "consent_other_site", "again"].includes(why))
  );
}

// ---- the person's own words name a provider

/** What the person's words say for each provider (a word, never a button's). */
const SAID: Readonly<Record<Provider, RegExp>> = Object.freeze({
  google: /\bgoogle\b/iu,
  apple: /\bapple\b/iu,
  microsoft: /\bmicrosoft\b/iu,
  facebook: /\bfacebook\b/iu,
  github: /\bgithub\b/iu,
  discord: /\bdiscord\b/iu,
  linkedin: /\blinkedin\b/iu,
  x: /\btwitter\b|\bx\.com\b|\b(?:with|via|using|through|on) x\b/iu,
});

/** Whether any of the person's own `words` names `provider` as a way in. The only way a `--with` counts; a page, a mail or a file never says it. */
export const namesProvider = (words: readonly string[], provider: Provider): boolean => words.some((each) => SAID[provider].test(each));

/** How a provider is written after a word that says the way in. */
const WAY_IN_NAME: Readonly<Record<Provider, string>> = Object.freeze({
  google: "google",
  apple: "apple",
  microsoft: "microsoft",
  facebook: "facebook",
  github: "github",
  discord: "discord",
  linkedin: "linkedin",
  x: "(?:x|twitter)",
});

/**
 * Whether the person's own `words` name `provider` as the way in: right after a word that says one ("with", "using", "via", "through", so "sign in with Google" and "continue with Google"),
 * not merely somewhere ("sign in to Notion and check my Google calendar" names no way in). The only reading of a way the call did not carry itself (`viaOf`).
 */
export const namesWayIn = (words: readonly string[], provider: Provider): boolean =>
  words.some((each) =>
    new RegExp(`\\b(?:with|using|via|through)\\s+(?:(?:my|their|your|the|a|an)\\s+)?(?:own\\s+)?${WAY_IN_NAME[provider]}\\b`, "iu").test(each),
  );

/** The site's own company as a provider word when the site is that provider's (google.com is Google, twitter.com and x.com are X): a site never takes itself as the way in. */
export const providerOfSite = (site: string): Provider | undefined => {
  const label = site.split(".")[0] ?? "";
  if (label === "twitter") {
    return "x";
  }
  return isProvider(label) ? label : undefined;
};

/**
 * The way in the person's own words name for `site`: `--with` when their words name it anywhere (`named`, by `namesProvider`); else the one provider their words give as the way in
 * (`wayIn`, by `namesWayIn`), whether or not `--with` was passed. Never a site's own company (google.com never takes Google as the way in), never a guess among several, and never a page,
 * a mail or a file.
 */
export function viaOf(site: string, named: readonly Provider[], wayIn: readonly Provider[], withWord: string | undefined): Provider | undefined {
  const own = providerOfSite(site);
  if (withWord !== undefined && isProvider(withWord) && withWord !== own && named.includes(withWord)) {
    return withWord;
  }
  const given = wayIn.filter((each) => each !== own);
  return given.length === 1 ? given[0] : undefined;
}
