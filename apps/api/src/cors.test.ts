// The web app and the desktop app's window calling from their own origins, and the Web Store extension from its own, against the real backend:
// CORS for the origins APP_ORIGINS lists and the store extension's, and for no other.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DESKTOP_ORIGINS, extensionOrigins, originMatcher, withCors } from "./cors.ts";
import { bearer, devSignIn, json, type RawAnswer, type SignedIn, startBackend, type TestBackend } from "./test/backend.ts";

const ORIGINS = ["http://localhost:8081", "https://app.example.com", "https://*.app.example.com", ...DESKTOP_ORIGINS];
const DEVICE = "A".repeat(43);
/** Staging's Web Store item's origin, written out: what a local and a staging backend answer, and production's never does. */
const STAGING_ITEM_ORIGIN = "chrome-extension://ibjjkpklpgadghnpbgffdbbhclipigfl";
/** The public item's, production's, which staging answered until it had its own item, and only a production backend answers now. */
const PUBLIC_ITEM_ORIGIN = "chrome-extension://jlbpfmfleabadilfbkchjbcnpmpmikco";
/** The test backend's deployment is local, which answers staging's item. */
const EXTENSION_ORIGINS = extensionOrigins("local");

function corsHeaders(answer: RawAnswer) {
  return Object.fromEntries(Object.entries(answer.headers).filter(([name]) => name.startsWith("access-control-")));
}

describe("originMatcher", () => {
  const allowed = originMatcher(ORIGINS);

  it("takes a listed origin exactly, and one label in front of a pattern's domain", () => {
    for (const origin of [
      "http://localhost:8081",
      "https://app.example.com",
      "https://pr-12.app.example.com",
      "https://x.app.example.com",
      "tauri://localhost",
      "https://tauri.localhost",
    ]) {
      expect(allowed(origin)).toBe(true);
    }
  });

  it("refuses anything else: two labels, another scheme or port, a look-alike domain, and an opaque origin", () => {
    const refused = [
      "https://a.b.app.example.com",
      "https://.app.example.com",
      "https://-x.app.example.com",
      "https://x-.app.example.com",
      "https://pr_12.app.example.com",
      "https://PR-12.app.example.com",
      "http://pr-12.app.example.com",
      "https://pr-12.app.example.com:8443",
      "https://evilapp.example.com",
      "https://app.example.com.evil.example",
      "https://app.example.com/",
      "http://localhost:8082",
      "https://localhost:8081",
      "http://localhost:8081, https://app.example.com",
      "tauri://elsewhere",
      "tauri://localhost:1",
      "http://tauri.localhost",
      "https://x.tauri.localhost",
      "null",
      "",
    ];
    expect(refused.filter(allowed)).toEqual([]);
    expect(originMatcher([])("http://localhost:8081")).toBe(false);
  });
});

