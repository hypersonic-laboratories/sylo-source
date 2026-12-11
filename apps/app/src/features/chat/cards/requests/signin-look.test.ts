// How a real sign-in card looks from what the person did: a "Not now" given is a decision made, shown at once with nothing spinning; an answer
// given puts the spinner on the button that was pressed.
import { describe, expect, it } from "vitest";

import type { SigninCard } from "@/core/vault/signin-core";
import { signInReceipts } from "./sign-in-receipts";
import { signInLook } from "./signin-look";

const card = (change: Partial<Pick<SigninCard, "keep" | "phase" | "answered">>): Pick<SigninCard, "keep" | "phase" | "answered"> => ({
  phase: "open",
  ...change,
});

describe("a sign-in card's look", () => {
  it("shows a declined card as declined at once, with no busy phase for a spinner to hang on, online or off", () => {
    expect(signInLook(card({ phase: "sent", answered: "declined" }))).toEqual({ phase: "waiting", declined: true });
  });

  it("puts the spinner on the button the answer was given with: a saved login, a seed or what was typed", () => {
    expect(signInLook(card({ phase: "sent", answered: "saved" }))).toEqual({ phase: "busy", pressed: "saved" });
    expect(signInLook(card({ phase: "sent", answered: "seed" }))).toEqual({ phase: "busy", pressed: "seed" });
    expect(signInLook(card({ phase: "sent", answered: "typed" }))).toEqual({ phase: "busy", pressed: "typed" });
    expect(signInLook(card({ phase: "filling", answered: "typed" }))).toEqual({ phase: "busy", pressed: "typed" });
  });

  it("is busy on the primary while Face ID is up or a request waits that this device has said nothing to", () => {
    expect(signInLook(card({ phase: "checking" }))).toEqual({ phase: "busy" });
    expect(signInLook(card({ phase: "sent" }))).toEqual({ phase: "busy" });
    expect(signInLook(card({ phase: "filling" }))).toEqual({ phase: "busy" });
  });

  it("keeps the rest as it was: asking to keep a typed login, and a card that waits", () => {
    expect(signInLook(card({ keep: "ask", phase: "filled" }))).toEqual({ phase: "keep" });
    expect(signInLook(card({ keep: "keeping", phase: "filled" }))).toEqual({ phase: "keeping" });
    expect(signInLook(card({}))).toEqual({ phase: "waiting" });
    expect(signInLook(undefined)).toEqual({ phase: "waiting" });
  });
});

describe("a declined card's words", () => {
  const receipts = signInReceipts({ site: "github.com", name: "Max", field: "password" });

  it("say what the decline did, and while offline what waits, in words that are not an answer's", () => {
    expect(receipts.declined.text).toBe("You said not now. Max didn’t sign in.");
    expect(receipts.held.text).toBe("Not now. Max stops when you’re back online.");
    // an answer waiting says "goes through"; a decline is not an answer, and never reads as one
    for (const words of [receipts.declined.text, receipts.held.text]) {
      expect(words).not.toMatch(/goes through|filled|saved login|use /i);
    }
    expect(receipts.held.text).not.toBe(receipts.declined.text);
  });
});
