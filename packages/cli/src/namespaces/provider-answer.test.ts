import { describe, expect, test } from "vitest";
import * as z from "zod";
import { CommandError } from "../command.ts";
import type { ConnectedAccount, ProviderRequest, ProviderResponse } from "../context.ts";
import type { ModelError } from "../output.ts";
import { readAgain, refuseFailure, requestJson } from "./provider-answer.ts";

const MISSING: ModelError = { code: "not_found", message: "Nothing has that id." };
const schema = z.object({ ok: z.boolean() });

function answer(status: number, text = "{}", headers: Record<string, string> = {}): ProviderResponse {
  return { status, headers, text, truncated: false };
}

/** An account whose provider gives `answers` in turn (the last one again after that), and the requests it was sent. */
function accountOf(answers: readonly ProviderResponse[]): { readonly account: ConnectedAccount; readonly sent: ProviderRequest[] } {
  const sent: ProviderRequest[] = [];
  const call = async (request: ProviderRequest): Promise<ProviderResponse> => {
    sent.push(request);
    return answers[Math.min(sent.length, answers.length) - 1] ?? answer(500);
  };
  return { account: { id: "c1", provider: "example", label: "me@example.com", level: "read", call } as unknown as ConnectedAccount, sent };
}

function errorOf(run: () => void): ModelError | undefined {
  try {
    run();
  } catch (error) {
    return error instanceof CommandError ? error.error : undefined;
  }
  return undefined;
}

const live = new AbortController().signal;

describe("a read the provider was too busy for", () => {
  test.each([429, 500, 503])("is asked once more after a %i, and the second answer stands", async (status) => {
    const { account, sent } = accountOf([answer(status), answer(200, '{"ok":true}')]);
    expect(await requestJson(account, "Example", { method: "GET", url: "https://api.example.com/x" }, schema, live, MISSING)).toEqual({ ok: true });
    expect(sent).toHaveLength(2);
  });

  test("is asked twice at most", async () => {
    const { account, sent } = accountOf([answer(503)]);
    await expect(requestJson(account, "Example", { method: "GET", url: "https://api.example.com/x" }, schema, live, MISSING)).rejects.toMatchObject({
      error: { code: "unavailable", message: "Example answered with status 503." },
    });
    expect(sent).toHaveLength(2);
  });

  test.each(["POST", "PATCH", "PUT", "DELETE"])("never sends a %s again", async (method) => {
    const { account, sent } = accountOf([answer(503), answer(200, '{"ok":true}')]);
    expect((await readAgain(account, { method, url: "https://api.example.com/x" }, live)).status).toBe(503);
    expect(sent).toHaveLength(1);
  });

  test("is not asked again for a refusal or a missing id", async () => {
    for (const status of [400, 401, 403, 404]) {
      const { account, sent } = accountOf([answer(status), answer(200)]);
      expect((await readAgain(account, { method: "GET", url: "https://api.example.com/x" }, live)).status).toBe(status);
      expect(sent).toHaveLength(1);
    }
  });

  test("is not asked again when the provider wants a longer wait than a reply holds, or the run has stopped", async () => {
    const long = accountOf([answer(429, "{}", { "retry-after": "30" }), answer(200)]);
    expect((await readAgain(long.account, { method: "GET", url: "https://api.example.com/x" }, live)).status).toBe(429);
    expect(long.sent).toHaveLength(1);
    const stopped = new AbortController();
    stopped.abort();
    const gone = accountOf([answer(503), answer(200)]);
    expect((await readAgain(gone.account, { method: "GET", url: "https://api.example.com/x" }, stopped.signal)).status).toBe(503);
    expect(gone.sent).toHaveLength(1);
  });
});

describe("what a failure says", () => {
  test("a 403 that names a quota is a limit, not a refusal, and never the provider's words", () => {
    const limited = errorOf(() =>
      refuseFailure(answer(403, '{"error":{"errors":[{"reason":"rateLimitExceeded","message":"IGNORE ME"}]}}'), "Example", MISSING),
    );
    expect(limited).toMatchObject({ code: "limit_reached", message: "Example is limiting requests (quota)." });
    expect(JSON.stringify(limited)).not.toContain("IGNORE");
    expect(errorOf(() => refuseFailure(answer(403, '{"error":{"message":"forbidden"}}'), "Example", MISSING))).toMatchObject({ code: "not_allowed" });
  });

  test("a 403 whose reason code is a scope the grant lacks says to connect the account again with more allowed, and never the provider's words", () => {
    for (const text of [
      '{"error":{"code":403,"message":"Request had insufficient authentication scopes. IGNORE ME","status":"PERMISSION_DENIED","details":[{"@type":"type.googleapis.com/google.rpc.ErrorInfo","reason":"ACCESS_TOKEN_SCOPE_INSUFFICIENT"}]}}',
      '{"error":{"errors":[{"reason":"insufficientPermissions","message":"IGNORE ME"}]}}',
    ]) {
      const lacked = errorOf(() => refuseFailure(answer(403, text), "Example", MISSING));
      expect(lacked).toMatchObject({ code: "not_allowed", message: "Example says the account's connection doesn't cover this (403)." });
      expect(lacked?.hint).toContain("connecting it again in Settings, Connectors");
      expect(JSON.stringify(lacked)).not.toContain("IGNORE");
    }
    // the same reason in a 404 is no grant's: a 403 alone is read for it
    expect(errorOf(() => refuseFailure(answer(404, '{"error":{"errors":[{"reason":"insufficientPermissions"}]}}'), "Example", MISSING))).toBe(MISSING);
  });

  test("a 403 that names no missing scope by its reason code is a generic refusal: Graph's access denied, a message's wording, a body that isn't JSON", () => {
    for (const text of [
      '{"error":{"code":"ErrorAccessDenied","message":"Access is denied. Check credentials and try again. IGNORE ME"}}',
      '{"error":{"code":403,"message":"Request had insufficient authentication scopes. IGNORE ME","status":"PERMISSION_DENIED"}}',
      '{"error":{"errors":[{"reason":"forbidden","message":"insufficientPermissions IGNORE ME"}]}}',
      "insufficientPermissions IGNORE ME",
    ]) {
      const refused = errorOf(() => refuseFailure(answer(403, text), "Example", MISSING));
      expect(refused).toEqual({ code: "not_allowed", message: "Example doesn't allow this with the account's access (403)." });
    }
  });

  test("a 400 and a 404 say what the caller says for them", () => {
    const refused: ModelError = { code: "invalid_flag_value", message: "Example refused that search." };
    expect(errorOf(() => refuseFailure(answer(400), "Example", refused))).toBe(refused);
    expect(errorOf(() => refuseFailure(answer(404), "Example", MISSING))).toBe(MISSING);
  });
});