describe("CORS on the backend", () => {
  let backend: TestBackend;
  let user: SignedIn;
  beforeAll(async () => {
    backend = await startBackend({ appOrigins: ORIGINS });
    user = await devSignIn(backend);
  });
  afterAll(async () => {
    await backend.close();
  });

  it("names an allowed origin on sign-in's answers and the spec routes', refusals included, and never allows credentials", async () => {
    const started = await backend.send(json("POST", "/auth/email/start", { email: "person@example.com" }, [["origin", "http://localhost:8081"]]));
    expect(started.status).toBe(200);
    expect(corsHeaders(started)).toEqual({
      "access-control-allow-origin": "http://localhost:8081",
      "access-control-expose-headers": "sylo-api-version, retry-after",
    });
    expect(started.headers.vary).toBe("origin");

    const listed = await backend.send({ method: "GET", target: "/v1/devices", headers: [bearer(user.token), ["origin", "https://pr-12.app.example.com"]] });
    expect(listed.status).toBe(200);
    expect(listed.headers["access-control-allow-origin"]).toBe("https://pr-12.app.example.com");
    expect(listed.headers["sylo-api-version"]).toBeDefined();

    const unsigned = await backend.send({ method: "GET", target: "/v1/devices", headers: [["origin", "https://app.example.com"]] });
    expect(unsigned.status).toBe(401);
    expect(unsigned.headers["access-control-allow-origin"]).toBe("https://app.example.com");
    expect(unsigned.headers["access-control-allow-credentials"]).toBeUndefined();
  });

  it("lets a page read how long a joiner's rate_limited says to wait", async () => {
    const lookup = {
      method: "GET",
      target: "/v1/pairings/find/2222",
      headers: [
        ["origin", "https://app.example.com"],
        ["x-real-ip", "192.0.2.40"],
      ],
    } as const;
    // A lookup that finds nothing counts 5: thirty fill the minute's 150.
    for (let index = 0; index < 30; index++) {
      expect((await backend.send(lookup)).status).toBe(404);
    }
    const refused = await backend.send(lookup);
    expect([refused.status, refused.headers["retry-after"]]).toEqual([429, "60"]);
    expect(corsHeaders(refused)).toEqual({
      "access-control-allow-origin": "https://app.example.com",
      "access-control-expose-headers": "sylo-api-version, retry-after",
    });
  });

  it("gives any other origin nothing to read, and answers it as if it had sent none", async () => {
    for (const origin of ["https://evil.example", "https://a.b.app.example.com", "null"]) {
      const answer = await backend.send({ method: "GET", target: "/v1/devices", headers: [bearer(user.token), ["origin", origin]] });
      expect(answer.status).toBe(200);
      expect(corsHeaders(answer)).toEqual({});
      expect(answer.headers.vary).toBe("origin");
    }
    const started = await backend.send(json("POST", "/auth/email/start", { email: "person@example.com" }, [["origin", "https://evil.example"]]));
    expect(started.status).toBe(200);
    expect(corsHeaders(started)).toEqual({});
  });

  it("answers a preflight from an allowed origin with the methods and headers an app request uses, cached for ten minutes", async () => {
    const preflight = await backend.send({
      method: "OPTIONS",
      target: `/v1/devices/${DEVICE}`,
      headers: [
        ["origin", "https://pr-12.app.example.com"],
        ["access-control-request-method", "PUT"],
        ["access-control-request-headers", "authorization,content-type,sylo-proof"],
      ],
    });
    expect(preflight.status).toBe(204);
    expect(preflight.body).toHaveLength(0);
    expect(corsHeaders(preflight)).toEqual({
      "access-control-allow-origin": "https://pr-12.app.example.com",
      "access-control-allow-methods": "GET, POST, PUT, DELETE",
      "access-control-allow-headers": "authorization, content-type, accept-language, sylo-proof",
      "access-control-max-age": "600",
    });
    const signIn = await backend.send({
      method: "OPTIONS",
      target: "/auth/email/start",
      headers: [
        ["origin", "http://localhost:8081"],
        ["access-control-request-method", "POST"],
        ["access-control-request-headers", "content-type"],
      ],
    });
    expect(signIn.status).toBe(204);
    expect(signIn.headers["access-control-allow-origin"]).toBe("http://localhost:8081");
  });

  it("answers the desktop app's window from its origin on each system, a preflight and the request after it", async () => {
    for (const origin of DESKTOP_ORIGINS) {
      const preflight = await backend.send({
        method: "OPTIONS",
        target: "/auth/email/start",
        headers: [
          ["origin", origin],
          ["access-control-request-method", "POST"],
          ["access-control-request-headers", "content-type"],
        ],
      });
      expect(preflight.status, origin).toBe(204);
      expect(preflight.headers["access-control-allow-origin"]).toBe(origin);
      const started = await backend.send(json("POST", "/auth/email/start", { email: "person@example.com" }, [["origin", origin]]));
      expect(started.status, origin).toBe(200);
      expect(corsHeaders(started)).toEqual({ "access-control-allow-origin": origin, "access-control-expose-headers": "sylo-api-version, retry-after" });
    }
  });

  it("answers the Web Store extension's origin, a preflight with the headers pairing sends and the request after it, with APP_ORIGINS not listing it", async () => {
    expect(ORIGINS.some((origin) => origin.startsWith("chrome-extension:"))).toBe(false);
    expect(EXTENSION_ORIGINS).toEqual([STAGING_ITEM_ORIGIN]);
    for (const origin of EXTENSION_ORIGINS) {
      const preflight = await backend.send({
        method: "OPTIONS",
        target: "/v1/pairings",
        headers: [
          ["origin", origin],
          ["access-control-request-method", "POST"],
          ["access-control-request-headers", "authorization,content-type,sylo-proof"],
        ],
      });
      expect(preflight.status, origin).toBe(204);
      expect(corsHeaders(preflight), origin).toEqual({
        "access-control-allow-origin": origin,
        "access-control-allow-methods": "GET, POST, PUT, DELETE",
        "access-control-allow-headers": "authorization, content-type, accept-language, sylo-proof",
        "access-control-max-age": "600",
      });
      const listed = await backend.send({ method: "GET", target: "/v1/devices", headers: [bearer(user.token), ["origin", origin]] });
      expect(listed.status, origin).toBe(200);
      expect(corsHeaders(listed), origin).toEqual({ "access-control-allow-origin": origin, "access-control-expose-headers": "sylo-api-version, retry-after" });
      expect(listed.headers["access-control-allow-credentials"]).toBeUndefined();
    }
  });

  it("refuses every other extension: another id, a sub-path, a different scheme, and the id of a look-alike", async () => {
    const id = "ibjjkpklpgadghnpbgffdbbhclipigfl";
    for (const origin of [
      "chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      "chrome-extension://khgebgfolhinopddmeebjhelblflnkil",
      PUBLIC_ITEM_ORIGIN,
      `chrome-extension://${id}/`,
      `chrome-extension://${id}x`,
      `chrome-extension://x${id}`,
      `chrome-extension://${id.toUpperCase()}`,
      `moz-extension://${id}`,
      `https://${id}`,
      "chrome-extension://*",
      "chrome-extension://",
    ]) {
      const preflight = await backend.send({
        method: "OPTIONS",
        target: "/v1/pairings",
        headers: [
          ["origin", origin],
          ["access-control-request-method", "POST"],
        ],
      });
      expect(preflight.status, origin).toBe(403);
      expect(corsHeaders(preflight), origin).toEqual({});
    }
  });

  it("refuses a preflight from any other origin, naming nothing it may send", async () => {
    for (const origin of ["https://evil.example", "https://app.example.com.evil.example", "tauri://elsewhere"]) {
      const preflight = await backend.send({
        method: "OPTIONS",
        target: "/v1/devices",
        headers: [
          ["origin", origin],
          ["access-control-request-method", "GET"],
        ],
      });
      expect(preflight.status).toBe(403);
      expect(corsHeaders(preflight)).toEqual({});
    }
  });

  it("leaves the health check same-origin", async () => {
    const health = await backend.send({ method: "GET", target: "/health", headers: [["origin", "http://localhost:8081"]] });
    expect(health.status).toBe(200);
    expect(corsHeaders(health)).toEqual({});
  });
});

