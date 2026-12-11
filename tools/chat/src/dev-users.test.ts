import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { addDevUsers, DEV_VARS, DevUsersError, parseDevUsersArgs, report, writeDevVars } from "./dev-users.ts";

const FIRST = "a".repeat(43);
const TEST = "b".repeat(43);

let home: string;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "sylo-dev-users-"));
  mkdirSync(join(home, ".sylo"));
});

afterEach(() => {
  rmSync(home, { recursive: true, force: true });
});

function file(env = "local"): string {
  return join(home, ".sylo", `dev-tokens-${env}.json`);
}

function stored(env = "local"): Record<string, string> {
  return JSON.parse(readFileSync(file(env), "utf8")) as Record<string, string>;
}

function devVars(): string {
  return join(home, ".dev.vars");
}

function caught(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    return error;
  }
  return undefined;
}

describe("dev-users", () => {
  it("adds the missing users with new tokens, keeps every token there, and never prints one", () => {
    writeFileSync(file(), JSON.stringify({ [FIRST]: "dev-me", [TEST]: "dev-test" }));
    const result = addDevUsers(home, { env: "local", users: ["dev-loop", "dev-test", "dev-cli"] });
    expect(result).toEqual({ path: file(), added: ["dev-loop", "dev-cli"], kept: ["dev-test"] });
    const tokens = stored();
    expect(tokens[FIRST]).toBe("dev-me");
    expect(tokens[TEST]).toBe("dev-test");
    const added = Object.entries(tokens).filter(([, user]) => user === "dev-loop" || user === "dev-cli");
    expect(added).toHaveLength(2);
    for (const [token] of added) {
      expect(token).toMatch(/^[A-Za-z0-9_-]{32}$/);
    }
    const text = report(result);
    expect(text).toContain("Added dev-loop, dev-cli to");
    expect(text).toContain("Already there, tokens unchanged: dev-test.");
    expect(text).toContain("Run it again with --dev-vars");
    for (const token of Object.keys(tokens)) {
      expect(text).not.toContain(token);
    }
  });

  it("starts the file when there's none, and changes nothing when every user is there", () => {
    addDevUsers(home, { env: "local", users: ["dev-test"] });
    const first = readFileSync(file("local"), "utf8");
    expect(Object.values(stored("local"))).toEqual(["dev-test"]);
    const again = addDevUsers(home, { env: "local", users: ["dev-test"] });
    expect(again.added).toEqual([]);
    expect(readFileSync(file("local"), "utf8")).toBe(first);
    expect(report(again)).not.toContain("--dev-vars");
  });

  it("draws again when a new token is one the file has", () => {
    writeFileSync(file(), JSON.stringify({ [FIRST]: "dev-me" }));
    const draws = [FIRST, "c".repeat(32)];
    addDevUsers(home, { env: "local", users: ["dev-loop"] }, () => draws.shift() ?? "");
    expect(stored()).toEqual({ [FIRST]: "dev-me", ["c".repeat(32)]: "dev-loop" });
  });

  it.each([
    ["not JSON", `{"${FIRST}": `],
    ["not an object", JSON.stringify([FIRST])],
    ["a short token", JSON.stringify({ short: "dev-me" })],
    ["a bad user id", JSON.stringify({ [FIRST]: "dev me" })],
  ])("leaves a file it can't take alone, %s, and quotes none of it", (_case, text) => {
    writeFileSync(file(), text);
    const error = caught(() => addDevUsers(home, { env: "local", users: ["dev-loop"] }));
    expect(error).toBeInstanceOf(DevUsersError);
    expect(String(error)).not.toContain(FIRST);
    expect(readFileSync(file(), "utf8")).toBe(text);
  });

  it("reads its arguments", () => {
    expect(parseDevUsersArgs(["--env", "local", "dev-loop", "dev-cli", "dev-loop"])).toEqual({
      env: "local",
      users: ["dev-loop", "dev-cli"],
      devVars: false,
    });
    expect(parseDevUsersArgs(["--env", "local", "--dev-vars"])).toEqual({ env: "local", users: [], devVars: true });
    expect(parseDevUsersArgs(["--help"])).toBe("help");
    const refused = [
      ["dev-loop"],
      ["--env", "production", "dev-loop"],
      ["--env", "local"],
      ["--env", "local", "dev loop"],
      ["--token", "x"],
      ["--env", "preview", "dev-loop"],
    ];
    for (const argv of refused) {
      expect(() => parseDevUsersArgs(argv)).toThrow(DevUsersError);
    }
  });

  it("refuses staging, which signs dev users in at its backend, and points at dev-key", () => {
    for (const argv of [
      ["--env", "staging", "dev-loop"],
      ["--env", "staging", "--dev-vars"],
    ]) {
      expect(() => parseDevUsersArgs(argv)).toThrow("dev-key --env staging");
    }
  });
});

