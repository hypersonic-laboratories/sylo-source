// The build script (build.mjs): what it refuses, and that the page it writes pins its script, and the script its module, by hash.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { PRODUCTION_HQ_ORIGIN, STAGING_APP_ORIGIN, STAGING_KEY_PAGE } from "@sylo/protocol/deployments";
import { afterAll, describe, expect, it } from "vitest";

const script = fileURLToPath(new URL("../build.mjs", import.meta.url));
const scratch = mkdtempSync(join(tmpdir(), "sylo-keys-build-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));
const wasm = join(scratch, "core.wasm");
// Whether the repository pins a release key for staging (keys/staging.json, SIGNING.md): then a staging build has the service worker.
const STAGING_PINNED = existsSync(fileURLToPath(new URL("../keys/staging.json", import.meta.url)));
const WASM = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]);
writeFileSync(wasm, WASM);

function run(args: readonly string[]): { readonly status: number | null; readonly stdout: string; readonly stderr: string } {
  // biome-ignore lint/style/noProcessEnv: the build is run as a person runs it, with the environment around it.
  return spawnSync(process.execPath, [script, ...args], { encoding: "utf8", env: process.env });
}

function built(name: string, ...args: string[]): { readonly out: string; readonly files: Map<string, Buffer> } {
  const out = join(scratch, name);
  const result = run([...args, "--wasm", wasm, "--out", out]);
  expect(result.stderr).toBe("");
  expect(result.status).toBe(0);
  return { out, files: new Map(readdirSync(out).map((file) => [file, readFileSync(join(out, file))])) };
}

const sha256 = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");
const sri = (bytes: Uint8Array): string => `sha384-${createHash("sha384").update(bytes).digest("base64")}`;