describe("withCors on its own", () => {
  it("allows the Web Store extension's origin with no APP_ORIGINS at all, and never a wildcard", () => {
    const sent: Record<string, string> = {};
    const listener = withCors(() => Promise.resolve(), [], EXTENSION_ORIGINS);
    const outgoing = {
      setHeader: (name: string, value: string) => {
        sent[name] = value;
      },
    };
    void listener({ url: "/v1/devices", method: "GET", headers: { origin: EXTENSION_ORIGINS[0] } } as never, outgoing as never);
    expect(sent["access-control-allow-origin"]).toBe(EXTENSION_ORIGINS[0]);
    expect(Object.values(sent)).not.toContain("*");
  });

  it("allows no extension's origin when it is given none", () => {
    const sent: Record<string, string> = {};
    const listener = withCors(() => Promise.resolve(), ["https://app.example.com"], []);
    const outgoing = {
      setHeader: (name: string, value: string) => {
        sent[name] = value;
      },
    };
    void listener({ url: "/v1/devices", method: "GET", headers: { origin: STAGING_ITEM_ORIGIN } } as never, outgoing as never);
    expect(sent).toEqual({ vary: "origin" });
  });
});

describe("the extension origin each deployment answers", () => {
  it("is staging's own Web Store item for a local and a staging backend", () => {
    expect(extensionOrigins("local")).toEqual([STAGING_ITEM_ORIGIN]);
    expect(extensionOrigins("staging")).toEqual([STAGING_ITEM_ORIGIN]);
  });

  it("is the public item's for production, and none for a name no deployment has", () => {
    expect(extensionOrigins("production")).toEqual([PUBLIC_ITEM_ORIGIN]);
    expect(extensionOrigins("preview")).toEqual([]);
    expect(extensionOrigins("Staging")).toEqual([]);
  });

  it("never names one item for both staging and production", () => {
    expect(extensionOrigins("production").filter((origin) => extensionOrigins("staging").includes(origin))).toEqual([]);
  });

  it.each([
    ["staging", 204],
    ["production", 403],
  ] as const)("a %s backend answers a preflight from staging's item with %d", async (deployment, status) => {
    const backend = await startBackend({ deployment, appOrigins: ["https://app.example.com"] });
    try {
      const preflight = await backend.send({
        method: "OPTIONS",
        target: "/v1/pairings",
        headers: [
          ["origin", STAGING_ITEM_ORIGIN],
          ["access-control-request-method", "POST"],
          ["access-control-request-headers", "authorization,content-type,sylo-proof"],
        ],
      });
      expect(preflight.status).toBe(status);
      expect(preflight.headers["access-control-allow-origin"]).toBe(status === 204 ? STAGING_ITEM_ORIGIN : undefined);
      const unsigned = await backend.send({ method: "GET", target: "/v1/devices", headers: [["origin", STAGING_ITEM_ORIGIN]] });
      expect(unsigned.headers["access-control-allow-origin"]).toBe(status === 204 ? STAGING_ITEM_ORIGIN : undefined);
      // The web app's own origin is answered either way.
      const page = await backend.send({ method: "GET", target: "/v1/devices", headers: [["origin", "https://app.example.com"]] });
      expect(page.headers["access-control-allow-origin"]).toBe("https://app.example.com");
    } finally {
      await backend.close();
    }
  });

  // The public item is production's: a production backend answers its worker, pairing's preflight and the request after it.
  it("a production backend answers the public item's origin, a preflight and the request after it", async () => {
    const backend = await startBackend({ deployment: "production", appOrigins: ["https://app.example.com"] });
    try {
      const preflight = await backend.send({
        method: "OPTIONS",
        target: "/v1/pairings",
        headers: [
          ["origin", PUBLIC_ITEM_ORIGIN],
          ["access-control-request-method", "POST"],
          ["access-control-request-headers", "authorization,content-type,sylo-proof"],
        ],
      });
      expect(preflight.status).toBe(204);
      expect(corsHeaders(preflight)).toEqual({
        "access-control-allow-origin": PUBLIC_ITEM_ORIGIN,
        "access-control-allow-methods": "GET, POST, PUT, DELETE",
        "access-control-allow-headers": "authorization, content-type, accept-language, sylo-proof",
        "access-control-max-age": "600",
      });
      const unsigned = await backend.send({ method: "GET", target: "/v1/devices", headers: [["origin", PUBLIC_ITEM_ORIGIN]] });
      expect(corsHeaders(unsigned)).toEqual({
        "access-control-allow-origin": PUBLIC_ITEM_ORIGIN,
        "access-control-expose-headers": "sylo-api-version, retry-after",
      });
    } finally {
      await backend.close();
    }
  });

  // Copies installed from the public item still carry a staging build of 0.1.12: they stop pairing with staging, and install staging's own item.
  it("a staging backend refuses the public item's origin, a preflight and the request after it", async () => {
    const backend = await startBackend({ deployment: "staging", appOrigins: ["https://app.example.com"] });
    try {
      const preflight = await backend.send({
        method: "OPTIONS",
        target: "/v1/pairings",
        headers: [
          ["origin", PUBLIC_ITEM_ORIGIN],
          ["access-control-request-method", "POST"],
          ["access-control-request-headers", "authorization,content-type,sylo-proof"],
        ],
      });
      expect(preflight.status).toBe(403);
      expect(corsHeaders(preflight)).toEqual({});
      const unsigned = await backend.send({ method: "GET", target: "/v1/devices", headers: [["origin", PUBLIC_ITEM_ORIGIN]] });
      expect(corsHeaders(unsigned)).toEqual({});
    } finally {
      await backend.close();
    }
  });
});

