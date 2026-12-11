// The sign-in errand's decisions on their own: pure, a page's facts in and the next step out. The Vault is asked for a login of the errand's own site, or of the
// provider only once the provider showed it has no session here and their Chrome was not an answer.

import type { Observation, ObservedNode } from "@sylo/protocol/box/observation";
import { describe, expect, it } from "vitest";
import type { PageKind } from "./page-kind.ts";
import {
  ERRAND_CAP_MS,
  type Errand,
  type Facts,
  inStage,
  isTerminal,
  MAIL_ONCE_MS,
  MAX_ERRAND_ATTEMPTS,
  mayAsk,
  maySendMail,
  mayStart,
  movedToChrome,
  namesChrome,
  namesProvider,
  namesWayIn,
  newErrand,
  newLedger,
  next,
  type Provider,
  providerButton,
  providersOffered,
  type SiteBound,
  type Step,
  viaOf,
  whereFromOf,
} from "./signin-errand.ts";

const facts = (kind: PageKind, changes: Partial<Facts> = {}): Facts => ({
  kind,
  onSite: !["chooser", "consent", "identifier", "password"].includes(kind),
  identity: ["chooser", "consent", "identifier", "password"].includes(kind),
  returnSite: undefined,
  offers: [],
  before: undefined,
  ...changes,
});
const start = (changes: Partial<Parameters<typeof newErrand>[0]> = {}): Errand =>
  newErrand({ site: "example.com", via: "google", bound: "typed", where: "cloud", ...changes });

/** The steps of `pages` in order, each given to `next` with the errand it left. */
function walk(errand: Errand, pages: readonly Facts[]): { readonly steps: Step[]; readonly errand: Errand } {
  const steps: Step[] = [];
  let state = errand;
  for (const page of pages) {
    const result = next(state, page);
    steps.push(result.step);
    state = result.errand;
  }
  return { steps, errand: state };
}

