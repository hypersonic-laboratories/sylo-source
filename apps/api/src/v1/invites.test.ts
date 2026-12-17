// Rules 186 to 188 against the real backend, with the fake core's heads and proofs (and the real core's hash of a lookup key, checked against the
// people spec's vectors): an invite is single use, runs out after 7 days, can be cancelled, is limited to 5 on an account's first day and 30 a UTC
// day after with 20 open, and is kept as the hash of its lookup key alone. No secret, lookup key or MAC key is stored or taken, a link whose
// inviter was edited matches nothing, and a block either way, a restricted inviter or one below the terms makes an invite open for no one, with
// the one answer every other reason gets. Nothing here reads the loop mode: lab is the same (the people spec, rule 20).
import { readFileSync } from "node:fs";
import { INVITE_LIMITS } from "@sylo/protocol/api/routes";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { parseVectorFile, vectorFilePath } from "@sylo/vectors/vectors";
import { afterEach, describe, expect, it } from "vitest";
import { START, startBackend, type TestBackend } from "../test/backend.ts";
import { realCore } from "../test/core.ts";
import { editedRedemption, inviteKeys, lookupOf, type MadeInvite, makeInvite } from "../test/invites.ts";
import { act, giveLine, type Person, person, personReport, read, renewed, report, review, write } from "../test/people.ts";
import { USER_TABLES } from "./deletion.ts";
import { sweepInvites } from "./invites.ts";

const backends: TestBackend[] = [];
afterEach(async () => {
  await Promise.all(backends.splice(0).map((backend) => backend.close()));
});

const MULTIPLAYER = "2026-11-01";
const DAY_MS = 86_400_000;
const INVALID = [404, { error: "invite_invalid" }];

async function started(options: Parameters<typeof startBackend>[0] = {}): Promise<TestBackend> {
  const backend = await startBackend({ devNames: ["dev-a", "dev-b", "dev-c", "dev-d"], multiplayerTerms: MULTIPLAYER, ...options });
  backends.push(backend);
  return backend;
}

/** A person who accepted the multiplayer terms, as the app records them (rule 185), with a line (rule 209), which the invite routes need from 1.76. */
async function agreed(backend: TestBackend, name: string): Promise<Person> {
  const who = await person(backend, name);
  expect((await write(backend, who, "PUT", "/v1/terms", { version: MULTIPLAYER })).status).toBe(200);
  await giveLine(backend, who);
  return who;
}

/** Makes an invite of `inviter`'s at the backend, and answers it with the backend's answer. */
async function invite(backend: TestBackend, inviter: Person): Promise<MadeInvite & { readonly answer: Record<string, unknown> | undefined }> {
  const made = makeInvite(inviter.account);
  const answer = await write(backend, inviter, "POST", "/v1/invites", made.body);
  expect(answer.status).toBe(200);
  return { ...made, answer: answer.json };
}

/** Moves the clock to `at`, renewing `who`'s session at most 29 days apart on the way, as a device in use does, and answers them renewed. */
async function until(backend: TestBackend, who: Person, at: number): Promise<Person> {
  let renewedWho = who;
  while (backend.clock.now < at) {
    backend.clock.now = Math.min(at, backend.clock.now + 29 * DAY_MS);
    renewedWho = await renewed(backend, renewedWho);
  }
  return renewedWho;
}

function redeem(backend: TestBackend, redeemer: Person, made: Pick<MadeInvite, "path">, body: unknown) {
  return write(backend, redeemer, "POST", `/v1/invites/${made.path}/redemption`, body);
}

const statusOf = async (answer: Promise<{ readonly status: number; readonly json: Record<string, unknown> | undefined }>) => {
  const { status, json } = await answer;
  return [status, json];
};

/** Every byte string of an invite's row, as stored. */
async function rowBytes(backend: TestBackend, id: Uint8Array): Promise<Uint8Array[]> {
  const { rows } = await backend.pool.query("SELECT * FROM api.invites WHERE id = $1", [id]);
  return Object.values(rows[0] ?? {}).filter((value): value is Uint8Array => value instanceof Uint8Array);
}

