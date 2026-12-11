import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { describe, expect, it } from "vitest";
import { ConfigError, loadConfig } from "./config.ts";
import { openEdition } from "./edition-open.ts";
import { newKeyPair } from "./session-key.ts";

const exampleText = readFileSync(new URL("../.env.example", import.meta.url), "utf8");
const example = parseEnv(exampleText);
const manifest = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { scripts: Record<string, string> };

function refusal(env: Record<string, string | undefined>): ConfigError {
  try {
    loadConfig(env);
  } catch (error) {
    if (error instanceof ConfigError) {
      return error;
    }
    throw error;
  }
  throw new Error("expected a ConfigError");
}

describe("a local run's env file", () => {
  it("is read by each script that runs the backend from a checkout", () => {
    for (const script of ["dev", "migrate", "blob-check"]) {
      expect(manifest.scripts[script]).toMatch(/^node --env-file-if-exists=\.env /);
    }
  });

  it("holds no key, and asks for exactly the keys a local run makes", () => {
    expect([example.SESSION_TOKEN_KEY, example.SESSION_TOKEN_KEYS, example.SERVICE_KEYS]).toEqual(["", "", ""]);
    expect(refusal(example).variables).toEqual(["SERVICE_KEYS", "SESSION_TOKEN_KEY", "SESSION_TOKEN_KEYS"]);
  });

  it("with those keys filled in, configures a local backend that the local edge and web app can reach", () => {
    const session = newKeyPair("local");
    const service = newKeyPair("edge-local");
    const config = loadConfig({
      ...example,
      SESSION_TOKEN_KEY: session.private,
      SESSION_TOKEN_KEYS: JSON.stringify(session.public),
      SERVICE_KEYS: JSON.stringify(service.public),
    });
    expect(config).toMatchObject({
      deployment: "local",
      port: 8080,
      origin: "http://127.0.0.1:8080",
      appOrigins: ["http://localhost:8081"],
      database: { host: "127.0.0.1", port: 5432, tls: "off" },
      email: undefined,
      blobs: undefined,
    });
  });

  it("starts the open edition, as `dev` and `migrate` do: it sets none of another edition's variables, which the open edition refuses", () => {
    expect(manifest.scripts.dev).toMatch(/ src\/main\.ts$/);
    expect(manifest.scripts.migrate).toMatch(/ src\/main\.ts migrate$/);
    const { foreign } = openEdition().variables;
    expect(foreign.length).toBeGreaterThan(0);
    expect(foreign.filter((name) => (example[name] ?? "") !== "")).toEqual([]);
    // Nor names one, even commented out: the file is for the entry `dev` and `migrate` run, which refuses each.
    expect(foreign.filter((name) => exampleText.includes(name))).toEqual([]);
    const session = newKeyPair("local");
    const service = newKeyPair("edge-local");
    const keys = { SESSION_TOKEN_KEY: session.private, SESSION_TOKEN_KEYS: JSON.stringify(session.public), SERVICE_KEYS: JSON.stringify(service.public) };
    expect(loadConfig({ ...example, ...keys }, openEdition().variables).deployment).toBe("local");
  });
});
