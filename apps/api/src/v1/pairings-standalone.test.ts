// Rule 228's list of who may sign in to a standalone server, where a pairing (rules 133 and 136) approves a device or gives it a session, as a sign-in
// does: a person taken off the list adds no device, and Sylo's own deployments, which have no list, pair as before. The fake core's heads and proofs.
import type pg from "pg";
import { afterEach, describe, expect, it } from "vitest";
import { listedAddresses } from "../auth/allowlist.ts";
import { unlistedAtPairing } from "../auth/sessions.ts";
import { emailSignIn, json, type TestBackend } from "../test/backend.ts";
import { fakeHead } from "../test/fake-core.ts";
import { appWrite, deviceId, postHead } from "../test/fake-requests.ts";
import {
  type Approver,
  approverRead,
  approverWrite,
  b64,
  bytesOf,
  type JoinerPairing,
  joinerMakes,
  joinerSend,
  LAPTOP,
  NEW_DEVICE,
  offeredByJoiner,
  offerOf,
  PHONE,
  pairingBackend,
  poll,
  signedInApprover,
} from "../test/pairing.ts";

const backends: TestBackend[] = [];
afterEach(async () => {
  await Promise.all(backends.splice(0).map((backend) => backend.close()));
});

async function started(options: Parameters<typeof pairingBackend>[0] = {}) {
  const made = await pairingBackend(options);
  backends.push(made.backend);
  return made;
}

