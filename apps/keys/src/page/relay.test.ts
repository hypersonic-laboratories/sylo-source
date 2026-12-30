// The relay's read of its own account's newest talk card (backend API rules 148, 204 and 237): the one route and query it asks, with the session's
// backend token and no proof, and what it takes from the answer: the card's bytes, null for none, and nothing from a record of another account.

import { encodeBase64url } from "@sylo/protocol/base64url";
import { describe, expect, it } from "vitest";
import { httpRelay } from "./relay.ts";

const API = "https://api.example.com";
const ACCOUNT = new Uint8Array(32).fill(7);
const OWN = encodeBase64url(ACCOUNT);
const CARD = new TextEncoder().encode("the account's newest talk card");

function relayAnswering(status: number, json: unknown) {
  const sent: { url: string; init: RequestInit }[] = [];
  const relay = httpRelay({
    api: API,
    edge: "https://edge.example.com",
    fetch: (url, init) => {
      sent.push({ url, init });
      return Promise.resolve(new Response(JSON.stringify(json), { status, headers: { "content-type": "application/json" } }));
    },
  });
  return { relay, sent };
}

describe("the read of its own account's talk card", () => {
  it("asks get_person for its own account past every line, with the backend token and no proof, and answers the card's bytes", async () => {
    const { relay, sent } = relayAnswering(200, { account: OWN, first: "AAAA", line: [], talk: encodeBase64url(CARD), talk_at: 5 });
    expect(await relay.getOwnTalkCard("backend-1", ACCOUNT)).toEqual({ ok: true, value: CARD });
    expect(sent.map(({ url, init }) => [url, init.method, init.headers])).toEqual([
      [`${API}/v1/people/${OWN}?n=4294967295`, "GET", { authorization: "Bearer backend-1" }],
    ]);
  });

  it("answers null for an account with no talk card, and unexpected for a record of another account", async () => {
    expect(await relayAnswering(200, { account: OWN }).relay.getOwnTalkCard("backend-1", ACCOUNT)).toEqual({ ok: true, value: null });
    const other = { account: encodeBase64url(new Uint8Array(32).fill(8)), talk: encodeBase64url(CARD) };
    expect(await relayAnswering(200, other).relay.getOwnTalkCard("backend-1", ACCOUNT)).toEqual({ ok: false, code: "unexpected" });
  });

  it("answers the backend's refusal by its code", async () => {
    const refused = { error: "proof_refused", detail: "wrong_device" };
    expect(await relayAnswering(400, refused).relay.getOwnTalkCard("backend-1", ACCOUNT)).toEqual({ ok: false, code: "wrong_device" });
  });
});
