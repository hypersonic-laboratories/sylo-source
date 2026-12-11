import { describe, expect, test } from "vitest";
import {
  answersByItself,
  asksOnce,
  BY_ITSELF_A_DAY,
  BY_ITSELF_A_RUN,
  BY_ITSELF_AN_HOUR,
  BY_ITSELF_ANSWERS_A_RUN,
  BY_ITSELF_SKEW_MS,
  BY_ITSELF_WHYS,
  type ByItselfCandidate,
  type ByItselfInput,
  type ByItselfLook,
  byItselfChoice,
  chooseAnswer,
  DAY_MS,
  HOUR_MS,
  type Near,
  REQUEST_OPEN_MS,
} from "./signin-by-itself.ts";

const NOW = 1_800_000_000_000;
const ORIGIN = "https://app.example.com";
/** A login, `exact` where it names the request's origin (what the device's look says of it, change `signin-exact-first`), else saying nothing of how near. */
const login = (id: string, origins: readonly string[] = [ORIGIN], hasPassword = true, at?: number): ByItselfCandidate => ({
  id,
  origins,
  hasPassword,
  ...(at === undefined ? {} : { at }),
  ...(origins.includes(ORIGIN) ? { near: "exact" as const } : {}),
});
/** A login that holds a username (and a password, unless `hasPassword` is false). */
const named = (id: string, hasPassword = true, origins: readonly string[] = [ORIGIN]): ByItselfCandidate => ({
  ...login(id, origins, hasPassword),
  hasUsername: true,
});
const seed = (id: string, origins: readonly string[] = [ORIGIN]): ByItselfCandidate => ({
  id,
  origins,
  ...(origins.includes(ORIGIN) ? { near: "exact" as const } : {}),
});
/** A request read just after it opened, with the vault open and one login at the exact origin: the answer, which each test then spoils. */
function input(over: Partial<Omit<ByItselfInput, "look">> & { look?: ByItselfInput["look"] | Partial<ByItselfLook> | "wait" } = {}): ByItselfInput {
  const { look, ...rest } = over;
  const defaults: ByItselfLook = { neverFilled: false, found: [login("only")], domain: "example.com", topDomain: "example.com" };
  let looked: ByItselfInput["look"] = () => ({ ...defaults, ...(typeof look === "object" ? look : {}) });
  if (look === "wait") {
    looked = () => "wait";
  } else if (typeof look === "function") {
    looked = look;
  }
  return {
    request: { state: "open", expires: NOW + REQUEST_OPEN_MS - 5_000, runId: "run-1", origin: ORIGIN },
    now: NOW,
    ...rest,
    look: looked,
  };
}

