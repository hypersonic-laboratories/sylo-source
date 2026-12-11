import { describe, expect, it } from "vitest";
import { CAPS_MINOR } from "./caps.ts";
import { decodeServerFrame, encodeServerFrame } from "./codec.ts";
import type { ServerFrame } from "./frames.ts";
import { vaultAnswerFrameSchema, vaultAskSchema, vaultRequestFrameSchema } from "./vault-requests.ts";

const login = { what: "login", op: "add", site: "google.com", method: "social", provider: "Google", fills: "own" } as const;

describe("a login ask's choices", () => {
  it("takes the sign-in method, the provider of a social one and who signs in", () => {
    expect(vaultAskSchema.safeParse(login).success).toBe(true);
    for (const method of ["password", "social", "email", "passkey"]) {
      expect(vaultAskSchema.safeParse({ what: "login", op: "add", method }).success, method).toBe(true);
    }
    expect(vaultAskSchema.safeParse({ what: "login", op: "add", fills: "ask" }).success).toBe(true);
  });

  it("refuses a provider without a social sign-in, and a choice of who signs in on an edit", () => {
    expect(vaultAskSchema.safeParse({ what: "login", op: "add", method: "email", provider: "Google" }).success).toBe(false);
    expect(vaultAskSchema.safeParse({ what: "login", op: "add", provider: "Google" }).success).toBe(false);
    expect(vaultAskSchema.safeParse({ what: "login", op: "edit", site: "google.com", fills: "own" }).success).toBe(false);
    expect(vaultAskSchema.safeParse({ what: "login", op: "edit", site: "google.com", method: "social", provider: "Google" }).success).toBe(true);
  });

  it("refuses an unknown method, a value of another kind and markup in the provider", () => {
    expect(vaultAskSchema.safeParse({ ...login, method: "sms" }).success).toBe(false);
    expect(vaultAskSchema.safeParse({ ...login, fills: "always" }).success).toBe(false);
    expect(vaultAskSchema.safeParse({ ...login, provider: "<b>Google</b>" }).success).toBe(false);
    expect(vaultAskSchema.safeParse({ ...login, provider: "x".repeat(41) }).success).toBe(false);
  });

  it("leaves the frames with no member that could carry a secret", () => {
    expect(vaultAnswerFrameSchema.safeParse({ type: "vault_answer", requestId: "AAAAAAAAAAAAAAAA", outcome: "done", password: "x" }).success).toBe(false);
    expect(vaultAskSchema.safeParse({ ...login, password: "x" }).success).toBe(false);
    expect(Object.keys(vaultRequestFrameSchema.shape.ask.options[0].shape).sort()).toEqual(["fills", "method", "op", "provider", "site", "username", "what"]);
  });
});

describe("the choices on the wire", () => {
  const frame: ServerFrame = { type: "vault_request", requestId: "AAAAAAAAAAAAAAAA", state: "open", ask: login, expires: 1 };
  const askOf = (wire: string) => {
    const read = decodeServerFrame(wire);
    if (!read.ok || read.frame.type !== "vault_request") {
      throw new Error("not a request");
    }
    return read.frame.ask;
  };

  it("reach a connection that speaks vault_login_choices", () => {
    expect(askOf(encodeServerFrame(frame, { minor: CAPS_MINOR, caps: new Set(["vault_login_choices"]) }))).toEqual(login);
  });

  it("are dropped for one that does not, and the form opens as before", () => {
    expect(askOf(encodeServerFrame(frame, { minor: CAPS_MINOR, caps: new Set() }))).toEqual({ what: "login", op: "add", site: "google.com" });
    expect(askOf(encodeServerFrame(frame, CAPS_MINOR))).toEqual({ what: "login", op: "add", site: "google.com" });
  });

  it("leave a card ask alone", () => {
    const card: ServerFrame = { ...frame, ask: { what: "card", op: "add", name: "Work Visa" } };
    expect(askOf(encodeServerFrame(card, { minor: CAPS_MINOR, caps: new Set() }))).toEqual({ what: "card", op: "add", name: "Work Visa" });
  });
});
