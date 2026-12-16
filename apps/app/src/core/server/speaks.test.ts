// How a check of a server ends short of "this is it" (./speaks.ts): one cause, one problem, and a server whose backend this app doesn't speak.
import { API_MAJOR } from "@sylo/protocol/api/routes";
import { describe, expect, it } from "vitest";
import { apiProblem, problemOf } from "./speaks.ts";
import { passing, SAMPLE_SERVER } from "./test-rig.ts";

describe("what a check of a server came to", () => {
  it("is nothing to say for a proof that passed from a server this app speaks to", () => {
    expect(problemOf(passing({ ...SAMPLE_SERVER, apiVersion: `${API_MAJOR}.0` }))).toBeUndefined();
  });

  it("sorts every refusal into the line the screens say for it", () => {
    expect(problemOf({ ok: false, code: "unreachable" })).toBe("unreachable");
    // a 429 says the server is busy, never that it isn't one or that another key answers
    expect(problemOf({ ok: false, code: "busy", waitMs: 30_000 })).toBe("busy");
    expect(problemOf({ ok: false, code: "invalid_address" })).toBe("not_a_server");
    expect(problemOf({ ok: false, code: "server_changed" })).toBe("changed");
    expect(problemOf({ ok: false, code: "unknown_critical_extension" })).toBe("newer_app");
    expect(problemOf({ ok: false, code: "wrong_env" })).toBe("other_apps");
    expect(problemOf({ ok: false, code: "wrong_origin", origin: "https://203.0.113.5" })).toBe("moved");
    expect(problemOf({ ok: false, code: "server_changed", fingerprint: "ABCDE-FGHJK-MNPQR-STUVW" })).toBe("changed");
    expect(problemOf({ ok: false, code: "no_core" })).toBe("no_core");
    for (const code of ["not_a_server", "invalid_object", "invalid_key", "bad_signature", "wrong_use", "wrong_challenge"] as const) {
      expect(problemOf({ ok: false, code })).toBe("not_a_server");
    }
  });

  it("asks for a newer app from a newer backend, and for an update of an older one", () => {
    expect(apiProblem({ apiVersion: `${API_MAJOR + 1}.0` })).toBe("newer_app");
    expect(apiProblem({ apiVersion: `${API_MAJOR - 1}.99` })).toBe("newer_server");
    expect(apiProblem({ apiVersion: `${API_MAJOR}.999` })).toBeUndefined();
    expect(problemOf(passing({ ...SAMPLE_SERVER, apiVersion: `${API_MAJOR + 1}.0` }))).toBe("newer_app");
  });
});
