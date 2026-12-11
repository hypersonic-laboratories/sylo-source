// Rules 24 and 25 against the real backend, with the fake core's heads and proofs.
import { afterEach, describe, expect, it } from "vitest";
import { bearer, devSignIn, json, type SignedIn, startBackend, type TestBackend } from "../test/backend.ts";
import { fakeHead } from "../test/fake-core.ts";
import { appWrite, deviceId, enroll, postHead } from "../test/fake-requests.ts";

const backends: TestBackend[] = [];
afterEach(async () => {
  await Promise.all(backends.splice(0).map((backend) => backend.close()));
});

const PHONE = deviceId(1);
const LAPTOP = deviceId(2);
const STRANGER = deviceId(3);

async function enrolled(devices: readonly string[] = [PHONE, LAPTOP]): Promise<{ backend: TestBackend; user: SignedIn }> {
  const backend = await startBackend();
  backends.push(backend);
  const user = await devSignIn(backend);
  await enroll(backend, user, devices);
  return { backend, user };
}

function register(backend: TestBackend, user: SignedIn, device: string, platform: string, by = device, core?: unknown) {
  const body = core === undefined ? { platform } : { platform, core };
  return backend.send(appWrite(backend, user.token, by, json("PUT", `/v1/devices/${device}`, body)));
}

function list(backend: TestBackend, user: SignedIn) {
  return backend.send({ method: "GET", target: "/v1/devices", headers: [bearer(user.token)] });
}

describe("put_device", () => {
  it("registers a listed device, by its own proof, and answers the registration", async () => {
    const { backend, user } = await enrolled();
    const answer = await register(backend, user, PHONE, "ios");
    expect(answer.json).toEqual({ device: PHONE, platform: "ios", at: backend.clock.now });
  });

  it("replaces the platform when a device registers again, keeping when it was first made", async () => {
    const { backend, user } = await enrolled();
    const first = backend.clock.now;
    await register(backend, user, PHONE, "ios");
    backend.clock.now += 1000;
    expect((await register(backend, user, PHONE, "android")).json).toEqual({ device: PHONE, platform: "android", at: first });
  });

  it("refuses a device the newest head doesn't list, then a proof by another device", async () => {
    const { backend, user } = await enrolled();
    expect((await register(backend, user, STRANGER, "ios", PHONE)).json).toEqual({ error: "unknown_device" });
    const other = await register(backend, user, LAPTOP, "windows", PHONE);
    expect([other.status, other.json]).toEqual([403, { error: "wrong_device" }]);
  });

  it("refuses a proof by a device a newer head removed", async () => {
    const { backend, user } = await enrolled();
    await postHead(backend, user.token, fakeHead({ seq: 1, devices: [PHONE] }));
    expect((await register(backend, user, LAPTOP, "windows")).json).toEqual({ error: "proof_refused", detail: "unknown_key" });
  });

  it("refuses a platform it doesn't list", async () => {
    const { backend, user } = await enrolled();
    expect((await register(backend, user, PHONE, "chromeos")).json).toEqual({ error: "invalid_request" });
  });

  it("registers the desktop app on Linux as linux, as Windows' and macOS' register as theirs", async () => {
    const { backend, user } = await enrolled();
    expect((await register(backend, user, LAPTOP, "linux")).json).toEqual({ device: LAPTOP, platform: "linux", at: backend.clock.now });
    expect((await list(backend, user)).json).toMatchObject({ devices: [{ device: LAPTOP, platform: "linux", listed: true }] });
  });
});

describe("put_device's core version (rule 24, from 1.51)", () => {
  it("keeps the core version a device registers with, answers it, and shows it in get_devices", async () => {
    const { backend, user } = await enrolled();
    const at = backend.clock.now;
    expect((await register(backend, user, PHONE, "ios", PHONE, 2)).json).toEqual({ device: PHONE, platform: "ios", at, core: 2 });
    await register(backend, user, LAPTOP, "macos", LAPTOP, 1);
    expect((await list(backend, user)).json).toMatchObject({
      devices: [
        { device: PHONE, platform: "ios", core: 2 },
        { device: LAPTOP, platform: "macos", core: 1 },
      ],
    });
  });

  it("shows a device that registered before it said a version, or an older one, as it is", async () => {
    const { backend, user } = await enrolled();
    await register(backend, user, PHONE, "ios", PHONE, 2);
    expect((await register(backend, user, LAPTOP, "windows")).json).toEqual({ device: LAPTOP, platform: "windows", at: backend.clock.now });
    const { devices } = (await list(backend, user)).json as { devices: Record<string, unknown>[] };
    expect(devices.map((entry) => entry.core)).toEqual([2, undefined]);
    expect("core" in (devices[1] ?? {})).toBe(false);
  });

  it("replaces the version when a device registers again, and drops it when the body leaves it out, never keeping the stored one", async () => {
    const { backend, user } = await enrolled();
    await register(backend, user, PHONE, "ios", PHONE, 3);
    expect((await register(backend, user, PHONE, "ios", PHONE, 2)).json).toMatchObject({ core: 2 });
    expect((await list(backend, user)).json).toMatchObject({ devices: [{ device: PHONE, core: 2 }] });
    const bare = await register(backend, user, PHONE, "ios");
    expect(bare.json).toEqual({ device: PHONE, platform: "ios", at: backend.clock.now });
    const { rows } = await backend.pool.query("SELECT core FROM api.devices");
    expect(rows).toEqual([{ core: null }]);
  });

  it("refuses a version out of its range or not a whole number, and keeps nothing", async () => {
    const { backend, user } = await enrolled();
    for (const core of [0, 65_536, -1, "1", null]) {
      expect((await register(backend, user, PHONE, "ios", PHONE, core)).json).toEqual({ error: "invalid_request" });
    }
    // a fraction isn't strict JSON at all (rule 5)
    expect((await register(backend, user, PHONE, "ios", PHONE, 1.5)).json).toEqual({ error: "malformed" });
    expect((await backend.pool.query("SELECT count(*)::int AS n FROM api.devices")).rows).toEqual([{ n: 0 }]);
    expect((await register(backend, user, PHONE, "ios", PHONE, 65_535)).json).toMatchObject({ core: 65_535 });
    expect((await register(backend, user, LAPTOP, "linux", LAPTOP, 1)).json).toMatchObject({ core: 1 });
  });
});

