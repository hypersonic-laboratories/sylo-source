import { createHash } from "node:crypto";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { describe, expect, it } from "vitest";
import { loadConfig } from "./config.ts";
import { newServiceKey, serviceKeyTool } from "./service-key.ts";
import type { ToolStreams } from "./session-key.ts";
import { newKeyPair } from "./session-key.ts";
import { realCore, serviceKeyFor } from "./test/core.ts";

// The edge's Worker secret, as the edge reads it: the key's name, then base64url of its 32-byte secret.
const WORKER_SECRET = /^([A-Za-z0-9_-]{1,64}):([A-Za-z0-9_-]{43})$/;

describe("newServiceKey", () => {
  it("makes a named key whose halves go straight into EDGE_SERVICE_KEY and SERVICE_KEYS, and whose signature the backend takes", async () => {
    const pair = await newServiceKey("edge-2026-10");
    const session = newKeyPair("session-2026-10");
    const config = loadConfig({
      SYLO_ENV: "staging",
      EDGE_URL: "https://edge.example.com",
      DATABASE_URL: "postgres://u:p@postgres.example.invalid/db",
      DATABASE_TLS: "off",
      SESSION_TOKEN_KEY: session.private,
      SESSION_TOKEN_KEYS: JSON.stringify(session.public),
      SERVICE_KEYS: JSON.stringify(pair.public),
    });
    expect([...config.serviceKeys.keys()]).toEqual(["edge-2026-10"]);
    const [, name, secret = ""] = pair.private.match(WORKER_SECRET) ?? [];
    expect(name).toBe("edge-2026-10");
    const key = await serviceKeyFor(new Uint8Array(Buffer.from(secret, "base64url")), "staging");
    expect(encodeBase64url(key.publicKey())).toBe(pair.public["edge-2026-10"]);
    const fields = {
      key: "edge-2026-10",
      method: "GET",
      target: "/v1/bundle",
      account: encodeBase64url(new Uint8Array(32).fill(4)),
      time: "1790000000000",
      nonce: encodeBase64url(new Uint8Array(16).fill(5)),
      bodyDigest: new Uint8Array(createHash("sha256").digest()),
    };
    const signature = key.sign(fields);
    const headers = {
      "sylo-key": [fields.key],
      "sylo-account": [fields.account],
      "sylo-time": [fields.time],
      "sylo-nonce": [fields.nonce],
      "sylo-signature": [encodeBase64url(signature)],
    };
    const core = await realCore("staging");
    const request = { keys: config.serviceKeys, now: Number(fields.time), method: "GET", target: "/v1/bundle", headers };
    expect(core.verifyServiceRequest({ ...request, bodyDigest: fields.bodyDigest })).toMatchObject({ ok: true, key: "edge-2026-10" });
  });

  it("writes the key to a pipe, and nothing to a terminal, which would show its secret", async () => {
    const run = async (terminal: boolean, args: readonly string[]) => {
      const written = { out: "", err: "" };
      const streams: ToolStreams = { out: { terminal, write: (text) => (written.out += text) }, err: { write: (text) => (written.err += text) } };
      return { code: await serviceKeyTool(args, streams), ...written };
    };
    const piped = await run(false, ["edge-2026-11"]);
    expect(piped.code).toBe(0);
    expect(Object.keys(JSON.parse(piped.out) as object)).toEqual(["private", "public"]);
    const shown = await run(true, ["edge-2026-11"]);
    expect([shown.code, shown.out]).toEqual([2, ""]);
    expect(shown.err).toContain("never to the screen");
    expect((await run(false, [])).code).toBe(2);
  });

  it("makes a new key each time, and refuses a name that isn't one", async () => {
    expect((await newServiceKey("a")).private).not.toBe((await newServiceKey("a")).private);
    await expect(newServiceKey("a b")).rejects.toThrow(RangeError);
  });
});