/** Whether `needle` appears anywhere in `haystack`. */
const holds = (haystack: Uint8Array, needle: Uint8Array) => Buffer.from(haystack).includes(Buffer.from(needle));

describe("an invite's lookup is a hash of its lookup key alone (the people spec, rule 25)", () => {
  const people = parseVectorFile(readFileSync(new URL(vectorFilePath("people", 1), new URL("../../../../", import.meta.url)), "utf8"), "people", 1);
  const keyCases = people.cases.filter((vector) => vector.operation === "invite_keys" && !("error" in vector));

  it("the reference these tests derive invites with gives the people spec's vectors, the edited inviter's among them", () => {
    expect(keyCases.map((vector) => vector.id)).toEqual(expect.arrayContaining(["keys-person", "keys-edited-inviter"]));
    for (const vector of keyCases) {
      if ("error" in vector) {
        continue;
      }
      const keys = inviteKeys(vector.inputs.bytes("secret"), vector.inputs.bytes("inviter"), vector.inputs.bytes("invite"));
      expect([keys.lookupKey, keys.lookup, keys.macKey], vector.id).toEqual([
        vector.expected.bytes("lookup_key"),
        vector.expected.bytes("lookup"),
        vector.expected.bytes("mac_key"),
      ]);
    }
  });

  it("the backend's real core hashes each vector's lookup key to its lookup, as the fake core does", async () => {
    const core = await realCore();
    for (const vector of keyCases) {
      if ("error" in vector) {
        continue;
      }
      const lookupKey = vector.expected.bytes("lookup_key");
      expect(core.inviteLookup(lookupKey), vector.id).toEqual(vector.expected.bytes("lookup"));
      expect(lookupOf(lookupKey), vector.id).toEqual(vector.expected.bytes("lookup"));
    }
  });
});