describe("rule 593: the one choice", () => {
  test("the caps are the rule's: 3 logins and 8 answers for a run, 12 logins in an hour, 20 in a day, a request read up to 2 minutes ahead", () => {
    expect([BY_ITSELF_A_RUN, BY_ITSELF_ANSWERS_A_RUN, BY_ITSELF_AN_HOUR, BY_ITSELF_A_DAY, BY_ITSELF_SKEW_MS, HOUR_MS, DAY_MS, REQUEST_OPEN_MS]).toEqual([
      3, 8, 12, 20, 120_000, 3_600_000, 86_400_000, 86_400_000,
    ]);
  });

  test("one exact login answers", () => {
    expect(byItselfChoice(input())).toBe("only");
  });

  test("one exact seed answers, and a seed holds no password to ask about", () => {
    expect(byItselfChoice(input({ look: { found: [seed("code")] } }))).toBe("code");
  });

  test("several logins at the origin: the one this run used, else the last filled here, else the newest, ties by id", () => {
    const found = [login("a", [ORIGIN], true, 100), login("b", [ORIGIN], true, 300), login("c", [ORIGIN], true, 300), login("d", [ORIGIN], true, 200)];
    // nothing remembered: the newest, the tie by id
    expect(byItselfChoice(input({ look: { found } }))).toBe("b");
    // the last filled here beats a newer one
    expect(byItselfChoice(input({ look: { found, hints: { used: { a: NOW - 5_000, d: NOW - 9_000 } } } }))).toBe("a");
    // the person's default beats the last filled
    expect(byItselfChoice(input({ look: { found, hints: { defaults: ["d"], used: { a: NOW - 5_000 } } } }))).toBe("d");
    // the one this run used beats every other word
    expect(byItselfChoice(input({ look: { found, hints: { pinned: "c", defaults: ["d"], used: { a: NOW - 5_000 } } } }))).toBe("c");
  });

  test("hints only order what the core says takes in the origin: one it does not list is never chosen, however the hints rank it", () => {
    // `found` is what the vault's look read as taking in the origin (rule 181: its own origins, or the same site on the same port): a login of another
    // site is not in it, and a hint for it adds nothing
    const found = [login("here", [ORIGIN], true, 1), login("shop", ["https://shop.example.com"], true, 2)];
    const hints = { pinned: undefined, defaults: ["elsewhere"], used: { elsewhere: NOW } };
    // the exact one answers before a newer one kept for another page of the site (change signin-exact-first)
    expect(byItselfChoice(input({ look: { found, hints } }))).toBe("here");
    // the person's choice for this address only orders: one kept for another page of the site is still asked once (change signin-site-asks-once)
    expect(byItselfChoice(input({ look: { found, hints: { ...hints, chosen: "shop" } } }))).toEqual({ final: false, why: "level" });
    // a run that already answered with a login this origin no longer offers answers nothing more: it never switches account
    expect(byItselfChoice(input({ look: { found, hints: { pinned: "elsewhere" } } }))).toMatchObject({ final: true });
    expect(byItselfChoice(input({ look: { found: [], hints: { defaults: ["elsewhere"] } } }))).toMatchObject({ final: true });
  });

  test("a login with no password neither answers nor blocks", () => {
    expect(byItselfChoice(input({ look: { found: [login("pw", [ORIGIN], true, 1), login("google", [ORIGIN], false, 999)] } }))).toBe("pw");
    expect(
      byItselfChoice(input({ look: { found: [login("google", [ORIGIN], false, 999)], hints: { defaults: ["google"], used: { google: NOW } } } })),
    ).toMatchObject({ final: true });
  });

  test("the one login holding no password is not an answer", () => {
    expect(byItselfChoice(input({ look: { found: [login("google", [ORIGIN], false)] } }))).toMatchObject({ final: true });
  });

  test("none at all leaves the card", () => {
    expect(byItselfChoice(input({ look: { found: [] } }))).toMatchObject({ final: true });
  });

  test("a site the person never fills, named by the origin or by the page, leaves the card even with one exact login", () => {
    expect(byItselfChoice(input({ look: { neverFilled: true } }))).toMatchObject({ final: true });
  });

  test("a domain that can't be told leaves the card", () => {
    expect(byItselfChoice(input({ look: { domain: undefined } }))).toMatchObject({ final: true });
  });

  test("a frame and a page of two sites leave the card", () => {
    expect(byItselfChoice(input({ look: { domain: "example.com", topDomain: "evil.test" } }))).toMatchObject({ final: true });
    expect(byItselfChoice(input({ look: { topDomain: undefined } }))).toMatchObject({ final: true });
  });

  test("the device's own words (keys open, request named, task held) wait, and are asked only once the request is settled", () => {
    expect(byItselfChoice(input({ look: "wait" }))).toMatchObject({ final: false });
    let asked = 0;
    const counting = (): "wait" => {
      asked += 1;
      return "wait";
    };
    byItselfChoice(input({ request: { state: "filling", expires: NOW + 10_000, runId: "r", origin: ORIGIN }, look: counting }));
    byItselfChoice(input({ request: { link: true, state: "open", expires: NOW + 10_000, runId: "r", origin: ORIGIN }, look: counting }));
    expect(asked).toBe(0);
    byItselfChoice(input({ look: counting }));
    expect(asked).toBe(1);
  });

  test("a link has nothing to answer with, whatever else holds", () => {
    expect(byItselfChoice(input({ request: { link: true, state: "open", expires: NOW + 10_000, runId: "r", origin: ORIGIN } }))).toMatchObject({ final: true });
  });

  test("a request that is not open, is over, or opened too far ahead of this clock is final", () => {
    const base = { runId: "r", origin: ORIGIN };
    expect(byItselfChoice(input({ request: { ...base, state: "filling", expires: NOW + 10_000 } }))).toMatchObject({ final: true });
    expect(byItselfChoice(input({ request: { ...base, state: "open", expires: NOW } }))).toMatchObject({ final: true });
    // Opened just inside the skew ahead of this clock: answered; just past it: not trusted.
    expect(byItselfChoice(input({ request: { ...base, state: "open", expires: NOW + REQUEST_OPEN_MS + BY_ITSELF_SKEW_MS } }))).toBe("only");
    expect(byItselfChoice(input({ request: { ...base, state: "open", expires: NOW + REQUEST_OPEN_MS + BY_ITSELF_SKEW_MS + 1 } }))).toMatchObject({
      final: true,
    });
  });

  test("a request read long after it opened is answered all the same, while it is open", () => {
    expect(byItselfChoice(input({ request: { state: "open", expires: NOW + 1_000, runId: "r", origin: ORIGIN } }))).toBe("only");
  });
});

