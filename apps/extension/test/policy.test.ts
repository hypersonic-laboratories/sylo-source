import { describe, expect, it } from "vitest";
import {
  addressVerdict,
  closeAction,
  edgeAllowed,
  edgeOfBuild,
  elsewhereWait,
  IDLE_CLOSE_MS,
  idleTabs,
  isLinkValue,
  isPrivateAddress,
  isPrivateName,
  keyVerdict,
  LINK_LIFE_MS,
  linkChange,
  linkLeft,
  linkWait,
  MAX_OPENS_PER_MINUTE,
  MAX_TABS,
  nextRetry,
  openRefusal,
  REFUSED_FOR_MS,
  REPLACE_AFTER_MS,
  refusedWait,
  spread,
  textAllowed,
  uploadTooLarge,
} from "../src/policy.ts";

describe("addresses the extension never visits", () => {
  it.each([
    "127.0.0.1",
    "10.1.2.3",
    "192.168.0.1",
    "[::1]",
    "localhost",
    "intranet",
    "printer.local",
    "wiki.internal",
    "0x7f000001",
    "2130706433",
    "nas.lan",
    "api.localhost.",
  ])("refuses the name %s", (name) => {
    expect(isPrivateName(name)).toBe(true);
  });
  it.each(["example.com", "mail.google.com", "shop.example.co.uk", "xn--bcher-kva.example"])("keeps the name %s", (name) => {
    expect(isPrivateName(name)).toBe(false);
  });
  it.each([
    "127.0.0.1",
    "10.0.0.5",
    "172.16.4.4",
    "172.31.255.255",
    "192.168.1.1",
    "169.254.169.254",
    "100.64.0.1",
    "0.0.0.0",
    "::1",
    "fe80::1",
    "fd12:3456::1",
    "::ffff:10.0.0.1",
    "::ffff:7f00:1",
    "64:ff9b::a00:1",
    "64:ff9b::10.0.0.1",
    "::7f00:1",
    "::127.0.0.1",
    "::10.1.2.3",
    "2002:0a00:0001::",
    "2002:c0a8:101::1",
    "fec0::1",
    "0:0:0:0:0:0:0:1",
    "not an address:",
  ])("treats %s as a private answer", (address) => {
    expect(isPrivateAddress(address)).toBe(true);
  });
  it.each(["93.184.216.34", "8.8.8.8", "172.32.0.1", "2606:4700::1111", "64:ff9b::808:808", "2002:5db8:d822::1", "::ffff:8.8.8.8"])(
    "treats %s as public",
    (address) => {
      expect(isPrivateAddress(address)).toBe(false);
    },
  );
});

describe("keys", () => {
  const key = (name: string, modifiers = 0, commands: readonly unknown[] | undefined = undefined) => keyVerdict({ key: name, modifiers, commands }).kind;
  it("lets Enter, Space, printable keys and Delete by wherever the focus is: the extension asks the person nothing", () => {
    for (const named of ["Enter", "Return", " ", "Space", "#", "a", "Delete", "Backspace", "Tab", "ArrowDown", "Escape"]) {
      for (const modifiers of [0, 1, 2, 3, 8, 10]) {
        expect(key(named, modifiers), `${named} with ${modifiers}`).toBe("pass");
      }
    }
  });
  it("refuses the clipboard, editing commands and Meta", () => {
    expect(key("v", 2)).toBe("refuse");
    expect(key("c", 2)).toBe("refuse");
    expect(key("x", 4)).toBe("refuse");
    expect(key("a", 0, ["paste"])).toBe("refuse");
    expect(key("q", 4)).toBe("refuse");
    expect(key("Enter", 4)).toBe("refuse");
  });
  it("lets select-all by", () => {
    expect(key("a", 2)).toBe("pass");
  });
  it("holds typed text to no line break and no control character", () => {
    expect(textAllowed("blue kettle")).toBe(true);
    expect(textAllowed("a\nb")).toBe(false);
    expect(textAllowed("a\rb")).toBe(false);
    expect(textAllowed("a\u0007b")).toBe(false);
    expect(textAllowed("a b")).toBe(false);
  });
});

