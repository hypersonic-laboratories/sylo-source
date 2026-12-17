// Which deployments can print a sign-in code: a standalone server with no sender, and no other, whatever else is set.
import { generateKeyPairSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import { loadConfig } from "../config.ts";
import type { EmailMessage, EmailSender } from "./email.ts";
import { codeDelivery, printedCodeLine } from "./printed-codes.ts";

function keyPair(): { readonly seed: string; readonly publicKey: string } {
  const jwk = generateKeyPairSync("ed25519").privateKey.export({ format: "jwk" });
  return { seed: String(jwk.d), publicKey: String(jwk.x) };
}

const SESSION = keyPair();
const BASE = {
  DATABASE_URL: "postgres://sylo@postgres.example.invalid/sylo",
  DATABASE_TLS: "off",
  EDGE_URL: "https://edge.example.com",
  SESSION_TOKEN_KEY: `session-1:${SESSION.seed}`,
  SESSION_TOKEN_KEYS: JSON.stringify({ "session-1": SESSION.publicKey }),
  SERVICE_KEYS: JSON.stringify({ "edge-1": keyPair().publicKey }),
};
const STANDALONE_ENV = {
  ...BASE,
  SYLO_ENV: "standalone",
  ALLOWED_EMAILS: "ana@example.com",
  SERVER_KEY_ID: Buffer.alloc(32, 0x51).toString("base64url"),
  UNLISTED_CHALLENGE_KEY: "5a".repeat(32),
};

function capture(): { readonly lines: string[]; readonly write: (line: string) => void } {
  const lines: string[] = [];
  return {
    lines,
    write: (line) => {
      lines.push(line);
    },
  };
}

function sender(): EmailSender & { readonly sent: EmailMessage[] } {
  const sent: EmailMessage[] = [];
  return {
    sent,
    send: async (message) => {
      sent.push(message);
      return "sent";
    },
  };
}

describe("the delivery of sign-in codes", () => {
  it("prints on a standalone server with no sender: one line holding the address and the code in two groups of four, and nothing else", async () => {
    const out = capture();
    const delivery = codeDelivery(loadConfig(STANDALONE_ENV), undefined, out.write);
    expect(await delivery?.deliver("ana@example.com", "BCDFGHJK", "ko")).toBe("sent");
    expect(out.lines).toEqual(["Sylo sign-in code for ana@example.com: BCDF-GHJK (it works once, for 10 minutes)\n"]);
    expect(out.lines).toEqual([printedCodeLine("ana@example.com", "BCDF-GHJK")]);
  });

  it("emails instead, and prints nothing, where a standalone server has a sender: the code in two groups of four there too", async () => {
    const out = capture();
    const email = sender();
    const delivery = codeDelivery(loadConfig(STANDALONE_ENV), email, out.write);
    expect(await delivery?.deliver("ana@example.com", "BCDFGHJK", "en")).toBe("sent");
    expect(email.sent.map((message) => message.to)).toEqual(["ana@example.com"]);
    expect(email.sent[0]?.text).toContain("\nBCDF-GHJK\n");
    expect(out.lines).toEqual([]);
  });

  it.each(["local", "staging", "production"])("can never print on %s: no sender is no delivery at all", async (deployment) => {
    const out = capture();
    const config = loadConfig({ ...BASE, SYLO_ENV: deployment });
    expect(config.standalone).toBeUndefined();
    expect(codeDelivery(config, undefined, out.write)).toBeUndefined();
    const email = sender();
    await codeDelivery(config, email, out.write)?.deliver("ana@example.com", "012345", "en");
    expect([email.sent.length, out.lines]).toEqual([1, []]);
    expect(email.sent[0]?.text).toContain("\n012345\n");
  });
});
