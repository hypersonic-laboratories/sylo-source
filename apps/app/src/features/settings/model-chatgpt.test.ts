// The ChatGPT sign-in as a person reads it: the steps a code walks through, why a sign-in failed and what to do, and what a connection signed in to says of itself.
import { CHATGPT_NOT_ELIGIBLE_TEXT, CHATGPT_USAGE_URL, linkReasons, type ModelLinkFrame, type ModelSettingsFrame } from "@sylo/protocol/client/model";
import { describe, expect, test } from "vitest";

import { memoryStore } from "../../core/platform/device-store.ts";

import {
  actionFor,
  chatgptOffered,
  chatgptShown,
  codeExpired,
  confirmationSeen,
  DEVICE_SETTING,
  expiryWords,
  forgetConfirmation,
  IDLE,
  isExpired,
  type LinkFlow,
  linkFailWords,
  linkHeard,
  linkReconciled,
  lookalikeNote,
  modelIsPicked,
  NEW_CODE,
  openaiKeyOffered,
  planLine,
  planParts,
  planWorks,
  REFUSED_HELP,
  rememberConfirmation,
  resetTime,
  spokenCode,
  troubleLine,
  troubleNote,
  wayChoices,
} from "./model-chatgpt";

const frame = (over: Partial<ModelLinkFrame> & Pick<ModelLinkFrame, "step">): ModelLinkFrame => ({
  type: "model_link",
  opId: "link1",
  provider: "chatgpt",
  ...over,
});
const starting: LinkFlow = { phase: "starting", opId: "link1" };
const code = frame({ step: "code", code: "B4KQ-7PXM2", url: "https://auth.openai.com/codex/device", expiresAt: 1_000_000 });
// 4:20\u00a0pm on the 27th, in the device's own clock
const AT = new Date(2026, 9, 27, 16, 20).getTime();
const NOW = new Date(2026, 9, 27, 9, 0).getTime();

describe("a sign-in's steps", () => {
  test("is asked for, shown a code, and done; a frame for another sign-in is dropped", () => {
    const shown = linkHeard(starting, { opId: "link1", outcome: "progress", link: code });
    expect(shown).toEqual({ phase: "code", opId: "link1", code: "B4KQ-7PXM2", expiresAt: 1_000_000 });
    expect(linkHeard(shown, { opId: "other", outcome: "progress", link: frame({ step: "done" }) })).toBe(shown);
    expect(linkHeard(shown, { opId: "link1", outcome: "progress", link: frame({ step: "done" }) })).toEqual({ phase: "done", opId: "link1" });
    expect(linkHeard(IDLE, { opId: "link1", outcome: "progress", link: code })).toBe(IDLE);
  });

  test("fails with the reason your Sylo gave, or as offline when the frame never got there", () => {
    expect(linkHeard(starting, { opId: "link1", outcome: "progress", link: frame({ step: "failed", reason: "denied" }) })).toEqual({
      phase: "failed",
      opId: "link1",
      reason: "denied",
    });
    expect(linkHeard(starting, { opId: "link1", outcome: "offline" })).toMatchObject({ phase: "failed", reason: "offline" });
  });

  test("a code runs out by the clock as well as by your Sylo's word, and the minutes left are said", () => {
    const shown: LinkFlow = { phase: "code", opId: "link1", code: "B4KQ-7PXM2", expiresAt: 1_000_000 };
    expect(codeExpired(shown, 999_999)).toBe(false);
    expect(codeExpired(shown, 1_000_000)).toBe(true);
    expect(isExpired({ phase: "failed", opId: "link1", reason: "expired" }, 0)).toBe(true);
    expect(isExpired(starting, 5_000_000)).toBe(false);
    expect(expiryWords(NOW + 12 * 60_000, NOW)).toBe("The code works for 12 more minutes.");
    expect(expiryWords(NOW + 20_000, NOW)).toBe("The code works for under a minute.");
    expect(expiryWords(NOW + 15 * 60_000, NOW)).toBe("The code works for 15 minutes.");
  });
});