describe("post_invite (rule 186)", () => {
  it("stores the id, kind and lookup, runs out 7 days after it was made, and answers a retry of the same invite as stored", async () => {
    const backend = await started();
    const ana = await agreed(backend, "dev-a");
    const made = makeInvite(ana.account);
    const first = await write(backend, ana, "POST", "/v1/invites", made.body);
    const expected = { id: made.path, kind: "person", made: START, expires: START + 7 * DAY_MS };
    expect([first.status, first.json]).toEqual([200, expected]);
    backend.clock.now += 1000;
    expect(await statusOf(write(backend, ana, "POST", "/v1/invites", made.body))).toEqual([200, expected]);
    const { rows } = await backend.pool.query("SELECT kind, lookup, made, expires, used_by, used, cancelled FROM api.invites WHERE id = $1", [made.id]);
    expect(rows.map((row) => ({ ...row, lookup: new Uint8Array(row.lookup) }))).toEqual([
      { kind: "person", lookup: made.lookup, made: START, expires: START + 604_800_000, used_by: null, used: null, cancelled: null },
    ]);
  });

  it("refuses an id kept for another invite, another user's or this user's with another lookup, and takes it again after 90 days", async () => {
    const backend = await started();
    const ana = await agreed(backend, "dev-a");
    const ben = await agreed(backend, "dev-b");
    const made = await invite(backend, ana);
    expect(await statusOf(write(backend, ben, "POST", "/v1/invites", made.body))).toEqual([409, { error: "invite_taken" }]);
    const other = makeInvite(ana.account);
    expect(await statusOf(write(backend, ana, "POST", "/v1/invites", { ...made.body, lookup: other.body.lookup }))).toEqual([409, { error: "invite_taken" }]);
    const later = await write(backend, await until(backend, ben, START + INVITE_LIMITS.keptMs), "POST", "/v1/invites", made.body);
    expect([later.status, later.json?.made]).toEqual([200, backend.clock.now]);
  });

  it("takes nothing but the id, the kind person, the lookup and the card's box: no secret, lookup key or MAC key reaches the backend", async () => {
    const backend = await started();
    const ana = await agreed(backend, "dev-a");
    const made = makeInvite(ana.account);
    for (const extra of [
      { secret: encodeBase64url(made.secret) },
      { lookup_key: made.redemption.lookup_key },
      { mac_key: encodeBase64url(made.macKey) },
      { mac: encodeBase64url(made.macKey) },
    ]) {
      expect(await statusOf(write(backend, ana, "POST", "/v1/invites", { ...made.body, ...extra })), Object.keys(extra)[0]).toEqual([
        400,
        { error: "invalid_request" },
      ]);
    }
    for (const body of [
      { ...made.body, kind: "group" },
      { ...made.body, id: encodeBase64url(new Uint8Array(15)) },
      { ...made.body, lookup: made.path },
      { id: made.body.id, kind: made.body.kind, lookup: made.body.lookup },
      { ...made.body, card: "" },
    ]) {
      expect(await statusOf(write(backend, ana, "POST", "/v1/invites", body))).toEqual([400, { error: "invalid_request" }]);
    }
    const unproven = await backend.send({
      method: "POST",
      target: "/v1/invites",
      headers: [["authorization", `Bearer ${ana.token}`]],
      body: JSON.stringify(made.body),
    });
    expect([unproven.status, unproven.json]).toEqual([401, { error: "proof_required" }]);
    expect((await backend.pool.query("SELECT count(*)::int AS n FROM api.invites")).rows[0]?.n).toBe(0);
  });

  it("refuses a restricted inviter first, then one with no terms, older terms, or in a deployment that names no version", async () => {
    // A deployment that names no multiplayer terms version.
    const plain = await startBackend({ devNames: ["dev-c"] });
    backends.push(plain);
    const cy = await person(plain, "dev-c");
    // put_terms caps a version at the day it is now where the deployment names none (#4353): a record from before START.
    expect((await write(plain, cy, "PUT", "/v1/terms", { version: "2026-10-01" })).status).toBe(200);
    expect(await statusOf(write(plain, cy, "POST", "/v1/invites", makeInvite(cy.account).body))).toEqual([403, { error: "terms_required" }]);
    const backend = await started();
    const ana = await agreed(backend, "dev-a");
    const ben = await person(backend, "dev-b");
    expect(await statusOf(write(backend, ben, "POST", "/v1/invites", makeInvite(ben.account).body))).toEqual([403, { error: "terms_required" }]);
    expect((await write(backend, ben, "PUT", "/v1/terms", { version: "2026-10-31" })).status).toBe(200);
    expect(await statusOf(write(backend, ben, "POST", "/v1/invites", makeInvite(ben.account).body))).toEqual([403, { error: "terms_required" }]);
    const reported = await report(backend, ana, personReport(ben));
    expect((await act(backend, String(reported.json?.id), "restrict", "spam")).status).toBe(200);
    expect(await statusOf(write(backend, ben, "POST", "/v1/invites", makeInvite(ben.account).body))).toEqual([403, { error: "restricted" }]);
  });
});

