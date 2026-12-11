// A device's registration body (./registration.ts; backend API spec, rule 24): the core's version when its core says one, and once more
// without it when a backend from before 1.51 refuses the member.
import { describe, expect, it } from "vitest";
import { enrollDevice, type FetchFn } from "./enroll.ts";
import { registrationBody, sendRegistration } from "./registration.ts";

describe("registrationBody", () => {
  it("carries the core's version when the core says one, and leaves the member out when it says none", () => {
    expect(JSON.parse(registrationBody("ios", 1))).toEqual({ platform: "ios", core: 1 });
    expect(JSON.parse(registrationBody("web", undefined))).toEqual({ platform: "web" });
    expect("core" in JSON.parse(registrationBody("android", undefined))).toBe(false);
  });
});

describe("sendRegistration", () => {
  const send = (statuses: number[]) => {
    const bodies: string[] = [];
    return {
      bodies,
      send: async (body: string) => {
        bodies.push(body);
        return { status: statuses[bodies.length - 1] ?? 500 };
      },
    };
  };
  const refused = (answer: { status: number }) => answer.status === 400;

  it("sends one body with the version when the backend takes it", async () => {
    const backend = send([200]);
    expect(await sendRegistration("macos", 2, backend.send, refused)).toEqual({ status: 200 });
    expect(backend.bodies.map((body) => JSON.parse(body))).toEqual([{ platform: "macos", core: 2 }]);
  });

  it("sends it again without the version when a backend from before 1.51 refuses the body, and answers that", async () => {
    const backend = send([400, 200]);
    expect(await sendRegistration("ios", 1, backend.send, refused)).toEqual({ status: 200 });
    expect(backend.bodies.map((body) => JSON.parse(body))).toEqual([{ platform: "ios", core: 1 }, { platform: "ios" }]);
  });

  it("never sends twice for another refusal, or when there was no version to leave out", async () => {
    const forbidden = send([403]);
    expect(await sendRegistration("ios", 1, forbidden.send, refused)).toEqual({ status: 403 });
    expect(forbidden.bodies).toHaveLength(1);
    const bare = send([400]);
    expect(await sendRegistration("web", undefined, bare.send, refused)).toEqual({ status: 400 });
    expect(bare.bodies.map((body) => JSON.parse(body))).toEqual([{ platform: "web" }]);
  });
});

describe("a first device's registration (enroll.ts)", () => {
  const device = (coreVersion: number | undefined) => ({
    id: new Uint8Array(16).fill(1),
    genesis: new Uint8Array(32).fill(2),
    account: () => new Uint8Array(32).fill(3),
    requestProof: () => new Uint8Array(64),
    ...(coreVersion === undefined ? {} : { coreVersion }),
  });
  const backend = (refuseCore: boolean) => {
    const bodies: unknown[] = [];
    const fetch: FetchFn = async (_url, init) => {
      if (init.method === "POST") {
        return Response.json({ seq: 0, id: "x" });
      }
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      bodies.push(body);
      return refuseCore && "core" in body
        ? Response.json({ error: "invalid_request" }, { status: 400 })
        : Response.json({ device: "x", platform: "ios", at: 0 });
    };
    return { bodies, fetch };
  };

  it("reports the core's version the device says, and none from a core that says none", async () => {
    const sent = backend(false);
    expect(await enrollDevice({ origin: "https://api.example", backendToken: "b", device: device(1), platform: "ios", fetch: sent.fetch })).toEqual({
      ok: true,
    });
    expect(await enrollDevice({ origin: "https://api.example", backendToken: "b", device: device(undefined), platform: "ios", fetch: sent.fetch })).toEqual({
      ok: true,
    });
    expect(sent.bodies).toEqual([{ platform: "ios", core: 1 }, { platform: "ios" }]);
  });

  it("still registers at a backend from before 1.51, which refuses the member", async () => {
    const old = backend(true);
    expect(await enrollDevice({ origin: "https://api.example", backendToken: "b", device: device(1), platform: "android", fetch: old.fetch })).toEqual({
      ok: true,
    });
    expect(old.bodies).toEqual([{ platform: "android", core: 1 }, { platform: "android" }]);
  });
});