describe("a standalone server's list, where a pairing approves a device or gives it a session (rule 228)", () => {
  const Ana = "ana@example.com";
  const Dan = "dan@example.com";
  const Transfer = b64(bytesOf("transfer box", 300));
  const JoinerShare = b64(bytesOf("joiner Yb", 32));

  // Dan's account, set up while his address is listed. A restart that leaves it off the list keeps his tokens' key and the clock, and ends his sessions
  // before it serves.
  async function listedDan(): Promise<{ readonly backend: TestBackend; readonly dan: Approver }> {
    const { backend } = await started({ deployment: "standalone", allowedEmails: [Ana, Dan] });
    return { backend, dan: await signedInApprover(backend, await emailSignIn(backend, Dan)) };
  }
  const approve = (backend: TestBackend, who: Approver, pairing: JoinerPairing, device = NEW_DEVICE) =>
    approverWrite(backend, who, json("POST", `/v1/pairings/${pairing.id}/approval`, { transfer: Transfer, device }), { presence: true });
  const sessionsOf = async (backend: TestBackend, user: string) =>
    (await backend.pool.query("SELECT method, revoked FROM api.sessions WHERE user_id = $1 ORDER BY method", [user])).rows;
  const renew = (backend: TestBackend, session: string) => backend.send(json("POST", "/auth/token", { session }));

  // Ana adds a device before `restart` and one after, each approved and claimed, the claim answered again, and every session renewed.
  async function pairsAcross(backend: TestBackend, restart: () => Promise<void>): Promise<void> {
    const ana = await signedInApprover(backend, await emailSignIn(backend, Ana));
    const before = await offeredByJoiner(backend, ana, "device", "before");
    expect((await approve(backend, ana, before)).status).toBe(200);
    await restart();
    const after = await offeredByJoiner(backend, ana, "device", "after");
    expect((await approve(backend, ana, after, deviceId(10))).status).toBe(200);
    for (const pairing of [before, after]) {
      const claimed = (await poll(backend, pairing)).json?.session as { readonly session: string; readonly user: string };
      expect(claimed.user).toBe(ana.user.user);
      expect((await poll(backend, pairing)).json?.session).toEqual(expect.objectContaining({ session: claimed.session }));
      expect((await renew(backend, claimed.session)).status).toBe(200);
    }
    expect((await renew(backend, ana.user.session)).status).toBe(200);
  }

  it("refuses an approval by a person taken off it as a request of an ended session, the start having ended it, and approves nothing", async () => {
    const { backend, dan } = await listedDan();
    const pairing = await offeredByJoiner(backend, dan, "device");
    await backend.restart({ allowedEmails: [Ana] });
    const refused = await approve(backend, dan, pairing);
    expect([refused.status, refused.json]).toEqual([401, { error: "unauthenticated" }]);
    expect((await poll(backend, pairing)).json).toEqual({ state: "offered", share: JoinerShare });
    expect(await sessionsOf(backend, dan.user.user)).toEqual([{ method: "email", revoked: backend.clock.now }]);
    expect((await approverRead(backend, dan, "/v1/devices")).json).toEqual({ error: "unauthenticated" });
    expect((await renew(backend, dan.user.session)).json).toEqual({ error: "unauthenticated" });
  });

  it("refuses an approval under a session of theirs the start did not end, and ends it as a renewal would", async () => {
    const { backend, dan } = await listedDan();
    const pairing = await offeredByJoiner(backend, dan, "device");
    await backend.restart({ allowedEmails: [Ana] });
    // A session the start never met: one another backend on the same database gave after this one started, say.
    await backend.pool.query("UPDATE api.sessions SET revoked = NULL WHERE user_id = $1", [dan.user.user]);
    backend.clock.now += 1_000;
    const refused = await approve(backend, dan, pairing);
    expect([refused.status, refused.json]).toEqual([401, { error: "unauthenticated" }]);
    expect((await poll(backend, pairing)).json).toEqual({ state: "offered", share: JoinerShare });
    expect(await sessionsOf(backend, dan.user.user)).toEqual([{ method: "email", revoked: backend.clock.now }]);
  });

  it("gives no session to the claim of a pairing approved before the address came off: claimed with none, as a lapsed web entry's is", async () => {
    const { backend, dan } = await listedDan();
    const pairing = await offeredByJoiner(backend, dan, "device");
    expect((await approve(backend, dan, pairing)).status).toBe(200);
    await backend.restart({ allowedEmails: [Ana] });
    const claimed = await poll(backend, pairing);
    expect(claimed.json).toEqual({ state: "claimed", share: JoinerShare, transfer: Transfer });
    expect((await poll(backend, pairing)).json).toEqual(claimed.json);
    // The approving device's own session ended at the start, before the claim.
    expect(await sessionsOf(backend, dan.user.user)).toEqual([{ method: "email", revoked: backend.clock.now }]);
  });

  it("ends at the start the session a claim gave before the address came off, and answers its device's next poll none", async () => {
    const { backend, dan } = await listedDan();
    const pairing = await offeredByJoiner(backend, dan, "device");
    expect((await approve(backend, dan, pairing)).status).toBe(200);
    const given = (await poll(backend, pairing)).json?.session as { readonly session: string };
    await backend.restart({ allowedEmails: [Ana] });
    expect(await sessionsOf(backend, dan.user.user)).toEqual([
      { method: "email", revoked: backend.clock.now },
      { method: "pairing", revoked: backend.clock.now },
    ]);
    expect((await poll(backend, pairing)).json).toEqual({ state: "claimed", share: JoinerShare, transfer: Transfer });
    expect((await renew(backend, given.session)).json).toEqual({ error: "unauthenticated" });
  });

  it("refuses a person taken off it the first link of a chain of devices, each to approve the next, so no chain starts", async () => {
    const { backend, dan } = await listedDan();
    await backend.restart({ allowedEmails: [Ana] });
    // Each device that gets in stores the head that adds it, then answers and approves the next with its own session and presence key. With neither the
    // start's end of a removed person's sessions nor the list's check at a pairing, each approval was taken and each claim gave a session, three links in all.
    const links: { readonly approval: number; readonly session: boolean }[] = [];
    let inside = { token: dan.user.token, device: PHONE, devices: [PHONE, LAPTOP] };
    for (const [index, next] of [deviceId(9), deviceId(10), deviceId(11)].entries()) {
      const name = `joiner ${index}`;
      const write = (request: Parameters<typeof appWrite>[3], role?: "biometric") =>
        backend.send(appWrite(backend, inside.token, inside.device, request, role === undefined ? {} : { role }));
      const pairing = await joinerMakes(backend, "device", name);
      await write(json("POST", `/v1/pairings/${pairing.id}/answer`, { share: b64(bytesOf(`${name} Yb`, 32)) }));
      await joinerSend(backend, "POST", `/v1/pairings/${pairing.id}/offer`, offerOf(backend, pairing, name));
      const approval = await write(json("POST", `/v1/pairings/${pairing.id}/approval`, { transfer: Transfer, device: next }), "biometric");
      const session = (await poll(backend, pairing)).json?.session as { readonly backendToken: string } | undefined;
      links.push({ approval: approval.status, session: session !== undefined });
      if (session === undefined) {
        break;
      }
      const devices = [...inside.devices, next];
      expect((await postHead(backend, session.backendToken, fakeHead({ seq: index + 1, devices }))).status).toBe(200);
      inside = { token: session.backendToken, device: next, devices };
    }
    expect(links).toEqual([{ approval: 401, session: false }]);
  });

  it("lets a person still on it add a device across the same restart, and gives the device a session that renews", async () => {
    const { backend } = await started({ deployment: "standalone", allowedEmails: [Ana, Dan] });
    await pairsAcross(backend, () => backend.restart({ allowedEmails: [Ana] }));
  });

  it.each(["staging", "production"] as const)(
    "on %s, which has no list, lets anyone signed in add a device before and after a restart, and gives it a session that renews",
    async (deployment) => {
      const { backend } = await started({ deployment });
      await pairsAcross(backend, () => backend.restart());
    },
  );
});

describe("a deployment with no list", () => {
  it("passes the pairing routes none, and its check at an approval or a claim asks the database nothing", async () => {
    expect(listedAddresses(undefined)).toBeUndefined();
    // A database that keeps every statement it is asked, so a check that reached it shows.
    const asked: unknown[] = [];
    const db = {
      query: (...args: unknown[]) => {
        asked.push(args);
        return Promise.resolve({ rowCount: 0, rows: [] });
      },
    } as unknown as Pick<pg.Pool, "query">;
    const session = new Uint8Array(16);
    // As `pairings.ts` calls it: the approval with its session, the first claim with none, a later poll with the claim's.
    const calls = [{ user: "dev-me", session }, { user: "dev-me" }, { user: "dev-me", session }];
    const answers: boolean[] = [];
    for (const met of calls) {
      answers.push(await unlistedAtPairing(db, met, 1, undefined));
    }
    expect([answers, asked]).toEqual([[false, false, false], []]);
    // With a list the same call does ask, so the stand-in would have shown one asked above.
    expect(await unlistedAtPairing(db, { user: "dev-me", session }, 1, ["ana@example.com"])).toBe(false);
    expect(asked).toHaveLength(1);
  });
});
