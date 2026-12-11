// The boundary for the model's typing at a sign-in, as a pure rule (docs/specs/commands/changes/signin-typing-boundary.md): the guards that fail when the gate goes back
// to the box's marks alone are here, and one through the real `call` in browser-tasks.test.ts.
import type { KnownNode } from "@sylo/protocol/box/checkout";
import type { ObservedNode } from "@sylo/protocol/box/observation";
import { describe, expect, it } from "vitest";
import {
  holdsAddress,
  inSignIn,
  putsText,
  type SiteSignIn,
  signInTyping,
  siteOfAddress,
  type TypingCall,
  type TypingSeen,
  takesNewPassword,
} from "./sign-in-typing.ts";

type Spec = readonly [ref: string, role: string, name: string, ...states: string[]];

/** A look of `url` listing `nodes`; every node is also known. */
function seeing(url: string, ...nodes: Spec[]): TypingSeen {
  const listed = nodes.map(([ref, role, name, ...states]) => ({ depth: 0, ref, role, name, states }) as unknown as ObservedNode);
  const known: KnownNode[] = nodes.map(([ref, role, name, ...states]) => ({ ref, role, name, states }));
  return { known, latest: { url, nodes: listed } };
}

const type = (ref: string, text: string): TypingCall => ({ op: "type", args: { ref, role: "textbox", text } });
const press = (ref: string, keys: string): TypingCall => ({ op: "press", args: { ref, role: "textbox", keys } });
const NONE: ReadonlyMap<string, SiteSignIn> = new Map();

// An email-first form: the username field is marked, so a password field listed beside it is not a sign-up's new password.
const MARKED_EMAIL: Spec = ["e0", "textbox", "Email", "fills-username"];
const attempted = (site: string, state: SiteSignIn = "attempted"): ReadonlyMap<string, SiteSignIn> => new Map([[site, state]]);

// zapier.com/app/login as measured: the password input sits in a hidden, inert wrapper, so the look shows one unmarked textbox and no password field.
const ZAPIER = seeing("https://zapier.com/app/login", ["e1", "textbox", "Email*"], ["e2", "button", "Continue"]);

