import type { OnboardingFrame } from "@sylo/protocol/client/frames";
import { describe, expect, test } from "vitest";

import {
  afterLookup,
  allowAppView,
  connectAppView,
  connectView,
  emailHead,
  importHint,
  importHintWords,
  importView,
  mailboxOf,
  museHint,
  notNowFailed,
  placeLookingLine,
  placeView,
} from "./view";

const marker = (email: OnboardingFrame["email"], imported: OnboardingFrame["import"] = "open"): OnboardingFrame => ({
  type: "onboarding",
  email,
  import: imported,
});

describe("the Connect card", () => {
  test("with no marker shows the primary tap alone: no Not now, since there is no step to skip", () => {
    const view = connectView({ marker: undefined, answer: undefined });
    expect(view).toMatchObject({ phase: "taps", connect: { label: "Connect email" }, notNow: "none", live: true });
  });

  test("shows the taps while the step is asked, and Not now ready", () => {
    expect(connectView({ marker: marker("asked"), answer: undefined })).toMatchObject({ phase: "taps", notNow: "ready", live: true });
  });

  test("treats a step not reached like no marker", () => {
    expect(connectView({ marker: marker("open"), answer: undefined })).toMatchObject({ phase: "taps", notNow: "none" });
  });

  test("spends the card while Not now is answering and after it was settled", () => {
    expect(connectView({ marker: marker("asked"), answer: "answering" })).toMatchObject({ phase: "taps", notNow: "answering", live: false });
    expect(connectView({ marker: marker("asked"), answer: "spent" })).toMatchObject({ phase: "taps", notNow: "spent", live: false });
  });

  test("shows the outcome and no taps once connected or checked, and reads the address on this device", () => {
    for (const email of ["connected", "checked"] as const) {
      expect(connectView({ marker: marker(email), answer: undefined })).toEqual({ phase: "outcome", line: "Email connected", address: true });
    }
  });

  test("shows the outcome and no taps once skipped, even when a tap was made here", () => {
    const view = connectView({ marker: marker("skipped"), answer: "spent" });
    expect(view.phase).toBe("outcome");
    expect(view).not.toHaveProperty("connect");
    // your Sylo's own message says how to come back to it: the card does not say it a second time
    expect(view).not.toHaveProperty("detail");
  });

  test("in a browser (a companion) offers the same Connect tap, which opens the connect sheet at Read, and never sends the person to a phone", () => {
    // what a companion's chat once handed the card: whatever it says, the card is the one every device draws (rules 293, 1039)
    const browser = { companion: true };
    const view = connectView({ marker: marker("asked"), answer: undefined, ...browser });
    expect(view).toEqual({ phase: "taps", line: "Connect your email", connect: { label: "Connect email" }, notNow: "ready", live: true, retry: undefined });
    expect(JSON.stringify(view)).not.toMatch(/phone/i);
  });

  test("a card higher in the conversation never shows a tap the marker says is spent", () => {
    expect(connectView({ marker: marker("checked", "asked"), answer: undefined }).phase).toBe("outcome");
  });
});