describe("where the bearer may be sent", () => {
  it("allows wss, and ws only to this computer", () => {
    expect(edgeAllowed("wss://edge.example.com/host")).toBe(true);
    expect(edgeAllowed("ws://127.0.0.1:20531/host")).toBe(true);
    expect(edgeAllowed("ws://localhost:20531/host")).toBe(true);
  });

  it.each(["ws://edge.example.com/host", "ws://192.0.2.7/host", "https://edge.example.com", "not a url", ""])("refuses %s", (edge) => {
    expect(edgeAllowed(edge)).toBe(false);
  });
});

describe("a kept link's edge and this build's own", () => {
  const own = ["wss://edge.example.com/connect", "ws://127.0.0.1:20550/"];

  it("is the build's when it is the same address, however its host's case or a default port is written", () => {
    expect(edgeOfBuild("wss://edge.example.com/connect", own)).toBe(true);
    expect(edgeOfBuild("wss://EDGE.Example.COM/connect", own)).toBe(true);
    expect(edgeOfBuild("wss://edge.example.com:443/connect", own)).toBe(true);
    expect(edgeOfBuild("ws://127.0.0.1:20550", own)).toBe(true);
    // The build's own may be written either way as well.
    expect(edgeOfBuild("wss://edge.example.com/connect", ["wss://Edge.example.com:443/connect"])).toBe(true);
  });

  it.each([
    ["another host", "wss://edge.example.invalid/connect"],
    ["a host one label longer", "wss://staging.edge.example.com/connect"],
    ["another port", "wss://edge.example.com:8443/connect"],
    ["another scheme", "ws://edge.example.com/connect"],
    ["another path", "wss://edge.example.com/connect/"],
    ["a path's case", "wss://edge.example.com/Connect"],
    ["userinfo", "wss://someone@edge.example.com/connect"],
    ["a query", "wss://edge.example.com/connect?to=elsewhere"],
    ["a fragment", "wss://edge.example.com/connect#x"],
    ["another loopback port", "ws://127.0.0.1:20551/"],
    ["the same loopback by name", "ws://localhost:20550/"],
  ])("is not the build's for %s", (_, edge) => {
    expect(edgeOfBuild(edge, own)).toBe(false);
  });

  it("is never the build's for what is no address, or for a build with no edge", () => {
    for (const edge of [undefined, null, 7, "", "not a url", "edge.example.com/connect"]) {
      expect(edgeOfBuild(edge, own)).toBe(false);
    }
    expect(edgeOfBuild("wss://edge.example.com/connect", [])).toBe(false);
  });
});

