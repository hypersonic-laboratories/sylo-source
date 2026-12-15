// Where the requester's address comes from: the header a deployment names for its front door, or the connection's own address, never anything an
// asker could leave out to count toward no source; and what a source is counted by.
import { request } from "node:http";
import { getRequestListener } from "@hono/node-server";
import { Hono } from "hono";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { clientAddressHeaderOf, PROXY_ADDRESS_HEADER, requesterAddress, requesterAddressOf, sourceKey } from "./client-address.ts";
import { DEPLOYMENTS } from "./config.ts";
import { boundPort, listen } from "./server.ts";

const CONNECTION = "198.51.100.9";
const valuesFrom =
  (sent: Readonly<Record<string, readonly string[]>>) =>
  (name: string): readonly string[] | undefined =>
    sent[name];

describe("the header a deployment reads the requester's address from", () => {
  it("is Railway's on staging and production and none on a local backend, where the variable is unset", () => {
    expect(clientAddressHeaderOf("staging", undefined)).toBe(PROXY_ADDRESS_HEADER);
    expect(clientAddressHeaderOf("production", undefined)).toBe(PROXY_ADDRESS_HEADER);
    expect(clientAddressHeaderOf("local", undefined)).toBeUndefined();
    expect(PROXY_ADDRESS_HEADER).toBe("x-real-ip");
  });

  it("is none on every deployment where the variable is empty, and the header it names, in lower case, where it names one", () => {
    for (const deployment of DEPLOYMENTS) {
      expect(clientAddressHeaderOf(deployment, "")).toBeUndefined();
      expect(clientAddressHeaderOf(deployment, "X-Client-Address")).toBe("x-client-address");
    }
  });
});

describe("the requester's address", () => {
  it("is the named header's, once, as one IPv4 or IPv6 address, trimmed and in lower case", () => {
    expect(requesterAddress("x-real-ip", valuesFrom({ "x-real-ip": ["192.0.2.1"] }), CONNECTION)).toBe("192.0.2.1");
    expect(requesterAddress("x-real-ip", valuesFrom({ "x-real-ip": [" 2001:DB8::1 "] }), CONNECTION)).toBe("2001:db8::1");
    expect(requesterAddress("x-client", valuesFrom({ "x-client": ["192.0.2.2"], "x-real-ip": ["192.0.2.3"] }), CONNECTION)).toBe("192.0.2.2");
  });

  it("is the connection's where no header is named, whatever headers the request carries", () => {
    expect(requesterAddress(undefined, valuesFrom({ "x-real-ip": ["192.0.2.1"], "x-forwarded-for": ["192.0.2.2"] }), CONNECTION)).toBe(CONNECTION);
  });

  it("falls back to the connection's where the named header is absent, sent twice, or anything but one address, never to none", () => {
    const sent: readonly (readonly string[] | undefined)[] = [
      undefined,
      [],
      ["192.0.2.1", "192.0.2.2"],
      [""],
      ["   "],
      ["unknown"],
      ["192.0.2.1, 198.51.100.2"],
      ["192.0.2.1:443"],
      ["[2001:db8::1]"],
      ["256.1.1.1"],
      ["2001:db8::1/64"],
      ["fe80::1%eth0"],
      ["2001:db8:1:2::1%1"],
      ["::ffff:192.0.2.1%eth0"],
    ];
    for (const values of sent) {
      expect([values, requesterAddress("x-real-ip", () => values, CONNECTION)]).toEqual([values, CONNECTION]);
    }
  });

  it("writes an IPv4 address that came as IPv6, in either form, as IPv4, so it is one source and not one in the ::/64", () => {
    expect(requesterAddress(undefined, () => undefined, "::ffff:192.0.2.7")).toBe("192.0.2.7");
    expect(requesterAddress("x-real-ip", valuesFrom({ "x-real-ip": ["::FFFF:192.0.2.8"] }), CONNECTION)).toBe("192.0.2.8");
    expect(requesterAddress(undefined, () => undefined, "::ffff:c000:207")).toBe("192.0.2.7");
    expect(requesterAddress("x-real-ip", valuesFrom({ "x-real-ip": ["0:0:0:0:0:FFFF:C000:0209"] }), CONNECTION)).toBe("192.0.2.9");
    expect(requesterAddress("x-real-ip", valuesFrom({ "x-real-ip": ["::ffff:0:5"] }), CONNECTION)).toBe("0.0.0.5");
    const keyOf = (connection: string): string => sourceKey(requesterAddress(undefined, () => undefined, connection) ?? "");
    expect(keyOf("::ffff:c000:207")).not.toBe(keyOf("::ffff:c000:208"));
  });

  it("writes an IPv6 address in one spelling, so respelling it names no new source", () => {
    const spellings = ["2001:db8::1", "2001:DB8::1", "2001:0db8:0000:0000:0000:0000:0000:0001", "2001:db8:0::0:1"];
    for (const spelling of spellings) {
      expect(requesterAddress("x-real-ip", valuesFrom({ "x-real-ip": [spelling] }), CONNECTION)).toBe("2001:db8::1");
    }
  });

  it("refuses a zone in the named header, and drops the one a socket gives a link-local peer's own address", () => {
    expect(requesterAddress("x-real-ip", valuesFrom({ "x-real-ip": ["fe80::1%eth0"] }), CONNECTION)).toBe(CONNECTION);
    expect(requesterAddress("x-real-ip", valuesFrom({ "x-real-ip": ["fe80::1%eth1"] }), CONNECTION)).toBe(CONNECTION);
    expect(requesterAddress(undefined, () => undefined, "fe80::1%eth0")).toBe("fe80::1");
  });

  it("is none only where neither the header nor a connection gives one, as for a request made in memory", () => {
    expect(requesterAddress(undefined, () => undefined, undefined)).toBeUndefined();
    expect(requesterAddress("x-real-ip", valuesFrom({ "x-real-ip": ["unknown"] }), undefined)).toBeUndefined();
    expect(requesterAddress("x-real-ip", valuesFrom({ "x-real-ip": ["192.0.2.1"] }), undefined)).toBe("192.0.2.1");
  });
});

