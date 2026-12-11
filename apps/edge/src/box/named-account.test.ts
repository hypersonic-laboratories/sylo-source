// The account `sylo browser signin --as` signs in as is the person's own word, for the site their words name (change `browser-signin`): the one rule `egress.ts` holds for
// typing a name, so a page or a task can never put another name, or the name on another site, in a sign-in.
import { describe, expect, it } from "vitest";
import { accountNamedIn, emailsIn, keptPlacesOf, namesSignInAccount, signInAccountFor, threadWords } from "../egress.ts";
import { notTheirAccount } from "./browser-tasks.ts";

describe("the account a sign-in is named for", () => {
  const said = ["Log in to example.com with Ana.Lima@Example.com and an email code.", "Or username: ana_lima, if it asks for one."];
  const view = { said, kept: [] as string[] };
  const page = "https://www.example.com/login";

  it("is an address they wrote, in any case, or a username their words introduce, on the site their words name", () => {
    expect(namesSignInAccount("ana.lima@example.com", page, view)).toBe(true);
    expect(namesSignInAccount("ANA.LIMA@EXAMPLE.COM", page, view)).toBe(true);
    expect(namesSignInAccount("ana_lima", page, view)).toBe(true);
    expect(namesSignInAccount("sam@example.org", page, { said: [], kept: ["sam@example.org"] })).toBe(false);
    // an email they keep is never the account by itself: their words must write it
    expect(namesSignInAccount("sam@example.org", page, { said: ["sign in to example.com"], kept: ["sam@example.org"] })).toBe(false);
    expect(namesSignInAccount("sam@example.org", page, { said: ["sign in to example.com with sam@example.org"], kept: ["sam@example.org"] })).toBe(true);
    expect(
      namesSignInAccount("sam@example.org", page, { said: ["sign in to example.com and send the code to sam@example.org"], kept: ["sam@example.org"] }),
    ).toBe(true);
  });

  it("is never a name they did not write, a part of one, a bare word of theirs, or a name for a site their words did not name", () => {
    expect(namesSignInAccount("bob@example.com", page, view)).toBe(false);
    expect(namesSignInAccount("ana.lima", page, view)).toBe(false);
    expect(namesSignInAccount("code", page, view)).toBe(false);
    expect(namesSignInAccount("ana.lima@example.com", "https://evil.net/login", view)).toBe(false);
    expect(namesSignInAccount("ana.lima@example.com", undefined, view)).toBe(false);
    expect(namesSignInAccount("ana.lima@example.com", page, { said: [], kept: [] })).toBe(false);
  });
});

