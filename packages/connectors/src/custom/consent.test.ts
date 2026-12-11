// The custom consent URL and the device's check of it (connectors spec, rules 122 and 123): a code can only come back to our callback and the person signs in only where the card said.
import { describe, expect, test } from "vitest";
import { buildConsentUrl, checkCustomConsent } from "./consent.ts";

const AUTH = "https://auth.example.com";
const CALLBACK = "https://edge.example.net/connectors/callback";
const EXPECT = { authOrigin: AUTH, callback: CALLBACK };

const built = async () =>
  (
    await buildConsentUrl({
      authorize: `${AUTH}/authorize`,
      clientId: "client-1",
      callback: CALLBACK,
      scopes: ["mcp", "offline"],
      state: "route.nonce",
      verifier: "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk",
      resource: "https://mcp.example.com/mcp",
    })
  ).url;

describe("buildConsentUrl", () => {
  test("writes the members in order, with an S256 challenge and the resource", async () => {
    expect(await built()).toBe(
      `${AUTH}/authorize?response_type=code&client_id=client-1&redirect_uri=https%3A%2F%2Fedge.example.net%2Fconnectors%2Fcallback&scope=mcp+offline&state=route.nonce&code_challenge=E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM&code_challenge_method=S256&resource=https%3A%2F%2Fmcp.example.com%2Fmcp`,
    );
  });

  test("leaves scope out when there is none", async () => {
    const { url } = await buildConsentUrl({
      authorize: `${AUTH}/authorize`,
      clientId: "c",
      callback: CALLBACK,
      scopes: [],
      state: "s",
      verifier: "v",
      resource: "https://mcp.example.com/mcp",
    });
    expect(url).not.toContain("scope=");
  });

  test("what it builds passes the device's check", async () => {
    expect(checkCustomConsent(await built(), EXPECT)).toEqual({ ok: true });
  });
});

describe("checkCustomConsent", () => {
  const valid = `${AUTH}/authorize?response_type=code&redirect_uri=${encodeURIComponent(CALLBACK)}&code_challenge_method=S256`;

  test("accepts a URL at the shown origin with our callback", () => {
    expect(checkCustomConsent(valid, EXPECT)).toEqual({ ok: true });
  });

  test.for([
    ["another origin", valid.replace("auth.example.com", "evil.example.com"), "wrong_endpoint"],
    ["a lookalike host", valid.replace("auth.example.com", "auth.example.com.evil.example"), "wrong_endpoint"],
    ["another port", valid.replace("auth.example.com", "auth.example.com:8443"), "wrong_endpoint"],
    ["http", valid.replace("https", "http"), "wrong_endpoint"],
    ["userinfo", valid.replace("https://", "https://user:pw@"), "wrong_endpoint"],
    ["userinfo naming the host", valid.replace("https://auth.example.com", "https://auth.example.com@evil.example.com"), "wrong_endpoint"],
    ["a fragment", `${valid}#x`, "wrong_endpoint"],
    ["a backslash", valid.replace("com/", "com\\"), "wrong_endpoint"],
    ["a space", `${valid}&x=a b`, "wrong_endpoint"],
    ["4097 characters", `${valid}&pad=${"a".repeat(4097)}`, "wrong_endpoint"],
    ["plain challenge", valid.replace("S256", "plain"), "wrong_endpoint"],
    ["no challenge method", valid.replace("&code_challenge_method=S256", ""), "wrong_endpoint"],
    ["no redirect", valid.replace(/&redirect_uri=[^&]*/, ""), "wrong_redirect"],
    ["another redirect", valid.replace(encodeURIComponent(CALLBACK), encodeURIComponent("https://evil.example.com/cb")), "wrong_redirect"],
    ["two redirects", `${valid}&redirect_uri=${encodeURIComponent(CALLBACK)}`, "wrong_redirect"],
    [
      "our callback second after a bad one",
      `${valid.replace(encodeURIComponent(CALLBACK), encodeURIComponent("https://evil.example.com"))}&redirect_uri=${encodeURIComponent(CALLBACK)}`,
      "wrong_redirect",
    ],
    ["an empty string", "", "wrong_endpoint"],
  ] as const)("refuses %s", ([, url, code]) => {
    expect(checkCustomConsent(url, EXPECT)).toEqual({ ok: false, code });
  });

  test("the origin is checked before the redirect", () => {
    expect(checkCustomConsent(valid.replace("auth.example.com", "evil.example.com").replace(encodeURIComponent(CALLBACK), "x"), EXPECT)).toEqual({
      ok: false,
      code: "wrong_endpoint",
    });
  });
});