describe("the model's typing at a sign-in", () => {
  it("refuses an address typed into Zapier's unmarked email field", () => {
    expect(signInTyping(type("e1", "someone@example.com"), ZAPIER, NONE)).toEqual({ why: "words", account: true });
  });

  it("refuses it by the page's address alone, whatever the field is called", () => {
    const seen = seeing("https://zapier.com/app/login", ["e1", "textbox", "Your answer"]);
    expect(signInTyping(type("e1", "someone@example.com"), seen, NONE)).toEqual({ why: "address", account: true });
  });

  it("refuses an address on a page of a site the run attempted a sign-in for, at an address with no sign-in path, and not on another site", () => {
    const seen = seeing("https://www.zapier.com/pricing", ["e1", "textbox", "Your answer"]);
    expect(signInTyping(type("e1", "someone@example.com"), seen, attempted("zapier.com"))).toEqual({ why: "address", account: true });
    expect(signInTyping(type("e1", "someone@example.com"), seen, attempted("example.com"))).toBeUndefined();
    expect(signInTyping(type("e1", "someone@example.com"), seen, NONE)).toBeUndefined();
  });

  it("refuses a handle in a field named for a username at a sign-in path, with no address in the text", () => {
    const seen = seeing("https://letterboxd.com/sign-in/", ["e1", "textbox", "Username"]);
    expect(signInTyping(type("e1", "janedoe"), seen, NONE)).toEqual({ why: "words", account: true });
  });

  it("refuses a phone number typed into a field named Phone at a sign-in", () => {
    const seen = seeing("https://shop.example/login", ["e1", "textbox", "Phone"]);
    expect(signInTyping(type("e1", "5551234"), seen, NONE)).toEqual({ why: "words", account: true });
  });

  it("refuses text typed into the only unmarked textbox of a page that lists a password field, whatever it is called", () => {
    const seen = seeing("https://shop.example/", MARKED_EMAIL, ["e1", "textbox", "Your answer"], ["e2", "password", "Password"]);
    expect(signInTyping(type("e1", "janedoe"), seen, NONE)).toEqual({ why: "words", account: true });
    const two = seeing("https://shop.example/", MARKED_EMAIL, ["e1", "textbox", "Your answer"], ["e3", "textbox", "Nickname"], ["e2", "password", "Password"]);
    expect(signInTyping(type("e1", "janedoe"), two, NONE)).toBeUndefined();
  });

  it.each([
    ["fills-username", true],
    ["fills-password", false],
  ])("refuses any typing into a field marked %s, on any page", (mark, account) => {
    const seen = seeing("https://www.example.com/anything", ["e1", "textbox", "Whatever", mark]);
    expect(signInTyping(type("e1", "hello"), seen, NONE)).toEqual({ why: "mark", account });
  });

  it("refuses a press of letters into a marked field and lets Enter, Tab and Backspace through", () => {
    const seen = seeing("https://www.example.com/", ["e1", "textbox", "Email", "fills-username"]);
    expect(signInTyping(press("e1", "j"), seen, NONE)).toEqual({ why: "mark", account: true });
    expect(signInTyping(press("e1", "space"), seen, NONE)?.why).toBe("mark");
    for (const keys of ["enter", "tab", "backspace", "delete", "left"]) {
      expect(signInTyping(press("e1", keys), seen, NONE)).toBeUndefined();
    }
  });

  it("refuses a press of a letter into an account-named field of a sign-in page", () => {
    expect(signInTyping(press("e1", "j"), ZAPIER, NONE)?.why).toBe("words");
  });

  it("finds the field in the nodes a look listed, a --find look included", () => {
    const seen: TypingSeen = {
      known: [{ ref: "e9", role: "textbox", name: "Email", states: ["fills-username"] }],
      latest: { url: "https://zapier.com/pricing", nodes: [] },
    };
    expect(signInTyping(type("e9", "x"), seen, NONE)?.why).toBe("mark");
  });

  it("uses the role and name a call carries for a ref no look listed, and the focused node for a call with no ref", () => {
    const seen = seeing("https://zapier.com/app/login", ["e1", "textbox", "Email*", "focused"]);
    const unknown: TypingCall = { op: "type", args: { ref: "e7", role: "textbox", name: "Email", text: "janedoe" } };
    expect(signInTyping(unknown, seen, NONE)?.why).toBe("words");
    expect(signInTyping({ op: "type", args: { text: "janedoe" } }, seen, NONE)?.why).toBe("words");
  });

  it("sends text without an address into a field that is not an account's, even at a sign-in page (a check's text box is the check flow's)", () => {
    const seen = seeing("https://shop.example/login", ["e1", "textbox", "Type the characters you see"], ["e2", "textbox", "Email"]);
    expect(signInTyping(type("e1", "xk7q"), seen, NONE)).toBeUndefined();
    const searching = seeing("https://shop.example/login", ["e1", "searchbox", "Search help"]);
    expect(signInTyping(type("e1", "refunds"), searching, NONE)).toBeUndefined();
  });

  it("sends a search at a shop and an address at a contact form, which are no sign-in", () => {
    const search = seeing("https://www.bestbuy.com/site/searchpage.jsp", ["e1", "searchbox", "Search"], ["e2", "textbox", "Email"]);
    expect(signInTyping(type("e1", "headphones"), search, NONE)).toBeUndefined();
    const contact = seeing("https://example.com/contact", ["e1", "textbox", "Email"]);
    expect(signInTyping(type("e1", "someone@example.com"), contact, NONE)).toBeUndefined();
  });

  it("refuses an address with its escapes or a full-width sign in it", () => {
    const seen = seeing("https://shop.example/login", ["e1", "textbox", "Your answer"], ["e2", "textbox", "Other"]);
    for (const text of ["someone%40example.com", "someone%2540example.com", "someone＠example.com", "my address is a.b+c@example.co.uk, thanks"]) {
      expect(signInTyping(type("e1", text), seen, NONE)?.why).toBe("address");
    }
  });

  it("counts a searchbox no textbox of the password rule", () => {
    const seen = seeing("https://shop.example/", MARKED_EMAIL, ["e1", "textbox", "Your answer"], ["e3", "searchbox", "Find"], ["e2", "password", "Password"]);
    expect(signInTyping(type("e1", "janedoe"), seen, NONE)).toEqual({ why: "words", account: true });
    // the searchbox is not the textbox the rule counts, nor a target of it
    const target = signInTyping({ op: "type", args: { ref: "e3", role: "searchbox", text: "janedoe" } }, seen, NONE);
    expect(target).toBeUndefined();
  });

  it("refuses a key pressed where the look does not say the focus is, at a sign-in only", () => {
    const keys: TypingCall = { op: "press", args: { keys: "j" } };
    expect(signInTyping(keys, ZAPIER, NONE)).toEqual({ why: "words", account: false });
    expect(signInTyping(keys, seeing("https://www.bestbuy.com/site/searchpage.jsp", ["e1", "searchbox", "Search"]), NONE)).toBeUndefined();
    expect(signInTyping({ op: "press", args: { keys: "enter" } }, ZAPIER, NONE)).toBeUndefined();
    // a focus the look shows decides as before
    expect(signInTyping(keys, seeing("https://zapier.com/app/login", ["e1", "searchbox", "Search help", "focused"]), NONE)).toBeUndefined();
  });

  it("treats a good sign-in as a downgrade of the site's mark: the account rules stay, the address in the text no longer counts", () => {
    const signed = attempted("zapier.com", "signed_in");
    // the reviewer's chain: the flow said signed in on a step it could not classify, and the page shows an unmarked email field
    const step = seeing("https://zapier.com/app/continue", ["e1", "textbox", "Email*"], ["e2", "button", "Continue"]);
    expect(signInTyping(type("e1", "someone@example.com"), step, signed)).toEqual({ why: "words", account: true });
    expect(signInTyping(press("e1", "j"), step, signed)?.why).toBe("words");
    // beside a password field, the lone unmarked textbox is still the account's
    const withPassword = seeing("https://zapier.com/app/continue", MARKED_EMAIL, ["e1", "textbox", "Your answer"], ["e2", "password", "Password"]);
    expect(signInTyping(type("e1", "janedoe"), withPassword, signed)).toEqual({ why: "words", account: true });
    // a mail's To field on the signed-in site is the task's, and still refused where the attempt has not ended signed in
    const mail = seeing("https://zapier.com/app/compose", ["e1", "textbox", "To recipients"], ["e2", "button", "Send"]);
    expect(signInTyping(type("e1", "friend@example.com"), mail, signed)).toBeUndefined();
    expect(signInTyping(type("e1", "friend@example.com"), mail, attempted("zapier.com"))).toEqual({ why: "address", account: true });
    expect(signInTyping(type("e1", "friend@example.com"), mail, NONE)).toBeUndefined();
    // the page's own signs still count for a signed-in site
    const login = seeing("https://zapier.com/app/login", ["e1", "textbox", "To recipients"]);
    expect(signInTyping(type("e1", "friend@example.com"), login, signed)).toEqual({ why: "address", account: true });
    // another site's mark is no mark here
    expect(signInTyping(type("e1", "friend@example.com"), mail, attempted("example.com", "signed_in"))).toBeUndefined();
  });

  it("counts a combobox named for an account like a textbox", () => {
    const seen = seeing("https://zapier.com/app/login", ["e1", "combobox", "Email or username"], ["e2", "combobox", "Country"]);
    const into = (ref: string, role: string, text: string): TypingCall => ({ op: "type", args: { ref, role, text } });
    expect(signInTyping(into("e1", "combobox", "janedoe"), seen, NONE)).toEqual({ why: "words", account: true });
    expect(signInTyping({ op: "press", args: { ref: "e1", role: "combobox", keys: "j" } }, seen, NONE)?.why).toBe("words");
    expect(signInTyping(into("e2", "combobox", "Portugal"), seen, NONE)).toBeUndefined();
  });

  it("counts the textboxes over the looks narrowed since the last full one, when the password field and the target come from them", () => {
    const full = seeing("https://shop.example/", ["e9", "button", "Go"]);
    const narrowed = seeing("https://shop.example/", MARKED_EMAIL, ["e1", "textbox", "Your answer"], ["e2", "password", "Password"]).latest;
    const seen: TypingSeen = narrowed === undefined ? full : { ...full, narrowed };
    expect(signInTyping(type("e1", "janedoe"), seen, NONE)).toEqual({ why: "words", account: true });
  });

  it("is none for a call that puts no text, and for a page with no look and no mark", () => {
    expect(signInTyping({ op: "click", args: { ref: "e1" } }, ZAPIER, NONE)).toBeUndefined();
    expect(signInTyping(type("e1", "someone@example.com"), { known: [] }, NONE)).toBeUndefined();
  });
});

