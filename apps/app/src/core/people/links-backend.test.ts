// The link routes as the app calls them (backend API 1.76, rules 186 to 188 and 229 to 233): each request's method, path, body and proof,
// and each answer read through the protocol's schemas, lists page by page and a look's line by `n`.
import { encodeBase64url } from "@sylo/protocol/base64url";
import { describe, expect, it } from "vitest";
import type { Call, Called } from "./backend.ts";
import { linkRoutesOver } from "./links-backend.ts";

const ID = encodeBase64url(new Uint8Array(16).fill(1));
const ID2 = encodeBase64url(new Uint8Array(16).fill(2));
const ACCOUNT = encodeBase64url(new Uint8Array(32).fill(3));
const B32 = encodeBase64url(new Uint8Array(32).fill(4));
const AT = Date.UTC(2026, 11, 16);

function caller(answers: ((request: Call) => unknown)[]): { calls: Call[]; call: (request: Call) => Promise<Called> } {
  const calls: Call[] = [];
  return {
    calls,
    call: async (request) => {
      calls.push(request);
      const answer = answers.shift();
      return answer === undefined ? { ok: false, reason: "network" } : { ok: true, json: answer(request) };
    },
  };
}

describe("the link routes", () => {
  it("posts an invite with its proof and never a secret, and reads the answer", async () => {
    const { calls, call } = caller([() => ({ id: ID, kind: "person", made: AT, expires: AT + 1 })]);
    const answer = await linkRoutesOver(call).postInvite({ id: new Uint8Array(16).fill(1), lookup: new Uint8Array(32), card: Uint8Array.of(1, 2) });
    expect(answer).toEqual({ ok: true, value: { made: AT, expires: AT + 1 } });
    expect(calls[0]).toMatchObject({ method: "POST", path: "/v1/invites", proof: true });
    expect(JSON.parse(calls[0]?.body ?? "{}")).toEqual({ id: ID, kind: "person", lookup: encodeBase64url(new Uint8Array(32)), card: "AQI" });
  });

  it("lists invites page by page, with a redemption's proof, first id and undo", async () => {
    const { calls, call } = caller([
      () => ({ invites: [{ id: ID, kind: "person", made: AT, expires: AT + 1 }], next: ID }),
      () => ({ invites: [{ id: ID2, kind: "person", made: AT, expires: AT + 1, used: AT, used_by: ACCOUNT, proof: B32, first: B32, undone: AT + 2 }] }),
    ]);
    const answer = await linkRoutesOver(call).listInvites();
    expect(answer).toEqual({
      ok: true,
      value: [
        { id: ID, made: AT, expires: AT + 1 },
        { id: ID2, made: AT, expires: AT + 1, used: AT, usedBy: ACCOUNT, proof: B32, first: B32, undone: AT + 2 },
      ],
    });
    expect(calls.map((each) => each.path)).toEqual(["/v1/invites", `/v1/invites?after=${ID}`]);
  });

  it("looks with no proof, reading a long line page by page with `n`", async () => {
    const statement = encodeBase64url(Uint8Array.of(9));
    const answer = (line: string[], more: boolean) => () => ({
      id: ID,
      kind: "person",
      inviter: ACCOUNT,
      expires: AT,
      card: "AQI",
      person: { first: statement, line, ...(more ? { more: true } : {}), card: "Uw" },
    });
    const { calls, call } = caller([answer([statement, statement], true), answer([statement], false)]);
    const peeked = await linkRoutesOver(call).peek(ID, new Uint8Array(32));
    expect(peeked.ok && peeked.value.person.line.length).toBe(3);
    expect(peeked.ok && peeked.value.card).toEqual(Uint8Array.of(1, 2));
    expect(calls.map((each) => [each.path, JSON.parse(each.body ?? "{}").n, each.proof])).toEqual([
      [`/v1/invites/${ID}/peek`, 0, undefined],
      [`/v1/invites/${ID}/peek`, 2, undefined],
    ]);
  });

  it("puts cards in one request and reads each entry's answer; reads boxes by the reader's counter", async () => {
    const { calls, call } = caller([
      () => ({
        cards: [
          { to: ACCOUNT, rev: 2 },
          { to: B32, code: "not_a_contact" },
        ],
      }),
      () => ({ cards: [{ from: ACCOUNT, rev: 2, card: "AQI", stored: AT, seq: 7 }], next: 7 }),
    ]);
    const routes = linkRoutesOver(call);
    const put = await routes.putCards([
      { to: ACCOUNT, rev: 2, card: Uint8Array.of(1) },
      { to: B32, rev: 2, card: Uint8Array.of(1) },
    ]);
    expect(put).toEqual({
      ok: true,
      value: [
        { to: ACCOUNT, rev: 2 },
        { to: B32, code: "not_a_contact" },
      ],
    });
    expect(calls[0]).toMatchObject({ method: "PUT", path: "/v1/contact-cards", proof: true });
    const read = await routes.listCards(5);
    expect(read).toEqual({ ok: true, value: { cards: [{ from: ACCOUNT, rev: 2, card: Uint8Array.of(1, 2), seq: 7 }], next: 7 } });
    expect(calls[1]?.path).toBe("/v1/contact-cards?after=5");
    expect(await routes.putCards([])).toEqual({ ok: false, reason: "refused", code: "invalid_request" });
  });

  it("redeems, undoes, deletes a row and lists rows and redemptions with the routes' own paths", async () => {
    const { calls, call } = caller([
      () => ({ id: ID, kind: "person", inviter: ACCOUNT, used: AT }),
      () => ({ id: ID, undone: AT }),
      () => ({}),
      () => ({ contacts: [{ account: ACCOUNT, made: AT }] }),
      () => ({ redemptions: [{ id: ID, inviter: ACCOUNT, used: AT, undone: AT }] }),
    ]);
    const routes = linkRoutesOver(call);
    const four = new Uint8Array(32);
    expect(await routes.redeem(ID, { lookupKey: four, proof: four, first: four, card: Uint8Array.of(1) })).toEqual({
      ok: true,
      value: { inviter: ACCOUNT, used: AT },
    });
    expect(await routes.undo(ID)).toEqual({ ok: true, value: { undone: AT } });
    expect(await routes.deleteContact(ACCOUNT)).toEqual({ ok: true, value: null });
    expect(await routes.listContacts()).toEqual({ ok: true, value: [{ account: ACCOUNT, made: AT }] });
    expect(await routes.listRedemptions()).toEqual({ ok: true, value: [{ id: ID, inviter: ACCOUNT, used: AT, undone: AT }] });
    expect(calls.map((each) => `${each.method} ${each.path} ${each.proof === true}`)).toEqual([
      `POST /v1/invites/${ID}/redemption true`,
      `POST /v1/invites/${ID}/undo true`,
      `DELETE /v1/contacts/${ACCOUNT} true`,
      "GET /v1/contacts false",
      "GET /v1/invites/redeemed false",
    ]);
    expect(Object.keys(JSON.parse(calls[0]?.body ?? "{}"))).toEqual(["lookup_key", "proof", "first", "card"]);
  });

  it("takes an answer that isn't the route's as no answer", async () => {
    const { call } = caller([() => ({ invites: "no" })]);
    expect(await linkRoutesOver(call).listInvites()).toEqual({ ok: false, reason: "network" });
  });
});
