// The source a joiner's limit counts by (docs/specs/backend-api/v1.md, rule 127), on a real backend over a real connection: the connection's own
// address unless the deployment names the header its front door writes, which staging and production name as Railway's unless set otherwise.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type BackendOptions, startBackend, type TestBackend } from "../test/backend.ts";

// One request a minute per source, so the second from the same source is refused and one from another is not.
const ONE_A_MINUTE = { joinerPerMinute: 1, failedLookupsPerMinute: 10 };

/** A joiner's lookup, with no credential, carrying `headers` as given: answered `rate_limited` once its source is past the limit. */
async function lookedUp(backend: TestBackend, ...headers: (readonly [string, string])[]): Promise<string> {
  const answer = await backend.send({ method: "GET", target: "/v1/pairings/find/2222", headers });
  return String(answer.json?.error);
}

/** A backend at one joiner's request a minute, its clock moved past every count before each case. */
function backendWith(options: BackendOptions): { readonly fresh: () => TestBackend } {
  let backend: TestBackend | undefined;
  beforeAll(async () => {
    backend = await startBackend({ pairingLimits: ONE_A_MINUTE, ...options });
  });
  afterAll(() => backend?.close());
  return {
    fresh: () => {
      if (backend === undefined) {
        throw new Error("no backend");
      }
      backend.clock.now += 120_000;
      return backend;
    },
  };
}

describe("on a local backend with nothing set", () => {
  const { fresh } = backendWith({ deployment: "local", clientAddress: {} });

  it("counts one connection as one source, whatever x-real-ip each request says", async () => {
    const backend = fresh();
    expect(await lookedUp(backend, ["x-real-ip", "192.0.2.30"])).toBe("pairing_not_found");
    expect(await lookedUp(backend, ["x-real-ip", "192.0.2.31"])).toBe("rate_limited");
    expect(await lookedUp(backend, ["x-forwarded-for", "192.0.2.32"], ["cf-connecting-ip", "192.0.2.33"])).toBe("rate_limited");
  });
});

describe("on a local backend whose front door's header is named", () => {
  const { fresh } = backendWith({ deployment: "local", clientAddress: { variable: "X-Client-Address" } });

  it("counts the address in that header, and not x-real-ip", async () => {
    const backend = fresh();
    expect(await lookedUp(backend, ["x-client-address", "192.0.2.40"], ["x-real-ip", "192.0.2.50"])).toBe("pairing_not_found");
    expect(await lookedUp(backend, ["x-client-address", "192.0.2.41"], ["x-real-ip", "192.0.2.50"])).toBe("pairing_not_found");
    expect(await lookedUp(backend, ["x-client-address", "192.0.2.40"], ["x-real-ip", "192.0.2.51"])).toBe("rate_limited");
  });

  it("counts the connection's address where the header is absent, sent twice or not one address, never a source of the asker's choosing", async () => {
    const backend = fresh();
    expect(await lookedUp(backend)).toBe("pairing_not_found");
    expect(await lookedUp(backend, ["x-real-ip", "192.0.2.60"])).toBe("rate_limited");
    expect(await lookedUp(backend, ["x-client-address", "192.0.2.61"], ["x-client-address", "192.0.2.62"])).toBe("rate_limited");
    expect(await lookedUp(backend, ["x-client-address", "not-an-address"])).toBe("rate_limited");
    expect(await lookedUp(backend, ["x-client-address", "192.0.2.63, 192.0.2.64"])).toBe("rate_limited");
    // The connection's own address is a source like any other: a header naming another still counts apart.
    expect(await lookedUp(backend, ["x-client-address", "192.0.2.65"])).toBe("pairing_not_found");
  });
});

describe.each(["staging", "production"] as const)("on %s with nothing set", (deployment) => {
  const { fresh } = backendWith({ deployment, clientAddress: {} });

  it("counts x-real-ip, as Railway's proxy writes it on every request, so one connection carries many people's requests", async () => {
    const backend = fresh();
    expect(await lookedUp(backend, ["x-real-ip", "192.0.2.70"])).toBe("pairing_not_found");
    expect(await lookedUp(backend, ["x-real-ip", "192.0.2.71"])).toBe("pairing_not_found");
    expect(await lookedUp(backend, ["x-real-ip", "192.0.2.70"])).toBe("rate_limited");
  });

  it("counts the connection's address where x-real-ip is absent", async () => {
    const backend = fresh();
    expect(await lookedUp(backend)).toBe("pairing_not_found");
    expect(await lookedUp(backend)).toBe("rate_limited");
    expect(await lookedUp(backend, ["x-real-ip", "192.0.2.72"])).toBe("pairing_not_found");
  });
});