describe("the Connect card offered again when no mailbox is held (rule 294, from 1.105)", () => {
  test("shows the connect tap alone, with no Not now, after the step was skipped, connected or checked", () => {
    for (const email of ["skipped", "connected", "checked"] as const) {
      expect(connectView({ marker: marker(email), answer: undefined, mailbox: "none" })).toEqual({
        phase: "taps",
        line: "Connect your email",
        connect: { label: "Connect email" },
        notNow: "none",
        live: true,
        retry: undefined,
      });
    }
  });

  test("is live though the person tapped Not now on it, which is what skipped the step", () => {
    expect(connectView({ marker: marker("skipped"), answer: "spent", mailbox: "none" })).toMatchObject({
      phase: "taps",
      live: true,
      notNow: "none",
    });
  });

  test("keeps the outcome with a mailbox held, and what the marker says until the accounts are read", () => {
    expect(connectView({ marker: marker("skipped"), answer: undefined, mailbox: "held" })).toMatchObject({
      phase: "outcome",
      line: "Email skipped",
    });
    expect(connectView({ marker: marker("checked"), answer: undefined, mailbox: "unknown" })).toMatchObject({
      phase: "outcome",
      line: "Email connected",
    });
  });

  test("in a browser, which lists the accounts your Sylo holds, no mailbox offers the tap again and the accounts unread leave the marker's outcome", () => {
    const browser = { companion: true };
    expect(connectView({ marker: marker("skipped"), answer: "spent", mailbox: "none", ...browser })).toMatchObject({
      phase: "taps",
      connect: { label: "Connect email" },
    });
    for (const mailbox of ["unknown", undefined] as const) {
      expect(connectView({ marker: marker("skipped"), answer: "spent", mailbox, ...browser })).toEqual({
        phase: "outcome",
        line: "Email skipped",
        address: false,
      });
    }
  });

  test("while the step is asked, nothing changes with no mailbox: Not now is still ready", () => {
    expect(connectView({ marker: marker("asked"), answer: undefined, mailbox: "none" })).toMatchObject({ phase: "taps", notNow: "ready" });
  });

  test("a mailbox is any connected account of a mail provider, read only once the accounts were", () => {
    const providers = [
      { id: "gmail", mail: true },
      { id: "outlook", mail: true },
      { id: "notion", mail: false },
    ] as never;
    const account = (provider: string, lapsed = false) => ({ provider, lapsed }) as never;
    expect(mailboxOf({ status: "loading", providers, accounts: [] })).toBe("unknown");
    expect(mailboxOf({ status: "off", providers, accounts: [] })).toBe("unknown");
    expect(mailboxOf({ status: "ready", providers, accounts: [] })).toBe("none");
    expect(mailboxOf({ status: "ready", providers, accounts: [account("notion")] })).toBe("none");
    expect(mailboxOf({ status: "ready", providers, accounts: [account("gmail", true)] })).toBe("none");
    expect(mailboxOf({ status: "ready", providers, accounts: [account("outlook")] })).toBe("held");
    expect(mailboxOf({ status: "ready", providers, accounts: [account("notion"), account("gmail")] })).toBe("held");
  });
});

describe("the Import card", () => {
  test("with no marker shows its taps and no Not now", () => {
    expect(importView({ marker: undefined, stage: "before", answer: undefined })).toMatchObject({
      phase: "taps",
      hint: "Then paste its reply here.",
      notNow: "none",
      live: true,
    });
  });

  test("shows the taps and Not now while the step is asked", () => {
    expect(importView({ marker: marker("checked", "asked"), stage: "before", answer: undefined })).toMatchObject({ phase: "taps", notNow: "ready" });
    expect(importView({ marker: marker("checked", "asked"), stage: "before", answer: "answering" })).toMatchObject({ notNow: "answering", live: false });
  });

  test("says the facts it brought in, counted only when this device knows how many", () => {
    expect(importView({ marker: marker("checked", "imported"), stage: "done", answer: undefined })).toEqual({
      phase: "outcome",
      line: "Brought in your facts",
      seeInMepedia: true,
    });
    expect(importView({ marker: marker("checked", "imported"), stage: "done", answer: undefined, brought: 48 })).toMatchObject({ line: "Brought in 48 facts" });
    expect(importView({ marker: marker("checked", "imported"), stage: "done", answer: undefined, brought: 1 })).toMatchObject({ line: "Brought in 1 fact" });
  });

  test("while the import goes says so, with no check, no Mepedia and no tap; the marker's imported alone is not done", () => {
    const view = importView({ marker: marker("checked", "imported"), stage: "importing", answer: undefined });
    expect(view).toEqual({ phase: "progress", line: "Bringing in your facts", detail: "This can take a few minutes." });
  });

  test("a failed import says so and how to try again, with no Mepedia", () => {
    expect(importView({ marker: marker("checked", "imported"), stage: "failed", answer: undefined })).toEqual({
      phase: "outcome",
      line: "Couldn’t bring in your facts",
      detail: "Paste the reply here again to try once more.",
      seeInMepedia: false,
      failed: true,
    });
  });

  test("shows the outcome and no taps once skipped", () => {
    const view = importView({ marker: marker("checked", "skipped"), stage: "skipped", answer: undefined });
    expect(view).toMatchObject({ phase: "outcome", seeInMepedia: false });
    expect(view).not.toHaveProperty("notNow");
    expect(view).not.toHaveProperty("detail");
  });
});

