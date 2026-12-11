import { describe, expect, it } from "vitest";
import { BOX_RELAY_TTL_S, hasRelayKey, mintRelay, type RelayFetch, revokeRelay, VIEWER_RELAY_TTL_S } from "./relay.ts";

const KEY = { TURN_KEY_ID: "turn-key-of-the-tests", TURN_KEY_API_TOKEN: "turn-api-token-of-the-tests" };

interface Sent {
  readonly url: string;
  readonly init: RequestInit;
}

function answering(status: number, body?: unknown): { readonly send: RelayFetch; readonly sent: Sent[] } {
  const sent: Sent[] = [];
  return {
    sent,
    send: async (url, init) => {
      sent.push({ url, init });
      return body === undefined ? new Response(null, { status }) : Response.json(body, { status });
    },
  };
}

/** One of the relay's public addresses, as Cloudflare's answer lists them. */
function at(scheme: "turn" | "turns", port: number, transport: "udp" | "tcp"): string {
  return `${scheme}:turn.cloudflare.com:${port}?transport=${transport}`;
}

const ICE_SERVERS = {
  iceServers: [
    { urls: ["stun:stun.cloudflare.com:3478", "stun:stun.cloudflare.com:53"] },
    {
      urls: [at("turn", 3478, "tcp"), at("turns", 5349, "tcp"), at("turn", 3478, "udp"), at("turn", 53, "udp"), at("turn", 80, "tcp"), at("turns", 443, "tcp")],
      username: "a1b2c3",
      credential: "d4e5f6",
    },
  ],
};

describe("a relay credential", () => {
  it("is minted from the TURN key for the box, over UDP on 3478 and over TLS on 443, to last while views are open", async () => {
    const { send, sent } = answering(201, ICE_SERVERS);
    const relay = await mintRelay(KEY, "box", send);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.url).toBe(`https://rtc.live.cloudflare.com/v1/turn/keys/${KEY.TURN_KEY_ID}/credentials/generate-ice-servers`);
    expect(sent[0]?.init.method).toBe("POST");
    expect(new Headers(sent[0]?.init.headers).get("authorization")).toBe(`Bearer ${KEY.TURN_KEY_API_TOKEN}`);
    expect(JSON.parse(String(sent[0]?.init.body))).toEqual({ ttl: BOX_RELAY_TTL_S });
    expect(BOX_RELAY_TTL_S).toBeLessThanOrEqual(48 * 60 * 60);
    expect(relay).toEqual({ urls: [at("turn", 3478, "udp"), at("turns", 443, "tcp")], username: "a1b2c3", credential: "d4e5f6" });
  });

  it("is minted for a viewer for two hours at most, with TURN addresses alone: one over UDP, TLS on 443 and TCP first", async () => {
    const { send, sent } = answering(201, ICE_SERVERS);
    const relay = await mintRelay(KEY, "viewer", send);
    expect(JSON.parse(String(sent[0]?.init.body))).toEqual({ ttl: VIEWER_RELAY_TTL_S });
    expect(VIEWER_RELAY_TTL_S).toBe(2 * 60 * 60);
    expect(relay).toEqual({
      urls: [at("turn", 3478, "udp"), at("turns", 443, "tcp"), at("turn", 3478, "tcp"), at("turns", 5349, "tcp")],
      username: "a1b2c3",
      credential: "d4e5f6",
    });
  });

  it("reads the older single-object answer too", async () => {
    const { send } = answering(200, { iceServers: { urls: ["turn:turn.cloudflare.com:3478"], username: "u1", credential: "c1" } });
    expect(await mintRelay(KEY, "viewer", send)).toEqual({ urls: ["turn:turn.cloudflare.com:3478"], username: "u1", credential: "c1" });
  });

  it("is none without both of the key's secrets, and asks nothing", async () => {
    const { send, sent } = answering(201, ICE_SERVERS);
    expect(await mintRelay({}, "box", send)).toBeUndefined();
    expect(await mintRelay({ TURN_KEY_ID: KEY.TURN_KEY_ID }, "viewer", send)).toBeUndefined();
    expect(await mintRelay({ ...KEY, TURN_KEY_ID: "../../other" }, "box", send)).toBeUndefined();
    expect(sent).toEqual([]);
    expect(hasRelayKey(KEY)).toBe(true);
    expect(hasRelayKey({})).toBe(false);
  });

  it("fails when the key is refused or answers no credential or no TURN address, naming neither the key nor a credential", async () => {
    await expect(mintRelay(KEY, "box", answering(401).send)).rejects.toThrow("the TURN key answered 401");
    const stunOnly = { iceServers: [{ urls: ["stun:stun.cloudflare.com:3478"] }] };
    await expect(mintRelay(KEY, "box", answering(201, stunOnly).send)).rejects.toThrow("no credential");
    const noTurn = { iceServers: [{ urls: ["stun:stun.cloudflare.com:3478"], username: "u1", credential: "c1" }] };
    await expect(mintRelay(KEY, "viewer", answering(201, noTurn).send)).rejects.toThrow("no TURN address");
  });

  it("is revoked by its username", async () => {
    const { send, sent } = answering(204);
    await revokeRelay(KEY, "a1b2c3", send);
    expect(sent[0]?.url).toBe(`https://rtc.live.cloudflare.com/v1/turn/keys/${KEY.TURN_KEY_ID}/credentials/a1b2c3/revoke`);
    expect(sent[0]?.init.method).toBe("POST");
    await expect(revokeRelay(KEY, "a1b2c3", answering(500).send)).rejects.toThrow("500");
    const none = answering(204);
    await revokeRelay(KEY, "../x", none.send);
    await revokeRelay({}, "a1b2c3", none.send);
    expect(none.sent).toEqual([]);
  });
});
