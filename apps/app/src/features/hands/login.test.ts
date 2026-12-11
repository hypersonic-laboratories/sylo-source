// Open at login's toggle shows what the Mac says, the person's choice while it decides, and nothing where the app can't open at login.
import { describe, expect, it } from "vitest";

import { loginToggle } from "./login";

describe("open at login", () => {
  it("shows what the Mac said", () => {
    expect(loginToggle(true, null, null)).toEqual({ value: true, busy: false });
    expect(loginToggle(false, null, null)).toEqual({ value: false, busy: false });
  });

  it("shows the person's choice while the Mac decides, and only then", () => {
    expect(loginToggle(false, true, "login")).toEqual({ value: true, busy: true });
    expect(loginToggle(false, true, "apps")).toEqual({ value: false, busy: false });
    expect(loginToggle(true, null, "login")).toEqual({ value: true, busy: true });
  });

  it("isn't there outside Sylo.app, or before the Mac answered", () => {
    expect(loginToggle(null, null, null)).toBeNull();
    expect(loginToggle(undefined, true, "login")).toBeNull();
  });
});
