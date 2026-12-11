// A call's End while the person's computer is away (the home spec, rule 63): it goes straight to the relay that runs the call, with a request
// proof this device signs for exactly that call, at the edge the chat connects to; with a channel open, or for a Sylo in the cloud, it goes as
// any End does, through the Sylo itself.
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { describe, expect, it } from "vitest";
import type { SocketLike } from "../chat/connection.ts";
import type { HomeDevice } from "./device.ts";
import { TicketShelf } from "./tickets.ts";
import { HomeReach } from "./transport.ts";

const ACCOUNT = new Uint8Array(32).fill(5);
const MAC = new Uint8Array(16).fill(1);

function device(home: Uint8Array | null, signed: string[]): HomeDevice {
  return {
    kind: "device",
    account: () => ACCOUNT,
    pinnedHome: () => home,
    pinnedHead: () => new Uint8Array(32),
    readHeads: async () => "same",
    checkTicket: () => ({ ok: false, code: "unused" }),
    startChannel: () => ({ ok: false, code: "unused" }),
    channelProof: async () => undefined,
    mailboxPut: () => undefined,
    stopProof: (target) => {
      signed.push(target);
      return new Uint8Array([7, 7, 7]);
    },
  };
}

function reach(home: Uint8Array | null, signed: string[], sent: { url: string; init: RequestInit }[]): HomeReach {
  const reached = new HomeReach({
    device: () => device(home, signed),
    tickets: new TicketShelf(),
    pending: () => [],
    minor: 200,
    newId: () => "id",
    fetch: async (url, init) => {
      sent.push({ url: String(url), init: init ?? {} });
      return Response.json({ outcome: "done" });
    },
  });
  // The chat's connection to the edge, which never opens here: no channel to the computer.
  reached.wrap(() => ({ readyState: 0, send: () => undefined, close: () => undefined }) as unknown as SocketLike)("wss://edge.example.com/connect", ["sylo"]);
  return reached;
}

describe("End while the computer is away (rule 63)", () => {
  it("goes to the relay at the chat's own edge, with a proof for that call alone", async () => {
    const signed: string[] = [];
    const sent: { url: string; init: RequestInit }[] = [];
    expect(await reach(MAC, signed, sent).stopWhileAway("call-1")).toBe("done");
    const target = `/home/${encodeBase64url(ACCOUNT)}/calls/call-1/end`;
    expect(signed).toEqual([target]);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.url).toBe(`https://edge.example.com${target}`);
    expect(sent[0]?.init.method).toBe("POST");
    expect(sent[0]?.init.body).toBeUndefined();
    const headers = new Headers(sent[0]?.init.headers);
    expect(decodeBase64url(headers.get("sylo-proof") ?? "")).toEqual(new Uint8Array([7, 7, 7]));
  });

  it("goes as any End for a Sylo in the cloud", async () => {
    const signed: string[] = [];
    const sent: { url: string; init: RequestInit }[] = [];
    expect(await reach(null, signed, sent).stopWhileAway("call-1")).toBe("away");
    expect(signed).toEqual([]);
    expect(sent).toEqual([]);
  });
});
