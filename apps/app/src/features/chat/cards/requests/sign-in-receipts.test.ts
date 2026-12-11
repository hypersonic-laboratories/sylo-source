// What a sign-in leaves in the thread: each way it ends has one mark and the words that agree with it, for a password's field and a code's.
import { describe, expect, it } from "vitest";

import type { SigninCard } from "@/core/vault/signin-core";
import { signinAnswer } from "../../browser/live/items";
import { noCodeWords, type SignInOutcome, signInReceipts } from "./sign-in-receipts";

const password = signInReceipts({ site: "github.com", name: "Max", field: "password" });
const code = signInReceipts({ site: "github.com", name: "Max", field: "code" });

describe("a sign-in's receipts, mark and words together", () => {
  it("reads each outcome of a password's field with its own mark", () => {
    expect(password).toEqual({
      saved: { mark: "lock", text: "Filled your saved login on github.com" },
      seed: { mark: "lock", text: "Filled your authenticator code on github.com" },
      savedAuto: { mark: "lock", text: "Filled your saved login on github.com, as your level allows" },
      seedAuto: { mark: "lock", text: "Filled your authenticator code on github.com, as your level allows" },
      new: { mark: "lock", text: "Saved your github.com login to your Vault and filled it in" },
      typed: { mark: "lock", text: "Filled in your login on github.com" },
      opened: { mark: "lock", text: "Opened the link github.com emailed you" },
      yourself: { mark: "lock", text: "You took over on github.com" },
      declined: { mark: "neutral", text: "You said not now. Max didn’t sign in." },
      held: { mark: "neutral", text: "Not now. Max stops when you’re back online." },
      failed: { mark: "failed", text: "Your login didn’t fill on github.com. Sign in yourself." },
      moved: { mark: "failed", text: "The page on github.com moved on before your login went in. Sign in yourself." },
      elsewhere: { mark: "neutral", text: "Answered on another of your devices" },
      ended: { mark: "neutral", text: "This sign-in to github.com ended" },
      expired: { mark: "neutral", text: "This sign-in to github.com ran out" },
    });
  });

  it("says a code's own words where a code is what was asked: the person's entry is theirs, a fill that did not take is the red mark", () => {
    expect(code.yourself).toEqual({ mark: "lock", text: "You took over on github.com" });
    expect(code.typed).toEqual({ mark: "lock", text: "Entered your code on github.com" });
    expect(code.failed).toEqual({ mark: "failed", text: "The code didn’t fill on github.com. Enter it yourself." });
    expect(code.seed).toEqual(password.seed);
  });

  it("says a link's own words where the sign-in link their mail held was asked for: opened, or not", () => {
    const link = signInReceipts({ site: "github.com", name: "Max", field: "code", link: true });
    expect(link.opened).toEqual({ mark: "lock", text: "Opened the link github.com emailed you" });
    expect(link.failed).toEqual({ mark: "failed", text: "The link from github.com didn’t open. Sign in yourself." });
    expect(link.moved).toEqual({ mark: "failed", text: "The page on github.com moved on before the link opened. Sign in yourself." });
    expect(link.yourself).toEqual(password.yourself);
  });

  it("never reads a failure as a dash or a success as the red mark, and no success says it couldn't", () => {
    for (const receipts of [password, code, signInReceipts({ site: "github.com", name: "Max", field: "code", link: true })]) {
      for (const [outcome, { mark, text }] of Object.entries(receipts) as [SignInOutcome, { mark: string; text: string }][]) {
        if (mark === "failed") expect(text, outcome).toMatch(/didn’t fill|didn’t open|moved on before/);
        if (mark === "lock") expect(text, outcome).not.toMatch(/couldn’t|didn’t|nothing was typed/i);
        if (mark === "neutral") expect(text, outcome).not.toMatch(/couldn’t|nothing was typed/i);
      }
    }
  });

  it("invites a code to be typed when none is saved, and names no failure", () => {
    expect(noCodeWords("github.com")).toBe("No saved code for github.com. Type the one from your authenticator app or a text.");
    expect(noCodeWords("github.com")).not.toMatch(/couldn’t|didn’t|fail/i);
  });
});