describe("the limits (rule 186; the same in lab)", () => {
  it("makes 5 on the account's first day, cancelled ones counted, then 30 in a UTC day", async () => {
    const backend = await started();
    let ana = await agreed(backend, "dev-a");
    for (let made = 0; made < 5; made += 1) {
      const one = await invite(backend, ana);
      expect((await write(backend, ana, "DELETE", `/v1/invites/${one.path}`)).status).toBe(200);
    }
    expect(await statusOf(write(backend, ana, "POST", "/v1/invites", makeInvite(ana.account).body))).toEqual([429, { error: "rate_limited" }]);
    // The account began at START: a day later its first day is over, and the UTC day's 30 count from midnight.
    backend.clock.now = START + DAY_MS;
    ana = await renewed(backend, ana);
    for (let made = 0; made < 30; made += 1) {
      const one = await invite(backend, ana);
      expect((await write(backend, ana, "DELETE", `/v1/invites/${one.path}`)).status).toBe(200);
    }
    expect(await statusOf(write(backend, ana, "POST", "/v1/invites", makeInvite(ana.account).body))).toEqual([429, { error: "rate_limited" }]);
    backend.clock.now = Date.UTC(2026, 9, 10);
    ana = await renewed(backend, ana);
    expect((await write(backend, ana, "POST", "/v1/invites", makeInvite(ana.account).body)).status).toBe(200);
  });

  it("holds the user's row, so invites sent at once can't pass the first day's 5 together", async () => {
    const backend = await started();
    const ana = await agreed(backend, "dev-a");
    const answers = await Promise.all(Array.from({ length: 8 }, () => write(backend, ana, "POST", "/v1/invites", makeInvite(ana.account).body)));
    expect(answers.map((answer) => answer.status).sort()).toEqual([200, 200, 200, 200, 200, 429, 429, 429]);
  });

  it("holds 20 open: neither used, cancelled nor past its 7 days", async () => {
    const backend = await started();
    let ana = await agreed(backend, "dev-a");
    const ben = await agreed(backend, "dev-b");
    backend.clock.now = START + DAY_MS;
    ana = await renewed(backend, ana);
    const open: MadeInvite[] = [];
    for (let made = 0; made < 20; made += 1) {
      open.push(await invite(backend, ana));
    }
    expect(await statusOf(write(backend, ana, "POST", "/v1/invites", makeInvite(ana.account).body))).toEqual([409, { error: "too_many_invites" }]);
    expect((await write(backend, ana, "DELETE", `/v1/invites/${open[0]?.path}`)).status).toBe(200);
    expect((await write(backend, ana, "POST", "/v1/invites", makeInvite(ana.account).body)).status).toBe(200);
    const used = open[1] as MadeInvite;
    expect((await redeem(backend, await renewed(backend, ben), used, used.redemption)).status).toBe(200);
    expect((await write(backend, ana, "POST", "/v1/invites", makeInvite(ana.account).body)).status).toBe(200);
    expect(await statusOf(write(backend, ana, "POST", "/v1/invites", makeInvite(ana.account).body))).toEqual([409, { error: "too_many_invites" }]);
    backend.clock.now += 7 * DAY_MS + 1;
    ana = await renewed(backend, ana);
    expect((await write(backend, ana, "POST", "/v1/invites", makeInvite(ana.account).body)).status).toBe(200);
  });
});