describe("why a sign-in failed", () => {
  test("every reason has a visible line and a next action", () => {
    for (const reason of [...linkReasons, "offline" as const]) {
      const words = linkFailWords(reason);
      expect(words.title, reason).not.toBe("");
      expect(words.body, reason).not.toBe("");
      expect(words.actionLabel, reason).not.toBe("");
    }
  });

  test("a plan that doesn't include this says so in the protocol's words and offers a key", () => {
    expect(linkFailWords("not_eligible")).toMatchObject({ body: CHATGPT_NOT_ELIGIBLE_TEXT, action: "key", actionLabel: "Use an API key instead" });
  });

  test("a refused plan use, a no on OpenAI's page and a code that ran out each say what to do", () => {
    expect(linkFailWords("no_plan_use").body).toMatch(/allow it/);
    expect(linkFailWords("denied").title).toMatch(/said no/);
    expect(linkFailWords("expired")).toMatchObject({ action: "new_code", actionLabel: "Get a new code" });
  });
});

describe("when ChatGPT refuses a good code", () => {
  test("the switch is named before the code, and a refusal points at it and offers a new code", () => {
    expect(DEVICE_SETTING()).toMatch(/Settings › Security and login/);
    expect(DEVICE_SETTING()).toMatch(/device code sign-in/);
    expect(REFUSED_HELP()).toMatch(/couldn’t authorize this device/);
    expect(REFUSED_HELP()).toMatch(/get a new code/);
    expect(NEW_CODE()).toBe("Get a new code");
    expect(linkFailWords("expired").body).toMatch(/Settings › Security and login/);
  });

  test("none of it says agent, assistant or bot, or uses a dash", () => {
    for (const line of [DEVICE_SETTING(), REFUSED_HELP(), NEW_CODE(), linkFailWords("expired").body]) {
      expect(line).not.toMatch(/—|–|\b(agent|assistant|bot)\b/i);
    }
  });
});

describe("a code with the letter O in it", () => {
  test("says which characters are letters and which are zeros, by place", () => {
    expect(lookalikeNote("O90V-4YVCS")).toBe(
      "Look closely: the 1st character is the letter O, not a zero; the 3rd character is a zero, not the letter O. Pasting is safer than typing.",
    );
    expect(lookalikeNote("OB3H-AJHXY")).toMatch(/^Look closely: the 1st character is the letter O, not a zero\./);
    expect(lookalikeNote("73QI-4YVCS")).toMatch(/the 4th character is the letter I, not a one/);
    expect(lookalikeNote("B3X4-YVCSW")).toBeUndefined();
    // after the dash, places count from the dash, as the card and OpenAI's boxes show them
    expect(lookalikeNote("B3X4-YO0CS")).toBe(
      "Look closely: the 2nd character after the dash is the letter O, not a zero; the 3rd character after the dash is a zero, not the letter O. Pasting is safer than typing.",
    );
    expect(lookalikeNote("O90V-4YIC0")).toBe(
      "Look closely: the 1st character is the letter O, not a zero; the 3rd character is a zero, not the letter O; the 3rd character after the dash is the letter I, not a one; the 5th character after the dash is a zero, not the letter O. Pasting is safer than typing.",
    );
  });

  test("is read out with the O and the zero named", () => {
    expect(spokenCode("O90V-4YVCS")).toBe("letter O 9 zero V dash 4 Y V C S");
  });

  test("never says agent, assistant or bot, or uses a dash", () => {
    expect(lookalikeNote("O90V-4YVCS")).not.toMatch(/—|–|\b(agent|assistant|bot)\b/i);
  });
});