describe("dev-users --dev-vars", () => {
  it("writes the token file as the one DEV_TOKENS line of a new .dev.vars, and prints no token", () => {
    const result = addDevUsers(home, { env: "local", users: ["dev-me", "dev-test"] });
    const written = writeDevVars(result.path, devVars());
    expect(written).toEqual({ path: devVars(), users: 2 });
    const text = readFileSync(devVars(), "utf8");
    expect(text.split("\n")).toHaveLength(2);
    expect(text.startsWith("DEV_TOKENS=")).toBe(true);
    expect(JSON.parse(text.slice("DEV_TOKENS=".length))).toEqual(stored("local"));
    const said = report(result, written);
    expect(said).toContain(`Wrote DEV_TOKENS, 2 dev users, to ${devVars()}.`);
    for (const token of Object.keys(stored("local"))) {
      expect(said).not.toContain(token);
    }
  });

  it("replaces only the DEV_TOKENS line, drops a second one, and keeps every other line as it was", () => {
    writeFileSync(file("local"), JSON.stringify({ [FIRST]: "dev-me" }));
    writeFileSync(devVars(), 'OPENROUTER_API_KEY=sk-local\nDEV_TOKENS={"old": "x"}\n# a note\nexport DEV_TOKENS = {}\nBACKEND_URL=http://127.0.0.1:8080');
    writeDevVars(file("local"), devVars());
    expect(readFileSync(devVars(), "utf8")).toBe(`OPENROUTER_API_KEY=sk-local\nDEV_TOKENS={"${FIRST}":"dev-me"}\n# a note\nBACKEND_URL=http://127.0.0.1:8080`);
  });

  it("adds the line to a file without one, in the file's own line endings", () => {
    writeFileSync(file("local"), JSON.stringify({ [FIRST]: "dev-me" }));
    writeFileSync(devVars(), "OPENROUTER_API_KEY=sk-local\r\nBACKEND_URL=http://127.0.0.1:8080");
    writeDevVars(file("local"), devVars());
    expect(readFileSync(devVars(), "utf8")).toBe(`OPENROUTER_API_KEY=sk-local\r\nBACKEND_URL=http://127.0.0.1:8080\r\nDEV_TOKENS={"${FIRST}":"dev-me"}\r\n`);
  });

  it("leaves .dev.vars alone when the token file holds no user, or one it can't take, and quotes none of it", () => {
    writeFileSync(devVars(), "OPENROUTER_API_KEY=sk-local\n");
    expect(caught(() => writeDevVars(file("local"), devVars()))).toBeInstanceOf(DevUsersError);
    writeFileSync(file("local"), JSON.stringify({ [FIRST]: "dev me" }));
    const error = caught(() => writeDevVars(file("local"), devVars()));
    expect(error).toBeInstanceOf(DevUsersError);
    expect(String(error)).not.toContain(FIRST);
    expect(readFileSync(devVars(), "utf8")).toBe("OPENROUTER_API_KEY=sk-local\n");
  });

  it("points a local run without it at it, and writes to the edge's own .dev.vars", () => {
    expect(report(addDevUsers(home, { env: "local", users: ["dev-me"] }))).toContain("Run it again with --dev-vars");
    expect(DEV_VARS.replaceAll("\\", "/").endsWith("/apps/edge/.dev.vars")).toBe(true);
    expect(existsSync(join(DEV_VARS, "..", "wrangler.jsonc"))).toBe(true);
  });
});
