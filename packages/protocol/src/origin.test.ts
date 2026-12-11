import { describe, expect, test } from "vitest";
import { isOrigin, MAX_ORIGIN_LENGTH } from "./origin.ts";

describe("origins", () => {
  test("takes an https origin as the WHATWG URL standard serializes one for a domain", () => {
    for (const origin of [
      "https://example.com",
      "https://login.example.com",
      "https://example.com:8443",
      "https://example.com:1",
      "https://example.com:65535",
      "https://xn--bcher-kva.example",
      "https://a-b.example.co.uk",
      "https://1password.example",
      "https://example.123a",
    ]) {
      expect(isOrigin(origin), origin).toBe(true);
    }
  });

  test("refuses every other form, so origins compare as text", () => {
    for (const text of [
      "http://example.com",
      "https://Example.com",
      "https://example.com.",
      "https://example.com/",
      "https://example.com/login",
      "https://example.com?x=1",
      "https://example.com:443",
      "https://example.com:0",
      "https://example.com:08443",
      "https://example.com:65536",
      "https://localhost",
      "https://192.0.2.1",
      "https://[2001:db8::1]",
      "https://-example.com",
      "https://example-.com",
      "https://exa_mple.com",
      "https://example..com",
      `https://${"a".repeat(64)}.example`,
      "https://user@example.com",
      "https://example.com:",
      " https://example.com",
      "",
    ]) {
      expect(isOrigin(text), text).toBe(false);
    }
  });

  test("holds a host of 253 characters and a port, and no more", () => {
    const host = `${"a".repeat(63)}.${"b".repeat(63)}.${"c".repeat(63)}.${"d".repeat(61)}`;
    expect(host.length).toBe(253);
    expect(isOrigin(`https://${host}:65535`)).toBe(true);
    expect(`https://${host}:65535`.length).toBe(MAX_ORIGIN_LENGTH);
    expect(isOrigin(`https://${host}a:65535`)).toBe(false);
  });

  test("holds 127 labels, as many as 253 characters fit, and refuses 128", () => {
    expect(isOrigin(`https://${Array.from({ length: 127 }, () => "a").join(".")}`)).toBe(true);
    expect(isOrigin(`https://${Array.from({ length: 128 }, () => "a").join(".")}`)).toBe(false);
  });
});
