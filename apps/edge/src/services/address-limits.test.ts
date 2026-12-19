// A standalone server's own count of the edge's open routes per source: 30 a minute from one source (120 on the proof's route), others apart, each
// route apart, a fresh window each minute, the source read only from the header the front door writes (an IPv6 one by its /64), and a bounded number
// of sources held.
import { describe, expect, it } from "vitest";
import { AddressLimits, PROOF_REQUESTS, SOURCE_HEADER, SOURCE_LIMIT, SOURCES_HELD, serverLimits, sourceOf } from "./address-limits.ts";
import type { CountedRoute } from "./services.ts";

/** A minute's start, so each test knows which window it is in. */
const MINUTE = 60_000;
const AT = 29_000_000 * MINUTE;

function from(address: string | undefined, forged: Readonly<Record<string, string>> = {}): Request {
  return new Request("https://server.example.com/v1/place", { headers: { ...(address === undefined ? {} : { [SOURCE_HEADER]: address }), ...forged } });
}

/** How many of `count` requests from `address` are admitted at `now`. */
function admitted(limits: AddressLimits, address: string, count: number, now = AT, route: CountedRoute = "place"): number {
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

  it("gives the proof's route an allowance of its own, 120 a minute where the other routes take 30, and counts it apart from them", () => {
    expect(PROOF_REQUESTS).toBe(120);
    expect(PROOF_REQUESTS).not.toBe(SOURCE_LIMIT.requests);
    const limits = new AddressLimits();
    expect(admitted(limits, "192.0.2.1", 31, AT, "place")).toBe(30);
    expect(admitted(limits, "192.0.2.1", 31, AT, "home")).toBe(30);
    expect(admitted(limits, "192.0.2.1", 121, AT, "proof")).toBe(120);
    expect(admitted(limits, "192.0.2.2", 121, AT, "proof")).toBe(120);
    expect([limits.held("place", AT), limits.held("home", AT), limits.held("proof", AT)]).toEqual([1, 1, 2]);
    // A number of its own moves the proof's route alone, either way.
    const more = new AddressLimits({ requests: 2, windowMs: MINUTE, sources: 3, proofRequests: 5 });
    expect([admitted(more, "192.0.2.1", 9, AT, "place"), admitted(more, "192.0.2.1", 9, AT, "home"), admitted(more, "192.0.2.1", 9, AT, "proof")]).toEqual([
      2, 2, 5,
    ]);
    const fewer = new AddressLimits({ requests: 4, windowMs: MINUTE, sources: 3, proofRequests: 1 });
    expect([admitted(fewer, "192.0.2.1", 9, AT, "place"), admitted(fewer, "192.0.2.1", 9, AT, "proof")]).toEqual([4, 1]);
    expect(admitted(new AddressLimits({ requests: 2, windowMs: MINUTE, sources: 3 }), "192.0.2.1", 9, AT, "proof")).toBe(2);
  });

  it("says how long a route's window has left, to its end on the minute, counting nothing by asking", () => {
    const limits = new AddressLimits();
    expect(limits.waitMs("proof", AT)).toBe(MINUTE);
    expect(limits.waitMs("proof", AT + 1)).toBe(MINUTE - 1);
    expect(limits.waitMs("proof", AT + MINUTE - 1)).toBe(1);
    expect(limits.waitMs("proof", AT + MINUTE)).toBe(MINUTE);
    expect(limits.held("proof", AT + MINUTE)).toBe(0);
    // A refused source is not counted again, so its wait is the window's and no longer, however often it asks.
    expect(admitted(limits, "192.0.2.1", 500, AT + MINUTE + 20_000, "proof")).toBe(120);
    expect(limits.waitMs("proof", AT + MINUTE + 20_000)).toBe(40_000);
    expect(limits.admit("proof", from("192.0.2.1"), AT + 2 * MINUTE)).toBe(true);
    // A clock that stepped back keeps the count in the window it had reached, which ends more than a window away: the wait said is one window at most.
    expect(limits.waitMs("proof", AT + 2 * MINUTE - 5_000)).toBe(MINUTE);
    expect(limits.waitMs("proof", AT + MINUTE)).toBe(MINUTE);
    expect(limits.admit("proof", from("192.0.2.1"), AT + MINUTE)).toBe(true);
    expect(limits.held("proof", AT + MINUTE)).toBe(1);
    expect(limits.waitMs("place", AT + 2 * MINUTE - 5_000)).toBe(5_000);
    for (const back of [1, 1_000, 59_999, 60_000, 3_600_000]) {
      const wait = limits.waitMs("proof", AT + 2 * MINUTE - back);
      expect(wait, String(back)).toBeGreaterThan(0);
      expect(wait, String(back)).toBeLessThanOrEqual(MINUTE);
    }
  });

  it("lets no source push another's proofs out for less than a full count of new sources, and a source pushed out is only given its allowance again", () => {
    const limits = new AddressLimits({ requests: 2, windowMs: MINUTE, sources: 4, proofRequests: 2 });
    expect(admitted(limits, "192.0.2.1", 3, AT, "proof")).toBe(2);
    // One address, however often it asks, and any number of sources on the other routes, move nothing on the proof's.
    expect(admitted(limits, "198.51.100.1", 1_000, AT, "proof")).toBe(2);
    for (let index = 0; index < 100; index++) {
      limits.admit("place", from(`203.0.113.${index}`), AT);
      limits.admit("home", from(`203.0.113.${index}`), AT);
    }
    expect(limits.held("proof", AT)).toBe(2);
    expect(limits.admit("proof", from("192.0.2.1"), AT)).toBe(false);
    // Two more sources fill the count; only the next new one drops the source counted first, which is then admitted, never refused, for it.
    expect(limits.admit("proof", from("198.51.100.2"), AT)).toBe(true);
    expect(limits.admit("proof", from("198.51.100.3"), AT)).toBe(true);
    expect(limits.admit("proof", from("192.0.2.1"), AT)).toBe(false);
    expect(limits.admit("proof", from("198.51.100.4"), AT)).toBe(true);
    expect(limits.held("proof", AT)).toBe(4);
    expect(admitted(limits, "192.0.2.1", 3, AT, "proof")).toBe(2);
  });

  it("is one count for the whole edge process, which every request of a standalone server meets", () => {
    expect(serverLimits()).toBe(serverLimits());
    expect(serverLimits()).toBeInstanceOf(AddressLimits);
  });
});