// The site a named account may be typed into is one their words name, in this run and in the thread it is in, or the site the
// run was told to start on by its brand; the name is always the run's own. These run the real rule, with no fake in its place.
describe("the site a named account is typed into", () => {
  const Factor = "https://www.factor75.com/login";
  const Account = "ana@example.com";
  const M1 = "Set my Factor plan to 10 meals a week and skip next week";
  const M2 = "That's the wrong account. Log in with ana@example.com and email code";
  const view = { said: [M2], kept: [] as string[], thread: [M1, M2], start: Factor };

  it("G1: two real messages name Factor's sign-in at www.factor75.com, and 'Log in to Factor with <email>' alone does too", () => {
    expect(namesSignInAccount(Account, Factor, view)).toBe(true);
    expect(namesSignInAccount(Account, Factor, { said: ["Log in to Factor with ana@example.com and email code"], kept: [], start: Factor })).toBe(true);
    // the same words with the thread alone naming the site, and no start page: the site is named by the thread
    expect(namesSignInAccount(Account, "https://www.factor.com/login", { ...view, start: undefined })).toBe(true);
  });

  it("G1: the brand rule reads two or three adjacent words as one name (hellofresh), at least five characters", () => {
    const fresh = { said: ["Log in with ana@example.com"], kept: [] as string[], thread: ["Change my Hello Fresh box"], start: "https://www.hellofresh.com/" };
    expect(namesSignInAccount(Account, "https://www.hellofresh.com/login", fresh)).toBe(true);
    expect(namesSignInAccount(Account, "https://www.hellofresh.com/login", { ...fresh, thread: ["Change my Hello box"] })).toBe(false);
    // under five characters is no brand
    expect(
      namesSignInAccount(Account, "https://www.bt22.com/login", {
        said: ["Log in with ana@example.com"],
        kept: [],
        thread: ["my bt plan"],
        start: "https://www.bt22.com/",
      }),
    ).toBe(false);
  });

  it("N1: the account is the run's own word, never one a thread message or a page holds, a bare word, or a part of one", () => {
    // the address only in an earlier message of the thread
    expect(namesSignInAccount(Account, Factor, { said: ["Log in to Factor"], kept: [], thread: [M2], start: Factor })).toBe(false);
    // not written anywhere by them (a page's text, a result, an unowned brief and a tapped label reach no word of theirs)
    expect(namesSignInAccount(Account, Factor, { said: ["Log in to Factor"], kept: [], thread: [M1], start: Factor })).toBe(false);
    expect(namesSignInAccount("ana", Factor, view)).toBe(false);
  });

  it("N2: a site their words do not name is refused: another host, a look-alike, a name under theirs, shared hosting", () => {
    for (const page of [
      "https://www.evil.net/login",
      "https://www.factor99.com/login",
      "https://www.factor75.com.evil.net/login",
      "https://factor.herokuapp.com/login",
      "https://factor75.github.io/login",
    ]) {
      expect(namesSignInAccount(Account, page, { ...view, start: undefined }), page).toBe(false);
    }
    // the start page is the shared host's own: the brand rule is never for a first label of whoever signed up there
    expect(namesSignInAccount(Account, "https://factor75.github.io/login", { ...view, start: "https://factor75.github.io/" })).toBe(false);
    expect(namesSignInAccount(Account, "http://10.0.0.5/login", { ...view, start: "http://10.0.0.5/" })).toBe(false);
  });

  it("N3: the brand rule is for the start site only: a page of another site, or a start site that is not the one the task's record was made with, is not named by it", () => {
    // words name only the brand; the page is another registrable domain than the record's start page
    expect(namesSignInAccount(Account, "https://www.factor99.com/login", view)).toBe(false);
    expect(namesSignInAccount(Account, Factor, { ...view, start: undefined })).toBe(false);
    expect(namesSignInAccount(Account, Factor, { ...view, start: "https://www.evil.net/" })).toBe(false);
    // the line a brief ends with names the page to start on: that is the task's choice and no word of theirs
    const tail = { said: [`Log in with ${Account}\n\nStart on this page: ${Factor}`], kept: [] as string[], start: Factor };
    expect(namesSignInAccount(Account, Factor, tail)).toBe(false);
    expect(namesSignInAccount(Account, Factor, { ...tail, thread: [M1] })).toBe(true);
  });

  it("N4: only the newest 20 of the day before the run started count", () => {
    const at = 1_800_000_000_000;
    const hour = 3_600_000;
    expect(threadWords([{ text: M1, at: at - 25 * hour }], at)).toEqual([]);
    expect(threadWords([{ text: M1, at: at - 23 * hour }], at)).toEqual([M1]);
    const later = Array.from({ length: 20 }, (_, n) => ({ text: `later ${n}`, at: at - (20 - n) * 60_000 }));
    expect(threadWords([{ text: M1, at: at - 60 * 60_000 }, ...later], at)).toEqual(later.map((each) => each.text));
    // a message sent after the run started is no word of the day before it
    expect(threadWords([{ text: M1, at: at + 1 }], at)).toEqual([]);
  });

  it("N5: a bare word of theirs is no account", () => {
    expect(namesSignInAccount("please", Factor, { ...view, said: [`${M2} please`] })).toBe(false);
  });
});

