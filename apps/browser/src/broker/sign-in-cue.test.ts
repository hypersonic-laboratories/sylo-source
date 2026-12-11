import { describe, expect, it } from "vitest";
import { type CueScope, hasSignInCue, signInAddress, usernameAutocomplete } from "./sign-in-cue.ts";

const BARE: CueScope = { dialog: true, password: false, shadow: false, text: "Invite user Email Send invite Close", long: false };
const PAGE = "https://app.example.com/people";

describe("a lone field's sign-in cue (rule 78)", () => {
  it("is none for an invite dialog on a page that is no sign-in", () => {
    expect(hasSignInCue({ autocomplete: undefined, addresses: [PAGE, PAGE], scope: BARE })).toBe(false);
    expect(hasSignInCue({ autocomplete: "email", addresses: [PAGE], scope: BARE })).toBe(false);
  });

  it.each([
    ["the field's autocomplete holds username", { autocomplete: "section-x username", addresses: [PAGE], scope: BARE }],
    ["the field's autocomplete holds webauthn", { autocomplete: "username webauthn", addresses: [PAGE], scope: BARE }],
    ["its frame is a person-only page", { autocomplete: undefined, addresses: ["https://login.example.com/form", PAGE], scope: BARE }],
    ["the page's path is a sign-in's", { autocomplete: undefined, addresses: [PAGE, "https://app.example.com/Login.aspx"], scope: BARE }],
    ["its scope holds a password input", { autocomplete: undefined, addresses: [PAGE], scope: { ...BARE, password: true } }],
    ["its scope's text says sign in", { autocomplete: undefined, addresses: [PAGE], scope: { ...BARE, text: "Sign in or create an account" } }],
    ["the field sits in a shadow root", { autocomplete: undefined, addresses: [PAGE], scope: { ...BARE, shadow: true } }],
    ["its scope is too long to read", { autocomplete: undefined, addresses: [PAGE], scope: { ...BARE, long: true } }],
    ["the script read nothing", { autocomplete: undefined, addresses: [PAGE], scope: undefined }],
  ])("is one when %s", (_what, read) => {
    expect(hasSignInCue(read)).toBe(true);
  });

  it("reads each cue alone", () => {
    expect(usernameAutocomplete("email")).toBe(false);
    expect(usernameAutocomplete(undefined)).toBe(false);
    expect(usernameAutocomplete("USERNAME")).toBe(true);
    expect(signInAddress("https://app.example.com/people")).toBe(false);
    expect(signInAddress("https://accounts.google.com/v3/signin/identifier")).toBe(true);
  });
});