describe("the errand's order (G1a)", () => {
  it("never asks for a login of the provider's site: the move to their Chrome once, then a stop that says what to do", () => {
    const identifier = facts("identifier");
    const landing = facts("site_entry", { offers: ["google"] });
    // cloud: landing, then the provider's identifier page three reads in a row
    const cloud = walk(start(), [landing, landing, identifier, identifier]);
    expect(cloud.steps.map((step) => step.do)).toEqual(["probe", "press_provider", "wait", "move"]);
    // the move did not come about: the next read of the page is a stop, never the provider's own login
    const after = next(cloud.errand, identifier);
    expect(after.step).toEqual({ do: "stop", why: "provider_no_session" });
    expect(mayAsk(after.errand, "google.com")).toBe(false);
    // in the person's Chrome from the start, with nothing to move to: two reads, then the stop
    const chrome = walk(start({ where: "chrome" }), [identifier, identifier]);
    expect(chrome.steps).toEqual([{ do: "wait" }, { do: "stop", why: "provider_no_session" }]);
    // the password page of the provider is the same
    expect(next(walk(start({ where: "chrome" }), [facts("password")]).errand, facts("password")).step).toEqual({ do: "stop", why: "provider_no_session" });
    // at no point was the provider's login askable
    for (const state of [start(), cloud.errand, after.errand, walk(start(), [landing, landing, identifier]).errand]) {
      expect(mayAsk(state, "google.com")).toBe(false);
    }
  });

  it("the gate: the errand's own site, and no other, whatever the errand did before and whatever page it is on", () => {
    const errand = start();
    expect(mayAsk(errand, "example.com")).toBe(true);
    expect(mayAsk(errand, "example.net")).toBe(false);
    expect(mayAsk(errand, undefined)).toBe(false);
    expect(mayAsk(errand, "google.com")).toBe(false);
    // (the errand that did everything the old rule wanted before a provider login, its stage and its move included)
    const worn = { ...errand, stage: "provider" as const, moveTried: true, sawProvider: true, provider: "google" as const };
    expect(mayAsk(worn, "google.com")).toBe(false);
    expect(mayAsk(worn, "example.net")).toBe(false);
    expect(mayAsk({ ...worn, stage: "site_steps" }, "google.com")).toBe(false);
    expect(mayAsk(worn, "example.com")).toBe(true);
  });

  it("walks the stages in the fixed order: verify, entry, way, provider, site steps", () => {
    const run = walk(start(), [
      facts("site_entry"),
      facts("site_entry"),
      facts("site_other", { offers: ["apple", "google"] }),
      facts("chooser"),
      facts("site_other"),
    ]);
    expect(run.steps.map((step) => step.do)).toEqual(["probe", "press_entry", "press_provider", "pick", "site_steps"]);
    expect(run.errand.stage).toBe("site_steps");
    expect(run.errand.way).toBe("named");
    expect(run.steps[2]).toEqual({ do: "press_provider", provider: "google" });
  });

  it("takes the provider the person named, else the one used before, else the site's own fields, else asks", () => {
    const offers = ["apple", "google"] as const;
    const ready = (errand: Errand): Errand => next(errand, facts("site_entry")).errand;
    expect(next(ready(start({ via: "apple" })), facts("site_other", { offers })).step).toEqual({ do: "press_provider", provider: "apple" });
    expect(next(ready(start({ via: undefined })), facts("site_other", { offers, before: "google" })).step).toEqual({
      do: "press_provider",
      provider: "google",
    });
    expect(next(ready(start({ via: undefined })), facts("site_fields", { offers })).step.do).toBe("site_steps");
    expect(next(ready(start({ via: undefined })), facts("site_other", { offers })).step).toEqual({ do: "ask_way", ways: offers });
    // a named provider the page does not offer is not swapped for another
    expect(next(ready(start({ via: "apple" })), facts("site_other", { offers: ["google"] })).step.do).toBe("ask_way");
  });

  it("presses the site's own entry at most twice, then stops", () => {
    const run = walk(
      start({ via: undefined }),
      Array.from({ length: 12 }, () => facts("site_entry")),
    );
    const steps = run.steps.map((step) => step.do);
    expect(steps.slice(0, 3)).toEqual(["probe", "press_entry", "press_entry"]);
    // a page that still shows no way in is read again, six times, and only then is the errand's end a stop
    expect(steps.slice(3, 9)).toEqual(Array(6).fill("wait"));
    expect(steps.slice(9)).toEqual(["stop", "stop", "stop"]);
  });

  it("a consent is pressed only for the errand's own site", () => {
    expect(next(start(), facts("consent", { returnSite: "example.com" })).step.do).toBe("consent");
    expect(next(start(), facts("consent", { returnSite: "example.net" })).step).toEqual({ do: "stop", why: "consent_other_site" });
    expect(next(start(), facts("consent")).step.do).toBe("stop");
  });

  it("a loading provider page is read again, six times at most", () => {
    const run = walk(
      start(),
      Array.from({ length: 8 }, () => facts("loading", { identity: true, onSite: false })),
    );
    expect(run.steps.map((step) => step.do)).toEqual(["wait", "wait", "wait", "wait", "wait", "wait", "stop", "stop"]);
  });

  it("a page that is neither the errand's site nor an identity page ends the attempt; every errand has a bound site and begins at the verify stage", () => {
    // (before the errand has begun the page is the call's, and the errand loads the site its words bound itself)
    expect(next(start(), facts("other", { onSite: false })).step).toEqual({ do: "probe", at: "start" });
    expect(next(inStage(start(), "entry"), facts("other", { onSite: false })).step).toEqual({
      do: "stop",
      why: "moved_site",
    });
    const hinted = newErrand({ site: "example.com", bound: "hint", where: "cloud" });
    expect(hinted.stage).toBe("verify_start");
    expect(next(hinted, facts("site_entry")).step.do).toBe("probe");
    expect(next(hinted, facts("chooser")).step.do).toBe("pick");
  });

  it("the move to their Chrome restarts the errand at the first stage in that browser", () => {
    const moved = movedToChrome({ ...start(), stage: "provider", provider: "google", sawProvider: true, moveTried: true });
    expect(moved).toMatchObject({ where: "chrome", stage: "verify_start", provider: undefined, sawProvider: false, moveTried: true });
  });

  it("three calls and six minutes of work for a site in a run, no more", () => {
    const ledger = newLedger();
    expect(mayStart(ledger)).toBe(true);
    ledger.calls = MAX_ERRAND_ATTEMPTS;
    expect(mayStart(ledger)).toBe(false);
    expect(mayStart({ calls: 1, ms: ERRAND_CAP_MS, last: undefined })).toBe(false);
  });

  it("a stop a retry cannot change is remembered for the site: the next call is not started", () => {
    const ledger = newLedger();
    expect(mayStart(ledger)).toBe(true);
    ledger.terminal = "stopped line";
    expect(mayStart(ledger)).toBe(false);
    for (const [reason, why] of [
      ["no_way_in", "link"],
      ["no_way_in", "link_ambiguous"],
      ["no_way_in", "consent_other_site"],
      ["no_way_in", "again"],
      ["wrong_password", "error"],
      ["name_refused", "again"],
    ] as const) {
      expect(isTerminal(reason, why), `${reason}:${why}`).toBe(true);
    }
    // a stop another try may change is not remembered
    for (const [reason, why] of [
      ["no_way_in", "needs_step"],
      ["no_way_in", "type"],
      // (a chooser's press that failed: the next door, `--as` with the person's answer, may press it; sso-r5b run1)
      ["no_way_in", "pick"],
      ["no_way_in", "pick_refused"],
      // (a code the site did not take: a new code may be asked for)
      ["code_refused", "again"],
      ["timed_out", "look"],
      ["no_code", "expired"],
    ] as const) {
      expect(isTerminal(reason, why), `${reason}:${why}`).toBe(false);
    }
  });

  it("one sign-in mail per site per run per ten minutes, until it is used", () => {
    const ledger = newLedger();
    expect(maySendMail(ledger, 1_000)).toBe(true);
    ledger.mailSentAt = 1_000;
    expect(maySendMail(ledger, 1_000 + MAIL_ONCE_MS - 1)).toBe(false);
    expect(maySendMail(ledger, 1_000 + MAIL_ONCE_MS)).toBe(true);
    ledger.mailSentAt = undefined;
    expect(maySendMail(ledger, 2_000)).toBe(true);
    expect(maySendMail(undefined, 2_000)).toBe(true);
  });
});

