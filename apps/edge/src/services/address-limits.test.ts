// A standalone server's own count of the edge's open routes per source: 30 a minute from one source, others apart, each route apart, a fresh window
// each minute, the source read only from the header the front door writes (an IPv6 one by its /64), and a bounded number of sources held.
import { describe, expect, it } from "vitest";
import { AddressLimits, SOURCE_HEADER, SOURCE_LIMIT, SOURCES_HELD, serverLimits, sourceOf } from "./address-limits.ts";

/** A minute's start, so each test knows which window it is in. */
const MINUTE = 60_000;
const AT = 29_000_000 * MINUTE;

function from(address: string | undefined, forged: Readonly<Record<string, string>> = {}): Request {
  return new Request("https://server.example.com/v1/place", { headers: { ...(address === undefined ? {} : { [SOURCE_HEADER]: address }), ...forged } });
}

/** How many of `count` requests from `address` are admitted at `now`. */
function admitted(limits: AddressLimits, address: string, count: number, now = AT, route: "place" | "home" = "place"): number {
  let taken = 0;
  for (let index = 0; index < count; index++) {
    taken += limits.admit(route, from(address), now) ? 1 : 0;
  }
  return taken;
}

describe("a standalone server's count per source", () => {
  it("is the cloud's bindings' limit: 30 requests in 60 seconds", () => {
    expect(SOURCE_LIMIT).toEqual({ requests: 30, windowMs: 60_000 });
    expect(new AddressLimits().admit("place", from("192.0.2.1"), AT)).toBe(true);
    expect(admitted(new AddressLimits(), "192.0.2.1", 40)).toBe(30);
  });

  it("refuses a source past its 30 and leaves another source its own 30", () => {
    const limits = new AddressLimits();
    expect(admitted(limits, "192.0.2.1", 30)).toBe(30);
    expect(limits.admit("place", from("192.0.2.1"), AT + 59_999)).toBe(false);
    expect(admitted(limits, "192.0.2.2", 31)).toBe(30);
    expect(admitted(limits, "2001:db8:1::1", 31)).toBe(30);
  });

  it("counts each route apart, as the cloud's two bindings do", () => {
    const limits = new AddressLimits();
    expect(admitted(limits, "192.0.2.1", 31, AT, "place")).toBe(30);
    expect(admitted(limits, "192.0.2.1", 31, AT, "home")).toBe(30);
  });

  it("starts every count afresh with the next minute, and a clock that steps back forgets nothing", () => {
    const limits = new AddressLimits();
    expect(admitted(limits, "192.0.2.1", 31, AT + MINUTE - 1)).toBe(30);
    expect(limits.admit("place", from("192.0.2.1"), AT + MINUTE)).toBe(true);
    expect(admitted(limits, "192.0.2.1", 30, AT + MINUTE)).toBe(29);
    expect(limits.admit("place", from("192.0.2.1"), AT)).toBe(false);
    expect(limits.held("place", AT + 2 * MINUTE)).toBe(0);
  });

  it("reads the source only from the header the front door writes: a forged X-Real-IP, X-Forwarded-For or Forwarded moves nothing", () => {
    const limits = new AddressLimits();
    for (let index = 0; index < 30; index++) {
      const forged = `198.51.100.${index}`;
      expect(limits.admit("place", from("192.0.2.1", { "x-real-ip": forged, "x-forwarded-for": forged, forwarded: `for=${forged}` }), AT)).toBe(true);
    }
    const another = { "x-real-ip": "198.51.100.99", "x-forwarded-for": "198.51.100.99", forwarded: "for=198.51.100.99" };
    expect(limits.admit("place", from("192.0.2.1", another), AT)).toBe(false);
    expect(limits.held("place", AT)).toBe(1);
    // Without the header at all, as nothing through the front door arrives, every request is one source.
    expect(admitted(limits, "not an address", 31)).toBe(30);
    expect(limits.admit("place", from(undefined, another), AT)).toBe(false);
  });

  it("counts an IPv6 address by its /64, an IPv4-mapped one as its IPv4 address, and anything else as one source", () => {
    expect(sourceOf("192.0.2.7")).toBe("192.0.2.7");
    expect(sourceOf(" 192.0.2.7 ")).toBe("192.0.2.7");
    expect(sourceOf("2001:db8:1:2:3:4:5:6")).toBe("2001:db8:1:2::/64");
    expect(sourceOf("2001:DB8:1:2:ffff::9")).toBe("2001:db8:1:2::/64");
    expect(sourceOf("2001:0db8:0001:0002::")).toBe("2001:db8:1:2::/64");
    expect(sourceOf("2001:db8::1")).toBe("2001:db8:0:0::/64");
    expect(sourceOf("::1")).toBe("0:0:0:0::/64");
    expect(sourceOf("::ffff:192.0.2.9")).toBe("192.0.2.9");
    expect(sourceOf("::ffff:c000:209")).toBe("192.0.2.9");
    expect(sourceOf("0:0:0:0:0:FFFF:192.0.2.9")).toBe("192.0.2.9");
    // Only ffff after five groups of zeros is a mapped IPv4 address: anything else is an IPv6 address, counted by its /64.
    expect(sourceOf("::1:ffff:c000:209")).toBe("0:0:0:0::/64");
    expect(sourceOf("1::ffff:c000:209")).toBe("1:0:0:0::/64");
    expect(sourceOf("::c000:209")).toBe("0:0:0:0::/64");
    expect(sourceOf("::fffe:c000:209")).toBe("0:0:0:0::/64");
    expect(sourceOf("64:ff9b::192.0.2.9")).toBe("64:ff9b:0:0::/64");
    for (const other of [
      null,
      "",
      "192.0.2.256",
      "192.0.2",
      "01.2.3.4",
      "192.0.2.1, 192.0.2.2",
      "fe80::1%eth0",
      "2001:db8::1::2",
      "x".repeat(46),
      "server.example.com",
    ]) {
      expect(sourceOf(other), String(other)).toBe("other");
    }
    const limits = new AddressLimits();
    for (let index = 0; index < 30; index++) {
      expect(limits.admit("place", from(`2001:db8:7:7:${index.toString(16)}::1`), AT)).toBe(true);
    }
    expect(limits.admit("place", from("2001:db8:7:7:ffff:ffff:ffff:ffff"), AT)).toBe(false);
    expect(limits.admit("place", from("2001:db8:7:8::1"), AT)).toBe(true);
    expect(limits.held("place", AT)).toBe(2);
  });

  it("holds at most its sources per route, dropping the one counted first in the window, however many addresses an asker rotates", () => {
    const limits = new AddressLimits({ requests: 2, windowMs: MINUTE, sources: 3 });
    for (const address of ["192.0.2.1", "192.0.2.2", "192.0.2.3"]) {
      expect(admitted(limits, address, 3)).toBe(2);
    }
    expect(limits.held("place", AT)).toBe(3);
    // A fourth source takes the place of the first, which then starts again; the others keep their counts.
    expect(limits.admit("place", from("192.0.2.4"), AT)).toBe(true);
    expect(limits.held("place", AT)).toBe(3);
    expect(limits.admit("place", from("192.0.2.3"), AT)).toBe(false);
    expect(limits.admit("place", from("192.0.2.1"), AT)).toBe(true);
    for (let index = 0; index < 5_000; index++) {
      limits.admit("place", from(`2001:db8:${index.toString(16)}::1`), AT);
      limits.admit("place", from(`2001:db8:ffff:ffff:${index.toString(16)}::1`), AT);
    }
    expect(limits.held("place", AT)).toBe(3);
    expect(limits.held("home", AT)).toBe(0);
    expect(SOURCES_HELD).toBe(10_000);
  });

  it("is one count for the whole edge process, which every request of a standalone server meets", () => {
    expect(serverLimits()).toBe(serverLimits());
    expect(serverLimits()).toBeInstanceOf(AddressLimits);
  });
});
