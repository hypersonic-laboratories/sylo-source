// How a login's row in the Vault list says it signs in, and how the Edit form's authenticator row reads: the same words for every kind of login.
import { describe, expect, it } from "vitest";
import { authenticatorRow } from "./auth-row.ts";
import { loginTag } from "./format.ts";

describe("a login's tag in the list", () => {
  it("says Password for a password login, as the others say how they sign in", () => {
    expect(loginTag({}, false)).toBe("Password");
    expect(loginTag({ hasPassword: true }, false)).toBe("Password");
    expect(loginTag({ method: "social", provider: "Google" }, false)).toBe("Google account");
    expect(loginTag({ method: "email" }, false)).toBe("Emailed code or link");
    expect(loginTag({ method: "passkey" }, false)).toBe("Passkey");
    expect(loginTag({ hasPassword: false }, false)).toBe("No password");
  });

  it("adds that an authenticator code is kept, for every kind", () => {
    expect(loginTag({}, true)).toBe("Password, authenticator code");
    expect(loginTag({ method: "social", provider: "Google" }, true)).toBe("Google account, authenticator code");
    expect(loginTag({ method: "passkey" }, true)).toBe("Passkey, authenticator code");
  });

  it("has no em dash", () => {
    expect(loginTag({ method: "email" }, true)).not.toMatch(/—/u);
  });
});

describe("the Edit form's authenticator row", () => {
  it("offers Add when the login has no authenticator code", () => {
    expect(authenticatorRow({ open: false, typed: false, kept: false })).toEqual({ line: "Add the key if the site asks for a code", detail: "Add" });
  });

  it("reads Added when the login already has one, and no longer asks for a key", () => {
    const row = authenticatorRow({ open: false, typed: false, kept: true });
    expect(row.detail).toBe("Added");
    expect(row.line).not.toMatch(/^Add the key/u);
  });

  it("reads Added once a key is typed, and shows no line or detail while the key's field is open", () => {
    expect(authenticatorRow({ open: false, typed: true, kept: false })).toEqual({ detail: "Added" });
    expect(authenticatorRow({ open: true, typed: false, kept: true })).toEqual({});
  });
});