describe("a Not now that did not go through", () => {
  test("is said once above Not now, and only while the taps are back", () => {
    expect(notNowFailed()).toBe("That didn't go through. Try again?");
    expect(connectView({ marker: marker("asked"), answer: undefined, failed: true })).toMatchObject({
      notNow: "ready",
      live: true,
      retry: notNowFailed(),
    });
    expect(importView({ marker: marker("checked", "asked"), stage: "before", answer: undefined, failed: true })).toMatchObject({
      notNow: "ready",
      live: true,
      retry: notNowFailed(),
    });
    // sending again clears it; nothing to say when it never failed
    expect(connectView({ marker: marker("asked"), answer: "answering", failed: true })).toMatchObject({ retry: undefined });
    expect(importView({ marker: marker("checked", "asked"), stage: "before", answer: undefined })).toMatchObject({ retry: undefined });
  });
});

describe("the cards' words", () => {
  test("are the app's: nothing in them names an agent, an assistant or a bot, and they say facts", () => {
    const all = JSON.stringify([
      connectView({ marker: marker("asked"), answer: undefined }),
      connectView({ marker: marker("skipped"), answer: undefined }),
      importView({ marker: marker("checked", "asked"), stage: "before", answer: undefined }),
      importView({ marker: marker("checked", "imported"), stage: "done", answer: undefined }),
      importView({ marker: marker("checked", "skipped"), stage: "skipped", answer: undefined }),
      importView({ marker: marker("checked", "imported"), stage: "importing", answer: undefined }),
      importView({ marker: marker("checked", "imported"), stage: "failed", answer: undefined }),
    ]);
    expect(all).not.toMatch(/\b(agent|assistant|bot|memories|notes)\b/i);
  });
});

describe("the line under the Import card's two taps", () => {
  test("says Muse's prompt is its own once Muse is the one picked, and the plain line for any other", () => {
    expect(importHint("Muse")).toBe(museHint());
    expect(museHint()).toMatch(/Muse/);
    expect(importHint(undefined)).toBe(importHintWords());
    expect(importHint("Gemini")).toBe(importHintWords());
  });
});

describe("the card that connects an app other than email (rule 291, from 1.191)", () => {
  const SLACK = { name: "Slack", covers: "Your Slack channels and messages", connected: undefined, lapsed: undefined };

  test("shows the app's name, what it covers and one tap, and no Not now: there is no step to skip", () => {
    expect(connectAppView(SLACK)).toEqual({
      phase: "taps",
      line: "Connect Slack",
      covers: "Your Slack channels and messages",
      connect: { label: "Connect Slack" },
      again: undefined,
    });
  });

  test("shows the outcome and no tap once an account of the app is connected, on any device, whatever the marker says", () => {
    expect(connectAppView({ ...SLACK, connected: "design@example.com" })).toEqual({ phase: "outcome", line: "Slack connected", detail: "design@example.com" });
  });

  test("offers to connect a lapsed account again, naming that account for the sheet", () => {
    expect(connectAppView({ ...SLACK, lapsed: "conn-1" })).toMatchObject({
      line: "Slack needs connecting again",
      connect: { label: "Connect Slack again" },
      again: "conn-1",
    });
  });

  test("in a browser (a companion) offers the same tap as any device, which opens the app's connect sheet at Read", () => {
    const browser = { companion: true };
    expect(connectAppView({ ...SLACK, ...browser })).toEqual(connectAppView(SLACK));
    expect(connectAppView({ ...SLACK, name: undefined, covers: "", ...browser })).toMatchObject({ connect: { label: "See your apps" } });
  });

  test("names no app of the block's for an id this build does not know: it says an app is to be connected and opens the list", () => {
    expect(connectAppView({ ...SLACK, name: undefined, covers: "" })).toEqual({
      phase: "taps",
      line: "Connect an app",
      covers: "",
      connect: { label: "See your apps" },
      again: undefined,
    });
    expect(connectAppView({ ...SLACK, name: undefined, covers: "", connected: "x" })).toMatchObject({ phase: "taps" });
  });

  test("says nothing of an agent, an assistant or a bot, and no dash", () => {
    for (const view of [connectAppView(SLACK), connectAppView({ ...SLACK, lapsed: "c" })]) {
      expect(JSON.stringify(view)).not.toMatch(/agent|assistant|bot|[—–]/i);
    }
  });
});

