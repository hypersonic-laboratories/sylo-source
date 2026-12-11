// biome-ignore-all lint/security/noSecrets: look-alike hostnames used as test data.
import { growth } from "@sylo/growth";
import { afterEach, describe, expect, test, vi } from "vitest";
import { hostOf, punycode } from "../core/links/host";
import { linkHosts, namesOnly, parseInline } from "./markdown";

// React Native 0.86 installs this in place of the global URL (Libraries/Blob/URL.js): `hostname` is a regex over the raw string, with no IDN-to-ASCII
// conversion and no reading of `\`. Copied from the getter, so the app code cannot lean on whichever URL the platform has.
class NativeURL {
  readonly #url: string;
  constructor(url: string) {
    this.#url = url;
  }
  get hostname(): string {
    const match = this.#url.match(/^https?:\/\/(?:[^@]+@)?([^:/?#]+)/);
    return match ? (match[1] ?? "") : "";
  }
}

const CASES: [string, string | undefined][] = [
  ["https://p\u0430ypal.com/", "xn--pypal-4ve.com"],
  ["https://evil.com\\@paypal.com/", "evil.com"],
  ["https://m\u00fcnchen.de/", "xn--mnchen-3ya.de"],
  ["https://www.JapanRailPass.net/en/x.html", "japanrailpass.net"],
  ["https://user:pw@Example.ORG:8443/a?b=c#d", "example.org"],
  ["https://paypal.com@evil.com/login", "evil.com"],
  ["https://evil.com:443@paypal.com/", "paypal.com"],
  // The userinfo ends at the last `@`: the name is what follows it, however many `@` came before.
  ["https://paypal.com@x@evil.com/", "evil.com"],
  ["https://a@b@c@evil.com:80/", "evil.com"],
  ["https:\\\\evil.com\\x", "evil.com"],
  ["https:///evil.com/x", "evil.com"],
  ["https://\uff50\uff41\uff59\uff50\uff41\uff4c\uff0ecom/", "paypal.com"],
  ["https://paypal\u3002com/", "paypal.com"],
  ["https://pay\u200bpal.com/", "paypal.com"],
  ["https://pa%79pal.com/", "paypal.com"],
  ["https://pay pal.com/", undefined],
  ["https://pa%zzpal.com/", undefined],
  ["https:///", undefined],
  ["https://[::1]:8080/x", "[::1]"],
  ["mailto:a@b.com", undefined],
  ["tel:+15551234", undefined],
];

for (const [name, install] of [
  ["Node's URL", () => undefined],
  ["React Native's URL", () => vi.stubGlobal("URL", NativeURL)],
] as const) {
  describe(`the host a link goes to, with ${name}`, () => {
    afterEach(() => vi.unstubAllGlobals());

    test.each(CASES)("%s", (href, host) => {
      install();
      expect(hostOf(href)).toBe(host);
    });

    test("a look-alike host or a backslash host shows the address the browser opens", () => {
      install();
      expect([...linkHosts(parseInline("[Pay here](https://p\u0430ypal.com/)"))].map(([, h]) => h)).toEqual(["xn--pypal-4ve.com"]);
      expect([...linkHosts(parseInline("[paypal.com](https://p\u0430ypal.com/)"))].map(([, h]) => h)).toEqual(["xn--pypal-4ve.com"]);
      expect([...linkHosts(parseInline("[Log in](https://evil.com\\@paypal.com/)"))].map(([, h]) => h)).toEqual(["evil.com"]);
      expect([...linkHosts(parseInline("[paypal.com](https://evil.com\\@paypal.com/)"))].map(([, h]) => h)).toEqual(["evil.com"]);
      expect([...linkHosts(parseInline("[m\u00fcnchen.de](https://m\u00fcnchen.de/)"))].map(([, h]) => h)).toEqual(["xn--mnchen-3ya.de"]);
    });
  });
}

describe("the ASCII rule of a site name", () => {
  test("a name with a letter outside ASCII never says a host, even when the host is that same name", () => {
    expect(namesOnly("m\u00fcnchen.de", "m\u00fcnchen.de")).toBe(false);
    expect(namesOnly("p\u0430ypal.com", "p\u0430ypal.com")).toBe(false);
    expect(namesOnly("munchen.de", "munchen.de")).toBe(true);
  });
});

describe("punycode", () => {
  test("encodes the way a browser's URL does", () => {
    for (const host of [
      "m\u00fcnchen.de",
      "p\u0430ypal.com",
      "\u4f8b\u3048.jp",
      "b\u00fccher.example",
      "\u0645\u062b\u0627\u0644.test",
      "caf\u00e9-\u2603.net",
      "\u{1f600}.ws",
    ]) {
      const real = new URL(`https://${host}/`).hostname;
      const mine = hostOf(`https://${host}/`);
      expect(mine).toBe(real);
    }
    expect(punycode("m\u00fcnchen")).toBe("mnchen-3ya");
  });
});

