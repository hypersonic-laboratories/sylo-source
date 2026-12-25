// The headers of the largest request each route takes, sent to the server `listen` makes (backend API spec, rule 82): under 16 KiB, which every
// proxy in front of the backend takes, and read whole. Each value is the longest its route's own checks accept.
import { request } from "node:http";
import { decodeRequest, headerLimits, pathParamSchema, type RequestHeaders, type Route, type RouteCaller, routes } from "@sylo/protocol/api/routes";
import { activationHeaders, hostHeaders, PROOF_HEADER, serviceHeaders } from "@sylo/protocol/api/service";
import { MAX_SESSION_TOKEN_LENGTH } from "@sylo/protocol/api/session-token";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { boundPort, listen } from "./server.ts";

const KIB = 1024;
/** What rule 82 has the backend and every proxy take at least. */
const EVERY_PROXY_TAKES = 16 * KIB;
/** The server's own limit, past which Node answers 431. */
const SERVER_TAKES = 32 * KIB;

const text = (bytes: number) => encodeBase64url(new Uint8Array(bytes).fill(255));
const ACCOUNT = text(32);
const TIME = String(Number.MAX_SAFE_INTEGER);
const NONCE = text(16);

/** The longest reviewer a review request names in its query: 320 characters of four bytes each (rule 208). */
const REVIEWER = encodeBase64url(new TextEncoder().encode("\u{1F994}".repeat(320)));

/** Values of every form a path or query member has, from far too long down: the first a schema accepts is its longest. */
const VALUES = [4096, 2048, 1024, 512, 256, 128, 65, 64]
  .map((length) => "a".repeat(length))
  .concat([text(32), `routine:${text(16)}`, "a".repeat(32), text(16), `T${"A".repeat(20)}`, `U${"A".repeat(20)}`])
  .concat([REVIEWER, TIME, "4294967295", "1000", "999", "500", "200", "100", "50", "20", "10", "2345", "ABCD", "2222", "handled"]);

function longest(schema: { safeParse(value: unknown): { readonly success: boolean } }, member: string): string {
  const value = VALUES.find((each) => schema.safeParse(each).success);
  if (value === undefined) {
    throw new Error(`no value here is one ${member} takes: add its longest`);
  }
  return value;
}

/** A route's longest target: each path parameter and every query member at its longest. */
function longestTarget(route: Route): string {
  const path = route.path.replaceAll(/\{([a-z_]+)\}/g, (_, param: string) => longest(pathParamSchema(param), param));
  const query = Object.entries(route.query).map(([key, schema]) => `${key}=${longest(schema, key)}`);
  return query.length === 0 ? path : `${path}?${query.join("&")}`;
}

/** The headers of the Sylo's own that a caller's largest request to a route carries, and those `decodeRequest` reads. */
function largest(route: Route, caller: RouteCaller): { readonly headers: Record<string, string>; readonly read: RequestHeaders } {
  if (caller === "joiner") {
    return { headers: {}, read: {} };
  }
  if (caller === "app") {
    const headers = { authorization: `Bearer ${"a".repeat(MAX_SESSION_TOKEN_LENGTH)}` };
    const proof = text(headerLimits.proof);
    return route.proof ? { headers: { ...headers, [PROOF_HEADER]: proof }, read: { proof } } : { headers, read: {} };
  }
  if (caller === "host") {
    const { account, time, nonce, proof, move } = hostHeaders;
    return {
      headers: { [account]: ACCOUNT, [time]: TIME, [nonce]: NONCE, [proof]: text(headerLimits.hostProof), [move]: text(headerLimits.move) },
      read: {},
    };
  }
  const { key, account, time, nonce, signature, intent } = serviceHeaders;
  const signed = { [key]: "k".repeat(64), [account]: ACCOUNT, [time]: TIME, [nonce]: NONCE, [signature]: text(64) };
  if (caller !== "service" || route.intent !== "needed") {
    return { headers: signed, read: {} };
  }
  const read = {
    intent: text(32),
    activation: text(headerLimits.activation),
    activationRequest: text(headerLimits.activationRequest),
    receipt: text(headerLimits.receipt),
  };
  return {
    headers: {
      ...signed,
      [intent]: read.intent,
      [activationHeaders.activation]: read.activation,
      [activationHeaders.activationRequest]: read.activationRequest,
      [activationHeaders.receipt]: read.receipt,
    },
    read,
  };
}

const CREDENTIALS = { service: "signature", app: "bearer", joiner: "none", host: "host", keyrelease: "keyrelease", review: "review", slack: "slack" } as const;