describe("chooseAnswer", () => {
  test("none, or only logins with no password, is nothing", () => {
    expect(chooseAnswer([])).toBeUndefined();
    expect(chooseAnswer([login("a", [ORIGIN], false)])).toBeUndefined();
    expect(chooseAnswer([seed("s")])?.id).toBe("s");
  });

  test("it only orders what it is given: a hint for an item not given adds nothing", () => {
    expect(chooseAnswer([login("a", [ORIGIN], true, 1)], { defaults: ["zzz"], used: { zzz: NOW } })?.id).toBe("a");
  });

  test("the ranking is total: newest, then id, whatever the order given", () => {
    const rows = [login("b", [ORIGIN], true, 5), login("a", [ORIGIN], true, 5), login("c", [ORIGIN], true, 1)];
    expect(chooseAnswer(rows)?.id).toBe("a");
    expect(chooseAnswer([...rows].reverse())?.id).toBe("a");
  });
});

describe("change signin-exact-first: the login saved for the page's own address answers first", () => {
  const near = (id: string, how: Near | undefined, at?: number): ByItselfCandidate => {
    const { near: _exact, ...plain } = login(id, [ORIGIN], true, at);
    return { ...plain, ...(how === undefined ? {} : { near: how }) };
  };

  test("an exact login beats a newer site login, one used later and one an earlier build made a default", () => {
    const rows = [near("exact", "exact", 1), near("work", "site", 9)];
    expect(chooseAnswer(rows)?.id).toBe("exact");
    expect(chooseAnswer(rows, { used: { work: NOW } })?.id).toBe("exact");
    expect(chooseAnswer(rows, { defaults: ["work"] })?.id).toBe("exact");
    expect(chooseAnswer([...rows].reverse(), { defaults: ["work"], used: { work: NOW } })?.id).toBe("exact");
  });

  test("www beats any other site, and exact beats www", () => {
    expect(chooseAnswer([near("site", "site", 9), near("www", "www", 1)])?.id).toBe("www");
    expect(chooseAnswer([near("www", "www", 9), near("exact", "exact", 1)])?.id).toBe("exact");
    expect(chooseAnswer([near("site", "site", 9), near("www", "www", 5), near("exact", "exact", 1)])?.id).toBe("exact");
  });

  test("a candidate with no tier ranks as a site, behind every nearer one and by the old hints among sites", () => {
    expect(chooseAnswer([near("none", undefined, 9), near("www", "www", 1)])?.id).toBe("www");
    expect(chooseAnswer([near("none", undefined, 1), near("site", "site", 9)])?.id).toBe("site");
    expect(chooseAnswer([near("none", undefined, 1), near("site", "site", 9)], { defaults: ["none"] })?.id).toBe("none");
  });

  test("the pin still ranks first, and a pin not among those that can answer is no answer", () => {
    const rows = [near("exact", "exact", 9), near("work", "site", 1)];
    expect(chooseAnswer(rows, { pinned: "work" })?.id).toBe("work");
    expect(chooseAnswer(rows, { pinned: "gone", chosen: "exact" })).toBeUndefined();
    expect(chooseAnswer([near("exact", "exact"), { ...near("work", "site"), hasPassword: false }], { pinned: "work" })).toBeUndefined();
  });

  test("the login the person chose for this address beats an exact one, and the pin beats it", () => {
    const rows = [near("exact", "exact", 9), near("work", "site", 1)];
    expect(chooseAnswer(rows, { chosen: "work" })?.id).toBe("work");
    expect(chooseAnswer(rows, { chosen: "work", pinned: "exact" })?.id).toBe("exact");
    // a choice for an item not given adds nothing
    expect(chooseAnswer(rows, { chosen: "zzz" })?.id).toBe("exact");
  });

  test("what cannot answer is dropped before the ranking: no password, or no username for a username step", () => {
    const rows = [{ ...near("exact", "exact"), hasPassword: false }, near("site", "site")];
    expect(chooseAnswer(rows)?.id).toBe("site");
    const names = [
      { ...near("exact", "exact"), hasUsername: false },
      { ...near("site", "site"), hasUsername: true },
    ];
    expect(chooseAnswer(names, {}, "username")?.id).toBe("site");
  });

  test("ties of one tier are still settled by the newest, then id", () => {
    const rows = [near("b", "www", 5), near("a", "www", 5), near("c", "www", 1)];
    expect(chooseAnswer(rows)?.id).toBe("a");
    expect(chooseAnswer([...rows].reverse())?.id).toBe("a");
  });

  test("at Transcendence, two logins for example.com and the newer work.example.com answer at example.com with the example.com one", () => {
    const found = [
      { ...login("home", ["https://example.com"], true, 1), near: "exact" as const },
      { ...login("work", ["https://work.example.com"], true, 9), near: "site" as const },
    ];
    const request = { state: "open", expires: NOW + REQUEST_OPEN_MS - 5_000, runId: "run-1", origin: "https://example.com" };
    expect(byItselfChoice(input({ request, look: { found } }))).toBe("home");
  });

  test("a frame and its page of one registrable domain but two login sites is other_site_frame", () => {
    expect(byItselfChoice(input({ look: { sameSite: false } }))).toEqual({ final: true, why: "other_site_frame" });
    expect(byItselfChoice(input({ look: { sameSite: true } }))).toBe("only");
  });
});

