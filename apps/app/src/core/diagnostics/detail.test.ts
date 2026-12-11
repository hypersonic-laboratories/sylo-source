// What an error's message becomes before it may enter the log: no secret-shaped text, no control character, at most 500 code points.
// biome-ignore-all lint/security/noSecrets: fixtures shaped like secrets, to be masked; none is real.

import { growth } from "@sylo/growth";
import { describe, expect, it } from "vitest";
import { maskDetail, messageOf } from "./detail.ts";

/** The test timeout is only for a hang: a loaded runner must not be what trips it. */
const HANG_MS = 60_000;

describe("maskDetail", () => {
  it("keeps plain words", () => {
    expect(maskDetail("Network request failed")).toBe("Network request failed");
  });

  it.each([
    ["a bearer value", "Unauthorized: Bearer abc.def-ghi_jkl", "Unauthorized: [masked]"],
    ["an authorization header with a bearer", "sent Authorization: Bearer sylo_q7FkLm2Zx9aQ failed", "sent Authorization: [masked] failed"],
    ["an authorization pair with a basic value", "authorization=Basic dXNlcjpwYXNz failed", "authorization=[masked] failed"],
    ["a quoted authorization header", '{"Authorization": "Bearer abc123def456"}', '{"Authorization": [masked]}'],
    ["a proxy authorization header", "Proxy-Authorization: Negotiate YIIabcdef123 end", "Proxy-Authorization: [masked] end"],
    ["a pwd pair", "login failed pwd=hunter2x", "login failed pwd=[masked]"],
    ["a pass pair", "login failed pass: hunter2x", "login failed pass: [masked]"],
    ["a passphrase pair", "unlock failed passphrase=correct", "unlock failed passphrase=[masked]"],
    ["a token", "refresh token 9f8e7d6c5b4a3210ffee", "refresh [masked]"],
    ["a JSON web token", `bad ${["eyJhbGciOiJIUzI1NiJ9", "eyJzdWIiOiIxMjM0NTYifQ", "SflKxwRJSMeKKF2QT4fw"].join(".")}`, "bad [masked]"],
    ["a key in a pair", "call failed with api_key=abcd1234 twice", "call failed with api_key=[masked] twice"],
    ["a quoted password to its closing quote", '{"password": "correct horse battery staple"}', '{"password": [masked]}'],
    ["an email", "no account for jane.doe+x@example.com", "no account for [masked]"],
    ["a vendor key", "using sk-live_AbCdEf123456 here", "using [masked] here"],
    ["a long digit run", "order 1234567 not found", "order [masked] not found"],
    ["a card number", "card 4111 1111 1111 1111 declined", "card [masked] declined"],
    ["a card number with more spaces", "card 4111  1111  1111  1111 declined", "card [masked] declined"],
    ["a card number with dots", "card 4111.1111.1111.1111 declined", "card [masked] declined"],
    ["a phone number with dots", "call 415.555.0123 failed", "call [masked] failed"],
    ["a phone number with dashes and slashes", "call 415-555/0123 failed", "call [masked] failed"],
    ["a one-time code with a name", "Invalid code 48213", "Invalid code [masked]"],
    ["a short one-time code", "otp 4821 rejected", "otp [masked] rejected"],
    ["a code with a colon", "wrong code: 4821", "wrong code: [masked]"],
    ["a long mixed token", "id QWxhZGRpbjpPcGVuU2VzYW1lMTIzNDU2Nzg5MA failed", "id [masked] failed"],
    ["a query with an encoded email", "GET /v1/find?email=jane.doe%40gmail.com&t=Zx9aQ2 failed", "GET /v1/find?[masked] failed"],
    ["an encoded token pair", "bad token%3Dabc123XYZ here", "bad token=[masked] here"],
    ["an encoded email alone", "no user jane.doe%40gmail.com", "no user [masked]"],
    ["an address's path", "GET https://sylo.app/users/jane-doe/notes/My%20divorce%20lawyer failed", "GET https://sylo.app/[masked] failed"],
    ["an address's query and fragment", "see https://sylo.app/?q=abc#frag now", "see https://sylo.app/[masked] now"],
    ["an address's login", "at https://jane:hunter2@sylo.app/x end", "at https://sylo.app/[masked] end"],
    ["Expo's push token", "ExponentPushToken[abc-DEF_123xyz] was rejected", "[masked] was rejected"],
  ])("masks %s", (_name, message, masked) => {
    expect(maskDetail(message)).toBe(masked);
  });

  it("keeps a long word and masks a long token", () => {
    expect(maskDetail("internationalizationconfigurationmanager failed")).toBe("internationalizationconfigurationmanager failed");
    expect(maskDetail("id aaaaaaaaaaaaaaaaaaaaaaaa9 failed")).toBe("id [masked] failed");
  });

  it("keeps an address with nothing after its host, and short numbers and words", () => {
    expect(maskDetail("reached https://sylo.app and https://sylo.app/ ok")).toBe("reached https://sylo.app and https://sylo.app/ ok");
    expect(maskDetail("status 503 after 120 ms for internationalization")).toBe("status 503 after 120 ms for internationalization");
    expect(maskDetail("Unauthorized spinning: yes")).toBe("Unauthorized spinning: yes");
  });

  // A message is read to 4000 characters at most, so growth is shown from a tenth of that to all of it. A wall-clock bound on one call measures
  // the runner's load, not the patterns; a pattern that backtracks takes a hundred times as long on ten times the text, and the ratio shows it.
  it.each([
    ["a name with many parts", (n: number) => "code-".repeat(n / 5)],
    ["one long word", (n: number) => "a".repeat(n)],
    ["long digits and separators", (n: number) => "1 ".repeat(n / 2)],
    ["many query marks", (n: number) => "?".repeat(n)],
    ["many name and colon pairs", (n: number) => "token: ".repeat(n / 7)],
    ["an unclosed quote after a name", (n: number) => `password="${"x".repeat(n - 10)}`],
    ["many at signs", (n: number) => "a@".repeat(n / 2)],
  ])(
    "takes no more than its length's worth of time on %s",
    (_name, message) => {
      // the patterns compile on their first use, which is no part of what is timed
      maskDetail("warm up code: 1234 a@b.co https://x.y/z?a=b");
      const { small, large, ratio } = growth((size) => {
        const text = message(size);
        return () => void maskDetail(text);
      }, 400);
      // linear reads about 1; a quadratic pattern reads 10 (ten times the text, the same total work in the small side)
      expect(ratio, `400 characters ten times over took ${small} ms, 4000 took ${large} ms`).toBeLessThan(4);
    },
    HANG_MS,
  );

  it("replaces newlines and other control characters with spaces", () => {
    expect(maskDetail("line one\nline two\r\n\tend\u0000x")).toBe("line one line two end x");
  });

  it("cuts to 500 code points, never halving one", () => {
    const long = maskDetail("ab 😀".repeat(400));
    expect([...(long ?? "")].length).toBeLessThanOrEqual(500);
    expect(long).not.toMatch(/\ud83d$/);
  });

  it("never leaves half of a pair at the edge of what it reads", () => {
    const out = maskDetail(`${"a ".repeat(1999)}a${"😀"}tail`) ?? "";
    expect(out).not.toMatch(/[\ud800-\udbff](?![\udc00-\udfff])/);
    expect(out).not.toMatch(/(?<![\ud800-\udbff])[\udc00-\udfff]/);
  });

  it("masks a secret before the cut, so a half of one is never shown", () => {
    const text = `${"x ".repeat(240)}0123456789abcdef0123456789abcdef`;
    expect(maskDetail(text)).toMatch(/\[masked\]$/);
  });

  it("is nothing for nothing", () => {
    expect(maskDetail("  \n ")).toBeUndefined();
    expect(maskDetail("")).toBeUndefined();
  });
});

describe("messageOf", () => {
  it("takes an error's or a string's words and nothing else", () => {
    expect(messageOf(new Error("boom"))).toBe("boom");
    expect(messageOf("plain")).toBe("plain");
    expect(messageOf({ message: "object" })).toBeUndefined();
    expect(messageOf(undefined)).toBeUndefined();
  });
});
