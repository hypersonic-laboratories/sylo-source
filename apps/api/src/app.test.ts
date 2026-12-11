import { describe, expect, it } from "vitest";
import { createApp } from "./app.ts";
import type { HealthProblem } from "./health.ts";
import type { LogEvent, LogFields } from "./log.ts";

function appWith(problem: HealthProblem | undefined | Error) {
  const logged: { readonly event: LogEvent; readonly fields: LogFields }[] = [];
  const reported: unknown[] = [];
  const app = createApp({
    health: () => (problem instanceof Error ? Promise.reject(problem) : Promise.resolve(problem)),
    log: { event: (event, fields = {}) => logged.push({ event, fields }) },
    report: (error) => reported.push(error),
  });
  return { app, logged, reported };
}

describe("createApp", () => {
  it("answers /health with ok, uncached", async () => {
    const response = await appWith(undefined).app.request("/health");
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("ok");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
  });

  it.each(["draining", "database_unavailable", "schema_behind"] as const)("answers 503 with the code when %s", async (problem) => {
    const response = await appWith(problem).app.request("/health");
    expect(response.status).toBe(503);
    expect(await response.text()).toBe(problem);
  });

  it("answers an unknown path with a JSON 404", async () => {
    const response = await appWith(undefined).app.request("/nope");
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "not_found" });
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
  });

  it("answers a failure with a fixed code and logs only the error's name and code", async () => {
    const failure = Object.assign(new Error("duplicate key value violates unique constraint, Key (email)=(someone@example.com)"), { code: "23505" });
    const { app, logged, reported } = appWith(failure);
    const response = await app.request("/health");
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: "internal" });
    expect(logged).toEqual([{ event: "request.failed", fields: { err_name: "Error", err_code: "23505" } }]);
    expect(reported).toEqual([failure]);
  });
});
