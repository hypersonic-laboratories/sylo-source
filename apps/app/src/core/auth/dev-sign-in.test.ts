import { describe, expect, it, vi } from "vitest";
import { devSignInOffered, readTicket, redeemTicket } from "./dev-sign-in.ts";

const ticket = { n: "dev-bench", at: "1760000000000", nonce: "AAAAAAAAAAAAAAAAAAAAAA", sig: "A".repeat(86) };

describe("a build that takes a dev sign-in ticket", () => {
  it("is the owner's dev build only: flagged, local or staging", () => {
    expect(devSignInOffered({ env: "staging", flag: "1" })).toBe(true);
    expect(devSignInOffered({ env: "local", flag: "1" })).toBe(true);
  });

  it("is refused by a production configuration, whatever else it says", () => {
    expect(devSignInOffered({ env: "production", flag: "1" })).toBe(false);
    expect(devSignInOffered({ env: "prod", flag: "1" })).toBe(false);
    expect(devSignInOffered({ env: undefined, flag: "1" })).toBe(false);
    expect(devSignInOffered({ env: "", flag: "1" })).toBe(false);
  });

  it("is refused with no flag or another flag", () => {
    expect(devSignInOffered({ env: "staging", flag: undefined })).toBe(false);
    expect(devSignInOffered({ env: "staging", flag: "0" })).toBe(false);
    expect(devSignInOffered({ env: "staging", flag: "true" })).toBe(false);
  });
});

describe("reading a ticket", () => {
  it("takes the four signed fields, whatever else the router adds", () => {
    expect(readTicket({ ...ticket, extra: "x" })).toEqual({ name: "dev-bench", at: 1760000000000, nonce: ticket.nonce, sig: ticket.sig });
  });

  it("refuses a missing, malformed or repeated field", () => {
    expect(readTicket({ ...ticket, sig: undefined })).toBeUndefined();
    expect(readTicket({ ...ticket, n: "has space" })).toBeUndefined();
    expect(readTicket({ ...ticket, at: "-1" })).toBeUndefined();
    expect(readTicket({ ...ticket, nonce: "short" })).toBeUndefined();
    expect(readTicket({ ...ticket, sig: ["a", "b"] })).toBeUndefined();
  });
});

describe("redeeming a ticket", () => {
  it("posts it to the backend where the build offers it", async () => {
    const devSignIn = vi.fn(async () => ({ ok: false as const, problem: "replayed_request" as const }));
    expect(await redeemTicket(true, { devSignIn }, ticket)).toEqual({ ok: false, problem: "replayed_request" });
    expect(devSignIn).toHaveBeenCalledWith({ name: "dev-bench", at: 1760000000000, nonce: ticket.nonce, sig: ticket.sig });
  });

  it("sends nothing from a build that doesn't offer it", async () => {
    const devSignIn = vi.fn();
    expect(await redeemTicket(false, { devSignIn }, ticket)).toEqual({ ok: false, problem: "invalid_request" });
    expect(devSignIn).not.toHaveBeenCalled();
  });
});
