// What lab's words say of its own work and of signing in, pinned without a model. Lab speaks as the person's Sylo: its tasks are its own work, so no
// prompt, guide or note a turn reads calls one a worker (the conversation model repeated it to the person: "the worker
// won't fill it"); and a sign-in goes through the device, so the task fills the site's email or username field too and never asks which account.
import { describe, expect, test } from "vitest";
import { BROWSER_TEXT, COMMANDS_TEXT, CONVERSATION_TEXT, CORE_TEXT, LAB_GUIDE_TEXT, LAB_SKILL_FILES, TASK_TEXT, UNCENSORED_TEXT } from "./prompt-text.ts";

const WORKER = /\bworkers?\b/iu;
// The one place the word may stand: the line that tells the Sylo never to use it.
const TELLS_NEVER_TO = "or a task a worker";

describe("lab words", () => {
  test("call no task a worker, in any prompt, guide or note", () => {
    const texts = [
      ...Object.entries({
        core: CORE_TEXT,
        commands: COMMANDS_TEXT,
        conversation: CONVERSATION_TEXT,
        task: TASK_TEXT,
        browser: BROWSER_TEXT,
        uncensored: UNCENSORED_TEXT,
      }),
      ...Object.entries(LAB_GUIDE_TEXT),
    ];
    expect(texts.length).toBeGreaterThan(20);
    expect(texts.filter(([, text]) => WORKER.test(text.replaceAll(TELLS_NEVER_TO, ""))).map(([name]) => name)).toEqual([]);
  });

  test("the check goes red on a text that says worker", () => {
    expect(WORKER.test("The worker has that job now")).toBe(true);
    expect(WORKER.test("Workers take long work")).toBe(true);
    expect(WORKER.test("The task has that job now")).toBe(false);
  });

  test("tell the Sylo its tasks are its own work, never a worker", () => {
    expect(CORE_TEXT).toContain(TELLS_NEVER_TO);
  });
});

describe("lab's core prompt, on being asked what it is", () => {
  test("keeps the line that a joking ask gets a joke, beside the honest answer to a sincere one", () => {
    expect(CORE_TEXT).toContain("Sincerely asked if you're a bot, AI or automated, say yes");
    expect(CORE_TEXT).toContain("A joking ask gets a joke.");
  });
});

describe("lab's browser prompt, on signing in", () => {
  const text = BROWSER_TEXT;
  const section = text.slice(text.indexOf("## Signing in"));

  test("has one section for signing in, which has the model run sylo browser signin --site once, with --with when they named a way in, and walk nothing itself", () => {
    expect(text).toContain("## Signing in");
    expect(section).toContain(
      "To sign in, run sylo browser signin --site <the site> once, with --with <provider> when they named one. Don't open, press or type on the way.",
    );
    // The walk is the command's: no way in is read, pressed or taken from the page by the model.
    expect(section).not.toContain("Get to the site's own sign-in page");
    expect(section).not.toContain('"Continue with"');
    expect(section).not.toContain("On that company's page");
    expect(section).not.toContain("a list of accounts");
  });

  test("acts on its one answer: the Vault fills, every inbox is read for a code, spam too, and the model never opens a webmail", () => {
    expect(section).toContain("Act on its one answer");
    expect(section).toContain("reads an emailed code or link in every inbox they connected, spam too, so never open a webmail or ask them for a code");
    expect(section).toContain("Add --as with the account their own words name, as they wrote it");
  });

  test("a code texted to their phone goes through signin --texted, which asks them itself: the model never asks for a code", () => {
    expect(section).toContain("--texted when the page says it texted their phone");
    expect(section).toContain("Sylo asks them; never guess one, nor ask them to take over");
  });

  test("an answer that lists accounts is asked of them by kind and organisation, never by address, and a secret or an account is still never typed", () => {
    expect(section).toContain("saying which by kind and organisation");
    expect(section).toContain("never by its address");
    expect(section).toContain("Never type a password, card number, email or username into a sign-in field");
    expect(section).not.toContain("card number, code, email");
    expect(section).not.toMatch(/never press another company's button/u);
  });

  test("a form that makes a new account has the username typed and each password field filled with --account, never typed, invented or handed over", () => {
    expect(section).toContain("On a form that makes a new account, type the email or username it asks for yourself");
    expect(section).toContain("sylo browser fill --ref <ref> --account <that email or username>");
    expect(section).toContain("Sylo makes the password, fills it and keeps the login in their Vault");
    expect(section).toContain("Never invent, type or ask for a password, and never hand a sign-up's password to them");
  });

  test("a passkey takes the page's other way first", () => {
    expect(section).toContain("A passkey: take the page's other way first (Try another way); stop only when there is none");
  });

  test("tells them in one line when the sign-in stopped, and ends the reply", () => {
    expect(section).toContain("stopped with the reason in words (tell them in one line, then end your reply)");
    expect(section).toContain("needs a step (do what it says, then run it again)");
  });

  test("the core never asks which saved login: the device picks it", () => {
    expect(CORE_TEXT).toContain("never say none is saved or ask which saved login: their device picks it");
  });

  test("the act-on-a-website guide runs signin, adds --as and --by-code from their words, and never types the email or asks which", () => {
    // The guide and its browser-steps file: the sign-in lines moved out of the body to keep it short.
    const guide = `${LAB_GUIDE_TEXT["act-on-a-website"]}\n${LAB_SKILL_FILES["act-on-a-website/references/browser-steps.md"]}`;
    expect(guide).toContain("`sylo browser signin`");
    expect(guide).toContain("add `--as <it>` as they wrote it");
    expect(guide).toContain("add `--by-code`");
    expect(guide).toContain("Never type the email from their details or ask which one");
    expect(guide).not.toContain("`sylo browser fill --ref <the email or username field>`");
  });
});

describe("lab's conversation prompt, on saving a login", () => {
  test("a login for an account a browser task is making is kept by that task's fill, so it takes no login-add", () => {
    expect(CONVERSATION_TEXT).toContain("`sylo vault login-add` (or login-edit, card-add, autonomy), run in this turn at once");
    expect(CONVERSATION_TEXT).toContain("A new account a browser task is making keeps its own login through the task's fill: no login-add for it.");
  });
});

describe("lab's conversation and task prompts, on typos and odd wording", () => {
  // People type fast ("google formme" for "google for me"); one broad line has the Sylo read for what they meant, never a site-specific rule.
  test("tell the Sylo to work out what an odd message meant and to reread an earlier one after a self-correction", () => {
    for (const text of [CONVERSATION_TEXT, TASK_TEXT]) {
      expect(text).toMatch(/People type fast and slip: when a message reads oddly, (?:work out what|act on what) they most likely meant/u);
      expect(text).toMatch(/reread the earlier (?:message in that light|one that way)/u);
    }
  });

  test("say a date outside this month with its month, and its year when it is another, in the core every lab turn and task reads", () => {
    expect(CORE_TEXT).toContain("A date outside this month names its month (and year, if not this one).");
    expect(CORE_TEXT).toContain("A date outside this month names its month");
    expect(CORE_TEXT).toContain("A date outside this month names its month");
  });
});

describe("lab names the person, never 'the person' or 'the user', in what they read", () => {
  const nameRule = /Name them, never "the person" or "the user", in what they read \(task brief, note, card\)/u;
  test("the lab words tell the model so", () => {
    expect(CORE_TEXT).toMatch(nameRule);
  });
});