describe("a sign-in made by itself names the login it used, on this device alone", () => {
  const another = () => undefined;

  it("names the account when the device knows it, and offers to change it only when there is another login to use", () => {
    const named = signInReceipts({ site: "reddit.com", name: "Max", field: "password", account: "r···@mail.com", another });
    expect(named.savedAuto.text).toBe("Filled your saved login for r···@mail.com on reddit.com, as your level allows");
    expect(named.savedAuto.mark).toBe("lock");
    expect(named.savedAuto.actions?.map((action) => action.label)).toEqual(["Use another login"]);
    // no username, or only one login: the words stay as they were, with no link
    const plain = signInReceipts({ site: "reddit.com", name: "Max", field: "password", another });
    expect(plain.savedAuto.text).toBe("Filled your saved login on reddit.com, as your level allows");
    const sole = signInReceipts({ site: "reddit.com", name: "Max", field: "password", account: "r···@mail.com" });
    expect(sole.savedAuto.actions).toBeUndefined();
  });

  it("the thread's record of the fill carries no username, so the name lives on the device alone", () => {
    const card: SigninCard = {
      requestId: "req-1",
      cardId: "req-1",
      runId: "run-1",
      phase: "filled",
      field: "password",
      site: "reddit.com",
      username: true,
      expires: 0,
      offers: { saved: [], seeds: [], mail: false, form: false },
      answered: "saved",
      byItself: true,
      byItselfAs: {
        id: "login-1",
        username: "secret.person@mail.com",
        choices: [{ id: "login-1", origins: ["https://reddit.com"], site: "reddit.com", username: "secret.person@mail.com", hasPassword: true, at: 1 }],
      },
    };
    const answer = signinAnswer(card, 1);
    expect(answer?.picked).toEqual(["savedAuto"]);
    expect(JSON.stringify(answer)).not.toMatch(/secret|person|mail\.com|login-1/);
  });
});

describe("a code's sign-in, from how the request ended to what the thread reads", () => {
  const card = (change: Partial<SigninCard>): SigninCard => ({
    requestId: "req-1",
    cardId: "req-1",
    runId: "run-1",
    phase: "filled",
    field: "code",
    site: "github.com",
    username: false,
    expires: 0,
    offers: { saved: [], seeds: [], mail: false, form: false },
    where: { kind: "cloud" },
    ...change,
  });
  const read = (change: Partial<SigninCard>) => {
    const answer = signinAnswer(card(change), 1);
    const picked = answer?.picked?.[0];
    const outcome = answer?.outcome === "yourself" ? "yourself" : picked;
    return code[outcome as SignInOutcome];
  };

  it("reads a code the person typed that the page took and moved on from as theirs entered, never as a failure", () => {
    expect(read({ phase: "filled", answered: "typed" })).toEqual({ mark: "lock", text: "Entered your code on github.com" });
  });

  it("reads a saved authenticator code that filled as filled, and the person's own entry before the fill came as their own", () => {
    expect(read({ phase: "filled", answered: "seed" })).toEqual({ mark: "lock", text: "Filled your authenticator code on github.com" });
    expect(read({ phase: "taken" })).toEqual({ mark: "lock", text: "You took over on github.com" });
  });

  it("reads a code or login filled with no tap at Transcendence as filled, and says it was done as their level allows", () => {
    expect(read({ phase: "filled", answered: "seed", byItself: true })).toEqual({
      mark: "lock",
      text: "Filled your authenticator code on github.com, as your level allows",
    });
    expect(read({ phase: "filled", answered: "saved", byItself: true, field: "password" })).toEqual({
      mark: "lock",
      text: "Filled your saved login on github.com, as your level allows",
    });
  });

  it("reads a fill that did not take as the red mark, saying the code didn't fill and what to do", () => {
    expect(read({ phase: "failed", code: "bad_seal" })).toEqual({ mark: "failed", text: "The code didn’t fill on github.com. Enter it yourself." });
    expect(read({ phase: "failed" })).toEqual({ mark: "failed", text: "The code didn’t fill on github.com. Enter it yourself." });
  });

  it("reads a fill the page moved away from before the code went in as that, claiming neither a sign-in nor a typed code", () => {
    for (const why of ["changed", "not_found"]) {
      const words = read({ phase: "failed", code: why });
      expect(words).toEqual({ mark: "failed", text: "The page on github.com moved on before your code went in. Enter it yourself." });
      expect(words.text).not.toMatch(/signed in|entered/i);
    }
  });

  it("reads a wrong code the page re-showed as entered, never as signed in", () => {
    // the box says the whole code went in and the page changed after: the server ends it filled, and the words claim the entry alone
    const words = read({ phase: "filled", answered: "typed" });
    expect(words.text).toBe("Entered your code on github.com");
    expect(words.text).not.toMatch(/signed in/i);
  });
});