describe("capability signin_username: a step that asks for the email or username alone", () => {
  const username = { state: "open", expires: NOW + REQUEST_OPEN_MS - 5_000, runId: "run-1", origin: ORIGIN, field: "username" } as const;

  test("one exact-origin login with a username and no password answers it; the same login says no_password to a password request", () => {
    const only = named("google", false);
    expect(byItselfChoice(input({ request: username, look: { found: [only] } }))).toBe("google");
    expect(byItselfChoice(input({ look: { found: [only] } }))).toEqual({ final: true, why: "no_password" });
  });

  test("exact-origin logins that hold no username say no_username, never no_password", () => {
    expect(byItselfChoice(input({ request: username, look: { found: [login("a"), login("b", [ORIGIN], false)] } }))).toEqual({
      final: true,
      why: "no_username",
    });
  });

  test("none that takes in the site is not_exact_site", () => {
    expect(byItselfChoice(input({ request: username, look: { found: [] } }))).toEqual({ final: true, why: "not_exact_site" });
    expect(byItselfChoice(input({ request: username, look: { found: [named("mine", false)] } }))).toBe("mine");
  });

  test("a task that answered with a login that is no longer a candidate answers nothing, and never switches account", () => {
    expect(byItselfChoice(input({ request: username, look: { found: [named("b")], hints: { pinned: "a" } } }))).toEqual({ final: true, why: "no_username" });
    expect(chooseAnswer([named("b")], { pinned: "a" }, "username")).toBeUndefined();
    expect(chooseAnswer([named("a"), named("b")], { pinned: "b" }, "username")?.id).toBe("b");
  });

  test("a login with a username needs no password to be chosen, and one without a username is no candidate", () => {
    expect(chooseAnswer([named("a", false), login("b")], {}, "username")?.id).toBe("a");
    expect(chooseAnswer([login("b")], {}, "username")).toBeUndefined();
    expect(chooseAnswer([named("a", false)])).toBeUndefined();
  });

  test("the never-fill rail and the other-site frame apply as to a password request", () => {
    expect(byItselfChoice(input({ request: username, look: { found: [named("x")], neverFilled: true } }))).toEqual({ final: true, why: "never_fill" });
    expect(byItselfChoice(input({ request: username, look: { found: [named("x")], domain: "example.com", topDomain: "evil.test" } }))).toEqual({
      final: true,
      why: "other_site_frame",
    });
  });
});