describe("the place card", () => {
  const placed = (place: OnboardingFrame["place"]): OnboardingFrame => ({
    type: "onboarding",
    email: "checked",
    import: "skipped",
    ...(place === undefined ? {} : { place }),
  });

  test("offers Enable location on a phone and Type it in anywhere, with Not now while the step is asked", () => {
    expect(placeView({ marker: placed("asked"), answer: undefined, locatable: true })).toMatchObject({
      phase: "taps",
      enable: { label: "Enable location" },
      typeIt: { label: "Type it in" },
      notNow: "ready",
      live: true,
    });
  });

  test("offers Type it in alone on the web and the desktop, where reading a position would send it off the device to be named", () => {
    expect(placeView({ marker: placed("asked"), answer: undefined, locatable: false })).toMatchObject({
      phase: "taps",
      enable: null,
      typeIt: { label: "Type it in" },
    });
  });

  test("offers a browser's companion no field and no Enable location, since the server refuses it place_set: it says where to tell it, with Not now", () => {
    expect(placeView({ marker: placed("asked"), answer: undefined, locatable: true, companion: true })).toMatchObject({
      phase: "taps",
      line: "You can tell your Sylo where you're based from the Sylo app on your phone.",
      enable: null,
      typeIt: null,
      notNow: "ready",
    });
  });

  test("shows the outcome and no taps once set or skipped, and no Not now before the step is asked", () => {
    expect(placeView({ marker: placed("set"), answer: undefined, locatable: true })).toEqual({ phase: "outcome", line: "Place saved" });
    expect(placeView({ marker: placed("skipped"), answer: "spent", locatable: true })).toEqual({ phase: "outcome", line: "Place skipped" });
    expect(placeView({ marker: placed("open"), answer: undefined, locatable: true })).toMatchObject({ phase: "taps", notNow: "none" });
    expect(placeView({ marker: undefined, answer: undefined, locatable: true })).toMatchObject({ phase: "taps", notNow: "none" });
  });

  test("spends the taps while Not now is answering, and says so when it did not go through", () => {
    expect(placeView({ marker: placed("asked"), answer: "answering", locatable: true })).toMatchObject({ notNow: "answering", live: false });
    expect(placeView({ marker: placed("asked"), answer: undefined, locatable: true, failed: true })).toMatchObject({ retry: notNowFailed() });
  });

  test("sends a place the lookup named, and opens the typed field with a note when it was denied or failed", () => {
    expect(afterLookup({ text: "Oakland, California, United States" })).toEqual({ send: "Oakland, California, United States" });
    expect(afterLookup({ denied: true })).toEqual({ type: { note: "No problem, type it in." } });
    expect(afterLookup({ failed: true })).toEqual({ type: { note: "No problem, type it in." } });
  });
});

describe("the place card's looking line", () => {
  test("shows only while the phone is looking, and clears on every other stage", () => {
    expect(placeLookingLine("looking")).toBe("Finding where you are…");
    for (const stage of ["idle", "typing", "sending"] as const) expect(placeLookingLine(stage)).toBeUndefined();
  });
});