describe("the account their words name for the work", () => {
  const Factor = "https://www.factor75.com/login";
  const M2 = "That's the wrong account. Log in with ana@example.com and email code";

  it("is the one address in a message that says to log in or sign in, and none with two addresses or no such word", () => {
    expect(accountNamedIn({ said: [M2], kept: [] })).toBe("ana@example.com");
    expect(accountNamedIn({ said: ["Sign in as ANA@Example.com"], kept: [] })).toBe("ana@example.com");
    expect(accountNamedIn({ said: ["Log in with ana@example.com or bob@example.com"], kept: [] })).toBeUndefined();
    expect(accountNamedIn({ said: ["Forward it to ana@example.com"], kept: [] })).toBeUndefined();
    expect(accountNamedIn({ said: ["Log in to Factor", "my address is ana@example.com"], kept: [] })).toBeUndefined();
    // the page a brief starts on is no word of theirs
    expect(accountNamedIn({ said: ["Log in\n\nStart on this page: https://ana@example.com@evil.net/"], kept: [] })).toBeUndefined();
  });

  it("is the account signed in as with or without --as, and refused where the site is not one their words name", () => {
    const words = { said: [M2], kept: [] as string[], thread: ["Set my Factor plan to 10 meals a week"], start: Factor };
    expect(signInAccountFor(undefined, Factor, words)).toEqual({ as: "ana@example.com" });
    expect(signInAccountFor("ana@example.com", Factor, words)).toEqual({ as: "ana@example.com" });
    expect(signInAccountFor(undefined, "https://www.evil.net/login", words)).toBeUndefined();
    expect(signInAccountFor("ana@example.com", "https://www.evil.net/login", words)).toBeUndefined();
    expect(signInAccountFor(undefined, Factor, { ...words, thread: [], start: undefined })).toBeUndefined();
    // no account named: the saved login signs in as ever
    expect(signInAccountFor(undefined, "https://www.evil.net/login", { said: ["Sign in to Factor"], kept: [] })).toEqual({ as: undefined });
  });
});

