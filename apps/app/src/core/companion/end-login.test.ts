// "End it" for a web login (client protocol, rule 257; crypto objects spec, rules 97, 98 and 116): a cancel statement naming the grant, signed
// silently by this device and verified by your Sylo's chain, sent to the edge's cancel route with no credential as stopping a routine is, and
// kept to send again until the key-release Worker records it; nothing sent for a grant id that isn't one, or where this device can't sign.
import { SyloCrypto } from "@sylo/crypto";
import { loadModule } from "@sylo/crypto/node";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { describe, expect, it } from "vitest";
import { AppDevice } from "../device/app-device.ts";
import { memoryStore } from "../platform/device-store.ts";
import { routineDevice } from "../routines/routine-device.ts";
import { webLoginEnder } from "./end-login.ts";

const NOW = Date.UTC(2026, 9, 15, 12, 0, 0);
const cachedModule = await loadModule();
const crypto = async () => SyloCrypto.instantiate(cachedModule, { environment: "staging" });
const GRANT = new Uint8Array(32).fill(7);

/** A phone of the account, the edge's cancel route answering as `answer` says, and what reached it. */
async function phoneAndEdge(answer: () => Record<string, unknown>) {
  const device = await AppDevice.open(memoryStore(), "staging", { now: () => NOW, crypto });
  const sent: { readonly url: string; readonly headers: Record<string, string>; readonly cancel?: string }[] = [];
  const fetch = async (url: string, init: RequestInit): Promise<Response> => {
    const body = JSON.parse(String(init.body ?? "{}")) as { readonly cancel?: string };
    sent.push({ url, headers: init.headers as Record<string, string>, ...(body.cancel === undefined ? {} : { cancel: body.cancel }) });
    return Response.json(answer());
  };
  const target = {
    origin: "https://api.example.com",
    backendToken: async () => "t".repeat(40),
    edgeOrigin: "https://edge.example.com",
    recipient: undefined,
    store: memoryStore(),
    fetch,
    now: () => NOW,
  };
  return { device, sent, cancels: routineDevice(async () => device, target) };
}

describe("ending a web login from a full device", () => {
  it("sends a cancel naming the grant, signed by this device's background key, which your Sylo's chain verifies", async () => {
    const { device, sent, cancels } = await phoneAndEdge(() => ({ sylo: { cancel: "recorded" }, keyrelease: { cancel: "recorded" } }));
    expect(await webLoginEnder(cancels).end(encodeBase64url(GRANT))).toBe("ended");
    expect(sent).toHaveLength(1);
    expect(sent[0]?.url).toBe(`https://edge.example.com/v1/cancel/${encodeBase64url(device.account())}`);
    expect(Object.keys(sent[0]?.headers ?? {}).map((name) => name.toLowerCase())).not.toContain("authorization");
    const verifier = SyloCrypto.instantiate(cachedModule, { environment: "staging" });
    const opened = verifier.openChain({ heads: [device.genesis], pinned: null });
    if (!opened.ok) {
      throw new Error(opened.code);
    }
    expect(opened.chain.verifyCancel(decodeBase64url(sent[0]?.cancel ?? "") ?? new Uint8Array())).toMatchObject({
      ok: true,
      names: "intent",
      target: GRANT,
      device: device.id,
      role: "background",
    });
  });

  it("says kept when your Sylo hasn't recorded it yet, and sends it again until the key-release Worker has", async () => {
    let recorded: boolean = false;
    const { sent, cancels } = await phoneAndEdge(() => (recorded ? { sylo: { cancel: "recorded" }, keyrelease: { cancel: "recorded" } } : {}));
    expect(await webLoginEnder(cancels).end(encodeBase64url(GRANT))).toBe("kept");
    recorded = true;
    await cancels.resendCancels();
    expect(sent.map((each) => each.cancel)).toEqual([sent[0]?.cancel, sent[0]?.cancel]);
  });

  it("sends nothing for a grant id that isn't 32 bytes, nor without a device of the account to sign with", async () => {
    const { sent, cancels } = await phoneAndEdge(() => ({}));
    const ender = webLoginEnder(cancels);
    expect(await ender.end("")).toBe("failed");
    expect(await ender.end(encodeBase64url(new Uint8Array(16)))).toBe("failed");
    expect(sent).toEqual([]);
    const none = webLoginEnder(routineDevice(async () => undefined, targetless()));
    expect(await none.end(encodeBase64url(GRANT))).toBe("failed");
    expect(webLoginEnder(undefined).isAvailable).toBe(false);
    expect(await webLoginEnder(undefined).end(encodeBase64url(GRANT))).toBe("failed");
  });
});

/** A routine device's target with nowhere to send to. */
function targetless() {
  return {
    origin: "https://api.example.com",
    backendToken: async () => "t".repeat(40),
    edgeOrigin: "https://edge.example.com",
    recipient: undefined,
    store: memoryStore(),
  };
}
