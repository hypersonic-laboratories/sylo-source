// What Add a login offers for how a login signs in (./sign-in.ts): a password, a social sign-in or an emailed code; Passkey only for a login that already says it.
import { describe, expect, it, vi } from "vitest";

vi.mock("expo-symbols", () => ({}));

const { METHODS, offeredMethods } = await import("./sign-in.ts");

describe("the ways to sign in Add offers", () => {
  it("are Password, Social and Email code, in that order, each with its glyph", () => {
    expect(METHODS.map((m) => m.label)).toEqual(["Password", "Social", "Email code"]);
    for (const m of METHODS) expect(m.icon).toBeTruthy();
  });

  it("offer no Passkey to a new login, and keep it for an edit of a login that signs in with one", () => {
    expect(offeredMethods(undefined).map((m) => m.id)).toEqual(["password", "social", "email"]);
    expect(offeredMethods("social").map((m) => m.id)).toEqual(["password", "social", "email"]);
    expect(offeredMethods("passkey").map((m) => m.id)).toEqual(["password", "social", "email", "passkey"]);
  });
});