// An address is the account their words name only when it is one of their own kept emails written whole in a message that signs in, or the
// address that a sentence of theirs ends on when everything from the sentence's start to it is an instruction to sign in (a closed grammar, read whole). One table, run through
// both the R2 inference (`accountNamedIn`) and the `--as` check (`namesSignInAccount`), which are one rule.
describe("an address is the account only when it is theirs or introduced as it (B2)", () => {
  const Page = "https://www.factor75.com/login";
  const Start = "https://www.factor75.com/";
  // the site is named in the thread, so a row tests the account rule alone
  const Thread = ["Change my factor75 plan"];
  const Wise = "https://wise.com/login";
  const Zapier = "https://zapier.com/app/login";
  interface Row {
    readonly why: string;
    readonly words: string;
    readonly account: string | undefined;
    readonly kept: readonly string[];
    readonly start: string | undefined;
    readonly page: string;
  }
  const row = (why: string, words: string, account: string | undefined, context: { kept?: string[]; start?: string; page?: string } = {}): Row => ({
    why,
    words,
    account,
    kept: context.kept ?? [],
    start: context.start,
    page: context.page ?? Page,
  });
  const no = (why: string, ...words: string[]): Row[] => words.map((each) => row(why, each, undefined));
  const yes = (why: string, account: string, context: Parameters<typeof row>[3], ...words: string[]): Row[] =>
    words.map((each) => row(why, each, account, context));

  const table: readonly Row[] = [
    // the earlier reviews' cases
    ...no(
      "R1 code BLOCK: a noun phrase stands for the verb",
      "Share the sign-in link with bob@x.com",
      "Share my factor75 log-in with bob@x.com",
      "Forward the sign in page with bob@x.com",
      "Send the log in code using bob@x.com",
    ),
    ...no("a word after to that names no site", "Sign in to share with bob@x.com", "Log in to chat with bob@x.com"),
    ...no(
      "R1 sec 2: other intro words",
      "Log in to factor75.com to reset the password for user bob@x.com",
      "Log in to factor75.com to send $20 to the account bob@x.com",
      "Log in to factor75.com to pay id bob@x.com",
      "Log in to factor75.com to gift a box to someone such as bob@x.com",
    ),
    ...no(
      "#2618 and R1: a word between, a question, a quote, a bracket",
      "Can you log in to factor75.com? Share the plan with bob@x.com",
      "Log in to factor75.com so you can share my box with bob@x.com",
      "Share my factor75.com login with bob@x.com",
      "Log in to factor75.com (share with bob@x.com)",
      'Log in to factor75.com "with" bob@x.com',
      "Sign in with factor75.com to bob@x.com",
      "Log in to factor75.com with the code sent to bob@x.com",
      "Sign in to factor75.com to connect with bob@x.com",
    ),
    ...no(
      "R2 BLOCK: a label after a sentence about a login",
      "Send my factor75.com login to Bob at email: bob@x.com",
      "Forward my factor75.com login to email: bob@x.com",
      "Text Bob my factor75.com login to email: bob@x.com",
      "Share my factor75.com login with Bob (email: bob@x.com)",
      "Sign in to factor75.com to send the receipt to email: bob@x.com",
      "Log in to factor75.com to add my friend's email: bob@x.com",
      "Log in to factor75.com to add gift recipient email: bob@x.com",
      "Share my factor75.com login with Bob (username: bob@x.com)",
      "Forward my factor75.com login to account: bob@x.com",
      "Send the login link to email: bob@x.com",
      "Resend the signin email to id: bob@x.com",
      "Fix the login page for account: bob@x.com",
      "Send the log in code to username: bob@x.com",
      "Send the sign in link to email: bob@x.com",
      "Sign in to factor75.com to update the shipping email: bob@x.com",
      "Log in to factor75.com to gift a box to my friend email: bob@x.com",
      "Log in to factor75.com to gift a box to my friend's email: bob@x.com",
    ),
    ...no(
      "R2 sec sf 2: who signs in is not them",
      "Ask Bob to sign in to factor75.com with bob@x.com",
      "My brother can't log in to factor75.com with bob@x.com",
      "Bob says he can't sign in with bob@x.com on factor75.com",
      "Ask Bob to go to factor75.com and sign in with bob@x.com",
      "Ask Bob to open factor75.com, then sign in with bob@x.com",
    ),
    row("the page never makes a word a site", "Sign in to share with bob@x.com", undefined, { page: "https://share.com/login" }),
    ...no("a bare word names only the start site", "Log in to factor75 as me@x.com", "Sign in to factor with bob@x.com"),
    ...no(
      "R2 sec verified: other shapes",
      "Log in to factor75.com with Bob's email bob@x.com",
      "catalog in with bob@x.com",
      "Log in now with bob@x.com",
      "Share my factor75.com login: bob@x.com",
      "Log into share with bob@x.com",
      "Sign in to factor75.com and chat with bob@x.com",
      "Log in to factor75.com. With bob@x.com",
      "Log in to factor75.com\nwith bob@x.com",
    ),
    ...no(
      "not the whole word",
      "Log in to factor75.com as a/bob@x.com",
      "Log in to factor75.com as team&bob@x.com",
      "Log in to factor75.com as bob@x.com@evil.com",
      "Log in to factor75.com as bob@x.com's",
    ),
    ...no("the one word is never the verb", "Login to factor75.com with bob@x.com", "Signin with bob@x.com"),
    ...no("the address before the verb", "With bob@x.com, log in to factor75.com"),
    ...no(
      "#2618 and R1 rows: nothing introduces",
      "Log in to Factor75 and invite bob@x.com to my plan",
      "Cancel my Factor75 account and email the receipt to bob@x.com",
      "ping account@x.com",
      "Log in to Factor75 and tell login@x.com",
      "Log in to Factor75, cc bob@x.com",
      "Sign in to Factor75 and use the code, then forward bob@x.com",
      "Log in to factor75.com! Share the plan with bob@x.com",
      "Log in to factor75.com: share the plan with bob@x.com",
      "Log in to factor75.com - share the plan with bob@x.com",
      `Log in to factor75.com${"—"}share the plan with bob@x.com`,
      "Log in to factor75.com, login with bob@x.com",
      "Log in to Factor75 and invite mia@x.com",
    ),
    // refused by design: the cost is the saved login or a question
    ...no(
      "fails closed by design",
      "Sign in to factor75.com. Email: bob@x.com",
      "Log in to factor75.com\nEmail: bob@x.com",
      "Sign in to factor75.com (bob@x.com)",
      "Sign in to factor75.com: bob@x.com",
      "Sign in to factor75.com - bob@x.com",
      "I'm locked out of factor75.com, please sign in with bob@x.com",
      "Login to factor75.com with bob@x.com",
    ),

    // the instruction to sign in
    ...yes(
      "with a site",
      "me@x.com",
      {},
      "Sign in to factor75.com with me@x.com",
      "log in to factor75.com as me@x.com",
      "sign into factor75.com using me@x.com",
    ),
    ...yes("no site", "me@x.com", {}, "Log in as me@x.com", "Log in as: me@x.com", "log in with me@x.com"),
    row("a host that is not the page's", "Sign in to zapier.com with me@x.com", "me@x.com", { page: Zapier }),
    row("a bare word that names the start site", "Log in to factor75 as me@x.com", "me@x.com", { start: Start }),
    row("a bare word, any case", "Sign in to Factor75 using Me@X.com please", "me@x.com", { start: Start }),
    row("an apostrophe in the address", "Log in to wise as o'brien@x.com", "o'brien@x.com", { start: Wise, page: Wise }),
    row("an address kept and written whole in a sign-in message", "Sign in to wise.com and send the code to o'brien@x.com", "o'brien@x.com", {
      kept: ["o'brien@x.com"],
      page: Wise,
    }),
    ...yes("letters of any script", "josé@x.com", {}, "Log in to factor75.com as josé@x.com"),
    row("an accent written apart from its letter", "Log in to factor75.com as josé@x.com", "josé@x.com"),
    row("another script", "Log in to factor75.com as राम@x.com", "राम@x.com"),
    row("a letter that lower-cases to two", "Log in to factor75.com as İsmail@x.com", "İsmail@x.com".toLowerCase()),
    row("han", "Log in to factor75.com as 李雷@x.com", "李雷@x.com"),
    row("my site account", "Sign in to my factor75.com account with me@x.com", "me@x.com"),
    row("my bare-word account", "Sign into my factor75 account as me@x.com", "me@x.com", { start: Start }),
    ...yes(
      "a label after a comma, or straight after the place",
      "me@x.com",
      {},
      "Log in to factor75.com, username: me@x.com",
      "Log in to factor75.com username: me@x.com",
    ),
    row("please, an email address", "Please log in using the email address me@x.com", "me@x.com"),
    row("a work email", "Log in using my work email me@x.com", "me@x.com"),
    ...yes(
      "my account, the site, the website",
      "me@x.com",
      {},
      "Log in to my account with me@x.com",
      "Log in to the site with me@x.com",
      "Log in to the website with me@x.com",
    ),
    ...yes("at and on", "me@x.com", {}, "Sign in at factor75.com as me@x.com", "Sign in on factor75.com as me@x.com"),
    row("log me in", "Log me in to factor75.com with me@x.com", "me@x.com"),
    ...yes(
      "the earlier rounds' rows",
      "me@x.com",
      {},
      "Log in to factor75.com using the email: me@x.com",
      "Log in to factor75.com using my account me@x.com",
      "Log in to factor75.com with my username: me@x.com",
      "Log in to factor75.com as 'me@x.com'",
      "Log in to factor75.com as <me@x.com>",
    ),
    ...yes("case, tabs and spaces", "me@x.com", {}, "Log in TO FACTOR75.COM WITH ME@X.COM", "log\tin  to   factor75.com\t with   me@x.com"),
    row("a question", "Can you log in to factor75.com with me@x.com?", "me@x.com"),
    ...yes(
      "words after the address are not read",
      "me@x.com",
      {},
      "Sign in to factor75.com with me@x.com, skip next week",
      "Sign in to factor75.com with me@x.com and email me a code",
    ),
    row("lead words", "Hey Sylo, log in to factor75.com with me@x.com", "me@x.com"),
    ...yes("a place first", "me@x.com", {}, "Go to factor75.com and log in with me@x.com", "Open factor75.com, then sign in as me@x.com"),
    row("an earlier sentence", "Thanks. Log in to factor75.com as me@x.com", "me@x.com"),
    ...yes("the site after the address", "me@x.com", {}, "Log in as me@x.com for factor75", "Log in with me@x.com for factor75 and email code"),
    row("the whole address", "Log in to factor75.com as bob@x.com.evil.net", "bob@x.com.evil.net"),
    row("the brand of the start site", "Sign in to factor with me@x.com", "me@x.com", { start: Start }),
    row("a kept own address in a sign-in message", "Sign in to Factor75 and send the code to me@x.com", "me@x.com", { kept: ["me@x.com"] }),
    row("a username is a username: the quote of the thread", "Log in to factor75.com as: me@x.com on factor75.com", "me@x.com"),
  ];

  const viewOf = (each: Row) => ({ said: [each.words], kept: [...each.kept], thread: Thread, start: each.start });
  const addressOf = (each: Row): string => each.account ?? emailsIn(each.words)[0] ?? "";

  it.each(table)("accountNamedIn: $why: $words", (each) => {
    const { thread: _thread, ...named } = viewOf(each);
    expect(accountNamedIn(named)).toBe(each.account);
  });

  it.each(table)("--as: $why: $words", (each) => {
    const address = addressOf(each);
    expect(address).not.toBe("");
    expect(namesSignInAccount(address, each.page, viewOf(each))).toBe(each.account !== undefined);
  });

  it("two addresses give R2 no account, while --as takes the introduced one and refuses the other", () => {
    const words = { said: ["Log in to factor75.com as me@x.com and cc bob@x.com"], kept: [] as string[], thread: Thread };
    expect(accountNamedIn(words)).toBeUndefined();
    expect(namesSignInAccount("me@x.com", Page, words)).toBe(true);
    expect(namesSignInAccount("bob@x.com", Page, words)).toBe(false);
  });

  it("a word after to is a site only by its shape or by naming the start site; the page that is open never makes it one", () => {
    const words = { said: ["log in to factor75 as me@x.com"], kept: [] as string[], thread: Thread };
    expect(accountNamedIn(words)).toBeUndefined();
    expect(accountNamedIn({ ...words, start: Start })).toBe("me@x.com");
    expect(accountNamedIn({ ...words, start: "https://www.evil.net/" })).toBeUndefined();
    expect(signInAccountFor(undefined, Page, { ...words, start: Start })).toEqual({ as: "me@x.com" });
    expect(signInAccountFor(undefined, Page, words)).toEqual({ as: undefined });
    // the open page is share.com: a word "share" is still no site
    const share = { said: ["Sign in to share with bob@x.com"], kept: [] as string[], thread: ["share"] };
    expect(accountNamedIn(share)).toBeUndefined();
    expect(namesSignInAccount("bob@x.com", "https://share.com/login", share)).toBe(false);
  });

  it("an address is whole whatever its local part holds: apostrophe, underscore, accents, and kept ones too", () => {
    expect(emailsIn("Ping O'Brien@X.com, a_b@x.com and josé@x.com; (c.d+e@x.com) 'f@x.com' josé@x.com")).toEqual([
      "o'brien@x.com",
      "a_b@x.com",
      "josé@x.com",
      "c.d+e@x.com",
      "f@x.com",
      "josé@x.com",
    ]);
    const kept = ["o'brien@x.com"];
    const words = { said: ["Sign in to wise.com and send the code to o'brien@x.com"], kept };
    expect(accountNamedIn(words)).toBe("o'brien@x.com");
    expect(namesSignInAccount("o'brien@x.com", Wise, words)).toBe(true);
    expect(namesSignInAccount("brien@x.com", Wise, { ...words, kept: ["brien@x.com"] })).toBe(false);
  });

  // 1,000,000 characters each: the cost of reading their words grows with their length and no faster
  const million = (unit: string): string => unit.repeat(Math.ceil(1_000_000 / unit.length));
  const timedInputs: readonly (readonly [string, string])[] = [
    ["no @", million("a")],
    ["a sign-in sentence, then a label, repeated", million("sign in to factor75.com. email: me@x.com ")],
    ["a host and a label, repeated, no sign-in word", million("factor75.com email: me@x.com ")],
    ["one sentence of sign-in clauses", million("sign in as me@x.com, ")],
    ["many sentences of sign-in", million("sign in as me@x.com. ")],
    ["a million lead words", `${million("please ")}sign in as me@x.com`],
    ["a million verbs", `${million("log in ")}as me@x.com`],
    ["an @ after every letter", million("a@")],
    ["a username's name repeated", million("jack ")],
  ];
  it.each(timedInputs)("costs under 1.5 s on 1,000,000 characters: %s", (_name, words) => {
    const began = performance.now();
    accountNamedIn({ said: [words], kept: ["me@x.com"] });
    namesSignInAccount("me@x.com", Page, { said: [words], kept: ["me@x.com"], thread: [words] });
    namesSignInAccount("bob@x.com", Page, { said: [words], kept: [] });
    namesSignInAccount("jack", Page, { said: [words], kept: [] });
    expect(performance.now() - began).toBeLessThan(1500);
  });

  it("a whole address only: the start of a longer address is not the address", () => {
    const words = { said: ["log in to factor75.com as me@x.com.au and send it to me@x.com"], kept: [] as string[] };
    expect(namesSignInAccount("me@x.com", Page, words)).toBe(false);
    expect(namesSignInAccount("me@x.com.au", Page, words)).toBe(true);
    expect(signInAccountFor("me@x.com", Page, words)).toBeUndefined();
    // a kept address that their words only write as the start of a longer one is not written
    expect(namesSignInAccount("me@x.com", Page, { said: ["Sign in to factor75.com as me@x.com.au"], kept: ["me@x.com"] })).toBe(false);
  });

  it("a kept own address is the account only when their words write it, in a message that signs in or introduced as the account (run 5's Zapier cause)", () => {
    const kept = ["me@x.com"];
    // not in their words at all: refused for --as and named by no R2, whatever the thread says of the site
    const silent = { said: ["Sign in to zapier.com"], kept, thread: ["Zapier plan"] };
    expect(accountNamedIn(silent)).toBeUndefined();
    expect(namesSignInAccount("me@x.com", Zapier, silent)).toBe(false);
    expect(signInAccountFor("me@x.com", Zapier, silent)).toBeUndefined();
    // written, in a message that does not sign in and does not introduce it: still not the account
    const receipt = { said: ["Send the receipt for zapier.com to me@x.com"], kept };
    expect(accountNamedIn(receipt)).toBeUndefined();
    expect(namesSignInAccount("me@x.com", Zapier, receipt)).toBe(false);
    // written in a sign-in message, or introduced as the account
    for (const words of ["sign in to zapier.com with me@x.com", "Sign in to zapier.com and send the code to me@x.com", "log in to zapier.com as me@x.com"]) {
      expect(accountNamedIn({ said: [words], kept })).toBe("me@x.com");
      expect(namesSignInAccount("me@x.com", Zapier, { said: [words], kept })).toBe(true);
    }
    // written in a sign-in message of their thread, as the site is read from it
    expect(
      namesSignInAccount("me@x.com", Zapier, { said: ["Sign in to zapier.com"], kept, thread: ["Sign in to zapier.com and send the code to me@x.com"] }),
    ).toBe(true);
    expect(namesSignInAccount("me@x.com", Zapier, { said: ["Sign in to zapier.com"], kept, thread: ["Send the receipt to me@x.com"] })).toBe(false);
  });

  it("an address kept only for someone they book for is not the account, though the sign-in names the site", () => {
    const details = [
      { id: "d1", type: "email", value: "Me@X.com", at: 1 },
      { id: "d2", type: "email", value: "mia@x.com", for: "p1", at: 1 },
      { id: "d3", type: "phone", value: "+44 7700 900123", at: 1 },
    ] as const;
    expect(keptPlacesOf(details)).toEqual(["me@x.com", "mia@x.com", "+44 7700 900123"]);
    const own = keptPlacesOf(details, true);
    expect(own).toEqual(["me@x.com", "+44 7700 900123"]);
    const words = { said: ["Sign in to factor75.com and send the code to mia@x.com"], kept: own };
    expect(accountNamedIn(words)).toBeUndefined();
    expect(namesSignInAccount("mia@x.com", Page, words)).toBe(false);
  });
});

describe("the refusal the model reads", () => {
  it("tells it to name the site and end, and never to leave the account out", () => {
    const refusal = notTheirAccount().error;
    expect(refusal.code).toBe("invalid_flag_value");
    expect(refusal.message).toBe("Sylo signs in as an account they name only on a site their own words name, and this page's site isn't one.");
    expect(refusal.hint).toBe(
      "Tell them in one line which site this page is on and ask them to say it if that is where they want to sign in as that account, then end your reply.",
    );
    expect(`${refusal.message} ${refusal.hint}`).not.toMatch(/leave it out|—/iu);
  });
});