describe("rule 593: nothing but the login's own word stands between a login and its answer, with no lease and no tap", () => {
  const answered = (over: Parameters<typeof input>[0]) => byItselfChoice(input(over));

  test("one exact login answers, whatever level, build or count the caller names", () => {
    expect(answered({})).toBe("only");
    for (const level of [undefined, { state: "unavailable" }, { state: "set", level: "conservative" }, { state: "set", level: "proactive" }]) {
      expect(answered({ level, countRead: false, times: [], run: { answers: 99, items: ["a", "b", "c", "d"] } }), JSON.stringify(level)).toBe("only");
    }
    // no input of the choice is a lease: the person's own check is not a word of this rule
    expect(Object.keys(input())).not.toContain("lease");
  });

  test("no_lease is never the choice's word, and no_lease stays in the fixed words only for a device built before", () => {
    expect(BY_ITSELF_WHYS).toContain("no_lease");
    for (const attempt of [input(), input({ look: { found: [] } })]) {
      expect(byItselfChoice(attempt)).not.toMatchObject({ why: "no_lease" });
    }
  });

  test("no login that takes in the page's site does not answer: not_exact_site (none kept for its domain, or only for another port of it)", () => {
    expect(answered({ look: { found: [] } })).toEqual({ final: true, why: "not_exact_site" });
  });

  test("another page of the login's site is asked once: the device holds for the card with level, a login and a seed alike", () => {
    const asked = { final: false, why: "level" };
    expect(answered({ look: { found: [login("sibling", ["https://other.example.com"])] } })).toEqual(asked);
    expect(answered({ look: { found: [{ ...seed("code", ["https://other.example.com"]), near: "site" }] } })).toEqual(asked);
    // its `www.` twin, or one of its own origins, answers by itself
    expect(answered({ look: { found: [{ ...login("twin", ["https://www.other.example.com"]), near: "www" }] } })).toBe("twin");
  });
});

describe("capability signin_vault_unreadable: the words of signin_hold only ever grow at the end", () => {
  test("vault_unreadable is the last word, after no_username, so a word's place never moves", () => {
    expect(BY_ITSELF_WHYS.slice(-2)).toEqual(["no_username", "vault_unreadable"]);
    expect(new Set(BY_ITSELF_WHYS).size).toBe(BY_ITSELF_WHYS.length);
  });

  test("the choice never gives vault_unreadable: it is a device's word for a Vault it could not read, said before any choice is made", () => {
    const code = { state: "open", expires: NOW + REQUEST_OPEN_MS - 5_000, runId: "run-1", origin: ORIGIN, field: "code" } as const;
    for (const attempt of [input({ look: { found: [] } }), input({ look: { neverFilled: true } }), input({ request: code, look: { found: [] } })]) {
      expect(byItselfChoice(attempt)).not.toMatchObject({ why: "vault_unreadable" });
    }
  });
});