/** What HTTP itself and the proxies in front add, each at more than one of them sends: the longest host name, an address list and a trace. */
const CARRIED = {
  host: `${"h".repeat(253)}:65535`,
  "content-type": "application/octet-stream",
  accept: "application/json",
  "accept-encoding": "gzip, deflate, br, zstd",
  "accept-language": "l".repeat(128),
  "user-agent": "u".repeat(256),
  origin: `https://${"o".repeat(253)}`,
  referer: `https://${"r".repeat(253)}/`,
  "x-forwarded-for": Array.from({ length: 8 }, () => "2001:db8:ffff:ffff:ffff:ffff:ffff:ffff").join(", "),
  "x-forwarded-host": "h".repeat(253),
  "x-request-id": "i".repeat(128),
};

/** Every route's largest request, by each caller that may make it. */
const CASES = routes.flatMap((route) =>
  route.callers.map((caller) => ({
    name: `${route.method} ${route.path} by ${caller}`,
    route,
    caller,
    target: longestTarget(route),
    ...largest(route, caller),
  })),
);

describe("a request's headers", () => {
  let port = 0;
  let close: () => Promise<void> = () => Promise.resolve();

  beforeAll(async () => {
    // Says back the bytes of the request line and headers it read, as they came.
    const server = await listen(
      async (incoming, response) => {
        incoming.resume();
        response.end(String(Buffer.byteLength(head(incoming.method ?? "", incoming.url ?? "", incoming.rawHeaders))));
      },
      { port: 0, host: "127.0.0.1", log: { event: () => undefined } },
    );
    port = boundPort(server);
    close = () => new Promise((resolve) => server.close(() => resolve()));
  });
  afterAll(() => close());

  function head(method: string, target: string, raw: readonly string[]): string {
    const lines = Array.from({ length: raw.length / 2 }, (_, index) => `${raw[index * 2]}: ${raw[index * 2 + 1]}`);
    return `${[`${method} ${target} HTTP/1.1`, ...lines].join("\r\n")}\r\n\r\n`;
  }

  /** Sends one request with no body and exactly these headers: the server's status, the bytes sent, and the bytes it says it read. */
  function sent(method: string, target: string, headers: Readonly<Record<string, string>>) {
    const raw = Object.entries({ ...headers, "content-length": "0", connection: "close" }).flat();
    return new Promise<{ readonly status: number | undefined; readonly bytes: number; readonly read: string }>((resolve, reject) => {
      const outgoing = request({ port, host: "127.0.0.1", method, path: target, headers: raw, agent: false }, (answer) => {
        let read = "";
        answer.setEncoding("utf8");
        answer.on("data", (chunk: string) => {
          read += chunk;
        });
        answer.on("end", () => resolve({ status: answer.statusCode, bytes: Buffer.byteLength(head(method, target, raw)), read }));
      });
      outgoing.on("error", reject);
      outgoing.end();
    });
  }

  it("are the largest their routes take: every value is accepted, and a longer one is refused", () => {
    for (const { name, route, caller, target, read } of CASES) {
      const decode = (headers: RequestHeaders) => {
        const decoded = decodeRequest({ credentials: CREDENTIALS[caller], method: route.method, target, ...headers });
        return decoded.ok ? "ok" : decoded.code;
      };
      // The headers are read before the body: a route with a JSON body gets as far as finding none.
      const accepted = typeof route.body === "object" ? "malformed" : "ok";
      expect([name, decode(read)]).toEqual([name, accepted]);
      for (const [header, value] of Object.entries(read)) {
        if (header !== "intent") {
          expect([name, header, decode({ ...read, [header]: `${value}AA` })]).toEqual([name, header, "invalid_request"]);
        }
      }
    }
  });

  it("stay under 16 KiB at every route's largest, with what HTTP and the proxies add, and the server reads them whole", async () => {
    const sizes: number[] = [];
    for (const { name, route, target, headers } of CASES) {
      const answer = await sent(route.method, target, { ...CARRIED, ...headers });
      expect([name, answer.status, answer.read]).toEqual([name, 200, String(answer.bytes)]);
      expect(answer.bytes, name).toBeLessThan(EVERY_PROXY_TAKES);
      sizes.push(answer.bytes);
    }
    // The largest is a request under a routine intent, whose own headers are most of it (rule 82).
    expect(Math.max(...sizes)).toBeGreaterThan(11 * KIB);
  });

  it("are refused by the server past its own limit", async () => {
    expect((await sent("GET", "/v1/bundle", { host: "example.com", "x-long": "x".repeat(SERVER_TAKES) })).status).toBe(431);
    expect((await sent("GET", "/v1/bundle", { host: "example.com", "x-long": "x".repeat(EVERY_PROXY_TAKES) })).status).toBe(200);
  });
});
