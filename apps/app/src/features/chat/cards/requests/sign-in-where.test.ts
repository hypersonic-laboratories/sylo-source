import { describe, expect, it } from "vitest";
import { signInTitle, whereLead } from "./sign-in-where.ts";

describe("where a login goes, first in the card's title", () => {
  it("names the Chrome the phone's own check found, by the grant's name", () => {
    expect(signInTitle("Sign in to shop.example.com?", { kind: "chrome", label: "Work Mac" }, undefined)).toBe(
      "In your Chrome on Work Mac: sign in to shop.example.com?",
    );
    expect(signInTitle("A code for shop.example.com?", { kind: "chrome", label: null }, undefined)).toBe("In your Chrome: a code for shop.example.com?");
  });

  it("names the cloud's browser for a plain key", () => {
    expect(signInTitle("Sign in to shop.example.com?", { kind: "cloud" }, undefined)).toBe("In Sylo’s browser in the cloud: sign in to shop.example.com?");
  });

  it("claims no destination for a request the phone refused, or one it knows nothing of", () => {
    expect(signInTitle("Sign in to shop.example.com?", { kind: "chrome", label: "Work Mac" }, "unverified")).toBe("Sign in to shop.example.com?");
    expect(signInTitle("Sign in to shop.example.com?", { kind: "cloud" }, "downgrade")).toBe("Sign in to shop.example.com?");
    expect(whereLead(undefined, undefined)).toBeUndefined();
  });

  it("shows the name as plain text: no direction marks, no line breaks", () => {
    expect(whereLead({ kind: "chrome", label: "Work\u202E Mac\n" }, undefined)).toBe("In your Chrome on Work Mac");
  });
});