describe("the Connect card's head", () => {
  const provider = (id: string, name: string, mail: boolean) => ({ id, name, mail, levels: ["read" as const], revokes: true });

  test("one mailbox offered: its own mark and what it covers", () => {
    expect(emailHead([provider("gmail", "Gmail", true), provider("slack", "Slack", false)], "gmail")).toEqual({
      marks: ["gmail"],
      covers: "Gmail and Google Workspace",
    });
    expect(emailHead([provider("outlook", "Outlook", true)], "gmail").marks).toEqual(["outlook"]);
  });

  test("more than one: every mailbox's mark in the offered order, and their names, none standing for email", () => {
    const head = emailHead([provider("gmail", "Gmail", true), provider("slack", "Slack", false), provider("outlook", "Outlook", true)], "gmail");
    expect(head).toEqual({ marks: ["gmail", "outlook"], covers: "Gmail or Outlook" });
    expect(emailHead([provider("outlook", "Outlook", true), provider("gmail", "Gmail", true)], "gmail").covers).toBe("Outlook or Gmail");
  });

  test("draws three marks at most and still names every mailbox", () => {
    const four = ["gmail", "outlook", "fastmail", "proton"].map((id) => provider(id, id[0].toUpperCase() + id.slice(1), true));
    const head = emailHead(four, "gmail");
    expect(head.marks).toEqual(["gmail", "outlook", "fastmail"]);
    expect(head.covers).toBe("Gmail, Outlook, Fastmail or Proton");
  });

  test("a list with no mailbox falls back to the one mark", () => {
    expect(emailHead([provider("slack", "Slack", false)], "gmail").marks).toEqual(["gmail"]);
  });
});

describe("the card that turns a connected app's level on (rule 291, allow-)", () => {
  const GMAIL = { name: "Gmail", level: "draft" as const, mail: true, accounts: [], companion: false };
  const ME = { label: "me@example.com", level: "read" as const, allow: ["read", "draft"] as const };

  test("says what the level lets your Sylo do, and taps to the app's Permissions, where the person turns it on", () => {
    expect(allowAppView(GMAIL)).toEqual({
      phase: "taps",
      line: "Let your Sylo write drafts in Gmail",
      covers: "You turn it on in Gmail's Permissions, and confirm it on this device.",
      open: { label: "Open Permissions" },
    });
    expect(allowAppView({ ...GMAIL, level: "act" })).toMatchObject({ line: "Let your Sylo send from Gmail" });
    expect(allowAppView({ ...GMAIL, name: "Slack", mail: false, level: "act" })).toMatchObject({ line: "Let your Sylo act in Slack" });
  });

  test("on a companion, which can't change a level, says where to turn it on and draws no tap", () => {
    expect(allowAppView({ ...GMAIL, companion: true })).toEqual({
      phase: "taps",
      line: "Let your Sylo write drafts in Gmail",
      covers: "Turn it on from Sylo on your phone or computer: Settings → Connectors → Gmail → Permissions.",
      open: null,
    });
  });

  test("shows the outcome and no tap once an account of the app allows the level, on any device", () => {
    expect(allowAppView({ ...GMAIL, accounts: [ME] })).toEqual({
      phase: "outcome",
      line: "Your Sylo can write drafts in Gmail",
      detail: "me@example.com",
    });
    expect(allowAppView({ ...GMAIL, level: "act", accounts: [{ ...ME, allow: ["act"] }], companion: true })).toMatchObject({
      line: "Your Sylo can send from Gmail",
    });
  });

  test("chooses the account that allows the level, by the classes it allows, or by its level and those below when none were read", () => {
    const other = { label: "other@example.com", level: "act" as const, allow: ["read"] as const };
    // the first account allows reading alone: the second, which allows drafts, is the one named
    expect(allowAppView({ ...GMAIL, accounts: [other, ME] })).toMatchObject({ phase: "outcome", detail: "me@example.com" });
    // an account whose classes leave the level off doesn't allow it, whatever its level
    expect(allowAppView({ ...GMAIL, level: "act", accounts: [other, ME] })).toMatchObject({ phase: "taps" });
    // with no classes read, an account allows its level and those below it
    expect(allowAppView({ ...GMAIL, accounts: [{ label: "old@example.com", level: "act" }] })).toMatchObject({ phase: "outcome", detail: "old@example.com" });
    expect(allowAppView({ ...GMAIL, level: "act", accounts: [{ label: "old@example.com", level: "draft" }] })).toMatchObject({ phase: "taps" });
    // a browser is told no address: the outcome says it is connected
    expect(allowAppView({ ...GMAIL, accounts: [{ ...ME, label: "", held: true }] })).toMatchObject({ phase: "outcome", detail: "Connected" });
  });
});