describe("a connection signed in to", () => {
  test("names the plan and the account, whichever ChatGPT said", () => {
    expect(planLine({ plan: "Plus", account: "j•••@example.com" })).toBe("ChatGPT Plus · j•••@example.com");
    expect(planLine({ account: "j•••@example.com" })).toBe("ChatGPT · j•••@example.com");
    expect(planLine({})).toBe("ChatGPT");
    expect(planParts({ plan: "Plus", account: "j•••@example.com" })).toEqual(["ChatGPT Plus", "j•••@example.com"]);
  });

  test("reads the model as the plan's best when no model was chosen", () => {
    expect(modelIsPicked("auto")).toBe(true);
    expect(modelIsPicked("gpt-6.1-sol")).toBe(false);
  });

  test("says a reset in the device's clock, with the day when it isn't today", () => {
    expect(resetTime(AT, NOW)).toBe("4:20\u00a0pm");
    expect(resetTime(new Date(2026, 9, 29, 9, 5).getTime(), NOW)).toBe("Thu\u00a09:05\u00a0am");
  });

  test("signed out, the plan not included, and a used-up limit: a short line, a button, and the sentences", () => {
    expect(troubleLine({ status: "signed_out" })).toBe("Signed out");
    expect(actionFor("signed_out")).toEqual({ kind: "signin", label: "Sign in again" });
    expect(troubleNote({ status: "signed_out" })?.body).toBe("You’re signed out of ChatGPT. Sign in again to keep using your plan.");
    expect(troubleNote({ status: "signed_out", fellBack: true })?.body).toBe(
      "You’re signed out of ChatGPT. Sylo’s model is answering until you sign in again.",
    );
    expect(troubleNote({ status: "not_eligible" })?.body).toBe(CHATGPT_NOT_ELIGIBLE_TEXT);
    expect(actionFor("not_eligible")).toEqual({ kind: "apikey", label: "Use an API key instead" });
    expect(troubleLine({ status: "ok" })).toBeUndefined();
    expect(actionFor("ok")).toBeUndefined();
  });

  test("signed out where this app can't sign in: no promise of a sign-in, and Remove is the way on", () => {
    expect(troubleNote({ status: "signed_out", fellBack: true, canSignIn: false })?.body).toBe(
      "You’re signed out of ChatGPT, and this app can’t sign you in again. Sylo’s model is answering. Remove ChatGPT to clear it.",
    );
    expect(troubleNote({ status: "signed_out", canSignIn: false })?.body).not.toMatch(/until you sign in again|Sign in again/);
  });

  test("a plan that doesn't include this has no model or chats to describe", () => {
    expect(planWorks("not_eligible")).toBe(false);
    expect(planWorks("ok")).toBe(true);
    expect(planWorks("signed_out")).toBe(true);
  });

  test("a limit with a reset time says when; without one it never guesses, and Manage usage is the way on", () => {
    expect(troubleLine({ status: "plan_limit", resetAt: AT }, NOW)).toBe("Limit reached until 4:20\u00a0pm");
    expect(troubleNote({ status: "plan_limit", resetAt: AT, fellBack: true }, NOW)).toEqual({
      body: "You’ve used your ChatGPT plan’s limit for now. It resets at 4:20\u00a0pm. Sylo’s model is answering until then.",
    });
    const none = troubleNote({ status: "plan_limit", fellBack: true });
    expect(none).toEqual({ title: "Usage limit reached", body: "Check your usage in ChatGPT settings. Sylo’s model is answering for now." });
    expect(none?.body).not.toMatch(/resets|until then/);
    expect(troubleLine({ status: "plan_limit" })).toBe("Usage limit reached");
    expect(actionFor("plan_limit")).toEqual({ kind: "usage", label: "Manage usage" });
    expect(CHATGPT_USAGE_URL).toBe("https://chatgpt.com/settings/usage");
  });
});

