// The home's bundle, built from this commit as a computer gets it, running in the workerd a home ships with the configuration the build
// wrote: the front door answers its health check alone, and your Sylo's own class, reached as the relay will reach it, takes a client's
// connection, keeps its storage in the home's folder, and asks for its account's chain through the keeper, signed with no key of ours.
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildHome, HOME_WORKER, IMAGE_SANDBOX } from "./build.ts";
import { HOME_OBJECTS_KEY, homeArgs } from "./config.ts";
import { listenKeeper } from "./testing.ts";
import { type Running, startWorkerd, workerdBinary } from "./workerd.ts";

/**
 * A second Worker beside the home's, for the test alone, bound to the home's own `Sylo` namespace: it passes a connection on to an account's
 * object with the headers the edge sets, as the relay will once it exists.
 */
const PROBE = `export default {
  fetch(request, env) {
    const url = new URL(request.url);
    const name = url.searchParams.get("name");
    const headers = new Headers(request.headers);
    headers.set("sylo-user-id", name);
    return env.SYLO.get(env.SYLO.idFromName(name)).fetch(new Request(request, { headers }));
  },
};
`;

function withProbe(config: string): string {
  return config
    .replace("  services = [\n", '  services = [\n    (name = "probe", worker = .probe),\n')
    .replace("  sockets = [", '  sockets = [(name = "probe", http = (), service = "probe"), ')
    .concat(`
const probe :Workerd.Worker = (
  modules = [(name = "probe.js", esModule = embed "probe.js")],
  compatibilityDate = "2026-08-15",
  bindings = [(name = "SYLO", durableObjectNamespace = (className = "Sylo", serviceName = "home"))],
);
`);
}