const HOUR = 3_600_000;

describe("get_devices and delete_device", () => {
  it("lists every registration with whether the newest head lists its device, and its session's last use to the hour", async () => {
    const { backend, user } = await enrolled();
    backend.clock.now += 1234;
    const at = backend.clock.now;
    await register(backend, user, PHONE, "ios");
    await register(backend, user, LAPTOP, "windows");
    const hour = at - (at % HOUR);
    expect((await list(backend, user)).json).toEqual({
      devices: [
        { device: PHONE, platform: "ios", at, listed: true, seen: hour },
        { device: LAPTOP, platform: "windows", at, listed: true },
      ],
      logins: [],
    });
    backend.clock.now += 2 * HOUR;
    const later = backend.clock.now - (backend.clock.now % HOUR);
    const renewed = await backend.send(json("POST", "/auth/token", { session: user.session }));
    const again = { ...user, token: String(renewed.json?.backendToken) };
    expect((await list(backend, again)).json).toMatchObject({ devices: [{ device: PHONE, seen: later }, { device: LAPTOP }] });
  });

  it("removes a device's registration and push token with the head that no longer lists it", async () => {
    const { backend, user } = await enrolled();
    await register(backend, user, PHONE, "ios");
    await register(backend, user, LAPTOP, "windows");
    const token = await backend.send(
      appWrite(backend, user.token, LAPTOP, json("PUT", `/v1/devices/${LAPTOP}/push`, { service: "fcm", token: "laptop-token" })),
    );
    expect(token.status).toBe(200);
    await postHead(backend, user.token, fakeHead({ seq: 1, devices: [PHONE] }));
    expect((await list(backend, user)).json).toEqual({
      devices: [{ device: PHONE, platform: "ios", at: backend.clock.now, listed: true, seen: backend.clock.now - (backend.clock.now % HOUR) }],
      logins: [],
    });
    const { rowCount } = await backend.pool.query("SELECT 1 FROM api.devices WHERE push_token = 'laptop-token'");
    expect(rowCount).toBe(0);
  });

  it("ends the sessions a removed device's registration came with, and no other", async () => {
    const { backend, user } = await enrolled();
    const laptop = await devSignIn(backend);
    await register(backend, user, PHONE, "ios");
    await register(backend, laptop, LAPTOP, "windows");
    expect((await list(backend, laptop)).status).toBe(200);
    expect((await postHead(backend, user.token, fakeHead({ seq: 1, devices: [PHONE] }))).status).toBe(200);
    expect((await list(backend, laptop)).json).toEqual({ error: "unauthenticated" });
    expect((await list(backend, user)).status).toBe(200);
    const renewed = await backend.send(json("POST", "/auth/token", { session: laptop.session }));
    expect(renewed.json).toEqual({ error: "unauthenticated" });
  });

  it("lets any listed device remove a registration, and answers {} again when there's none", async () => {
    const { backend, user } = await enrolled();
    await register(backend, user, PHONE, "ios");
    await register(backend, user, LAPTOP, "windows");
    const remove = () => backend.send(appWrite(backend, user.token, PHONE, { method: "DELETE", target: `/v1/devices/${LAPTOP}` }));
    expect((await remove()).json).toEqual({});
    expect((await remove()).json).toEqual({});
    expect((await list(backend, user)).json).toEqual({
      devices: [{ device: PHONE, platform: "ios", at: backend.clock.now, listed: true, seen: backend.clock.now - (backend.clock.now % HOUR) }],
      logins: [],
    });
  });

  it("refuses a removal without a proof, and one by a device no head lists now", async () => {
    const { backend, user } = await enrolled();
    const bare = await backend.send({ method: "DELETE", target: `/v1/devices/${PHONE}`, headers: [bearer(user.token)] });
    expect(bare.json).toEqual({ error: "proof_required" });
    const byStranger = await backend.send(appWrite(backend, user.token, STRANGER, { method: "DELETE", target: `/v1/devices/${PHONE}` }));
    expect(byStranger.json).toEqual({ error: "proof_refused", detail: "unknown_key" });
  });
});