describe("the person's own words name the way in", () => {
  it("names a provider only by a word of theirs", () => {
    expect(namesProvider(["Sign me in to Perplexity with Google"], "google")).toBe(true);
    expect(namesProvider(["Sign me in to Perplexity with Google"], "apple")).toBe(false);
    expect(namesProvider(["sign me in to Perplexity"], "google")).toBe(false);
    expect(namesProvider(["log in on x"], "x")).toBe(true);
    expect(namesProvider(["Fix the x axis"], "x")).toBe(false);
    // the provider's name only as a word of its own, never inside another
    expect(namesProvider(["I googled it"], "google")).toBe(false);
    expect(namesProvider(["a pineapple recipe"], "apple")).toBe(false);
    expect(namesProvider(["xenon and xbox"], "x")).toBe(false);
  });
});

describe("the site's own button for a provider", () => {
  const node = (role: ObservedNode["role"], name: string, ref: string, states: ObservedNode["states"] = []): ObservedNode => ({
    depth: 0,
    role,
    name,
    ref,
    states,
  });
  const page = (nodes: readonly ObservedNode[]): Observation => ({ title: "t", url: "https://www.example.com/login", tabs: [], nodes, more: 0 });

  it("is chosen by the provider's name and by nothing a page says besides", () => {
    const observed = page([
      node("button", "Continue with Apple", "e1"),
      node("button", "Continue with Google", "e2"),
      node("link", "Sign in with your Microsoft account", "e3"),
      node("button", "Google Workspace pricing", "e4"),
      node("button", "Google", "e5"),
      node("text", "Continue with Discord", "e6"),
    ]);
    expect(providerButton(observed, "google")?.ref).toBe("e2");
    expect(providerButton(observed, "microsoft")?.ref).toBe("e3");
    expect(providerButton(observed, "discord")).toBeUndefined();
    expect(providersOffered(observed)).toEqual(["google", "apple", "microsoft"]);
  });

  it("G2: the bare provider name is a button and never a link, and only on a page that shows a sign-in field or entry; a way-in verb is a button or a link anywhere", () => {
    // a footer link named Apple, on a signed-in page or any other
    expect(providerButton(page([node("link", "Apple", "e1"), node("link", "Sign in", "e2")]), "apple")).toBeUndefined();
    // a lone Google button on a page with no sign-in field and no sign-in entry
    expect(providerButton(page([node("button", "Google", "e1"), node("link", "Orders", "e2"), node("link", "Sign out", "e3")]), "google")).toBeUndefined();
    expect(providersOffered(page([node("button", "Google", "e1"), node("button", "Facebook", "e2"), node("link", "Orders", "e3")]))).toEqual([]);
    // a search box is no sign-in field
    expect(providerButton(page([node("button", "Google", "e1"), node("searchbox", "Search", "e2")]), "google")).toBeUndefined();
    // the same button beside a sign-in field or the site's sign-in entry
    expect(providerButton(page([node("button", "Google", "e1"), node("textbox", "Email", "e2", ["fills-username"])]), "google")?.ref).toBe("e1");
    expect(providerButton(page([node("button", "Google", "e1"), node("button", "Sign in", "e2")]), "google")?.ref).toBe("e1");
    // "Continue with Google" counts as a button or a link, with nothing else on the page
    expect(providerButton(page([node("button", "Continue with Google", "e1")]), "google")?.ref).toBe("e1");
    expect(providerButton(page([node("link", "Continue with Google", "e1")]), "google")?.ref).toBe("e1");
  });

  it("a bare X control is a letter, not the company: x is offered only with a way-in verb, or as Twitter", () => {
    expect(providerButton(page([node("button", "X", "e1")]), "x")).toBeUndefined();
    expect(providerButton(page([node("button", "Continue with X", "e2")]), "x")?.ref).toBe("e2");
    // (a bare name is a button, never a link)
    expect(providerButton(page([node("link", "Twitter", "e3")]), "x")).toBeUndefined();
    expect(providerButton(page([node("link", "Continue with Twitter", "e3")]), "x")?.ref).toBe("e3");
    expect(providerButton(page([node("button", "Twitter", "e3"), node("textbox", "Email", "e4", ["fills-username"])]), "x")?.ref).toBe("e3");
    expect(providersOffered(page([node("button", "X", "e1"), node("button", "Close", "e2")]))).toEqual([]);
  });
});