describe("reaching the edge again", () => {
  it("waits two seconds, doubling to a minute, and stops at a refusal", () => {
    const waits: number[] = [];
    let wait: number | undefined;
    for (let attempt = 0; attempt < 8; attempt += 1) {
      wait = nextRetry(wait);
      waits.push(wait);
    }
    expect(waits).toEqual([2000, 4000, 8000, 16_000, 32_000, 60_000, 60_000, 60_000]);
  });

  it("spreads a wait from half to one and a half times itself", () => {
    expect(spread(2000, 0)).toBe(1000);
    expect(spread(2000, 0.5)).toBe(2000);
    expect(spread(60_000, 0.999)).toBeLessThan(90_000);
    expect(spread(60_000, 0.999)).toBeGreaterThan(89_000);
  });

  it("tries a refusal again later, stays down only when replaced, tries again just after the edge's 30 seconds on open elsewhere, and backs off after any other close", () => {
    expect(closeAction(1008)).toBe("refused");
    expect(closeAction(4001, "replaced")).toBe("stop");
    expect(closeAction(4001, "open elsewhere")).toBe("elsewhere");
    expect(closeAction(4001)).toBe("elsewhere");
    for (const code of [1000, 1001, 1006, 1011, 1013, 4000, 4002]) {
      expect(closeAction(code)).toBe("retry");
    }
  });

  it("waits a minute, five, fifteen and fifteen after refusals, then fifteen again, and ends the link only once the run has lasted a day", () => {
    expect([1, 2, 3, 4].map((count) => refusedWait(count, 0))).toEqual([60_000, 300_000, 900_000, 900_000]);
    // A fifth refusal 36 minutes into the run (an edge deploy, a chain that can't be had) keeps the link and tries again.
    expect(refusedWait(5, 36 * 60_000)).toBe(900_000);
    expect(refusedWait(40, REFUSED_FOR_MS - 1)).toBe(900_000);
    expect(refusedWait(5, REFUSED_FOR_MS)).toBeUndefined();
    // Four refusals are never enough, however long apart.
    expect(refusedWait(4, 7 * REFUSED_FOR_MS)).toBe(900_000);
  });

  it("tries open elsewhere again after the edge's replace age, then slows to five minutes and never gives up", () => {
    expect(REPLACE_AFTER_MS).toBe(30_000);
    expect(elsewhereWait(1)).toBeGreaterThan(REPLACE_AFTER_MS);
    expect(elsewhereWait(4)).toBe(300_000);
    expect(elsewhereWait(400)).toBe(300_000);
  });
});

describe("what an upload may hold", () => {
  it("refuses more than the box takes and more than the upload promised", () => {
    expect(uploadTooLarge(10_485_760, undefined)).toBe(false);
    expect(uploadTooLarge(10_485_761, undefined)).toBe(true);
    expect(uploadTooLarge(100, 100)).toBe(false);
    expect(uploadTooLarge(101, 100)).toBe(true);
  });
});

describe("how long a link stays good", () => {
  it("is over for a link with no end, once the end has come or says no time, and otherwise the wait, capped for a timer", () => {
    expect(linkWait(undefined, 1000)).toBe(0);
    expect(linkWait(1000, 1000)).toBe(0);
    expect(linkWait(500, 1000)).toBe(0);
    expect(linkWait("soon", 1000)).toBe(0);
    expect(linkWait(Number.NaN, 1000)).toBe(0);
    expect(linkWait(61_000, 1000)).toBe(60_000);
    expect(linkWait(Date.now() + 90 * 86_400_000, Date.now())).toBe(2 ** 31 - 1);
  });

  it("reads a change to the kept link as taken, another build's, over, or good", () => {
    const edge = "wss://edge.example.com/connect";
    expect(linkChange(undefined, 1000, [edge])).toBe("taken");
    expect(linkChange({ edge, exp: 900 }, 1000, [edge])).toBe("expired");
    expect(linkChange({ edge, exp: 2000 }, 1000, [edge])).toBe("kept");
    // A link that names no end is not one to work with.
    expect(linkChange({ edge }, 1000, [edge])).toBe("expired");
    // Another build's link is told as that ahead of its end, whether or not that end has come.
    expect(linkChange({ edge: "wss://edge.example.invalid/connect", exp: 2000 }, 1000, [edge])).toBe("other");
    expect(linkChange({ edge: "wss://edge.example.invalid/connect", exp: 900 }, 1000, [edge])).toBe("other");
    expect(linkChange({ exp: 2000 }, 1000, [edge])).toBe("other");
    expect(linkChange("a link", 1000, [edge])).toBe("other");
  });
});

describe("a link the extension works with", () => {
  const link = { edge: "wss://edge.example.com/box", token: "t", hostId: "h", secret: "s", exp: Date.now() + 1000 };
  it("names the edge, the token, the host, its secret and an end", () => {
    expect(isLinkValue(link)).toBe(true);
    for (const missing of ["edge", "token", "hostId", "secret", "exp"]) {
      expect(isLinkValue({ ...link, [missing]: undefined }), missing).toBe(false);
    }
    expect(isLinkValue({ ...link, exp: "tomorrow" })).toBe(false);
    expect(isLinkValue({ ...link, exp: Number.POSITIVE_INFINITY })).toBe(false);
    expect(isLinkValue({ ...link, edge: "ws://edge.example.com/box" })).toBe(false);
    expect(isLinkValue(undefined)).toBe(false);
  });
});

