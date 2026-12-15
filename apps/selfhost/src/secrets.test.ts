import { describe, expect, it } from "vitest";
import { Refusal } from "./files.ts";
import { USERS } from "./layout.ts";
import { BACKEND_SECRETS, databaseFile, EDGE_SECRETS, ensureKeys, envLine, envNames, KEY_FILES, keepFile, type SecretsIo } from "./secrets.ts";

/** A volume in memory: each file with its owner, and how many times each key tool ran. */
function volume(existing: readonly string[] = [], empty: readonly string[] = []) {
  const files = new Map<string, { text: string; owner: string }>(existing.map((path) => [path, { text: empty.includes(path) ? "" : "kept", owner: "?" }]));
  const runs: string[] = [];
  const secured: string[] = [];
  let counter = 0;
  const io: SecretsIo = {
    exists: (path) => files.has(path),
    isEmpty: (path) => files.get(path)?.text === "",
    write: (path, text, owner) => void files.set(path, { text, owner: owner.name }),
    secure: (path, owner) => {
      secured.push(`${path} ${owner.name}`);
    },
    keyTool: (tool, name) => {
      runs.push(tool);
      counter += 1;
      return Promise.resolve({ private: `${name}:private-${counter}`, public: { [name]: `public-${counter}` } });
    },
    randomHex: (bytes) => "a".repeat(bytes * 2),
  };
  return { io, files, runs, secured };
}

describe("the first start's secrets", () => {
  it("makes the session pair, the service key and the edge's token key once, each file its one reader's", async () => {
    const { io, files, runs } = volume();
    expect(await ensureKeys(io)).toBe("made");
    expect(runs).toEqual(["session-key", "service-key"]);
    const backend = files.get(KEY_FILES.backend);
    const edge = files.get(KEY_FILES.edge);
    expect(backend?.owner).toBe(USERS.backend.name);
    expect(edge?.owner).toBe(USERS.edge.name);
    expect(envNames(backend?.text ?? "")).toEqual([...BACKEND_SECRETS]);
    expect(envNames(edge?.text ?? "")).toEqual([...EDGE_SECRETS]);
    // The backend signs with the session key and checks the service key's public half; the edge holds the service key's private half.
    expect(backend?.text).toContain("SESSION_TOKEN_KEY='session-1:private-1'");
    expect(backend?.text).toContain(`SERVICE_KEYS='{"edge-1":"public-2"}'`);
    expect(edge?.text).toContain("EDGE_SERVICE_KEY='edge-1:private-2'");
    expect(edge?.text).toContain(`SESSION_TOKEN_KEYS='{"session-1":"public-1"}'`);
    expect(backend?.text).not.toContain("private-2");
    expect(edge?.text).not.toContain("private-1");
    expect(edge?.text).toContain(`HOME_TOKEN_KEY='${"a".repeat(64)}'`);
  });

  it("keeps them at every later start, each given its one reader and its owner-only mode again", async () => {
    const { io, runs, secured, files } = volume([KEY_FILES.backend, KEY_FILES.edge]);
    expect(await ensureKeys(io)).toBe("kept");
    expect(runs).toEqual([]);
    expect(secured).toEqual([`${KEY_FILES.backend} ${USERS.backend.name}`, `${KEY_FILES.edge} ${USERS.edge.name}`]);
    expect(files.get(KEY_FILES.backend)?.text).toBe("kept");
  });

  it("stops the start on an empty key file, naming it, rather than starting a process with no key", async () => {
    const { io, runs } = volume([KEY_FILES.backend, KEY_FILES.edge], [KEY_FILES.edge]);
    await expect(ensureKeys(io)).rejects.toThrow(Refusal);
    await expect(ensureKeys(io)).rejects.toThrow(`${KEY_FILES.edge} is empty`);
    expect(runs).toEqual([]);
    const database = volume([KEY_FILES.database], [KEY_FILES.database]);
    expect(() => keepFile(database.io, KEY_FILES.database, USERS.backend)).toThrow(`${KEY_FILES.database} is empty`);
    const kept = volume([KEY_FILES.database]);
    keepFile(kept.io, KEY_FILES.database, USERS.backend);
    expect(kept.secured).toEqual([`${KEY_FILES.database} ${USERS.backend.name}`]);
  });

  it("remakes both files when either is gone, as each names keys the other's reader checks", async () => {
    const { io, files, runs } = volume([KEY_FILES.backend]);
    expect(await ensureKeys(io)).toBe("made");
    expect(runs).toHaveLength(2);
    expect(files.get(KEY_FILES.backend)?.text).toContain("SESSION_TOKEN_KEY=");
  });

  it("writes values in single quotes, which sh and Node's --env-file both take as they are, and refuses one they couldn't", () => {
    expect(envLine("SERVICE_KEYS", '{"edge-1":"abc"}')).toBe(`SERVICE_KEYS='{"edge-1":"abc"}'\n`);
    expect(() => envLine("A", "it's")).toThrow(/quote/);
    expect(() => envLine("A", "two\nlines")).toThrow();
    expect(() => envLine("lower", "x")).toThrow();
    expect(databaseFile("b".repeat(64))).toBe(`DATABASE_URL='postgres://sylo:${"b".repeat(64)}@%2Frun%2Fsylo%2Fpostgres/sylo'\n`);
  });
});