describe("the key page's build", () => {
  it("bundles with the esbuild this package pins, resolved by name from its own directory, and no other", async () => {
    const pinned = JSON.parse(readFileSync(fileURLToPath(new URL("../package.json", import.meta.url)), "utf8")).devDependencies.esbuild;
    expect(pinned).toMatch(/^\d+\.\d+\.\d+$/);
    const resolved = createRequire(script)("esbuild/package.json").version;
    expect(resolved).toBe(pinned);
    // The build reads no variable to find its bundler.
    expect(readFileSync(script, "utf8")).not.toMatch(/SYLO_ESBUILD|process\.env/);
  });

  it("refuses without a deployment, with a fixed one given other origins, or a preview or local one without two of its own", () => {
    for (const args of [[], ["--env", "nonsense"], ["--env", ""]]) {
      const result = run([...args, "--out", "/nonexistent-out"]);
      // biome-ignore lint/security/noSecrets: the build's usage line.
      expect([result.status, result.stderr.includes("--env production|staging|preview|local")], args.join(" ")).toEqual([2, true]);
    }
    expect(run(["--env", "production", "--app", "https://evil.example", "--out", "/nonexistent-out"]).stderr).toContain("drop --key-page, --app and --edge");
    for (const args of [
      ["--env", "preview"],
      ["--env", "preview", "--key-page", "https://keys.example", "--app", "https://keys.example"],
      ["--env", "preview", "--key-page", "http://keys.example", "--app", "https://app.example"],
      ["--env", "local", "--key-page", "http://localhost:8790", "--app", "*"],
    ]) {
      const result = run([...args, "--out", "/nonexistent-out"]);
      expect([result.status, result.stderr.includes("needs --key-page, --app, --api and --edge")], args.join(" ")).toEqual([2, true]);
    }
    const notWasm = join(scratch, "not.wasm");
    writeFileSync(notWasm, "<html>");
    expect(run(["--env", "staging", "--api", "https://api.staging.example", "--wasm", notWasm, "--out", "/nonexistent-out"]).stderr).toContain(
      "isn't a WebAssembly module",
    );
  });

  it("builds with the key page's module when it is named the Workers' release module that sits beside it, and refuses one beside it with no chats", () => {
    // The names of the calls a key page makes for a browser's chats, which the key page's module holds and the Workers' module doesn't.
    const calls = [
      "talk.open_key_set",
      "talk.make_key_set",
      "talk.open_invite",
      "talk.open_message",
      "talk.seal_message",
      "talk.open_group_name",
      "talk.open_member_name",
      "talk.make_removal",
      "talk.make_entries",
      "talk.make_alert",
      "talk.make_group_alert",
      "web_device.seal_chats",
      "web_device.open_chats",
    ];
    const modules = join(scratch, "modules");
    mkdirSync(modules);
    const workers = join(modules, "sylo_crypto.wasm");
    const keyPage = Buffer.concat([WASM, Buffer.from(calls.join(","))]);
    writeFileSync(workers, WASM);
    writeFileSync(join(modules, "sylo_crypto_key_page.wasm"), keyPage);
    const args = ["--env", "staging", "--api", "https://api.staging.example", "--wasm", workers];
    const out = join(scratch, "beside");
    const result = run([...args, "--out", out]);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(`building with ${join(modules, "sylo_crypto_key_page.wasm")}`);
    expect(readdirSync(out)).toContain(`core.${sha256(keyPage).slice(0, 16)}.wasm`);
    // The key page's module named itself is taken as it is.
    const direct = run([...args.slice(0, -1), join(modules, "sylo_crypto_key_page.wasm"), "--out", join(scratch, "direct")]);
    expect([direct.status, direct.stdout]).toEqual([0, ""]);
    expect(readdirSync(join(scratch, "direct"))).toContain(`core.${sha256(keyPage).slice(0, 16)}.wasm`);
    // One beside it that has lost a call is refused, never built with either.
    writeFileSync(join(modules, "sylo_crypto_key_page.wasm"), Buffer.concat([WASM, Buffer.from(calls.slice(1).join(","))]));
    const refused = run([...args, "--out", join(scratch, "refused")]);
    expect(refused.status).toBe(2);
    expect(refused.stderr).toContain("lacks the key page's calls");
  });

  it("writes a page that names its script by hash, and a script that names the module by hash with the deployment's origins", () => {
    const { files } = built("staging", "--env", "staging", "--api", "https://api.staging.example");
    const names = [...files.keys()].sort();
    expect(names).toHaveLength(STAGING_PINNED ? 5 : 4);
    expect(names.includes("sw.js")).toBe(STAGING_PINNED);
    const find = (extension: string): string => names.find((name) => name.endsWith(extension) && name !== "sw.js") as string;
    const [core, html, page, release] = [find(".wasm"), find(".html"), find(".js"), find(".json")];
    expect([html, release]).toEqual(["index.html", "release.json"]);
    expect(core).toBe(`core.${sha256(WASM).slice(0, 16)}.wasm`);
    const scriptBytes = files.get(page) as Buffer;
    expect(page).toBe(`page.${sha256(scriptBytes).slice(0, 16)}.js`);
    const text = (files.get(html) as Buffer).toString("utf8");
    expect(text).toContain(`<script src="/${page}" integrity="${sri(scriptBytes)}" defer></script>`);
    // The page has one script, the build's, and nothing else that runs or loads: its styles are in the script.
    expect(text.match(/<script/g)).toHaveLength(1);
    expect(text).not.toMatch(/<link|<style/);
    expect(text).not.toMatch(/<iframe|<object|\son\w+=/i);
    const bundled = scriptBytes.toString("utf8");
    expect(bundled).toContain(`/${core}`);
    expect(bundled).toContain(sri(WASM));
    expect(bundled).toContain(STAGING_KEY_PAGE);
    expect(bundled).toContain(STAGING_APP_ORIGIN);
    // No string ever becomes code: the page's policy requires Trusted Types and allows no eval.
    expect(bundled).not.toMatch(/\beval\(|new Function|innerHTML|outerHTML|document\.write|insertAdjacentHTML/);
    expect(JSON.parse((files.get(release) as Buffer).toString("utf8"))).toEqual({
      environment: "staging",
      keyPage: STAGING_KEY_PAGE,
      app: STAGING_APP_ORIGIN,
      files: [
        { path: "/", sha256: sha256(files.get(html) as Buffer) },
        { path: `/${page}`, sha256: sha256(scriptBytes) },
        { path: `/${core}`, sha256: sha256(WASM) },
        ...(STAGING_PINNED ? [{ path: "/sw.js", sha256: sha256(files.get("sw.js") as Buffer) }] : []),
      ],
    });
    // The service worker is there, and the page registers it, exactly when a release key is pinned for staging.
    expect(bundled).toContain(STAGING_PINNED ? "serviceWorker:!0" : "serviceWorker:!1");
    // Its answers carry the page's headers, which let staging's app frame the page, and the app inside HQ.
    if (STAGING_PINNED) {
      expect((files.get("sw.js") as Buffer).toString("utf8")).toContain(`frame-ancestors ${STAGING_APP_ORIGIN} ${PRODUCTION_HQ_ORIGIN}; `);
    }
  });

  it("lets a preview build serve the crypto core as staging, for a personal environment that runs as staging, and nothing else", () => {
    const preview = [
      "--env",
      "preview",
      "--key-page",
      "https://keys.dev.example",
      "--app",
      "https://app.dev.example",
      "--api",
      "https://api.dev.example",
      "--edge",
      "https://edge.dev.example",
    ];
    const plain = [...built("preview-plain", ...preview).files].find(([n]) => n.startsWith("page."))?.[1] as Buffer;
    const asStaging = [...built("preview-core", ...preview, "--core-env", "staging").files].find(([n]) => n.startsWith("page."))?.[1] as Buffer;
    expect(plain.toString("utf8")).not.toContain('coreEnvironment:"staging"');
    expect(asStaging.toString("utf8")).toContain('coreEnvironment:"staging"');
    for (const args of [
      ["--env", "preview", ...preview.slice(2), "--core-env", "production"],
      ["--env", "staging", "--api", "https://api.staging.example", "--core-env", "staging"],
    ]) {
      const result = run([...args, "--wasm", wasm, "--out", "/nonexistent-out"]);
      expect([result.status, result.stderr.includes("--core-env takes only staging")], args.join(" ")).toEqual([2, true]);
    }
  });

  it("builds the service worker with the release keys it pins, and lists it in the release", () => {
    const pins = join(scratch, "pins.json");
    const publicKey = "ab".repeat(32);
    writeFileSync(pins, JSON.stringify({ keys: [{ generation: 1, publicKey }] }));
    const { files } = built(
      "pinned",
      "--env",
      "local",
      "--key-page",
      "http://localhost:8790",
      "--app",
      "http://localhost:8091",
      "--api",
      "http://localhost:8787",
      "--edge",
      "http://localhost:8788",
      "--release-keys",
      pins,
    );
    const worker = (files.get("sw.js") as Buffer).toString("utf8");
    expect(worker).toContain(publicKey);
    // A local build has no HQ: its app is the one ancestor.
    expect(worker).toContain("frame-ancestors http://localhost:8091; ");
    expect(worker).not.toMatch(/\beval\(|new Function|importScripts/);
    const release = JSON.parse((files.get("release.json") as Buffer).toString("utf8")) as { files: { path: string; sha256: string }[] };
    expect(release.files.find((file) => file.path === "/sw.js")?.sha256).toBe(sha256(files.get("sw.js") as Buffer));
    const page = [...files.keys()].find((name) => /^page\..*\.js$/.test(name)) ?? "";
    expect((files.get(page) as Buffer).toString("utf8")).toContain("serviceWorker:!0");
    writeFileSync(pins, JSON.stringify({ keys: [] }));
    const refused = run([
      "--env",
      "local",
      "--key-page",
      "http://localhost:8790",
      "--app",
      "http://localhost:8091",
      "--api",
      "http://localhost:8787",
      "--edge",
      "http://localhost:8788",
      "--release-keys",
      pins,
      "--wasm",
      wasm,
      "--out",
      join(scratch, "none"),
    ]);
    expect([refused.status, refused.stderr.includes("pins 0 keys")]).toEqual([2, true]);
  });

  it("makes the same bytes from the same sources", () => {
    const first = built(
      "again-1",
      "--env",
      "local",
      "--key-page",
      "http://localhost:8790",
      "--app",
      "http://localhost:8091",
      "--api",
      "http://localhost:8787",
      "--edge",
      "http://localhost:8788",
    );
    const second = built(
      "again-2",
      "--env",
      "local",
      "--key-page",
      "http://localhost:8790",
      "--app",
      "http://localhost:8091",
      "--api",
      "http://localhost:8787",
      "--edge",
      "http://localhost:8788",
    );
    expect([...second.files.entries()]).toEqual([...first.files.entries()]);
  });

  // Production pins the committed keys/production.json alone (src/release/sign.ts, `productionPins`): release.test.ts holds what that refuses,
  // a missing file first, and the build stops with exit 2 on any of it rather than write an unsigned page that would deploy and join nothing.
  it("makes other bytes for production, with the service worker of its own pinned key and none of staging's", () => {
    const production = built("production", "--env", "production");
    const staging = built("staging-other", "--env", "staging", "--api", "https://api.example.invalid");
    const pageName = (files: Map<string, Buffer>): string => [...files.keys()].find((name) => /^page\..*\.js$/.test(name)) ?? "";
    expect(pageName(production.files)).not.toBe(pageName(staging.files));
    expect(production.files.get(pageName(production.files))?.toString("utf8")).toContain('environment:"production"');
    const pinned = (name: string): string[] =>
      (JSON.parse(readFileSync(fileURLToPath(new URL(`../keys/${name}.json`, import.meta.url)), "utf8")) as { keys: { publicKey: string }[] }).keys.map(
        (key) => key.publicKey,
      );
    const worker = production.files.get("sw.js")?.toString("utf8") ?? "";
    expect(pinned("production").map((key) => worker.includes(key))).toEqual(pinned("production").map(() => true));
    expect(pinned("staging").filter((key) => worker.includes(key))).toEqual([]);
    const release = JSON.parse(production.files.get("release.json")?.toString("utf8") ?? "{}") as { environment?: string; files?: { path: string }[] };
    expect([release.environment, release.files?.some((file) => file.path === "/sw.js")]).toEqual(["production", true]);
  });

  // A pins file names no deployment: one given by hand could be staging's, and production's page would take releases signed for staging.
  it("refuses a pins file given by hand for production, staging's committed one included, whether or not production's is pinned", () => {
    const own = join(scratch, "by-hand.json");
    writeFileSync(own, JSON.stringify({ environment: "production", keys: [{ generation: 1, publicKey: "cd".repeat(32) }] }));
    const committed = fileURLToPath(new URL("../keys/staging.json", import.meta.url));
    for (const pins of [own, ...(STAGING_PINNED ? [committed] : [])]) {
      const out = join(scratch, "production-by-hand");
      const refused = run(["--env", "production", "--release-keys", pins, "--wasm", wasm, "--out", out]);
      expect([refused.status, refused.stderr.includes("drop --release-keys")], pins).toEqual([2, true]);
      expect(existsSync(out)).toBe(false);
    }
  });
});