describe("an address that is longer than any real one", () => {
  const distinct = (n: number, from = 0x4e00) => Array.from({ length: n }, (_, i) => String.fromCodePoint(from + i)).join("");
  const label63 = "a".repeat(63);
  // the longest legal name, 253 characters
  const name253 = `${label63}.${label63}.${label63}.${"d".repeat(61)}`;

  // Addresses a browser still opens must still show their site: a limit that returns nothing hides the chip while the link goes on opening.
  test.each([
    ["4,100 characters of userinfo", `https://${"u".repeat(4100)}@evil.com/login`, "evil.com"],
    ["5,000 slashes", `https://${"/".repeat(5000)}evil.com/login`, "evil.com"],
    ["5,000 backslashes", `https:${"\\".repeat(5000)}evil.com/login`, "evil.com"],
    ["a port of 5,000 digits", `https://evil.com:${"0".repeat(5000)}443/`, "evil.com"],
    [
      "a 32-emoji label (64 UTF-16 units, 39 characters as xn--)",
      `https://${"\u{1f600}".repeat(32)}.ws/`,
      new URL(`https://${"\u{1f600}".repeat(32)}.ws/`).hostname,
    ],
    ["40 distinct astral letters (80 UTF-16 units)", `https://${distinct(40, 0x20000)}.com/`, new URL(`https://${distinct(40, 0x20000)}.com/`).hostname],
    ["a 253-character name and its final dot", `https://${name253}./x`, `${name253}.`],
  ])("%s", (_, href, host) => {
    expect(hostOf(href)).toBe(host);
  });

  // A wall-clock bound on one call measures the runner's load: growth is the ratio of a size and ten times it, which load slows alike.
  test("a host past the DNS limits has no host, and is read in a time that grows with its length", () => {
    const shapes: [string, (n: number) => string][] = [
      ["distinct letters in the name", (n) => `https://${distinct(n)}.com/`],
      ["distinct letters, no suffix", (n) => `https://${distinct(n)}/`],
      ["one repeated ideograph", (n) => `https://${"\u4f8b".repeat(n)}.com/`],
      ["one long label", (n) => `https://${"a".repeat(n)}.com/`],
      ["many short labels", (n) => `https://${"a.".repeat(n / 2)}com/`],
      ["a presentation form", (n) => `https://${"\ufdfa".repeat(n / 4)}/`],
    ];
    for (const [shape, href] of shapes) {
      const { small, large, ratio } = growth((n) => {
        const text = href(n);
        return () => void hostOf(text);
      }, 2_000);
      expect(ratio, `${shape}: 2,000 characters ten times over took ${small} ms, 20,000 took ${large} ms`).toBeLessThan(4);
      expect(hostOf(href(20_000)), shape).toBeUndefined();
    }
  });

  test("a name just past the limits has no host", () => {
    for (const href of [
      `https://${distinct(64)}.com/`,
      `https://${"a".repeat(64)}.com/`,
      `https://${name253}d/`,
      `https://${name253}d./`,
      `https://${"\u{1f600}".repeat(64)}.ws/`,
    ]) {
      expect(hostOf(href), href).toBeUndefined();
    }
  });

  test("the limits are the DNS ones: a 63-character label and a 253-character name still read", () => {
    expect(hostOf(`https://${label63}.com/`)).toBe(`${label63}.com`);
    expect(hostOf(`https://${distinct(63)}.com/`)).toMatch(/^xn--.+\.com$/u);
    expect(name253.length).toBe(253);
    expect(hostOf(`https://${name253}/`)).toBe(name253);
  });

  test("a long path, query or userinfo costs nothing: the time does not grow with it", () => {
    const shapes: [string, (n: number) => string][] = [
      ["a path and a query", (n) => `https://example.com/${"x".repeat(n)}?q=${distinct(n / 10)}`],
      ["userinfo", (n) => `https://${"u".repeat(n)}@example.com/`],
    ];
    for (const [shape, href] of shapes) {
      expect(hostOf(href(1_000_000)), shape).toBe("example.com");
      const { small, large, ratio } = growth((n) => {
        const text = href(n);
        return () => void hostOf(text);
      }, 20_000);
      expect(ratio, `${shape}: 20,000 characters ten times over took ${small} ms, 200,000 took ${large} ms`).toBeLessThan(4);
    }
  });
});