describe("what is offered", () => {
  const base: ModelSettingsFrame = { type: "model_settings", version: 0, use: "sylo", fallback: true, offered: ["openai", "chatgpt"], linkRoute: "code" };
  test("ChatGPT is shown only when the deployment offers it and your Sylo takes a sign-in", () => {
    expect(chatgptShown(base, true)).toBe(true);
    expect(chatgptShown(base, false)).toBe(false);
    expect(chatgptShown({ ...base, offered: ["openai"] }, true)).toBe(false);
    expect(chatgptShown(undefined, true)).toBe(false);
  });

  test("a ChatGPT sign-in can't be started while the route is closed: shown, never offered", () => {
    expect(chatgptShown(base, true)).toBe(true);
    expect(chatgptOffered(base, true)).toBe(false);
  });

  test("ChatGPT is not offered where the sign-in would run on the person's own device, which this app can't do yet (no button that does nothing)", () => {
    expect(chatgptShown({ ...base, linkRoute: "local" }, true)).toBe(false);
    const { linkRoute: _route, ...none } = base;
    expect(chatgptShown(none, true)).toBe(false);
  });

  test("ChatGPT can be offered without OpenAI keys, and then the way to a key is not shown", () => {
    const noKeys: ModelSettingsFrame = { ...base, offered: ["openrouter", "chatgpt"] };
    expect(chatgptShown(noKeys, true)).toBe(true);
    expect(openaiKeyOffered(noKeys)).toBe(false);
    expect(openaiKeyOffered(base)).toBe(true);
    expect(openaiKeyOffered(undefined)).toBe(false);
  });
});

describe("the first sign-in's confirmation", () => {
  test("is shown until it was seen, then never again", async () => {
    const store = memoryStore();
    expect(await confirmationSeen(store)).toBe(false);
    await rememberConfirmation(store);
    expect(await confirmationSeen(store)).toBe(true);
  });

  test("a store that cannot be read reads as not seen, and one that cannot be written does not break", async () => {
    const broken = {
      get: () => Promise.reject(new Error("no")),
      set: () => Promise.reject(new Error("no")),
    };
    expect(await confirmationSeen(broken)).toBe(false);
    await expect(rememberConfirmation(broken)).resolves.toBeUndefined();
  });
});

describe("a sign-in the device lost track of", () => {
  test("reads as done when the settings hold a sign-in, from a dropped connection or a code still on screen, and nothing else moves", () => {
    const offline: LinkFlow = { phase: "failed", opId: "link1", reason: "offline" };
    const showing: LinkFlow = { phase: "code", opId: "link1", code: "B4KQ-7PXM2", expiresAt: 1_000 };
    expect(linkReconciled(offline, true)).toEqual({ phase: "done", opId: "link1" });
    expect(linkReconciled(showing, true)).toEqual({ phase: "done", opId: "link1" });
    expect(linkReconciled(offline, false)).toBe(offline);
    expect(linkReconciled(IDLE, true)).toBe(IDLE);
    const denied: LinkFlow = { phase: "failed", opId: "link1", reason: "denied" };
    expect(linkReconciled(denied, true)).toBe(denied);
  });

  test("signing out clears the one-time note, so the next person is told it too", async () => {
    const store = memoryStore();
    await rememberConfirmation(store);
    expect(await confirmationSeen(store)).toBe(true);
    await forgetConfirmation(store);
    expect(await confirmationSeen(store)).toBe(false);
  });
});

describe("the ways to connect OpenAI", () => {
  test("ChatGPT is there but greyed, saying Coming soon, and the key is the one way that opens", () => {
    expect(wayChoices(true)).toEqual([
      { id: "chatgpt", title: "ChatGPT account", sub: "Coming soon", open: false },
      { id: "key", title: "API key", sub: "Pay as you go from platform.openai.com", open: true },
    ]);
  });

  test("with no OpenAI keys offered ChatGPT is shown alone, still greyed", () => {
    expect(wayChoices(false)).toEqual([{ id: "chatgpt", title: "ChatGPT account", sub: "Coming soon", open: false }]);
  });
});
