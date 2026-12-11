import { type ChildProcess, type SpawnOptions, spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Writable } from "node:stream";
import { SyloCrypto } from "@sylo/crypto";
import { loadModule } from "@sylo/crypto/node";
import { decodeBase64url } from "@sylo/protocol/base64url";
import { keySetFor } from "@sylo/protocol/keyrelease/key-set";
import { describe, expect, type Mock, test, vi } from "vitest";
import {
  devVarsPut,
  KeyreleaseSecretError,
  type ListSecrets,
  listSecrets,
  makeSecret,
  PutFailed,
  type PutSecret,
  parseSecretArgs,
  putSecret,
  secretNames,
  type Wrangler,
  wranglerListCommand,
  wranglerPutCommand,
} from "./keyrelease-secret.ts";
import { pnpmStart } from "./pnpm-start.ts";

async function crypto(): Promise<SyloCrypto> {
  return SyloCrypto.instantiate(await loadModule(), { environment: "local" });
}

/** A stand-in for the Worker's secret store, which keeps what it was given. */
function store(): { readonly put: PutSecret; readonly secrets: Map<string, string> } {
  const secrets = new Map<string, string>();
  return {
    secrets,
    put: (env, name, value) => {
      secrets.set(`${env}:${name}`, value);
      return Promise.resolve();
    },
  };
}

/** The core, counting the master secrets it is asked to make: the instance is sealed, so the count sits in front of it. */
function counted(real: SyloCrypto): { readonly core: SyloCrypto; readonly made: Mock<(result: unknown) => void> } {
  const made = vi.fn<(result: unknown) => void>();
  const core = new Proxy(real, {
    get(target, key) {
      const value: unknown = Reflect.get(target, key, target);
      if (typeof value !== "function") {
        return value;
      }
      return (...args: unknown[]): unknown => {
        const result: unknown = Reflect.apply(value, target, args);
        if (key === "createKeyRelease") {
          made(result);
        }
        return result;
      };
    },
  });
  return { core, made };
}

/** Whether the one master secret the core made has been overwritten with zeros. */
function wiped(made: Mock<(result: unknown) => void>): boolean {
  const [result] = made.mock.calls[0] ?? [];
  const master = (result as { readonly master?: Uint8Array } | undefined)?.master;
  return made.mock.calls.length === 1 && master !== undefined && master.length === 32 && master.every((byte) => byte === 0);
}

/** What the stand-in for wrangler was started with. */
interface Received {
  readonly argv: readonly string[];
  readonly env: Readonly<Record<string, string>>;
  readonly stdin: string;
}

/**
 * A real child in wrangler's place: a Node script, started as pnpm's entry script would be, that records its arguments, environment and input,
 * prints `stdout` and exits with `exit`. `options` are what each spawn was given.
 */
function standIn(dir: string, behaviour: { readonly stdout?: string; readonly exit?: number }) {
  const record = join(dir, "received.json");
  const script = join(dir, "stand-in.mjs");
  writeFileSync(
    script,
    [
      'import { readFileSync, writeFileSync } from "node:fs";',
      'let stdin = "";',
      "try {",
      '  stdin = readFileSync(0, "utf8");',
      "} catch {}",
      `writeFileSync(${JSON.stringify(record)}, JSON.stringify({ argv: process.argv.slice(2), env: process.env, stdin }));`,
      `process.stdout.write(${JSON.stringify(behaviour.stdout ?? "")});`,
      `process.exitCode = ${behaviour.exit ?? 0};`,
      "",
    ].join("\n"),
  );
  const options: SpawnOptions[] = [];
  const wrangler = (): Wrangler => ({
    pnpm: { file: process.execPath, prefixArgs: [script] },
    spawn: (file, args, given) => {
      options.push(given);
      return spawn(file, args, given);
    },
  });
  return { wrangler, options, received: (): Received => JSON.parse(readFileSync(record, "utf8")) as Received };
}

/** A Worker that holds no secret yet. */
const free: ListSecrets = () => Promise.resolve([]);

