import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { STAGING_APP_ORIGIN, STAGING_KEY_PAGE } from "@sylo/protocol/deployments";
import { afterAll, describe, expect, it } from "vitest";
import {
  type Deployment,
  MAX_SEQ,
  MAX_SEQ_JUMP,
  type Manifest,
  manifestBytes,
  readManifest,
  readSignature,
  SIGNING_CONTEXT,
  sha256Hex,
  signedMessage,
  verifyRelease,
} from "./manifest.ts";
import {
  assertSameBuild,
  generateKey,
  lastSigned,
  manifestFor,
  pinnedKeys,
  productionPins,
  readKey,
  refuseInCi,
  signRelease,
  testKey,
  verifyFolder,
} from "./sign.ts";

const subtle = globalThis.crypto.subtle;
const STAGING: Deployment = { environment: "staging", keyPage: STAGING_KEY_PAGE, app: STAGING_APP_ORIGIN };
const scratch = mkdtempSync(join(tmpdir(), "sylo-keys-release-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const FILES = { "index.html": "<!doctype html>", "page.0123456789abcdef.js": "void 0", "core.0123456789abcdef.wasm": "\0asm", "sw.js": "void 1" };

/** A build's folder as build.mjs writes it, with the hashes it names. */
async function buildFolder(name: string, deployment: Deployment = STAGING): Promise<string> {
  const dist = join(scratch, name);
  rmSync(dist, { recursive: true, force: true });
  mkdirSync(dist, { recursive: true });
  const files: { path: string; sha256: string }[] = [];
  for (const [file, text] of Object.entries(FILES)) {
    writeFileSync(join(dist, file), text);
    files.push({ path: file === "index.html" ? "/" : `/${file}`, sha256: await sha256Hex(subtle, new TextEncoder().encode(text)) });
  }
  writeFileSync(join(dist, "release.json"), JSON.stringify({ ...deployment, files }));
  return dist;
}

function manifest(seq = 1, deployment: Deployment = STAGING): Manifest {
  const hash = "ab".repeat(32);
  return {
    v: 1,
    ...deployment,
    seq,
    files: [
      { path: "/", sha256: hash },
      { path: "/page.0123456789abcdef.js", sha256: hash },
      { path: "/core.0123456789abcdef.wasm", sha256: hash },
      { path: "/sw.js", sha256: hash },
    ],
  };
}

describe("a release manifest", () => {
  it("is read only when it is for the expected deployment, with one file at each of the four paths and a seq from 1", () => {
    const bytes = manifestBytes(manifest());
    expect(readManifest(bytes, STAGING)).toEqual(manifest());
    expect(readManifest(bytes, { ...STAGING, app: "https://evil.example" })).toBeUndefined();
    expect(readManifest(bytes, { ...STAGING, environment: "production" })).toBeUndefined();
    const variants: unknown[] = [
      { ...manifest(), seq: 0 },
      { ...manifest(), seq: 1.5 },
      { ...manifest(), v: 2 },
      { ...manifest(), extra: true },
      { ...manifest(), files: manifest().files.slice(1) },
      { ...manifest(), files: [...manifest().files.slice(0, 3), { path: "/evil.js", sha256: "ab".repeat(32) }] },
      { ...manifest(), files: [...manifest().files.slice(0, 3), { path: "/page.0123456789abcdef.js", sha256: "ab".repeat(32) }] },
      { ...manifest(), files: [...manifest().files.slice(0, 3), { path: "/sw.js", sha256: "AB".repeat(32) }] },
    ];
    for (const variant of variants) {
      expect(readManifest(new TextEncoder().encode(JSON.stringify(variant)), STAGING), JSON.stringify(variant)).toBeUndefined();
    }
    expect(readManifest(new TextEncoder().encode("not json"), STAGING)).toBeUndefined();
  });

  it("is signed under its own context, and verifies only against the pinned key of the signature's generation", async () => {
    const key = testKey("a", "staging", 1);
    const other = testKey("b", "staging", 2);
    const bytes = manifestBytes(manifest());
    expect(new TextDecoder().decode(signedMessage(bytes).subarray(0, SIGNING_CONTEXT.length + 1))).toBe(`${SIGNING_CONTEXT}\0`);
    const signature = { generation: 1, signature: key.signature(signedMessage(bytes)) };
    const pinned = [{ generation: 1, publicKey: key.publicKey }];
    expect(await verifyRelease(subtle, pinned, bytes, signature)).toBe(true);
    // Another key, another generation, other bytes, or the bare bytes without the context: all refused.
    expect(await verifyRelease(subtle, [{ generation: 1, publicKey: other.publicKey }], bytes, signature)).toBe(false);
    expect(await verifyRelease(subtle, [{ generation: 2, publicKey: key.publicKey }], bytes, signature)).toBe(false);
    expect(await verifyRelease(subtle, pinned, manifestBytes(manifest(2)), signature)).toBe(false);
    expect(await verifyRelease(subtle, pinned, bytes, { generation: 1, signature: key.signature(bytes) })).toBe(false);
    expect(readSignature(new TextEncoder().encode(JSON.stringify(signature)))).toEqual(signature);
    for (const bad of [
      { generation: 0, signature: signature.signature },
      { generation: 1, signature: "00" },
      { ...signature, extra: 1 },
    ]) {
      expect(readSignature(new TextEncoder().encode(JSON.stringify(bad)))).toBeUndefined();
    }
  });
});

describe("the release tool", () => {
  it("never runs keygen or sign in CI", () => {
    expect(() => refuseInCi("sign", { CI: "true" })).toThrow("never runs in CI");
    expect(() => refuseInCi("keygen", { GITHUB_ACTIONS: "true" })).toThrow("never runs in CI");
    expect(() => refuseInCi("sign", {})).not.toThrow();
  });

  it("writes a key its holder alone can read, never over another, and refuses one others can read", () => {
    const file = join(scratch, "staging-1.key");
    const key = generateKey(file, "staging", 1);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(readFileSync(file, "utf8")).not.toContain(key.publicKey);
    expect(readKey(file, "staging").publicKey).toBe(key.publicKey);
    expect(() => readKey(file, "production")).toThrow("not a production");
    expect(() => generateKey(file, "staging", 1)).toThrow();
    chmodSync(file, 0o644);
    expect(() => readKey(file, "staging")).toThrow("can be read by others");
  });

  it("signs a build's release with a pinned key only, after hashing every file again, and the folder then verifies", async () => {
    const dist = await buildFolder("signed");
    const key = testKey("a", "staging", 1);
    const pinned = [{ generation: 1, publicKey: key.publicKey }];
    expect(() => signRelease(dist, STAGING, 1, testKey("b", "staging", 1), pinned)).toThrow("isn't pinned");
    signRelease(dist, STAGING, 7, key, pinned);
    const verified = await verifyFolder(dist, STAGING, pinned);
    expect(verified.seq).toBe(7);
    expect(verified.files.map((file) => file.path).sort()).toEqual(["/", "/core.0123456789abcdef.wasm", "/page.0123456789abcdef.js", "/sw.js"]);
    // A file changed after signing fails the check a deploy runs; a file changed before signing is never signed.
    writeFileSync(join(dist, "sw.js"), "void 2");
    await expect(verifyFolder(dist, STAGING, pinned)).rejects.toThrow("isn't the file the signed manifest names");
    expect(() => manifestFor(dist, STAGING, 8)).toThrow("build again");
    const fresh = await buildFolder("seq");
    expect(() => manifestFor(fresh, STAGING, 0)).toThrow("isn't a whole");
    await expect(verifyFolder(dist, STAGING, [{ generation: 1, publicKey: testKey("c", "staging", 1).publicKey }])).rejects.toThrow("isn't a pinned");
  });

  it("keeps its own record of the last seq it signed, and refuses one that isn't next or is a leap", async () => {
    const key = testKey("a", "staging", 1);
    const pinned = [{ generation: 1, publicKey: key.publicKey }];
    const file = join(scratch, "staging.seq");
    rmSync(file, { force: true });
    const dist = await buildFolder("ledger");
    expect(lastSigned({ file }, STAGING)).toBe(0);
    expect(() => signRelease(dist, STAGING, MAX_SEQ_JUMP + 1, key, pinned, { ledger: { file } })).toThrow("isn't one of the next");
    expect(() => signRelease(dist, STAGING, 0, key, pinned, { ledger: { file } })).toThrow("isn't one of the next");
    signRelease(dist, STAGING, 1, key, pinned, { ledger: { file } });
    expect(lastSigned({ file }, STAGING)).toBe(1);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    // The same seq again, an older one, and a leap are refused, and refused before anything is written.
    for (const seq of [1, 0, 2 + MAX_SEQ_JUMP]) {
      expect(() => signRelease(dist, STAGING, seq, key, pinned, { ledger: { file } }), `seq ${seq}`).toThrow("isn't one of the next");
    }
    signRelease(dist, STAGING, 2 + MAX_SEQ_JUMP - 1, key, pinned, { ledger: { file } });
    expect(lastSigned({ file }, STAGING)).toBe(1 + MAX_SEQ_JUMP);
    // A ledger belongs to one deployment, and `--last` only starts a ledger, never moves one.
    expect(() => lastSigned({ file }, { ...STAGING, keyPage: "https://keys.other.example" })).toThrow("is not the ledger");
    expect(() => lastSigned({ file, start: 5 }, STAGING)).toThrow("already exists");
    const fresh = join(scratch, "started.seq");
    rmSync(fresh, { force: true });
    expect(lastSigned({ file: fresh, start: 41 }, STAGING)).toBe(41);
    expect(() => signRelease(dist, STAGING, 41, key, pinned, { ledger: { file: fresh, start: 41 } })).toThrow("isn't one of the next");
    // A manifest above the ceiling is one nobody would accept, so it is never signed.
    expect(() => manifestFor(dist, STAGING, MAX_SEQ + 1)).toThrow("isn't a whole");
  });

  it("signs for a build only when its own build is byte for byte that one", async () => {
    const key = testKey("a", "staging", 1);
    const pinned = [{ generation: 1, publicKey: key.publicKey }];
    const mine = await buildFolder("mine");
    const theirs = await buildFolder("theirs");
    expect(() => assertSameBuild(mine, theirs)).not.toThrow();
    signRelease(mine, STAGING, 1, key, pinned, { sameAs: theirs });
    // CI's page differs by one byte, though release.json (which CI could have written to match) names a hash of its own.
    writeFileSync(join(theirs, "index.html"), "<!doctype html> ");
    expect(() => signRelease(mine, STAGING, 2, key, pinned, { sameAs: theirs })).toThrow("isn't byte for byte");
    writeFileSync(join(theirs, "index.html"), "<!doctype html>");
    rmSync(join(theirs, "sw.js"));
    expect(() => assertSameBuild(mine, theirs)).toThrow("isn't byte for byte");
  });

  // The tool is a command: its `verify` takes `--env staging` as the deploy job and the code owner give it, with no backend address (a staging
  // build's own setting, never the tool's), and says so when the folder isn't the signed one.
  it("verifies a staging build from the command line with no backend address, and refuses a changed file", async () => {
    const dist = await buildFolder("cli");
    const key = testKey("a", "staging", 1);
    const pins = join(scratch, "cli-pins.json");
    writeFileSync(pins, JSON.stringify({ keys: [{ generation: 1, publicKey: key.publicKey }] }));
    signRelease(dist, STAGING, 3, key, [{ generation: 1, publicKey: key.publicKey }]);
    const cli = fileURLToPath(new URL("./cli.ts", import.meta.url));
    const run = () => execFileSync(process.execPath, [cli, "verify", "--env", "staging", "--dist", dist, "--pins", pins], { encoding: "utf8", stdio: "pipe" });
    expect(run()).toContain("staging release 3: signed by a pinned key");
    writeFileSync(join(dist, "sw.js"), "void 2");
    expect(run).toThrow(/isn't the file the signed manifest names/);
  });

  // The signature committed for a deploy (SIGNING.md, route (a)) must be a pinned key's over exactly the manifest beside it, for this deployment.
  // The files it names are checked by the deploy job against its own build (`verify`); this holds what needs no build.
  it("keeps only a committed staging release that a pinned key signed, for staging", async () => {
    const folder = fileURLToPath(new URL("../../releases/staging", import.meta.url));
    const pins = fileURLToPath(new URL("../../keys/staging.json", import.meta.url));
    let bytes: Uint8Array;
    try {
      bytes = new Uint8Array(readFileSync(join(folder, "manifest.json")));
    } catch {
      return;
    }
    const signature = readSignature(new Uint8Array(readFileSync(join(folder, "manifest.sig"))));
    expect(signature, "manifest.sig reads").toBeDefined();
    expect(await verifyRelease(subtle, pinnedKeys(pins), bytes, signature as NonNullable<typeof signature>)).toBe(true);
    const read = readManifest(bytes, STAGING);
    expect(read?.seq, "a release for staging, its seq in range").toBeGreaterThanOrEqual(1);
  });

  // What `build.mjs --env production` pins: the folder's production.json alone, which must be production's own.
  it("takes production's pins only from a production.json that names production and shares no key with another environment's file", () => {
    const folder = mkdtempSync(join(scratch, "pins-"));
    const own = testKey("production", "production", 1).publicKey;
    const staging = testKey("staging", "staging", 1).publicKey;
    const write = (name: string, value: unknown): void => writeFileSync(join(folder, name), JSON.stringify(value));
    expect(() => productionPins(folder)).toThrow("doesn't exist");
    write("staging.json", { keys: [{ generation: 1, publicKey: staging }] });
    // Staging's file copied, with or without the name changed; staging's key beside production's own; a file that names nothing.
    const refused: readonly (readonly [unknown, string])[] = [
      [{ keys: [{ generation: 1, publicKey: staging }] }, '"environment": "production"'],
      [{ environment: "staging", keys: [{ generation: 1, publicKey: own }] }, '"environment": "production"'],
      [{ environment: "production", keys: [{ generation: 1, publicKey: staging }] }, "pins a key staging.json pins"],
      [
        {
          environment: "production",
          keys: [
            { generation: 1, publicKey: own },
            { generation: 2, publicKey: staging },
          ],
        },
        "pins a key staging.json pins",
      ],
      [{ environment: "production", keys: [] }, "pins 0 keys"],
    ];
    for (const [value, why] of refused) {
      write("production.json", value);
      expect(() => productionPins(folder), JSON.stringify(value)).toThrow(why);
    }
    write("production.json", { environment: "production", keys: [{ generation: 1, publicKey: own }] });
    expect(productionPins(folder)).toEqual([{ generation: 1, publicKey: own }]);
    // The committed folder: production's own pin reads, and is never staging's key.
    const committed = fileURLToPath(new URL("../../keys/", import.meta.url));
    const stagingPins = pinnedKeys(join(committed, "staging.json")).map((key) => key.publicKey);
    const pinned = productionPins(committed);
    expect(pinned.length).toBeGreaterThanOrEqual(1);
    expect(pinned.filter((key) => stagingPins.includes(key.publicKey))).toEqual([]);
  });

  it("reads one or two pinned keys, each with its generation", () => {
    const file = join(scratch, "pins.json");
    const key = testKey("a", "staging", 1).publicKey;
    writeFileSync(file, JSON.stringify({ keys: [{ generation: 1, publicKey: key }] }));
    expect(pinnedKeys(file)).toEqual([{ generation: 1, publicKey: key }]);
    for (const keys of [
      [],
      [1, 2, 3].map((generation) => ({ generation, publicKey: key })),
      [{ generation: 1, publicKey: "AB" }],
      [{ generation: 0, publicKey: key }],
      [
        { generation: 1, publicKey: key },
        { generation: 1, publicKey: testKey("b", "staging", 1).publicKey },
      ],
    ]) {
      writeFileSync(file, JSON.stringify({ keys }));
      expect(() => pinnedKeys(file), JSON.stringify(keys)).toThrow();
    }
  });
});