describe("a page that is in a sign-in", () => {
  it.each([
    ["a look marks a field", seeing("https://www.example.com/", ["e1", "textbox", "x", "fills-code"])],
    ["a look lists a password field", seeing("https://www.example.com/", ["e1", "password", "Password"])],
    ["an identity host", seeing("https://accounts.google.com/v3/signin", ["e1", "button", "Go"])],
    ["a sign-in host", seeing("https://login.shop.example/start", ["e1", "button", "Go"])],
    ["a sign-in segment", seeing("https://shop.example/app/Log-In", ["e1", "button", "Go"])],
    ["a sign-in segment of a hash route", seeing("https://shop.example/#/auth/start", ["e1", "button", "Go"])],
    ["a sign-in segment with path parameters", seeing("https://shop.example/account/login.jsp;jsessionid=ABC", ["e1", "button", "Go"])],
    ["a sign-in segment with parameters and no extension", seeing("https://shop.example/login;jsessionid=ABC", ["e1", "button", "Go"])],
  ])("is when %s", (_name, seen) => {
    expect(inSignIn(seen)).toBe(true);
  });

  it.each(["login.php", "Login.aspx", "signin.html", "logon.jsp", "Sign-In.HTM"])("is on a sign-in page with a file extension: %s", (file) => {
    expect(inSignIn(seeing(`https://shop.example/account/${file}`, ["e1", "button", "Go"]))).toBe(true);
  });

  it("reads a look narrowed with --find: its marks, its password fields and its address", () => {
    const full = seeing("https://shop.example/home", ["e1", "button", "Go"]);
    const narrow = (url: string, ...nodes: Spec[]): TypingSeen => {
      const look = seeing(url, ...nodes).latest;
      return look === undefined ? full : { ...full, narrowed: look };
    };
    expect(inSignIn(narrow("https://shop.example/home", ["e5", "password", "Password"]))).toBe(true);
    expect(inSignIn(narrow("https://shop.example/home", ["e5", "textbox", "Email", "fills-username"]))).toBe(true);
    expect(inSignIn(narrow("https://shop.example/login", ["e5", "button", "Go"]))).toBe(true);
    expect(inSignIn(narrow("https://shop.example/home", ["e5", "button", "Go"]))).toBe(false);
  });

  it.each([
    ["a shop", "https://www.bestbuy.com/site/searchpage.jsp"],
    ["a segment that only holds the word", "https://shop.example/login-help-center/articles"],
    ["a query that holds the word", "https://shop.example/find?word=login"],
    ["no address that parses", "not an address"],
  ])("is not on %s", (_name, url) => {
    expect(inSignIn(seeing(url, ["e1", "button", "Go"]))).toBe(false);
  });
});

