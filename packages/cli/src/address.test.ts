// The host check on its own, fed hosts as written rather than as a URL parser rewrites them, so it holds even where a parser leaves a form alone.
import { describe, expect, test } from "vitest";
import { hostProblem, parseIpv4, parseIpv6 } from "./address.ts";

describe("IPv4 as the URL standard reads it", () => {
  test.for<[string, number | undefined]>([
    ["127.0.0.1", 0x7f000001],
    ["2130706433", 0x7f000001],
    ["0x7f000001", 0x7f000001],
    ["017700000001", 0x7f000001],
    ["0x7f.1", 0x7f000001],
    ["0177.0.0.1", 0x7f000001],
    ["0177.1", 0x7f000001],
    ["127.1", 0x7f000001],
    ["127.0.1", 0x7f000001],
    ["0x7F.0.0.0X1", 0x7f000001],
    ["0", 0],
    ["0x", 0],
    ["00", 0],
    ["255.255.255.255", 0xffffffff],
    ["4294967295", 0xffffffff],
    ["4294967296", undefined],
    ["256.0.0.1", undefined],
    ["1.2.3.4.5", undefined],
    ["1..2", undefined],
    ["08", undefined],
    ["0x1g", undefined],
    ["1.2.65536", undefined],
    ["", undefined],
  ])("%s", ([host, address]) => {
    expect(parseIpv4(host)).toBe(address);
  });
});

describe("IPv6 literals", () => {
  test.for<[string, readonly number[] | undefined]>([
    ["::1", [0, 0, 0, 0, 0, 0, 0, 1]],
    ["::", [0, 0, 0, 0, 0, 0, 0, 0]],
    ["0:0:0:0:0:0:0:1", [0, 0, 0, 0, 0, 0, 0, 1]],
    ["::ffff:127.0.0.1", [0, 0, 0, 0, 0, 0xffff, 0x7f00, 1]],
    ["::ffff:7f00:1", [0, 0, 0, 0, 0, 0xffff, 0x7f00, 1]],
    ["1:2:3:4:5:6:1.2.3.4", [1, 2, 3, 4, 5, 6, 0x102, 0x304]],
    ["2001:DB8::", [0x2001, 0xdb8, 0, 0, 0, 0, 0, 0]],
    ["1:2:3:4:5:6:7:8", [1, 2, 3, 4, 5, 6, 7, 8]],
    ["1::2:3:4:5:6:7:8", undefined],
    ["1:2:3:4:5:6:7", undefined],
    ["1:::2", undefined],
    ["1::2::3", undefined],
    ["12345::", undefined],
    ["1.2.3.4::", undefined],
    ["::ffff:127.0.0.01", undefined],
    ["::ffff:256.0.0.1", undefined],
    ["fe80::1%eth0", undefined],
  ])("%s", ([literal, groups]) => {
    expect(parseIpv6(literal)).toEqual(groups);
  });
});

describe("hosts as written", () => {
  test.for<[string, string | undefined]>([
    ["2130706433", "address_not_allowed"],
    ["0x7f.1", "address_not_allowed"],
    ["0177.0.0.1", "address_not_allowed"],
    ["127.0.0.1..", "address_not_allowed"],
    ["0xa9fea9fe", "address_not_allowed"],
    ["1.2.3.4.5", "address_not_allowed"],
    ["[::ffff:127.0.0.1]", "address_not_allowed"],
    ["[::ffff:169.254.169.254]", "address_not_allowed"],
    ["[64:ff9b::10.0.0.1]", "address_not_allowed"],
    ["[not an address]", "address_not_allowed"],
    ["localhost..", "host_not_allowed"],
    ["", "host_not_allowed"],
    [".", "host_not_allowed"],
    ["0x01010101", undefined],
    ["16843009", undefined],
    ["[::ffff:1.1.1.1]", undefined],
    ["[64:ff9b::1.1.1.1]", undefined],
    ["example.com.", undefined],
  ])("%j", ([host, problem]) => {
    expect(hostProblem(host)).toBe(problem);
  });
});