describe("post_redemption (rule 188)", () => {
  it("is single use: the redeemer gets the inviter and the kind, a retry the same answer, and anyone after the one refusal", async () => {
    const backend = await started();
    const ana = await agreed(backend, "dev-a");
    const ben = await agreed(backend, "dev-b");
    const cy = await agreed(backend, "dev-c");
    const made = await invite(backend, ana);
    backend.clock.now += 5000;
    const expected = { id: made.path, kind: "person", inviter: ana.id, used: START + 5000 };
    expect(await statusOf(redeem(backend, ben, made, made.redemption))).toEqual([200, expected]);
    backend.clock.now += 5000;
    expect(await statusOf(redeem(backend, ben, made, made.redemption))).toEqual([200, expected]);
    expect(await statusOf(redeem(backend, cy, made, made.redemption))).toEqual(INVALID);
    const { rows } = await backend.pool.query("SELECT used_by, used FROM api.invites WHERE id = $1", [made.id]);
    expect(rows.map((row) => [new Uint8Array(row.used_by), row.used])).toEqual([[ben.account, START + 5000]]);
  });

  it("runs out 7 days after it was made", async () => {
    const backend = await started();
    const ana = await agreed(backend, "dev-a");
    const ben = await agreed(backend, "dev-b");
    const first = await invite(backend, ana);
    const second = await invite(backend, ana);
    backend.clock.now = START + 7 * DAY_MS;
    expect((await redeem(backend, await renewed(backend, ben), first, first.redemption)).status).toBe(200);
    backend.clock.now += 1;
    expect(await statusOf(redeem(backend, await renewed(backend, ben), second, second.redemption))).toEqual(INVALID);
  });

  it("opens for no one once cancelled; a cancel of another's invite, or of a used one, answers {} and changes nothing", async () => {
    const backend = await started();
    const ana = await agreed(backend, "dev-a");
    const ben = await agreed(backend, "dev-b");
    const made = await invite(backend, ana);
    const used = await invite(backend, ana);
    expect(await statusOf(write(backend, ben, "DELETE", `/v1/invites/${made.path}`))).toEqual([200, {}]);
    expect((await redeem(backend, ben, used, used.redemption)).status).toBe(200);
    expect(await statusOf(write(backend, ana, "DELETE", `/v1/invites/${used.path}`))).toEqual([200, {}]);
    backend.clock.now += 1000;
    for (let time = 0; time < 2; time += 1) {
      expect(await statusOf(write(backend, ana, "DELETE", `/v1/invites/${made.path}`))).toEqual([200, {}]);
    }
    expect(await statusOf(write(backend, ana, "DELETE", `/v1/invites/${encodeBase64url(new Uint8Array(16).fill(7))}`))).toEqual([200, {}]);
    expect(await statusOf(redeem(backend, ben, made, made.redemption))).toEqual(INVALID);
    const listed = (await read(backend, ana, "/v1/invites")).json?.invites as Record<string, unknown>[];
    expect(listed.find((one) => one.id === made.path)).toMatchObject({ cancelled: START + 1000 });
    expect(listed.find((one) => one.id === used.path)).toEqual({
      ...used.answer,
      used: START,
      used_by: ben.id,
      proof: used.redemption.proof,
      first: used.redemption.first,
    });
  });

  it("keeps only the lookup: a wrong lookup key matches nothing, and no row holds the secret, the lookup key or the MAC key, before or after", async () => {
    const backend = await started();
    const ana = await agreed(backend, "dev-a");
    const ben = await agreed(backend, "dev-b");
    const made = await invite(backend, ana);
    const secrets = [made.secret, made.lookupKey, made.macKey];
    const check = async () => {
      for (const stored of await rowBytes(backend, made.id)) {
        expect(secrets.some((secret) => holds(stored, secret))).toBe(false);
      }
    };
    await check();
    expect(await statusOf(redeem(backend, ben, made, { ...made.redemption, lookup_key: encodeBase64url(made.lookup) }))).toEqual(INVALID);
    expect(await statusOf(redeem(backend, ben, made, { ...made.redemption, lookup_key: encodeBase64url(made.macKey) }))).toEqual(INVALID);
    expect((await redeem(backend, ben, made, made.redemption)).status).toBe(200);
    await check();
    // The id, the lookup, the inviter's card box, and from the redemption the redeemer's account, the join proof and the first id.
    expect((await rowBytes(backend, made.id)).map((bytes) => bytes.length).sort((a, b) => a - b)).toEqual([16, 32, 32, 32, 32, 96]);
  });

  it("takes its four members alone: the MAC key or the secret never reach the backend, and no log line holds the invite, a proof, a first id or a box", async () => {
    const backend = await started();
    const ana = await agreed(backend, "dev-a");
    const ben = await agreed(backend, "dev-b");
    const made = await invite(backend, ana);
    for (const extra of [{ mac_key: encodeBase64url(made.macKey) }, { mac: encodeBase64url(made.macKey) }, { secret: encodeBase64url(made.secret) }]) {
      expect(await statusOf(redeem(backend, ben, made, { ...made.redemption, ...extra })), Object.keys(extra)[0]).toEqual([400, { error: "invalid_request" }]);
    }
    expect(await statusOf(redeem(backend, ben, made, { lookup_key: made.redemption.lookup_key }))).toEqual([400, { error: "invalid_request" }]);
    expect(await statusOf(redeem(backend, ben, made, { mac: encodeBase64url(made.macKey) }))).toEqual([400, { error: "invalid_request" }]);
    expect((await redeem(backend, ben, made, made.redemption)).status).toBe(200);
    expect((await read(backend, ana, "/v1/invites")).status).toBe(200);
    expect((await read(backend, ana, "/v1/contacts")).status).toBe(200);
    const logs = JSON.stringify(backend.logged);
    for (const text of [
      made.path,
      made.body.lookup,
      made.body.card,
      made.redemption.lookup_key,
      made.redemption.proof,
      made.redemption.first,
      made.redemption.card,
      ana.id,
      ben.id,
      encodeBase64url(made.macKey),
      encodeBase64url(made.secret),
    ]) {
      expect(logs.includes(text), text).toBe(false);
    }
  });

  it("refuses a link whose inviter was edited: its lookup key matches nothing, and the real link still opens", async () => {
    const backend = await started();
    const ana = await agreed(backend, "dev-a");
    const ben = await agreed(backend, "dev-b");
    const cy = await agreed(backend, "dev-c");
    const made = await invite(backend, ana);
    const edited = editedRedemption(made, cy.account);
    expect(edited.lookup_key).not.toBe(made.redemption.lookup_key);
    expect(await statusOf(redeem(backend, ben, made, edited))).toEqual(INVALID);
    expect(await statusOf(redeem(backend, ben, made, editedRedemption(made, ben.account)))).toEqual(INVALID);
    expect(await statusOf(redeem(backend, ben, made, made.redemption))).toEqual([200, { id: made.path, kind: "person", inviter: ana.id, used: START }]);
  });

  it("keeps the join proof and first id with the invite and answers them in list_invites, and never the invite's card", async () => {
    const backend = await started();
    const ana = await agreed(backend, "dev-a");
    const ben = await agreed(backend, "dev-b");
    const made = await invite(backend, ana);
    expect((await redeem(backend, ben, made, made.redemption)).status).toBe(200);
    const listed = (await read(backend, ana, "/v1/invites")).json?.invites as Record<string, unknown>[];
    expect(listed).toEqual([{ ...made.answer, used: START, used_by: ben.id, proof: made.redemption.proof, first: made.redemption.first }]);
    expect(JSON.stringify(listed).includes(made.body.card)).toBe(false);
  });

  it("refuses a blocked inviter's invite, a block either way round, with the answer an unknown invite gets, and opens once it is removed", async () => {
    const backend = await started();
    const ana = await agreed(backend, "dev-a");
    const ben = await agreed(backend, "dev-b");
    const made = await invite(backend, ana);
    const unknown = makeInvite(ana.account);
    const refusedUnknown = await statusOf(redeem(backend, ben, unknown, unknown.redemption));
    expect(refusedUnknown).toEqual(INVALID);
    expect((await write(backend, ben, "PUT", `/v1/blocks/${ana.id}`)).status).toBe(200);
    expect(await statusOf(redeem(backend, ben, made, made.redemption))).toEqual(refusedUnknown);
    expect((await write(backend, ben, "DELETE", `/v1/blocks/${ana.id}`)).status).toBe(200);
    expect((await write(backend, ana, "PUT", `/v1/blocks/${ben.id}`)).status).toBe(200);
    expect(await statusOf(redeem(backend, ben, made, made.redemption))).toEqual(refusedUnknown);
    expect((await write(backend, ana, "DELETE", `/v1/blocks/${ben.id}`)).status).toBe(200);
    expect((await redeem(backend, ben, made, made.redemption)).status).toBe(200);
  });

  it("opens for no one once its inviter is restricted, until a reviewer lifts it, with the same answer", async () => {
    const backend = await started();
    const ana = await agreed(backend, "dev-a");
    const ben = await agreed(backend, "dev-b");
    const cy = await agreed(backend, "dev-c");
    const made = await invite(backend, ana);
    const reported = await report(backend, cy, personReport(ana));
    expect((await act(backend, String(reported.json?.id), "restrict", "spam")).status).toBe(200);
    expect(await statusOf(redeem(backend, ben, made, made.redemption))).toEqual(INVALID);
    const lift = await review(backend, "POST", `/v1/ops/restrictions/${ana.id}/lift`, { reviewer: "reviewer@example.com", note: "Appeal upheld." });
    expect(lift.status).toBe(200);
    expect((await redeem(backend, ben, made, made.redemption)).status).toBe(200);
  });

  it("refuses a restricted redeemer, then one below the terms, then the inviter's own redemption, before anything of the invite", async () => {
    const backend = await started();
    const ana = await agreed(backend, "dev-a");
    const ben = await person(backend, "dev-b");
    const cy = await agreed(backend, "dev-c");
    const made = await invite(backend, ana);
    expect(await statusOf(redeem(backend, ben, made, made.redemption))).toEqual([403, { error: "terms_required" }]);
    expect(await statusOf(redeem(backend, ben, makeInvite(ana.account), made.redemption))).toEqual([403, { error: "terms_required" }]);
    expect(await statusOf(redeem(backend, ana, made, made.redemption))).toEqual([400, { error: "own_account" }]);
    const reported = await report(backend, ana, personReport(cy));
    expect((await act(backend, String(reported.json?.id), "restrict", "spam")).status).toBe(200);
    expect(await statusOf(redeem(backend, cy, made, made.redemption))).toEqual([403, { error: "restricted" }]);
    expect((await backend.pool.query("SELECT used FROM api.invites WHERE id = $1", [made.id])).rows).toEqual([{ used: null }]);
  });
});

