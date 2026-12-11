import { describe, expect, it } from "vitest";
import { ed25519PrivateKey, ed25519PublicKey, loadConfig } from "./config.ts";
import { newKeyPair, sessionKeyTool, type ToolStreams } from "./session-key.ts";

describe("newKeyPair", () => {
  it("makes a named pair whose halves go straight into SESSION_TOKEN_KEY and SESSION_TOKEN_KEYS", () => {
    const pair = newKeyPair("session-2026-10");
    const config = loadConfig({
      SYLO_ENV: "staging",
      EDGE_URL: "https://edge.example.com",
      DATABASE_URL: "postgres://u:p@postgres.example.invalid/db",
      DATABASE_TLS: "off",
      SESSION_TOKEN_KEY: pair.private,
      SESSION_TOKEN_KEYS: JSON.stringify(pair.public),
      SERVICE_KEYS: JSON.stringify({ edge: Buffer.from(new Uint8Array(32).fill(3)).toString("base64url") }),
    });
    expect(config.sessionTokens.kid).toBe("session-2026-10");
    const [, seed = ""] = pair.private.split(":");
    expect(Buffer.from(ed25519PublicKey(ed25519PrivateKey(Buffer.from(seed, "base64url")))).toString("base64url")).toBe(pair.public["session-2026-10"]);
  });

  it("writes the pair to a pipe, and nothing to a terminal, which would show the private key", () => {
    const run = (terminal: boolean, args: readonly string[]) => {
      const written = { out: "", err: "" };
      const streams: ToolStreams = { out: { terminal, write: (text) => (written.out += text) }, err: { write: (text) => (written.err += text) } };
      return { code: sessionKeyTool(args, streams), ...written };
    };
    const piped = run(false, ["session-2026-11"]);
    expect(piped.code).toBe(0);
    expect(Object.keys(JSON.parse(piped.out) as object)).toEqual(["private", "public"]);
    const shown = run(true, ["session-2026-11"]);
    expect([shown.code, shown.out]).toEqual([2, ""]);
    expect(shown.err).toContain("never to the screen");
    expect(run(false, ["a b"]).code).toBe(2);
  });

  it("makes a new pair each time, and refuses a name that isn't one", () => {
    expect(newKeyPair("a").private).not.toBe(newKeyPair("a").private);
    expect(() => newKeyPair("a b")).toThrow(RangeError);
  });
});