describe("where a document came from", () => {
  it("is private, public, or unknown: an empty address is never public", () => {
    expect(addressVerdict("93.184.216.34", { cache: false })).toBe("public");
    expect(addressVerdict("10.0.0.1", { cache: false })).toBe("private");
    expect(addressVerdict("", { cache: false })).toBe("unknown");
    expect(addressVerdict(undefined, { cache: false })).toBe("unknown");
    expect(addressVerdict("  ", { cache: false })).toBe("unknown");
    // The cache keeps no address: what it held was answered before.
    expect(addressVerdict(undefined, { cache: true })).toBe("public");
    expect(addressVerdict("10.0.0.1", { cache: true })).toBe("private");
    expect(isPrivateAddress("")).toBe(true);
  });
});

describe("how long a link lasts here", () => {
  const day = 86_400_000;

  it("is until the end it names, however long the extension has had it and however long it sat unused", () => {
    const now = 5_000_000;
    expect(LINK_LIFE_MS).toBe(3650 * day);
    expect(linkLeft(now + 3 * day, now)).toBe(3 * day);
    // A Chrome left closed for a month, a year, or five years finds the link good while its end is ahead: nothing counts days since it was seen or used.
    expect(linkLeft(now + 3000 * day, now + 365 * day)).toBeGreaterThan(0);
    expect(linkLeft(now + 3650 * day, now + 5 * 365 * day)).toBeGreaterThan(0);
    expect(linkLeft(now + 7 * day, now + 7 * day)).toBe(0);
  });

  it("is a wait a timer can take, so a grant of years is watched in steps", () => {
    const now = 5_000_000;
    expect(linkLeft(now + 100 * day, now)).toBe(2 ** 31 - 1);
    expect(linkLeft(now + 2 * day, now)).toBe(2 * day);
  });

  it("is refused outright when the end it names is further out than the longest a grant lasts, or names none", () => {
    const now = 5_000_000;
    expect(linkLeft(now + 3650 * day + 600_000, now)).toBe(0);
    expect(linkLeft(now + 4000 * day, now)).toBe(0);
    const edge = "wss://edge.example.com/connect";
    expect(linkChange({ edge, exp: now + 4000 * day }, now, [edge])).toBe("expired");
    expect(linkChange({ edge, exp: now + 3000 * day }, now, [edge])).toBe("kept");
    expect(linkChange({ edge, exp: now + 6 * day }, now, [edge])).toBe("kept");
    expect(linkLeft(undefined, now)).toBe(0);
  });
});

describe("limits on tabs", () => {
  it("allows ten tabs held and twenty made in a minute", () => {
    expect(openRefusal(MAX_TABS - 1, [], 1000)).toBeUndefined();
    expect(openRefusal(MAX_TABS, [], 1000)).toBe("too_many_tabs");
    const recent = Array.from({ length: MAX_OPENS_PER_MINUTE }, () => 990_000);
    expect(openRefusal(1, recent, 1_000_000)).toBe("too_many_opens");
    expect(openRefusal(1, recent, 1_100_000)).toBeUndefined();
  });

  it("closes tabs unused for twenty minutes", () => {
    const used = new Map([
      [1, 0],
      [2, IDLE_CLOSE_MS],
    ]);
    expect(idleTabs(used, IDLE_CLOSE_MS - 1)).toEqual([]);
    expect(idleTabs(used, IDLE_CLOSE_MS)).toEqual([1]);
    expect(idleTabs(used, 2 * IDLE_CLOSE_MS)).toEqual([1, 2]);
  });
});
