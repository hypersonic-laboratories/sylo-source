import { describe, expect, test } from "vitest";

import { editedLogin, newLogin } from "./login-writes";

const typed = { account: "ana@example.com", password: "", provider: "" };

describe("what the form writes for a login", () => {
  test("a password login is saved with no method, with or without the password typed", () => {
    expect(newLogin("example.com", { ...typed, choice: "password", password: "a long enough passphrase" }, "")).toEqual({
      site: "example.com",
      account: "ana@example.com",
      password: "a long enough passphrase",
    });
    expect("method" in newLogin("example.com", { ...typed, choice: "password" }, "")).toBe(false);
  });

  test("another way in is saved as its method, a social one with who it is with", () => {
    expect(newLogin("example.com", { ...typed, choice: "social", provider: "Google" }, "")).toMatchObject({ method: "social", provider: "Google" });
    expect(newLogin("example.com", { ...typed, choice: "email", password: "ignored" }, "KEY")).toEqual({
      site: "example.com",
      account: "ana@example.com",
      method: "email",
      authenticator: "KEY",
    });
  });

  test("editing a login back to Password asks for no method, and a typed password is kept", () => {
    expect(editedLogin("example.com", { ...typed, choice: "password", password: "a new passphrase" }, false)).toEqual({
      site: "example.com",
      account: "ana@example.com",
      password: "a new passphrase",
      method: null,
      provider: null,
    });
    // a login that already has a password and stays on Password: nothing typed keeps it, and no method is ever sent
    const kept = editedLogin("example.com", { ...typed, choice: "password" }, false);
    expect(kept.method).toBeNull();
    expect("password" in kept).toBe(false);
  });

  test("editing a password login to another way in removes the password and names the method", () => {
    expect(editedLogin("example.com", { ...typed, choice: "passkey" }, true)).toEqual({
      site: "example.com",
      account: "ana@example.com",
      password: null,
      method: "passkey",
      provider: null,
    });
    expect(editedLogin("example.com", { ...typed, choice: "social", provider: "Apple" }, true)).toMatchObject({
      password: null,
      method: "social",
      provider: "Apple",
    });
  });
});