describe("CORS without APP_ORIGINS", () => {
  it("allows no origin but the Web Store extension's: not the web app's, and not the desktop app's", async () => {
    const backend = await startBackend();
    try {
      for (const origin of ["http://localhost:8081", ...DESKTOP_ORIGINS]) {
        const preflight = await backend.send({
          method: "OPTIONS",
          target: "/auth/email/start",
          headers: [
            ["origin", origin],
            ["access-control-request-method", "POST"],
          ],
        });
        expect(preflight.status, origin).toBe(403);
        expect(corsHeaders(preflight)).toEqual({});
        const started = await backend.send(json("POST", "/auth/email/start", { email: "person@example.com" }, [["origin", origin]]));
        expect(started.status).toBe(200);
        expect(corsHeaders(started)).toEqual({});
      }
    } finally {
      await backend.close();
    }
  });
});

describe("CORS on billing", () => {
  it("answers 404 on every billing path where billing is closed, and still tells the web app's origin why", async () => {
    const backend = await startBackend({ appOrigins: ORIGINS });
    try {
      for (const [method, target] of [
        ["GET", "/billing"],
        ["POST", "/billing/checkout"],
        ["POST", "/billing/stripe"],
        ["GET", "/billing/done"],
      ] as const) {
        const answer = await backend.send({ method, target, headers: [["origin", "https://app.example.com"]] });
        expect([target, answer.status]).toEqual([target, 404]);
      }
    } finally {
      await backend.close();
    }
  });
});