describe("the home's bundle in workerd", () => {
  const root = mkdtempSync(join(tmpdir(), "sylo home boot-"));
  const folders = { bundle: join(root, "bundle"), objects: join(root, "do"), blobs: join(root, "blobs"), bridge: join(root, "bridge") };
  const keeperSeen: { readonly method: string; readonly url: string; readonly headers: Record<string, unknown> }[] = [];
  // The agent's secret, which the keeper gives the runtime over the bridge alone (the home spec, rule 43).
  const agent = Buffer.alloc(32, 7).toString("base64url");
  const keeper = createServer((request, response) => {
    if (request.url === "/local") {
      const local = { port: 1, secret: Buffer.alloc(32, 6).toString("base64url"), agent };
      response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(local));
      return;
    }
    keeperSeen.push({ method: request.method ?? "", url: request.url ?? "", headers: { ...request.headers } });
    response.writeHead(503, { "content-type": "application/json" }).end(JSON.stringify({ error: "unavailable" }));
  });
  let home: Running;

  beforeAll(async () => {
    for (const folder of [folders.objects, folders.blobs, folders.bridge]) {
      mkdirSync(folder);
    }
    const built = buildHome(folders.bundle, "staging");
    expect(built.modules.map((module) => module.type)).toEqual(["esModule", "wasm"]);
    const config = join(folders.bundle, "test-config.capnp");
    writeFileSync(config, withProbe(readFileSync(built.config, "utf8")));
    writeFileSync(join(folders.bundle, "probe.js"), PROBE);
    const keeperAt = await listenKeeper(keeper, join(folders.bridge, "keeper.sock"));
    const args = homeArgs({ config, objects: folders.objects, blobs: folders.blobs, keeper: keeperAt, port: 0, controlFd: 3 });
    home = await startWorkerd(workerdBinary().path, [...args.slice(0, -1), "--socket-addr=probe=127.0.0.1:0", ...args.slice(-1)], ["http", "probe"]);
  }, 60_000);

  afterAll(async () => {
    await home.stop();
    keeper.close();
    rmSync(root, { recursive: true, force: true });
  });

  it("is built as the configuration names it: the Worker, the crypto core's module, the picture engine with its licence, and nothing else", () => {
    // The module's name starts with its content hash, so it is named for its place rather than sorted by it.
    const names = readdirSync(folders.bundle).map((name) => (/^[0-9a-f]+-sylo_crypto\.wasm$/.test(name) ? "<hash>-sylo_crypto.wasm" : name));
    const engine = [IMAGE_SANDBOX.code, IMAGE_SANDBOX.wasm, ...IMAGE_SANDBOX.licences];
    expect(names.sort()).toEqual([HOME_WORKER, "config.capnp", "probe.js", "test-config.capnp", "<hash>-sylo_crypto.wasm", ...engine].sort());
  });

  // The desktop app carries the bundle, and its check refuses any file that names a folder of the machine that built it (rust_checks.py app-paths).
  it("names no folder of the machine that built it", () => {
    const checkout = fileURLToPath(new URL("../../../", import.meta.url)).replace(/[\\/]$/, "");
    for (const name of readdirSync(folders.bundle)) {
      const text = readFileSync(join(folders.bundle, name), "latin1");
      // The checkout's own path: a system folder's name alone (Linux's "/tmp") is in the picture library's code as its own.
      for (const path of [checkout, checkout.replaceAll("\\", "/")]) {
        expect(text.includes(path), `${name} names ${path}`).toBe(false);
      }
    }
  });

  it("answers the keeper's health check, and nothing else, at its front door", async () => {
    const health = await fetch(`http://127.0.0.1:${home.port}/health`);
    expect(await health.json()).toEqual({ ok: true });
    expect((await fetch(`http://127.0.0.1:${home.port}/connect`)).status).toBe(404);
    expect((await fetch(`http://127.0.0.1:${home.port}/health`, { method: "POST" })).status).toBe(404);
  });

  it("runs your Sylo's class: a client's connection is taken, its storage is on the home's disk, and its chain is asked of the keeper", async () => {
    const account = Buffer.alloc(32, 3).toString("base64url");
    const socket = new WebSocket(`ws://127.0.0.1:${home.ports.probe}/?name=${account}.main`, "sylo");
    await new Promise((resolve, reject) => {
      socket.addEventListener("open", resolve, { once: true });
      socket.addEventListener("error", reject, { once: true });
    });
    expect(socket.protocol).toBe("sylo");
    const frames: unknown[] = [];
    socket.addEventListener("message", (event) => frames.push(JSON.parse(String(event.data))));
    socket.send(JSON.stringify({ v: 1, type: "hello", minor: 0, afterSeq: 0, client: "test/1.0" }));
    for (let waited = 0; (frames.length === 0 || keeperSeen.length === 0) && waited < 15_000; waited += 100) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    expect(frames.length, JSON.stringify(frames)).toBeGreaterThan(0);
    expect(readdirSync(join(folders.objects, HOME_OBJECTS_KEY)).some((file) => file.endsWith(".sqlite"))).toBe(true);
    const [asked] = keeperSeen;
    expect(keeperSeen.length, `${JSON.stringify(frames)} ${home.stderr()}`).toBeGreaterThan(0);
    expect(asked?.method).toBe("GET");
    expect(asked?.url).toMatch(/^\/backend\/v1\/bundle\?from=\d+$/);
    expect(asked?.headers["sylo-account"]).toBe(account);
    expect(Object.keys(asked?.headers ?? {}).filter((header) => header === "sylo-key" || header === "sylo-signature")).toEqual([]);
    socket.close();
  }, 30_000);

  it("takes the agent's routes only with the agent's secret, and from no browser", async () => {
    const account = Buffer.alloc(32, 3).toString("base64url");
    const ask = (headers: Record<string, string>, body: unknown = { account, purpose: "backup" }) =>
      fetch(`http://127.0.0.1:${home.port}/package`, { method: "POST", headers, body: JSON.stringify(body) });
    const header = "Sylo-Agent";
    for (const headers of [{}, { [header]: Buffer.alloc(32, 8).toString("base64url") }, { [header]: agent, origin: "https://example.com" }]) {
      const refused = await ask(headers);
      expect(refused.status, JSON.stringify(headers)).toBe(403);
      expect(await refused.text()).toBe("");
    }
    expect((await ask({ [header]: agent }, { account, purpose: "move" })).status).toBe(400);
    expect((await ask({ [header]: agent }, { account, purpose: "backup", extra: "x" })).status).toBe(400);
    // The secret taken, the object answers: with no chain pinned it can't seal a package, and says so without a key ever asked for.
    const taken = await ask({ [header]: agent });
    expect(taken.status, home.stderr()).toBe(503);
    expect(await taken.json()).toEqual({ error: "unavailable" });
    expect(keeperSeen.some((seen) => seen.url.startsWith("/release") || seen.url === "/ticket")).toBe(false);
  }, 30_000);
});