describe("the parts", () => {
  it("reads a site as its registrable domain", () => {
    expect(siteOfAddress("https://www.zapier.com/app/login")).toBe("zapier.com");
    expect(siteOfAddress("https://app.shop.co.uk/x")).toBe("shop.co.uk");
    expect(siteOfAddress("http://localhost:3000/login")).toBe("localhost");
    expect(siteOfAddress("nonsense")).toBeUndefined();
  });

  it("reads a shared host's own address as its own site and a tenant of it as the tenant's", () => {
    expect(siteOfAddress("https://substack.com/sign-in")).toBe("substack.com");
    expect(siteOfAddress("https://www.substack.com/sign-in")).toBe("substack.com");
    expect(siteOfAddress("https://someone.substack.com/sign-in")).toBe("someone.substack.com");
  });

  it.each([
    ["\uFF20", "."],
    ["@", "\u3002"],
    ["@", "\uFF0E"],
    ["@", "\uFF61"],
    ["%40", "\u3002"],
    ["\uFF20", "\uFF0E"],
  ])("finds an address written with other scripts' dots and at sign: %j %j", (at, dot) => {
    expect(holdsAddress(`someone${at}example${dot}com`)).toBe(true);
  });

  it.each(["\u00AD", "\u200B", "\u200C", "\u200D", "\u200E", "\u2060", "\uFEFF", "\u034F", "%C2%AD"])(
    "finds an address with a character that shows nothing in it: %j",
    (hidden) => {
      expect(holdsAddress(`someone@exam${hidden}ple.com`)).toBe(true);
      expect(holdsAddress(`someone@example.c${hidden}om`)).toBe(true);
      expect(holdsAddress(`some${hidden}one${hidden}@example.com`)).toBe(true);
      expect(holdsAddress(`someone@${hidden}example.com${hidden}`)).toBe(true);
    },
  );

  it("finds an address anywhere in a text and nothing in a text without one", () => {
    expect(holdsAddress("someone@example.com")).toBe(true);
    expect(holdsAddress("mail me at someone%40example.com now")).toBe(true);
    expect(holdsAddress("janedoe")).toBe(false);
    expect(holdsAddress("@janedoe")).toBe(false);
    expect(holdsAddress("100%")).toBe(false);
  });

  it("puts text with a type and a press of an editing key only", () => {
    expect(putsText(type("e1", "x"))).toBe(true);
    expect(putsText(press("e1", "a"))).toBe(true);
    expect(putsText(press("e1", "enter"))).toBe(false);
    expect(putsText(press("e1", "ctrl+v"))).toBe(false);
    expect(putsText({ op: "click", args: { ref: "e1" } })).toBe(false);
  });
});

