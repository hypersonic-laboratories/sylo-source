// The one function that accepts a custom URL (connectors spec, rule 118): each refusal is a line of it, so dropping any one turns a test red.
import { describe, expect, test } from "vitest";
import { customOrigin, MAX_CUSTOM_URL } from "./origin.ts";

const OWN = ["sylo.im", "edge.example.net"];
const ok = (url: string) => customOrigin(url, OWN).ok;

describe("customOrigin", () => {
  test.for([
    "https://mcp.example.com/mcp",
    "https://mcp.example.com:8443/mcp",
    "https://mcp.example.com:443/mcp",
    "https://a.b.example.co.uk/x?y=1",
    "https://xn--bcher-kva.example/mcp",
  ])("accepts %s", (url) => {
    expect(ok(url)).toBe(true);
  });

  test.for([
    ["http", "http://mcp.example.com/mcp"],
    ["no scheme", "mcp.example.com/mcp"],
    ["ftp", "ftp://mcp.example.com/"],
    ["ipv4", "https://203.0.113.5/mcp"],
    ["loopback", "https://127.0.0.1/mcp"],
    ["decimal ip", "https://2130706433/mcp"],
    ["hex ip", "https://0x7f000001/mcp"],
    ["short ip", "https://127.1/mcp"],
    ["ipv6", "https://[::1]/mcp"],
    ["ipv6 mapped", "https://[::ffff:127.0.0.1]/mcp"],
    ["localhost", "https://localhost/mcp"],
    ["subdomain of localhost", "https://app.localhost/mcp"],
    ["single label", "https://intranet/mcp"],
    ["local", "https://printer.local/mcp"],
    ["internal", "https://api.internal/mcp"],
    ["lan", "https://nas.lan/mcp"],
    ["home.arpa", "https://nas.home.arpa/mcp"],
    ["onion", "https://abcdefgh.onion/mcp"],
    ["trailing dot", "https://mcp.example.com./mcp"],
    ["userinfo", `https://user:${"pass"}@mcp.example.com/mcp`],
    ["user only", "https://user@mcp.example.com/mcp"],
    ["port 80", "https://mcp.example.com:80/mcp"],
    ["port 8080", "https://mcp.example.com:8080/mcp"],
    ["fragment", "https://mcp.example.com/mcp#x"],
    ["empty fragment", "https://mcp.example.com/mcp#"],
    ["space", "https://mcp.example.com/m cp"],
    ["backslash", "https://mcp.example.com\\@evil.example.com/"],
    ["control", "https://mcp.example.com/\u0000"],
    ["sylo.im", "https://edge.sylo.im/mcp"],
    ["sylo.im itself", "https://sylo.im/mcp"],
    ["the environment's edge", "https://edge.example.net/mcp"],
    ["under the environment's edge", "https://x.edge.example.net/mcp"],
    ["upper case sylo", "https://EDGE.SYLO.IM/mcp"],
    ["cloudflare", "https://dash.cloudflare.com/mcp"],
    ["cloudflare dns", "https://cloudflare-dns.com/mcp"],
    ["empty", ""],
    ["numeric tld", "https://mcp.example.123/mcp"],
  ])("refuses %s", ([, url]) => {
    expect(ok(url as string)).toBe(false);
  });

  test("the length limit is 2048 characters", () => {
    const base = "https://mcp.example.com/";
    expect(ok(base + "a".repeat(MAX_CUSTOM_URL - base.length))).toBe(true);
    expect(ok(base + "a".repeat(MAX_CUSTOM_URL - base.length + 1))).toBe(false);
  });

  test("a name is not own just because it ends the same way", () => {
    expect(ok("https://notsylo.im/mcp")).toBe(true);
  });

  test("gives back the parsed URL", () => {
    const checked = customOrigin("https://MCP.example.com/mcp", OWN);
    expect(checked.ok && checked.url.origin).toBe("https://mcp.example.com");
  });
});