describe("the requester's address at a sign-in or billing route", () => {
  let url = "";
  let close: () => Promise<void> = () => Promise.resolve();
  const header = { value: undefined as string | undefined };

  beforeAll(async () => {
    const app = new Hono();
    app.get("/whoami", (c) => c.json({ address: requesterAddressOf(c, header.value) ?? null }));
    const server = await listen(getRequestListener(app.fetch), { port: 0, host: "127.0.0.1", log: { event: () => undefined } });
    url = `http://127.0.0.1:${boundPort(server)}/whoami`;
    close = () => new Promise((resolve) => server.close(() => resolve()));
  });
  afterAll(() => close());

  /** What the route reads, for a request with `headers` given raw, so a header may come twice; Node adds no Host to raw headers. */
  function asked(headers: readonly string[]): Promise<unknown> {
    return new Promise((resolve, reject) => {
      const outgoing = request(url, { headers: ["host", "127.0.0.1", ...headers], agent: false }, (answer) => {
        const chunks: Buffer[] = [];
        answer.on("data", (chunk: Buffer) => chunks.push(chunk));
        answer.on("end", () => resolve((JSON.parse(Buffer.concat(chunks).toString("utf8")) as { address: unknown }).address));
      });
      outgoing.on("error", reject);
      outgoing.end();
    });
  }

  it("is the connection's with no header named, and the named header's once it is one address", async () => {
    header.value = undefined;
    expect(await asked(["x-real-ip", "192.0.2.1"])).toBe("127.0.0.1");
    header.value = "x-real-ip";
    expect(await asked(["x-real-ip", "192.0.2.1"])).toBe("192.0.2.1");
  });

  it("is the connection's where the named header is absent, sent twice or not an address", async () => {
    header.value = "x-real-ip";
    expect(await asked([])).toBe("127.0.0.1");
    expect(await asked(["x-real-ip", "192.0.2.1", "x-real-ip", "192.0.2.2"])).toBe("127.0.0.1");
    expect(await asked(["x-real-ip", "unknown"])).toBe("127.0.0.1");
  });

  it("is none for a request made in memory, which has no connection", async () => {
    const app = new Hono();
    app.get("/whoami", (c) => c.json({ address: requesterAddressOf(c, undefined) ?? null }));
    expect(await (await app.request("/whoami", { headers: { "x-real-ip": "192.0.2.1" } })).json()).toEqual({ address: null });
  });
});

describe("the source a limit counts by", () => {
  it("is an IPv4 address as it is, and an IPv6 address by its /64", () => {
    expect(sourceKey("192.0.2.1")).toBe("192.0.2.1");
    expect(sourceKey("2001:db8:1:2:aaaa:bbbb:cccc:dddd")).toBe(sourceKey("2001:DB8:1:2::1"));
    expect(sourceKey("2001:db8:1:2:aaaa::9")).toBe(sourceKey("2001:db8:1:2:bbbb::7"));
    expect(sourceKey("2001:db8:1:3::1")).not.toBe(sourceKey("2001:db8:1:2::1"));
    expect(sourceKey("::1")).toBe("0:0:0:0::/64");
  });

  it("is a source that is not an address as written", () => {
    expect(sourceKey("unknown")).toBe("unknown");
    expect(sourceKey("a:b:c")).toBe("a:b:c");
  });
});