describe("capability signin_hold: a final no says why, in one word of a fixed set", () => {
  const code = { state: "open", expires: NOW + REQUEST_OPEN_MS - 5_000, runId: "run-1", origin: ORIGIN, field: "code" } as const;

  test("none that takes in the site: not_exact_site; none for a code: no_seed", () => {
    expect(byItselfChoice(input({ look: { found: [] } }))).toEqual({ final: true, why: "not_exact_site" });
    expect(byItselfChoice(input({ request: code, look: { found: [] } }))).toEqual({ final: true, why: "no_seed" });
  });

  test("a login at the exact site with no password: no_password", () => {
    expect(byItselfChoice(input({ look: { found: [login("google", [ORIGIN], false)] } }))).toEqual({ final: true, why: "no_password" });
  });

  test("a never-fill site, and a frame and a page of two sites", () => {
    expect(byItselfChoice(input({ look: { neverFilled: true } }))).toEqual({ final: true, why: "never_fill" });
    expect(byItselfChoice(input({ look: { domain: "example.com", topDomain: "evil.test" } }))).toEqual({ final: true, why: "other_site_frame" });
    expect(byItselfChoice(input({ look: { domain: undefined } }))).toEqual({ final: true, why: "other_site_frame" });
  });

  test("a link, and a request already closed, have nothing to tell the person", () => {
    expect(byItselfChoice(input({ request: { link: true, state: "open", expires: NOW + 10_000, runId: "r", origin: ORIGIN } }))).toEqual({ final: true });
    expect(byItselfChoice(input({ request: { state: "filling", expires: NOW + 10_000, runId: "r", origin: ORIGIN } }))).toEqual({ final: true });
  });

  test("an exact login answers, and says nothing else", () => {
    expect(byItselfChoice(input())).toBe("only");
  });
});

describe("rule 593: a login set Ask me first is never answered by itself (the person's own word, made under their passkey)", () => {
  const withFills = (id: string, fills: "ask" | "own" | undefined, over: Partial<ByItselfCandidate> = {}): ByItselfCandidate => ({
    ...login(id),
    ...(fills === undefined ? {} : { fills }),
    ...over,
  });
  const LevelHold = { final: false, why: "level" };
  const answered = (...found: ByItselfCandidate[]) => byItselfChoice(input({ look: { found } }));

  test("`ask` holds, however the level, build or count read", () => {
    expect(answered(withFills("a", "ask"))).toEqual(LevelHold);
    for (const level of [undefined, { state: "set", level: "transcendence", actsFirst: true }, { state: "set", level: "proactive" }]) {
      expect(byItselfChoice(input({ level, look: { found: [withFills("a", "ask")] } }))).toEqual(LevelHold);
    }
  });

  test("`own`, and a login that says nothing, answer", () => {
    expect(answered(withFills("a", "own"))).toBe("a");
    expect(answered(withFills("a", undefined))).toBe("a");
    expect(answersByItself("ask")).toBe(false);
    expect(answersByItself("own")).toBe(true);
    expect(answersByItself(undefined)).toBe(true);
    expect(answersByItself(null)).toBe(true);
  });

  test("the login that ranks first speaks for the request: an `ask` login is not got round by one beside it", () => {
    const ask = withFills("ask", "ask", { at: 900 });
    const own = withFills("own", "own", { at: 100 });
    expect(answered(ask, own)).toEqual(LevelHold);
    // the other way, `own` ranks first and answers; the `ask` login beside it is not the one used
    expect(answered(withFills("ask", "ask", { at: 100 }), withFills("own", "own", { at: 900 }))).toBe("own");
    // what this task's pin ranks first decides, as for any logins
    expect(byItselfChoice(input({ look: { found: [ask, own], hints: { pinned: "own" } } }))).toBe("own");
  });

  test("a login for another page of the site is asked once whatever it says, `own` included", () => {
    const sibling = (fills?: "ask" | "own") => ({
      ...login("s", ["https://other.example.com"]),
      near: "site" as const,
      ...(fills === undefined ? {} : { fills }),
    });
    expect(answered(sibling())).toEqual(LevelHold);
    expect(answered(sibling("own"))).toEqual(LevelHold);
    expect(answered(sibling("ask"))).toEqual(LevelHold);
    expect(asksOnce(sibling())).toBe(true);
    expect(asksOnce(login("e"))).toBe(false);
  });
});
