import { describe, expect, it } from "vitest";

import { handoffNote } from "./handoff-note";
import { vaultStep } from "./vault-step";

const base = { live: true, vault: undefined, place: "cloud" as const, label: undefined, name: "Sylo" };

// a Vault step's card, as the one module decides it: a payment waiting on the person's phone
const card = (facts: { own: boolean; label?: string; site?: string }) => vaultStep({ own: facts.own, label: facts.label, site: facts.site, payment: true });

describe("a Your turn card's line and button", () => {
  it("names the cloud's browser for a task that runs there", () => {
    expect(handoffNote(base)).toEqual({ text: "You’ll get control of Sylo’s Browser. Sylo waits, then goes on.", take: true, opens: "Sylo’s Browser" });
  });

  it("names the person's own Chrome for a task that runs there, never the cloud's browser, and offers Take control where it opens", () => {
    const note = handoffNote({ ...base, place: "chrome" as const, label: "Mac" });
    expect(note).toEqual({ text: "You’ll get control of Chrome on Mac. Sylo waits, then goes on.", take: true, opens: "Chrome on Mac" });
    expect(handoffNote({ ...base, place: "chrome" as const, label: undefined }).text).toBe("You’ll get control of your Chrome. Sylo waits, then goes on.");
  });

  it("names neither Chrome nor Sylo's own browser for a task whose place is not known: it is 'the browser', never the cloud's (rule 766)", () => {
    const note = handoffNote({ ...base, place: undefined, label: "Mac" });
    expect(note).toEqual({ text: "You’ll get control of the browser. Sylo waits, then goes on.", take: true, opens: "the browser" });
    expect(note.text).not.toContain("Sylo’s Browser");
    expect(note.text).not.toContain("Chrome");
  });

  it("offers a browser's web login the same Take control for the person's own Chrome as any device, and none for a closed or Vault step", () => {
    expect(handoffNote({ ...base, place: "chrome" as const, label: "Mac" }).take).toBe(true);
    expect(handoffNote({ ...base, live: false })).toMatchObject({ text: "The browser has closed.", take: false });
    expect(handoffNote({ ...base, vault: card({ own: true }), place: "chrome" as const }).take).toBe(false);
  });

  it("never asks a browser's web login to take control of a Vault step it can't finish, and names no other device but the phone a payment waits on", () => {
    expect(handoffNote({ ...base, vault: card({ own: true, site: "letterboxd.com" }), place: "chrome" as const, label: "Bison" })).toEqual({
      reason: "The next step on letterboxd.com uses your Vault.",
      text: "Approve it in Sylo on your phone.",
      take: false,
      opens: "Chrome on Bison",
    });
    // A step any device can take keeps the task's own reason.
    expect(handoffNote(base).reason).toBeUndefined();
  });
});

describe("a Vault step's words", () => {
  const none = card({ own: true, label: "Bison", site: "etsy.com" });

  it("says nothing of an agent, assistant or bot, and has no dash in its words", () => {
    expect(`${none.lead} ${none.text}`).not.toMatch(/agent|assistant|bot|—|–/iu);
  });
});
