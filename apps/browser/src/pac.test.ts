import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";

const SOURCE = readFileSync(new URL("../image/local-addresses.pac", import.meta.url), "utf8");
const REFUSED = "PROXY 127.0.0.1:9";

type Resolver = (name: string) => string;

/** The script's FindProxyForURL as Chrome runs it: in a context of its own, with Chrome's DNS functions as the test gives them. */
function script(names: Readonly<Record<string, string>> = {}, how: "ex" | "plain" | "throws" = "ex"): (url: string, host: string) => string {
  const lookup: Resolver = (name) => {
    if (how === "throws") {
      throw new Error("no resolver");
    }
    return names[name] ?? "";
  };
  const context = how === "plain" ? { dnsResolve: (name: string) => lookup(name).split(";")[0] ?? "" } : { dnsResolveEx: lookup };
  return runInNewContext(`${SOURCE}\nFindProxyForURL`, context) as (url: string, host: string) => string;
}

const proxyFor = (host: string, names: Readonly<Record<string, string>> = {}): string => script(names)(`https://${host}/`, host);

describe("the box's proxy script", () => {
  it("refuses loopback, private, link-local and unspecified IPv4 addresses", () => {
    for (const host of ["10.0.0.1", "10.255.255.255", "127.0.0.2", "172.16.0.1", "172.31.255.255", "192.168.1.1", "169.254.169.254", "0.0.0.0", "0.1.2.3"]) {
      expect(proxyFor(host), host).toBe(REFUSED);
    }
  });

  it("lets public IPv4 addresses go direct, the ranges' neighbours included", () => {
    for (const host of ["93.184.215.14", "192.0.2.10", "11.0.0.1", "172.15.255.255", "172.32.0.1", "192.169.0.1", "169.253.0.1", "1.1.1.1"]) {
      expect(proxyFor(host), host).toBe("DIRECT");
    }
  });

  it("refuses loopback, unspecified, unique-local and link-local IPv6 addresses, with or without brackets, and IPv4 ones carried in IPv6", () => {
    for (const host of [
      "[::1]",
      "::1",
      "::",
      "[fd00:ec2::254]",
      "fc00::1",
      "fe80::1",
      "febf::1",
      "fec0::1",
      "::ffff:10.0.0.1",
      "::ffff:a00:1",
      "64:ff9b::7f00:1",
      "::127.0.0.1",
      "[::ffff:192.168.0.1]",
    ]) {
      expect(proxyFor(host), host).toBe(REFUSED);
    }
  });

  it("lets public IPv6 addresses go direct", () => {
    for (const host of ["2001:db8::1", "[2606:4700::1111]", "fbff::1", "fe00::1", "::ffff:93.184.215.14", "64:ff9b::5db8:d70e", "1:2:3:4:5:6:7:8"]) {
      expect(proxyFor(host), host).toBe("DIRECT");
    }
  });

  it("refuses a name that resolves to a local address, even one among public ones", () => {
    const names = {
      "loop.example.com": "127.0.0.1",
      "lan.example.com": "10.1.2.3",
      "metadata.example.com": "169.254.169.254",
      "six.example.com": "2001:db8::1;fd12:3456::1",
      "mixed.example.com": "93.184.215.14;192.168.0.10",
    };
    for (const host of Object.keys(names)) {
      expect(proxyFor(host, names), host).toBe(REFUSED);
    }
  });

  it("lets a name that resolves only to public addresses go direct, and one that doesn't resolve, whose own lookup then fails", () => {
    expect(proxyFor("shop.example.com", { "shop.example.com": "93.184.215.14;2606:2800:21f:cb07:6820:80da:af6b:8b2c" })).toBe("DIRECT");
    expect(proxyFor("nowhere.example.invalid")).toBe("DIRECT");
  });

  it("reads names case-insensitively and uses dnsResolve where Chrome gives no dnsResolveEx, and goes direct if the lookup itself throws", () => {
    expect(proxyFor("LOOP.Example.com", { "loop.example.com": "127.0.0.1" })).toBe(REFUSED);
    expect(script({ "lan.example.com": "10.0.0.1" }, "plain")("https://lan.example.com/", "lan.example.com")).toBe(REFUSED);
    expect(script({}, "throws")("https://shop.example.com/", "shop.example.com")).toBe("DIRECT");
  });

  it("treats what isn't an address as a name to resolve", () => {
    for (const host of ["1.2.3", "1.2.3.4.5", "256.0.0.1", "1::2::3", "12345::1", "::ffff:1.2.3.400"]) {
      expect(proxyFor(host, { [host]: "127.0.0.1" }), host).toBe(REFUSED);
      expect(proxyFor(host), host).toBe("DIRECT");
    }
  });
});