describe("list_invites and what is kept (rules 186 and 187; the people spec, rule 16)", () => {
  it("answers the user's own kept invites newest first, in pages, and no one else's", async () => {
    const backend = await started();
    const ana = await agreed(backend, "dev-a");
    const ben = await agreed(backend, "dev-b");
    const made: MadeInvite[] = [];
    for (let index = 0; index < 3; index += 1) {
      made.push(await invite(backend, ana));
      backend.clock.now += 1000;
    }
    const ids = made.map((one) => one.path).reverse();
    const first = await read(backend, ana, "/v1/invites?limit=2");
    expect(first.json).toEqual({
      invites: [
        { id: ids[0], kind: "person", made: START + 2000, expires: START + 2000 + 7 * DAY_MS },
        { id: ids[1], kind: "person", made: START + 1000, expires: START + 1000 + 7 * DAY_MS },
      ],
      next: ids[1],
    });
    const second = await read(backend, ana, `/v1/invites?after=${ids[1]}&limit=2`);
    expect(second.json).toEqual({ invites: [{ id: ids[2], kind: "person", made: START, expires: START + 7 * DAY_MS }] });
    expect((await read(backend, ben, "/v1/invites")).json).toEqual({ invites: [] });
    expect((await read(backend, ben, `/v1/invites?after=${ids[0]}`)).json).toEqual({ invites: [] });
    for (const query of ["limit=0", "limit=101", "after=x"]) {
      expect((await read(backend, ana, `/v1/invites?${query}`)).json, query).toEqual({ error: "invalid_request" });
    }
  });

  it("keeps an invite 90 days from when it was made, then the sweep deletes it, and the inviter's purge takes their invites", async () => {
    const backend = await started();
    const ana = await agreed(backend, "dev-a");
    const made = await invite(backend, ana);
    expect(await sweepInvites(backend.pool, START + INVITE_LIMITS.keptMs - 1)).toBe(0);
    expect((await read(backend, await until(backend, ana, START + INVITE_LIMITS.keptMs), "/v1/invites")).json).toEqual({ invites: [] });
    expect(await sweepInvites(backend.pool, backend.clock.now)).toBe(1);
    expect(await rowBytes(backend, made.id)).toEqual([]);
    expect(USER_TABLES).toContain("invites");
  });
});