describe("the model's typing of a one-time code where a mode lets it", () => {
  const page = seeing(
    "https://shop.example/verify",
    ["e1", "textbox", "Email", "fills-username"],
    ["e2", "password", "Password", "fills-password"],
    ["e3", "textbox", "Code", "fills-code"],
  );

  it("lets a field marked fills-code take the typed code, and refuses the other marks", () => {
    expect(signInTyping(type("e3", "482913"), page, NONE)).toBeUndefined();
    expect(signInTyping(press("e3", "4"), page, NONE)).toBeUndefined();
    expect(signInTyping(type("e1", "someone@example.com"), page, NONE)).toEqual({ why: "mark", account: true });
    expect(signInTyping(type("e2", "x"), page, NONE)).toEqual({ why: "mark", account: false });
  });

  it("still refuses a code field's text that is an address, and a key with no target at a sign-in", () => {
    expect(signInTyping(type("e3", "someone@example.com"), page, NONE)).toEqual({ why: "address", account: true });
    expect(signInTyping({ op: "press", args: { keys: "4" } }, page, NONE)).toEqual({ why: "words", account: false });
  });
});

describe("the account's name on a form that takes a new password", () => {
  // The box marks no field of a sign-up: its password fields are listed and carry no `fills-*` mark (`#fillKindOf`).
  const signUp = seeing(
    "https://www.example.com/r/t1/signup",
    ["e1", "textbox", "Display name"],
    ["e2", "textbox", "Username"],
    ["e3", "password", "Password"],
    ["e4", "password", "Confirm password"],
  );
  const signIn = seeing("https://www.example.com/login", ["e1", "textbox", "Email", "fills-username"], ["e2", "password", "Password", "fills-password"]);

  it("reads a form of password fields with no mark as one that takes a new password, and nothing else", () => {
    expect(takesNewPassword(signUp)).toBe(true);
    expect(takesNewPassword(signIn)).toBe(false);
    expect(takesNewPassword(seeing("https://shop.example/", ["e1", "textbox", "Search"]))).toBe(false);
  });

  it("lets the task type the username and an address into a sign-up form", () => {
    expect(signInTyping(type("e2", "janedoe"), signUp, NONE)).toBeUndefined();
    expect(signInTyping(type("e2", "janedoe@example.com"), signUp, NONE)).toBeUndefined();
  });

  it("keeps refusing a sign-in form's fields, and an identifier step with a marked username", () => {
    expect(signInTyping(type("e1", "janedoe"), signIn, NONE)).toEqual({ why: "mark", account: true });
    expect(signInTyping(type("e2", "hunter2"), signIn, NONE)).toEqual({ why: "mark", account: false });
    const step = seeing("https://www.example.com/login", ["e1", "textbox", "Email", "fills-username"]);
    expect(signInTyping(type("e1", "a@example.com"), step, NONE)).toEqual({ why: "mark", account: true });
  });
});