describe("keyrelease-secret", () => {
  test("reads a master secret's generation or a service key's name, and an environment the Worker runs in", () => {
    expect(parseSecretArgs(["master", "--env", "staging", "--generation", "1"])).toEqual({ kind: "master", env: "staging", generation: 1 });
    expect(parseSecretArgs(["service-key", "--env", "local", "--name", "keyrelease-2026-10"])).toEqual({
      kind: "service-key",
      env: "local",
      name: "keyrelease-2026-10",
    });
    expect(parseSecretArgs(["--help"])).toBe("help");
    for (const argv of [
      ["master", "--env", "preview", "--generation", "1"],
      ["master", "--env", "staging"],
      ["master", "--env", "staging", "--generation", "0"],
      ["master", "--env", "staging", "--generation", "01"],
      ["service-key", "--env", "staging", "--name", "a b"],
      ["other", "--env", "staging"],
      ["master", "--env", "staging", "--generation", "1", "extra"],
    ]) {
      expect(() => parseSecretArgs(argv), argv.join(" ")).toThrow(KeyreleaseSecretError);
    }
  });

  test("puts a secret on an owner's dev Worker only by its own name, with staging's environment, never on staging's or production's Worker", async () => {
    expect(parseSecretArgs(["master", "--env", "staging", "--generation", "1", "--worker", "sylo-keyrelease-jack"])).toEqual({
      kind: "master",
      env: "staging",
      generation: 1,
      worker: "sylo-keyrelease-jack",
    });
    for (const worker of ["sylo-cloud-keyrelease-staging", "sylo-cloud-keyrelease", "sylo-keyrelease-", "sylo-keyrelease-Jack", "x"]) {
      expect(() => parseSecretArgs(["master", "--env", "staging", "--generation", "1", "--worker", worker]), worker).toThrow(KeyreleaseSecretError);
    }
    for (const env of ["local", "production"]) {
      expect(() => parseSecretArgs(["service-key", "--env", env, "--name", "k", "--worker", "sylo-keyrelease-jack"]), env).toThrow(KeyreleaseSecretError);
    }
    const core = await crypto();
    const targets: (string | undefined)[] = [];
    await makeSecret(
      core,
      { kind: "service-key", env: "staging", name: "keyrelease-jack", worker: "sylo-keyrelease-jack" },
      (_env, _name, _value, worker) => {
        targets.push(worker);
        return Promise.resolve();
      },
      free,
    );
    expect(targets).toEqual(["sylo-keyrelease-jack"]);
  });

  test("puts a master secret on the Worker and prints only its generation's public keys, which import from it to the same keys", async () => {
    const core = await crypto();
    const { put, secrets } = store();
    const printed = await makeSecret(core, { kind: "master", env: "local", generation: 2 }, put, free);
    const master = secrets.get("local:MASTER_SECRET_2") ?? "";
    expect(decodeBase64url(master)).toHaveLength(32);
    expect(JSON.stringify(printed)).not.toContain(master);
    const set = keySetFor("local", JSON.stringify(printed));
    const imported = core.importKeyRelease(decodeBase64url(master) ?? new Uint8Array());
    expect(set?.generations).toEqual([{ generation: 2, sign: imported.signPk, recipient: imported.recipientPk, kem: 32, lock: imported.lockPk }]);
  });

  test("puts a service key on the Worker as name:secret and prints only its public half, by name", async () => {
    const core = await crypto();
    const { put, secrets } = store();
    const printed = await makeSecret(core, { kind: "service-key", env: "staging", name: "keyrelease-1" }, put, free);
    const [name, secret] = (secrets.get("staging:KEYRELEASE_SERVICE_KEY") ?? "").split(":");
    expect(name).toBe("keyrelease-1");
    const imported = core.importServiceKey(decodeBase64url(secret ?? "") ?? new Uint8Array());
    expect(printed).toEqual({ "keyrelease-1": Buffer.from(imported.publicKey()).toString("base64url") });
  });

  test("starts wrangler through pnpm's script or its own executable, with no secret among the arguments, and refuses without a pnpm to start", () => {
    const host = { platform: "win32", node: "C:\\node\\node.exe", isFile: () => true } as const;
    const exe = "C:\\store\\node_modules\\@pnpm\\exe\\pnpm.exe";
    expect(wranglerPutCommand(pnpmStart(exe, host), "production", "MASTER_SECRET_1")).toEqual({
      file: exe,
      args: ["exec", "wrangler", "secret", "put", "MASTER_SECRET_1", "--env", "production"],
    });
    expect(wranglerPutCommand(pnpmStart("C:\\pnpm\\bin\\pnpm.cjs", host), "staging", "KEYRELEASE_SERVICE_KEY", "sylo-keyrelease-jack")).toEqual({
      file: host.node,
      args: ["C:\\pnpm\\bin\\pnpm.cjs", "exec", "wrangler", "secret", "put", "KEYRELEASE_SERVICE_KEY", "--name", "sylo-keyrelease-jack"],
    });
    const binary = "/store/node_modules/@pnpm/exe/pnpm";
    expect(wranglerPutCommand(pnpmStart(binary, { ...host, platform: "linux" }), "staging", "MASTER_SECRET_2").file).toBe(binary);
    for (const execpath of ["C:\\bin\\pnpm.cmd", "C:\\bin\\pnpm.ps1", undefined]) {
      expect(() => wranglerPutCommand(pnpmStart(execpath, host), "staging", "MASTER_SECRET_1"), String(execpath)).toThrow(KeyreleaseSecretError);
    }
  });

  test("a put with no pnpm to start rejects before anything is spawned, and its error carries no secret", async () => {
    const before = process.env.npm_execpath;
    delete process.env.npm_execpath;
    try {
      const failure: unknown = await putSecret("unused")("staging", "MASTER_SECRET_1", "the-secret-value").catch((error: unknown) => error);
      expect(failure).toBeInstanceOf(KeyreleaseSecretError);
      expect(String(failure)).not.toContain("the-secret-value");
    } finally {
      if (before !== undefined) {
        process.env.npm_execpath = before;
      }
    }
  });

  test("makes a master secret only for a generation the Worker doesn't hold, its name compared exactly", async () => {
    const { core, made } = counted(await crypto());
    const { put, secrets } = store();
    const asked: (string | undefined)[] = [];
    const holds =
      (...names: string[]): ListSecrets =>
      (env, worker) => {
        asked.push(`${env}:${worker}`);
        return Promise.resolve(names);
      };
    const request = { kind: "master", env: "production", generation: 1 } as const;

    const taken = await makeSecret(core, request, put, holds("BACKEND_URL", "MASTER_SECRET_1")).catch((error: unknown) => error);
    expect(taken).toBeInstanceOf(KeyreleaseSecretError);
    expect(String(taken)).toMatch(/already holds MASTER_SECRET_1.*new generation number/);
    expect(made).not.toHaveBeenCalled();
    expect(secrets.size).toBe(0);

    await makeSecret(core, request, put, holds("MASTER_SECRET_10", "MASTER_SECRET_11", "XMASTER_SECRET_1", "master_secret_1", "KEYRELEASE_SERVICE_KEY"));
    expect(made).toHaveBeenCalledTimes(1);
    expect([...secrets.keys()]).toEqual(["production:MASTER_SECRET_1"]);
    await expect(makeSecret(core, { ...request, generation: 10 }, put, holds("MASTER_SECRET_1", "MASTER_SECRET_10"))).rejects.toThrow(/MASTER_SECRET_10/);
    expect(made).toHaveBeenCalledTimes(1);

    await makeSecret(core, { kind: "master", env: "staging", generation: 3, worker: "sylo-keyrelease-jack" }, put, holds());
    expect(asked.at(-1)).toBe("staging:sylo-keyrelease-jack");
  });

  test("makes nothing when the Worker's secrets can't be listed", async () => {
    const { core, made } = counted(await crypto());
    const { put, secrets } = store();
    const request = { kind: "master", env: "production", generation: 1 } as const;
    const failures: ListSecrets[] = [
      () => Promise.reject(new KeyreleaseSecretError("wrangler secret list failed (exit 1)")),
      () => Promise.reject(new Error("spawn ENOENT")),
      () => Promise.resolve(secretNames("not json")),
      () => {
        throw new Error("thrown, not rejected");
      },
    ];
    for (const list of failures) {
      const failure = await makeSecret(core, request, put, list).catch((error: unknown) => error);
      expect(failure).toBeInstanceOf(KeyreleaseSecretError);
      expect(String(failure)).toMatch(/couldn't confirm generation 1 is free.*nothing was made/);
    }
    expect(made).not.toHaveBeenCalled();
    expect(secrets.size).toBe(0);
  });

  test("replaces a service key without listing: a rotation puts a new name's key in the same secret", async () => {
    const core = await crypto();
    const { put, secrets } = store();
    const never: ListSecrets = () => Promise.reject(new Error("not asked"));
    await makeSecret(core, { kind: "service-key", env: "staging", name: "keyrelease-2" }, put, never);
    expect(secrets.get("staging:KEYRELEASE_SERVICE_KEY")).toMatch(/^keyrelease-2:/);
  });

  test("reads the Worker's secret names from wrangler's JSON, and nothing from any other output", () => {
    const listed = JSON.stringify([
      { name: "BACKEND_URL", type: "secret_text" },
      { name: "MASTER_SECRET_1", type: "secret_text" },
    ]);
    expect(secretNames(listed)).toEqual(["BACKEND_URL", "MASTER_SECRET_1"]);
    expect(secretNames("[]")).toEqual([]);
    for (const output of [
      "",
      "Secret Name: MASTER_SECRET_1",
      "{}",
      "null",
      '{"name":"MASTER_SECRET_1"}',
      '["MASTER_SECRET_1"]',
      '[{"type":"secret_text"}]',
      '[{"name":1}]',
    ]) {
      expect(() => secretNames(output), output).toThrow(KeyreleaseSecretError);
    }
  });

  test("lists through the same pnpm as the put, by environment or by an owner's Worker, and takes nothing as held locally", async () => {
    const host = { platform: "win32", node: "C:\\node\\node.exe", isFile: () => true } as const;
    const exe = "C:\\store\\node_modules\\@pnpm\\exe\\pnpm.exe";
    expect(wranglerListCommand(pnpmStart(exe, host), "production")).toEqual({
      file: exe,
      args: ["exec", "wrangler", "secret", "list", "--format", "json", "--env", "production"],
    });
    expect(wranglerListCommand(pnpmStart(exe, host), "staging", "sylo-keyrelease-jack").args.slice(-2)).toEqual(["--name", "sylo-keyrelease-jack"]);
    expect(() => wranglerListCommand(pnpmStart(undefined, host), "production")).toThrow(KeyreleaseSecretError);
    await expect(listSecrets()("local")).resolves.toEqual([]);
  });

  test("a listing with no pnpm to start refuses the generation before anything is spawned or made", async () => {
    const { core, made } = counted(await crypto());
    const before = process.env.npm_execpath;
    delete process.env.npm_execpath;
    try {
      const failure = await makeSecret(core, { kind: "master", env: "staging", generation: 1 }, store().put, listSecrets()).catch((error: unknown) => error);
      expect(String(failure)).toMatch(/couldn't confirm generation 1 is free/);
      expect(made).not.toHaveBeenCalled();
    } finally {
      if (before !== undefined) {
        process.env.npm_execpath = before;
      }
    }
  });

  test("hands the secret to wrangler on its input alone: not in its arguments, not in its environment", async () => {
    const dir = mkdtempSync(join(tmpdir(), "keyrelease-secret-"));
    try {
      const { wrangler, received, options } = standIn(dir, {});
      const value = "the-secret-value-0123456789";
      await putSecret("unused", wrangler)("production", "MASTER_SECRET_7", value);
      const got = received();
      expect(got.stdin).toBe(value);
      expect(got.argv).toEqual(["exec", "wrangler", "secret", "put", "MASTER_SECRET_7", "--env", "production"]);
      expect(JSON.stringify(got.argv)).not.toContain(value);
      expect(JSON.stringify(got.env)).not.toContain(value);
      expect(options).toHaveLength(1);
      expect(options[0]?.stdio).toEqual(["pipe", 2, 2]);
      expect(options[0]?.env).toBeUndefined();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a put wrangler fails says the Worker may hold the generation, that no keys were printed, and how to recover", async () => {
    const dir = mkdtempSync(join(tmpdir(), "keyrelease-secret-"));
    try {
      const { core, made } = counted(await crypto());
      const { wrangler, received } = standIn(dir, { exit: 1 });
      const failure = await makeSecret(core, { kind: "master", env: "production", generation: 4 }, putSecret("unused", wrangler), free).catch(
        (error: unknown) => error,
      );
      expect(failure).toBeInstanceOf(KeyreleaseSecretError);
      const message = String(failure);
      expect(message).toMatch(/wrangler secret put MASTER_SECRET_4 --env production failed \(exit 1\)/);
      expect(message).toMatch(/may or may not now hold MASTER_SECRET_4.*public keys were not printed.*wrangler secret list/);
      expect(message).toMatch(/never published.*delete that Worker secret by hand.*run this again, or take the next generation number/);
      const sent = received().stdin;
      expect(sent).toHaveLength(43);
      expect(message).not.toContain(sent);
      expect(wiped(made)).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a wrangler that dies before reading its input fails the put like any other, and the secret is still wiped", async () => {
    const { core, made } = counted(await crypto());
    const stdin = new Writable({
      write(_chunk, _encoding, done) {
        done(Object.assign(new Error("write EPIPE"), { code: "EPIPE" }));
      },
    });
    const dead = (): Wrangler => ({
      pnpm: { file: "pnpm", prefixArgs: [] },
      spawn: () => Object.assign(new EventEmitter(), { stdin }) as unknown as ChildProcess,
    });
    const failure = await makeSecret(core, { kind: "master", env: "staging", generation: 2 }, putSecret("unused", dead), free).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(KeyreleaseSecretError);
    expect(String(failure)).toMatch(/failed \(its input closed: write EPIPE\).*may or may not now hold MASTER_SECRET_2/);
    expect(wiped(made)).toBe(true);
  });

  test("a service key's failed put needs no recovery: a rerun replaces it", async () => {
    const dir = mkdtempSync(join(tmpdir(), "keyrelease-secret-"));
    try {
      const core = await crypto();
      const put = putSecret("unused", standIn(dir, { exit: 2 }).wrangler);
      const failure = await makeSecret(core, { kind: "service-key", env: "staging", name: "keyrelease-3" }, put, free).catch((error: unknown) => error);
      expect(failure).toBeInstanceOf(PutFailed);
      expect(String(failure)).toMatch(/failed \(exit 2\)$/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("an existing generation's refusal keeps the warning for a published one and gives the recovery for one never published", async () => {
    const core = await crypto();
    const held: ListSecrets = () => Promise.resolve(["MASTER_SECRET_1"]);
    const message = String(await makeSecret(core, { kind: "master", env: "production", generation: 1 }, store().put, held).catch((error: unknown) => error));
    expect(message).toMatch(/ever published.*never replace it.*unopenable.*new generation number/);
    expect(message).toMatch(/never published.*nothing is sealed to it.*delete that Worker secret by hand.*run this again, or take the next generation number/);
    expect(message).not.toMatch(/--force/);
  });

  test("lists by running wrangler for real: its names are read, and its output goes nowhere else", async () => {
    const dir = mkdtempSync(join(tmpdir(), "keyrelease-secret-"));
    const written = vi.spyOn(process.stdout, "write");
    try {
      const listed = JSON.stringify([{ name: "MASTER_SECRET_1", type: "secret_text" }]);
      const { wrangler, received, options } = standIn(dir, { stdout: listed });
      await expect(listSecrets(wrangler)("staging", "sylo-keyrelease-jack")).resolves.toEqual(["MASTER_SECRET_1"]);
      expect(received().argv).toEqual(["exec", "wrangler", "secret", "list", "--format", "json", "--name", "sylo-keyrelease-jack"]);
      expect(options[0]?.stdio).toEqual(["ignore", "pipe", 2]);
      expect(written.mock.calls.some(([chunk]) => String(chunk).includes("MASTER_SECRET_1"))).toBe(false);
    } finally {
      written.mockRestore();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a listing wrangler fails is a failure for that reason, whatever it printed, and nothing is made", async () => {
    const dir = mkdtempSync(join(tmpdir(), "keyrelease-secret-"));
    try {
      const { core, made } = counted(await crypto());
      const list = listSecrets(standIn(dir, { stdout: "[]", exit: 3 }).wrangler);
      await expect(list("production")).rejects.toThrow(/wrangler secret list failed \(exit 3\)/);
      const failure = await makeSecret(core, { kind: "master", env: "production", generation: 1 }, store().put, list).catch((error: unknown) => error);
      expect(String(failure)).toMatch(/couldn't confirm generation 1 is free \(wrangler secret list failed \(exit 3\)\); nothing was made/);
      expect(made).not.toHaveBeenCalled();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("writes a local secret into .dev.vars, replacing its own line and keeping the others", () => {
    const dir = mkdtempSync(join(tmpdir(), "keyrelease-secret-"));
    try {
      const path = join(dir, ".dev.vars");
      devVarsPut(path, "MASTER_SECRET_1", "first");
      writeFileSync(path, `${readFileSync(path, "utf8")}BACKEND_URL=http://127.0.0.1:8080\n`);
      devVarsPut(path, "MASTER_SECRET_1", "second");
      expect(readFileSync(path, "utf8")).toBe("BACKEND_URL=http://127.0.0.1:8080\nMASTER_SECRET_1=second\n");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