describe("the way in read from the person's words", () => {
  it("is the one provider their words give as the way in, with or without `--with`, and nothing when they give none", () => {
    expect(viaOf("example.com", ["google"], ["google"], undefined)).toBe("google");
    expect(viaOf("example.com", ["google"], ["google"], "google")).toBe("google");
    expect(viaOf("example.com", [], [], undefined)).toBeUndefined();
    expect(viaOf("example.com", [], [], "google")).toBeUndefined();
    // named in passing, not as the way in
    expect(viaOf("example.com", ["google"], [], undefined)).toBeUndefined();
  });

  it("takes `--with` only when their words name it, and no guess among several", () => {
    expect(viaOf("example.com", ["google", "apple"], ["google", "apple"], "apple")).toBe("apple");
    expect(viaOf("example.com", ["google", "apple"], ["google", "apple"], undefined)).toBeUndefined();
    expect(viaOf("example.com", ["google"], ["google"], "apple")).toBe("google");
    expect(viaOf("example.com", ["google"], ["google"], "not_a_provider")).toBe("google");
  });

  it("never takes a site's own company as the way in", () => {
    expect(viaOf("google.com", ["google"], ["google"], "google")).toBeUndefined();
    expect(viaOf("github.com", ["github"], ["github"], undefined)).toBeUndefined();
    expect(viaOf("twitter.com", ["x"], ["x"], undefined)).toBeUndefined();
    expect(viaOf("github.com", ["github", "google"], ["github", "google"], undefined)).toBe("google");
  });

  it("reads a provider as the way in only after a word that says one", () => {
    const wayIn = (said: string, provider: Provider): boolean => namesWayIn([said], provider);
    expect(wayIn("Sign me in to Perplexity with Google", "google")).toBe(true);
    expect(wayIn("sign in using my Google account", "google")).toBe(true);
    expect(wayIn("log in via Apple", "apple")).toBe(true);
    expect(wayIn("continue with GitHub", "github")).toBe(true);
    expect(wayIn("sign in with X", "x")).toBe(true);
    expect(wayIn("Sign in to Notion and check my Google calendar", "google")).toBe(false);
    expect(wayIn("Sign in to Notion, then email Apple support", "apple")).toBe(false);
    expect(wayIn("Sign in to Notion with Google", "apple")).toBe(false);
  });
});

describe("how the errand's site was bound, and where its browser came from", () => {
  it("G3 has no member for a refusal or a question: re-adding `refused`, `asked` or `no` to the type fails the typecheck", () => {
    const bound: SiteBound[] = ["typed", "brand", "hint"];
    // @ts-expect-error a refusal is no way to bind a site
    bound.push("refused");
    // @ts-expect-error a Yes or No question about the site is none either
    bound.push("asked");
    // @ts-expect-error nor is a site left unbound
    bound.push("no");
    // @ts-expect-error nor is "none": no lab errand is of the provider stage alone
    bound.push("none");
    expect(bound).toHaveLength(7);
    // the errand needs its binding to be made: a call with no bound site cannot be passed to `newErrand`
    // @ts-expect-error `bound` is required
    newErrand({ site: "example.com", where: "cloud" });
  });

  it("G8 reads their words once for where it works: their Chrome named, the default when none is, no box at home", () => {
    expect(namesChrome(["Sign me in to Perplexity in my Chrome"])).toBe(true);
    expect(namesChrome(["sign in to Perplexity with Google in Chrome please"])).toBe(true);
    expect(namesChrome(["Sign me in to Perplexity with Google"])).toBe(false);
    expect(namesChrome(["Sign me in to chromecast.example"])).toBe(false);
    expect(whereFromOf({ namesChrome: false, home: false })).toBe("default");
    expect(whereFromOf({ namesChrome: true, home: false })).toBe("words");
    expect(whereFromOf({ namesChrome: false, home: true })).toBe("no_box");
    expect(whereFromOf({ namesChrome: true, home: true })).toBe("no_box");
    // the move to their Chrome is its own word
    expect(movedToChrome(start()).whereFrom).toBe("move");
    expect(newErrand({ site: "example.com", bound: "hint", where: "cloud", whereFrom: "default" })).toMatchObject({ where: "cloud", whereFrom: "default" });
  });
});
