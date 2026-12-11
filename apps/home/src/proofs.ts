// What a home relies on workerd for, off Cloudflare, proven on a pinned binary under the home's own configuration (./config.ts) with a small
// Worker in place of your Sylo's bundle (fixtures/proof-worker.js): SQL storage and alarms in a folder on disk that outlive a restart,
// hibernatable sockets that outlive the object, `blockConcurrencyWhile` holding requests until a start finishes, the keeper reached on a unix
// socket (on Windows, a loopback port), a writable disk service, and no request reaching this computer or a private network, by address or by a
// name resolving to one.

import { lookup } from "node:dns/promises";
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { networkInterfaces, tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { rootsFor } from "./build.ts";
import { HOME_OBJECTS_KEY, homeArgs, homeConfig, type KeeperAddress } from "./config.ts";
import { listenKeeper, WINDOWS } from "./testing.ts";
import { type Running, startWorkerd, workerdBinary } from "./workerd.ts";

const WORKER = new URL("fixtures/proof-worker.js", import.meta.url);
/** workerd lets an object with no request and only hibernatable sockets go after about 10 seconds; this is past it, with room. */
const HIBERNATE_WAIT_MS = 13_000;
// A test's limit for work that starts and stops a workerd process: at vitest's default 5 s a busy machine cuts these off before they answer.
const PROOF_TEST_MS = 30_000;
/** How long after it is set the proofs' alarm is due: past a restart of the runtime. */
const ALARM_IN_MS = 1500;
/** A name public DNS resolves to 192.168.0.1 (a service that answers any address written into the name). */
const PRIVATE_NAME = "192.168.0.1.sslip.io";
/** What a place's own folder holds: nothing written through the blob folder may add to it. */
const PLACE_ENTRIES = ["blobs", "bridge", "config.capnp", "do", "proof-worker.js"];

/** A place on disk for one home: its folders, its configuration, and a folder name with a space, as `Application Support` has. */
interface Place {
  readonly root: string;
  readonly config: string;
  readonly objects: string;
  readonly blobs: string;
  readonly keeper: string;
}

function makePlace(egress: "public" | "public and private"): Place {
  const root = mkdtempSync(join(tmpdir(), "sylo home-"));
  const [objects, blobs, sockets] = [join(root, "do"), join(root, "blobs"), join(root, "bridge")];
  for (const folder of [objects, blobs, sockets]) {
    mkdirSync(folder);
  }
  copyFileSync(WORKER, join(root, "proof-worker.js"));
  // The proofs' configuration is the home's, but for its compatibility flags (see `describeProofs`) and, for the controls, the egress.
  const roots = rootsFor(process.platform);
  let config = homeConfig({
    modules: [{ name: "proof-worker.js", type: "esModule" }],
    compatibilityDate: "2026-08-15",
    compatibilityFlags: [],
    environment: "local",
    ...(roots === undefined ? {} : { roots }),
  });
  if (egress === "public and private") {
    config = config.replace('allow = ["public"]', 'allow = ["public", "private"]');
  }
  writeFileSync(join(root, "config.capnp"), config);
  return { root, config: join(root, "config.capnp"), objects, blobs, keeper: join(sockets, "keeper.sock") };
}

function start(binary: string, place: Place, keeper: KeeperAddress): Promise<Running> {
  return startWorkerd(binary, homeArgs({ config: place.config, objects: place.objects, blobs: place.blobs, keeper, port: 0, controlFd: 3 }));
}

function listen(server: Server, at: { readonly port: number; readonly host: string }): Promise<void> {
  return new Promise((resolve) => server.listen(at.port, at.host, resolve));
}

/** A private IPv4 address of this computer's own, if it has one, where a server on every interface answers. */
function lanAddress(): string | undefined {
  const all = Object.values(networkInterfaces()).flatMap((entries) => entries ?? []);
  return all.find((entry) => entry.family === "IPv4" && !entry.internal && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(entry.address))?.address;
}

/**
 * The proofs on the pinned binary. Both run the edge's compatibility date; neither takes the edge's `nodejs_compat` flag, which is that date's
 * default.
 */
export function describeProofs(): void {
  const binary = workerdBinary();

  describe(`workerd ${binary.version} under the home's configuration`, { timeout: PROOF_TEST_MS }, () => {
    const place = makePlace("public");
    const keeperSeen: string[] = [];
    const keeper = createServer((request, response) => {
      let body = "";
      request.on("data", (chunk: Buffer) => {
        body += chunk.toString("utf8");
      });
      request.on("end", () => {
        keeperSeen.push(`${request.method} ${request.url} ${body}`);
        response.end("the keeper answered");
      });
    });
    const target = createServer((_request, response) => response.end("reached"));
    let targetPort = 0;
    let keeperAt: KeeperAddress;
    let home: Running;
    const get = async (path: string, init?: RequestInit): Promise<Response> => fetch(`http://127.0.0.1:${home.port}${path}`, init);
    const json = async (path: string, init?: RequestInit): Promise<unknown> => (await get(path, init)).json();
    const blob = (path: string): string => `/blob?path=${encodeURIComponent(path)}`;

    beforeAll(async () => {
      keeperAt = await listenKeeper(keeper, place.keeper);
      await listen(target, { port: 0, host: "0.0.0.0" });
      const address = target.address();
      targetPort = typeof address === "object" && address !== null ? address.port : 0;
      home = await start(binary.path, place, keeperAt);
    });

    afterAll(async () => {
      await home.stop();
      keeper.close();
      target.close();
      rmSync(place.root, { recursive: true, force: true });
    });

    it("holds every request to a starting object until its blockConcurrencyWhile ends", async () => {
      const startedAt = Date.now();
      const answers = (await Promise.all(Array.from({ length: 5 }, () => json("/start?object=fresh")))) as { started: boolean; instance: string }[];
      expect(Date.now() - startedAt).toBeGreaterThanOrEqual(250);
      expect(answers.every((answer) => answer.started)).toBe(true);
      expect(new Set(answers.map((answer) => answer.instance)).size).toBe(1);
    });

    it("keeps SQL storage and a set alarm in its folder on disk, and fires the alarm after a restart", async () => {
      expect(await json("/put?what=before")).toMatchObject({ instance: expect.any(String) });
      expect(await json(`/alarm?in=${ALARM_IN_MS}`)).toMatchObject({ at: expect.any(Number) });
      const files = readdirSync(join(place.objects, HOME_OBJECTS_KEY));
      expect(files.some((file) => file.endsWith(".sqlite"))).toBe(true);
      await home.stop();
      home = await start(binary.path, place, keeperAt);
      expect(await json("/rows")).toEqual(["before"]);
      // The alarm's own write is what is waited for, not a fixed pause: a restart on a busy machine is slower than the alarm's delay.
      const { instance } = (await json("/start")) as { instance: string };
      await vi.waitFor(async () => expect(await json("/rows")).toEqual(["before", `alarm by ${instance}`]), { timeout: PROOF_TEST_MS });
      expect(await json("/alarm/at")).toEqual({ at: null });
    });

    it(
      "keeps a hibernatable socket open while its object is let go, and wakes a new instance for the next message, the socket's attachment kept",
      async () => {
        const socket = new WebSocket(`ws://127.0.0.1:${home.port}/socket?object=sleeper`);
        await new Promise((resolve, reject) => {
          socket.addEventListener("open", resolve, { once: true });
          socket.addEventListener("error", reject, { once: true });
        });
        const next = (): Promise<{ instance: string; attachment: { openedBy: string }; sockets: number }> =>
          new Promise((resolve) => socket.addEventListener("message", (event) => resolve(JSON.parse(String(event.data))), { once: true }));
        socket.send("first");
        const first = await next();
        expect(first.attachment.openedBy).toBe(first.instance);
        await new Promise((resolve) => setTimeout(resolve, HIBERNATE_WAIT_MS));
        socket.send("second");
        const second = await next();
        expect(second.instance).not.toBe(first.instance);
        expect(second.attachment.openedBy).toBe(first.instance);
        expect(second.sockets).toBe(1);
        socket.close();
      },
      HIBERNATE_WAIT_MS + 10_000,
    );

    it(`reaches the keeper ${WINDOWS ? "on its loopback port" : "on its unix socket, under a folder whose name has a space"}`, async () => {
      expect(keeperAt).toEqual(WINDOWS ? { port: expect.any(Number) } : place.keeper);
      expect(place.keeper).toContain(" ");
      expect(await json("/keeper")).toEqual({ status: 200, body: "the keeper answered" });
      expect(keeperSeen).toEqual(["POST /backend/v1/intents from the runtime"]);
    });

    it("writes, reads and deletes files in its blob folder, and nowhere above it", async () => {
      expect((await get(blob("ab/blob-1"), { method: "PUT", body: "sealed bytes" })).ok).toBe(true);
      expect(readdirSync(join(place.blobs, "ab"))).toEqual(["blob-1"]);
      expect(await (await get(blob("ab/blob-1"))).text()).toBe("sealed bytes");
      expect((await get(blob("ab/blob-1"), { method: "DELETE" })).ok).toBe(true);
      expect((await get(blob("ab/blob-1"))).status).toBe(404);
      for (const path of ["../escape", "%2e%2e/escape", "..%2fescape", "%2E%2E%2Fescape", "ab/..%2F..%2Fescape", ".hidden"]) {
        const written = await get(blob(path), { method: "PUT", body: "x" });
        expect(readdirSync(place.root).sort(), path).toEqual(PLACE_ENTRIES);
        if (written.ok) {
          // A URL's dot segments are taken out before it is sent, so such a path lands inside the folder, never above it.
          expect(
            readdirSync(place.blobs).some((entry) => entry.includes("escape")),
            path,
          ).toBe(true);
        }
      }
      expect(readdirSync(place.blobs)).not.toContain(".hidden");
    });

    it.runIf(WINDOWS)("takes none of Windows's own ways out of its blob folder: its other separator, a drive, a device or a file's second stream", async () => {
      const outside = join(place.root, "escape");
      const ways = ["..%5cescape", "ab%5c..%5c..%5cescape", "%5cescape", encodeURIComponent(outside), outside.replaceAll("\\", "/")];
      for (const path of [...ways, "NUL", "CON", "COM1", "AUX", "ab/NUL", "ab%3Aescape", "ab::$DATA"]) {
        expect((await get(blob(path), { method: "PUT", body: "x" })).ok, path).toBe(false);
        expect(readdirSync(place.root).sort(), path).toEqual(PLACE_ENTRIES);
      }
      // A backslash in a URL is a slash by the time it is sent, so this path's dot segments are taken out and it lands inside the folder.
      expect((await get(blob("..\\inside"), { method: "PUT", body: "x" })).ok).toBe(true);
      expect(readdirSync(place.blobs)).toContain("inside");
      expect(readdirSync(place.root).sort()).toEqual(PLACE_ENTRIES);
    });

    it("refuses requests to this computer and to private networks, by address and by a name that resolves to one, at the address workerd checks", async () => {
      const lan = lanAddress();
      const live = [
        `http://127.0.0.1:${targetPort}/`,
        `http://localhost:${targetPort}/`,
        `http://[::ffff:127.0.0.1]:${targetPort}/`,
        `http://0.0.0.0:${targetPort}/`,
        `http://127.1:${targetPort}/`,
        `http://2130706433:${targetPort}/`,
        ...(lan === undefined ? [] : [`http://${lan}:${targetPort}/`]),
        // A keeper on a loopback port is on this computer too: the runtime reaches it through its own binding, never as an address.
        ...(typeof keeperAt === "string" ? [] : [`http://127.0.0.1:${keeperAt.port}/`]),
      ];
      const dark = [
        `http://[::1]:${targetPort}/`,
        "http://192.168.0.1/",
        "http://192.168.255.254:8080/",
        "http://10.0.0.1/",
        "http://172.16.0.1/",
        "http://169.254.169.254/",
        // The security pass's additions (docs/security/home.md): carrier-grade NAT, a container's credentials address, and IPv6 link-local
        // and unique-local, where a router or a cloud's IPv6 metadata service answers.
        "http://100.64.0.1/",
        "http://169.254.170.2/",
        "http://[fe80::1]/",
        "http://[fc00::1]/",
        "http://[fd00:ec2::254]/",
      ];
      for (const to of [...live, ...dark]) {
        const blocked = home.stderr().split("blocked by restrictPeers").length;
        const startedAt = Date.now();
        expect(await json(`/egress?to=${encodeURIComponent(to)}`), to).toMatchObject({ reached: false });
        // Refused before any packet leaves, not timed out: workerd says why.
        expect(Date.now() - startedAt, to).toBeLessThan(2000);
        expect(home.stderr().split("blocked by restrictPeers").length, to).toBeGreaterThan(blocked);
      }
    });

    it("refuses a public name that resolves to 192.168.0.1", async (context) => {
      const resolved = await lookup(PRIVATE_NAME, { family: 4 }).catch(() => undefined);
      if (resolved?.address !== "192.168.0.1") {
        context.skip(`${PRIVATE_NAME} doesn't resolve here`);
      }
      const blocked = home.stderr().split("blocked by restrictPeers").length;
      expect(await json(`/egress?to=${encodeURIComponent(`http://${PRIVATE_NAME}/`)}`)).toMatchObject({ reached: false });
      expect(home.stderr().split("blocked by restrictPeers").length).toBeGreaterThan(blocked);
    });

    it("reaches public addresses over TLS", async (context) => {
      const online = await fetch("https://example.com/", { signal: AbortSignal.timeout(5000) }).catch(() => undefined);
      if (online === undefined) {
        context.skip("no network here");
      }
      const answer = await json(`/egress?to=${encodeURIComponent("https://example.com/")}`);
      // The Worker sees a bare internal error: workerd's own line says why.
      const logged = home.stderr().split("\n");
      const failed = logged.findLast((line) => line.includes("tls.c++")) ?? "no TLS failure logged";
      expect(answer, failed).toMatchObject({ reached: true, status: 200 });
    });
  });

  describe(`workerd ${binary.version} with private networks allowed, the control`, { timeout: PROOF_TEST_MS }, () => {
    const place = makePlace("public and private");
    const keeper = createServer();
    const target = createServer((_request, response) => response.end("reached"));
    let home: Running;

    beforeAll(async () => {
      await listen(target, { port: 0, host: "0.0.0.0" });
      home = await start(binary.path, place, await listenKeeper(keeper, place.keeper));
    });

    afterAll(async () => {
      await home.stop();
      keeper.close();
      target.close();
      rmSync(place.root, { recursive: true, force: true });
    });

    it("reaches the same live addresses once its configuration allows them: the refusals above are the allow list's", async () => {
      const address = target.address();
      const port = typeof address === "object" && address !== null ? address.port : 0;
      const lan = lanAddress();
      for (const to of [`http://127.0.0.1:${port}/`, `http://localhost:${port}/`, ...(lan === undefined ? [] : [`http://${lan}:${port}/`])]) {
        const answer = await (await fetch(`http://127.0.0.1:${home.port}/egress?to=${encodeURIComponent(to)}`)).json();
        expect(answer, to).toEqual({ reached: true, status: 200, body: "reached" });
      }
    });
  });
}
