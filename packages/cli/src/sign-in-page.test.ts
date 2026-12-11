import { describe, expect, it } from "vitest";
import { signInPageHost } from "./sign-in-page.ts";

describe("the sign-in page reading", () => {
  it.each([
    "https://www.example.com/login",
    "https://www.example.com/practice-test-login/",
    "https://www.example.com/Login.action",
    "https://www.example.com/users/sign_in",
  ])("%s is a sign-in page", (address) => {
    expect(signInPageHost(address)).toBe("www.example.com");
  });

  it.each([
    "https://www.example.com/logout",
    "https://www.example.com/%6Dagic/login",
    "https://www.example.com/%E0%A4%A/login",
    // a deny word written with its escape escaped again, or twice, is the word once a server reads it so
    "https://www.example.com/%256Dagic/login",
    "https://www.example.com/%25%36Dagic/login",
    "https://www.example.com/%25256Dagic/login",
    "https://www.example.com/%2525256Dagic/login",
    // and one written in look-alike letters a server may fold (fullwidth), raw or escaped
    "https://www.example.com/\uFF4Dagic/login",
    "https://www.example.com/%EF%BD%8Dagic/login",
    "https://www.example.com/login?token=abc",
    "https://www.example.com/login#step",
    "https://www.example.com:8443/login",
    "https://user@www.example.com/login",
    "http://www.example.com/login",
    "https://www.example.com/account",
    "not an address",
  ])("%s is none", (address) => {
    expect(signInPageHost(address)).toBeUndefined();
  });

  it("is none with no address", () => {
    expect(signInPageHost(undefined)).toBeUndefined();
  });
});
