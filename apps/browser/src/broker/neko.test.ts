import { createSocket } from "node:dgram";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer as createHttpServer, type IncomingMessage, type ServerResponse } from "node:http";
import { createServer, type Socket as NetSocket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { childEnv, readStart } from "./main.ts";
import { MAX_PICTURE_BYTES, NEKO_SECRET_NAMES, Neko, nekoEnv, readNekoSecrets } from "./neko.ts";
import { heldBy } from "./relay-bridge.ts";

const MADE = { apiToken: "api-token", viewerPassword: "viewer-password", port: 8080 };
const RELAY = { urls: ["turns:turn.example.com:443?transport=tcp"], username: "box-user", credential: "box-credential" };
const RELAY_HOST = "turn.example.com";
const UDP_RELAY = `turn:${RELAY_HOST}:3478?transport=udp`;

describe("neko's environment", () => {
  it("listens on the box's loopback, with the broker's credentials, locked controls and no implicit hosting", () => {
    const env = nekoEnv({ TZ: "UTC", NEKO_SERVER_BIND: ":8080" }, MADE, undefined);
    expect(env).toMatchObject({
      TZ: "UTC",
      NEKO_SERVER_BIND: "127.0.0.1:8080",
      NEKO_SESSION_API_TOKEN: "api-token",
      NEKO_MEMBER_MULTIUSER_USER_PASSWORD: "viewer-password",
      NEKO_SESSION_COOKIE_ENABLED: "false",
      NEKO_SESSION_IMPLICIT_HOSTING: "false",
      NEKO_SESSION_LOCKED_CONTROLS: "true",
    });
    expect(JSON.parse(String(env.NEKO_MEMBER_MULTIUSER_USER_PROFILE))).toMatchObject({ can_watch: true, can_host: true, can_access_clipboard: true });
    expect(env.NEKO_MEMBER_MULTIUSER_ADMIN_PASSWORD).toMatch(/^[\w-]{43}$/);
  });

  it("turns off the chat, file transfer and open-in-app plugins and the metrics page, whatever the box's environment asked", () => {
    const asked = { NEKO_CHAT_ENABLED: "true", NEKO_FILETRANSFER_ENABLED: "true", NEKO_OPENINAPP_ENABLED: "true", NEKO_SERVER_METRICS: "true" };
    expect(nekoEnv(asked, MADE, RELAY)).toMatchObject({
      NEKO_CHAT_ENABLED: "false",
      NEKO_FILETRANSFER_ENABLED: "false",
      NEKO_OPENINAPP_ENABLED: "false",
      NEKO_PLUGINS_ENABLED: "false",
      NEKO_SERVER_METRICS: "false",
      NEKO_SERVER_PPROF: "false",
    });
  });

  it("turns neko's screencast on, whatever the box's environment asked, for a window that watches by pictures", () => {
    expect(nekoEnv({}, MADE, undefined).NEKO_CAPTURE_SCREENCAST_ENABLED).toBe("true");
    expect(nekoEnv({ NEKO_CAPTURE_SCREENCAST_ENABLED: "false" }, MADE, RELAY).NEKO_CAPTURE_SCREENCAST_ENABLED).toBe("true");
  });

  it("listens where a local box's runner says, and takes the admin password it gives", () => {
    const env = nekoEnv({ SYLO_BOX_NEKO_BIND: ":8080", NEKO_MEMBER_MULTIUSER_ADMIN_PASSWORD: "dev" }, MADE, undefined);
    expect(env.NEKO_SERVER_BIND).toBe(":8080");
    expect(env.NEKO_MEMBER_MULTIUSER_ADMIN_PASSWORD).toBe("dev");
  });

  it("streams through the relay once your Sylo set one, and hands viewers no ICE servers of neko's", () => {
    const local = [{ urls: ["stun:stun.example.com:3478"] }];
    const before = nekoEnv({ NEKO_WEBRTC_ICESERVERS_BACKEND: JSON.stringify(local) }, MADE, undefined);
    expect(before.NEKO_WEBRTC_ICESERVERS_BACKEND).toBe(JSON.stringify(local));
    const after = nekoEnv({ NEKO_WEBRTC_ICESERVERS_BACKEND: JSON.stringify(local) }, MADE, RELAY);
    expect(JSON.parse(String(after.NEKO_WEBRTC_ICESERVERS_BACKEND))).toEqual([RELAY]);
    expect(after.NEKO_WEBRTC_ICESERVERS_FRONTEND).toBe("[]");
  });
});

describe("Chrome's and neko's environment", () => {
  it("never holds the start's id or secret", () => {
    const env = childEnv({ SYLO_BOX_START: "a", SYLO_BOX_SECRET: "b", TZ: "UTC", HOME: undefined });
    expect(env).toEqual({ TZ: "UTC" });
    expect(Object.keys(nekoEnv(env, MADE, RELAY))).not.toContain("SYLO_BOX_SECRET");
  });
});

describe("neko's secrets", () => {
  it("are taken from the entry's file by name, and are in no environment but neko's", () => {
    const [token, admin] = NEKO_SECRET_NAMES;
    const text = [`${admin}=made=up`, `${token}=tok`, "TZ=UTC", "NOT_A_SECRET=x", ""].join("\n");
    expect(readNekoSecrets(text)).toEqual({ [String(admin)]: "made=up", [String(token)]: "tok" });
    const env = childEnv({ TZ: "UTC", ...Object.fromEntries(NEKO_SECRET_NAMES.map((name) => [name, "made-up"])), NEKO_SERVER_BIND: "0.0.0.0:8080" });
    expect(env).toEqual({ TZ: "UTC", NEKO_SERVER_BIND: "0.0.0.0:8080" });
  });
});

describe("the start file", () => {
  it("gives the start's id and secret, or nothing when either is missing or malformed", () => {
    const start = "AAAAAAAAAAAAAAAAAAAAAA";
    const secret = "s".repeat(43);
    expect(readStart(`SYLO_BOX_START=${start}\nSYLO_BOX_SECRET=${secret}\n`)).toEqual({ start, secret });
    expect(readStart(`SYLO_BOX_START=${start}\nSYLO_BOX_SECRET=\n`)).toBeUndefined();
    expect(readStart(`SYLO_BOX_START=short\nSYLO_BOX_SECRET=${secret}\n`)).toBeUndefined();
  });
});

// A stand-in for neko: answers /health on its port, writes down the TURN servers it was given and its pid, and, when asked, sends a TURN
// Allocate to the first of them from a UDP socket of its own every tenth of a second, as neko's relay gathering would.
const STAND_IN = `
const { createServer } = require("node:http");
const { createSocket } = require("node:dgram");
const { writeFileSync } = require("node:fs");
const servers = process.env.NEKO_WEBRTC_ICESERVERS_BACKEND ?? "";
writeFileSync(process.argv[2], servers);
if (process.argv[4]) writeFileSync(process.argv[4], String(process.pid));
createServer((_, response) => response.end("ok")).listen(Number(process.argv[3]), "127.0.0.1");
if (process.env.STAND_IN_SEND === "1") {
  const port = Number(JSON.parse(servers)[0].urls[0].match(/:(\\d+)\\?/)[1]);
  const socket = createSocket("udp4");
  const allocate = Buffer.alloc(20);
  allocate.writeUInt16BE(0x0003, 0);
  allocate.writeUInt32BE(0x2112a442, 4);
  socket.bind(0, "127.0.0.1", () => setInterval(() => socket.send(allocate, port, "127.0.0.1"), 100));
}
process.on("SIGINT", () => process.exit(0));
`;

async function freePort(): Promise<number> {
  const server = createServer().listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  const address = server.address();
  await new Promise((resolve) => server.close(resolve));
  return typeof address === "object" && address !== null ? address.port : 0;
}

describe("neko and the relay's bridge", () => {
  it("gives neko a relay over TLS as a TURN server over UDP on the loopback, with the same credential, and closes it with neko", async () => {
    const dir = mkdtempSync(join(tmpdir(), "neko-bridge-"));
    try {
      writeFileSync(join(dir, "neko.cjs"), STAND_IN);
      const port = await freePort();
      const given = join(dir, "given.json");
      const neko = new Neko({ binary: process.execPath, args: [join(dir, "neko.cjs"), given, String(port)], env: {}, port, logFile: undefined });
      // the relay over UDP, as the edge gives it from 1.21, is neko's as it is; the one over TLS is bridged
      await neko.start({ ...RELAY, urls: [UDP_RELAY, ...RELAY.urls] });
      const [server] = JSON.parse(readFileSync(given, "utf8")) as [{ urls: string[]; username: string; credential: string }];
      expect(server.username).toBe(RELAY.username);
      expect(server.credential).toBe(RELAY.credential);
      expect(server.urls).toHaveLength(2);
      expect(server.urls[0]).toBe(UDP_RELAY);
      const bridge = Number(server.urls[1]?.match(/^turn:127\.0\.0\.1:(\d+)\?transport=udp$/)?.at(1));
      expect(bridge).toBeGreaterThan(0);
      // the bridge's counts, for view_close's answer (rule 52): numbers only, nothing carried yet
      const counts = neko.relayCounts();
      expect(counts).toMatchObject({ connections: 0, carried: 0, open: 0, up_allocate: 0, down_data: 0 });
      expect(Object.values(counts ?? {}).every((value) => value === 0)).toBe(true);
      await neko.stop();
      expect(neko.relayCounts()).toBeUndefined();
      // a relay neko reaches over UDP alone has no bridge, so no counts: view_close answers without them
      await neko.start({ ...RELAY, urls: [UDP_RELAY] });
      expect(neko.relayCounts()).toBeUndefined();
      await neko.stop();
      // the bridge's port is free again once neko stopped
      const socket = createSocket("udp4");
      await new Promise<void>((resolve, reject) => {
        socket.once("error", reject);
        socket.bind(bridge, "127.0.0.1", () => resolve());
      });
      socket.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  /** A relay over TCP on the loopback that counts the connections the bridge opens to it. */
  async function countingRelay(): Promise<{ port: number; connections: NetSocket[]; close: () => void }> {
    const connections: NetSocket[] = [];
    const server = createServer((socket) => {
      connections.push(socket);
      socket.on("error", () => undefined);
    }).listen(0, "127.0.0.1");
    await new Promise((resolve) => server.once("listening", resolve));
    const address = server.address();
    const close = (): void => {
      for (const socket of connections) {
        socket.destroy();
      }
      server.close();
    };
    return { port: typeof address === "object" && address !== null ? address.port : 0, connections, close };
  }

  async function started(env: Record<string, string>) {
    const dir = mkdtempSync(join(tmpdir(), "neko-fence-"));
    writeFileSync(join(dir, "neko.cjs"), STAND_IN);
    const relay = await countingRelay();
    const port = await freePort();
    const asked: number[] = [];
    const neko = new Neko({
      binary: process.execPath,
      args: [join(dir, "neko.cjs"), join(dir, "given.json"), String(port), join(dir, "pid")],
      env,
      port,
      logFile: undefined,
      holds: (owner, from) => {
        asked.push(owner);
        return heldBy(owner, from);
      },
    });
    await neko.start({ urls: [`turn:127.0.0.1:${relay.port}?transport=tcp`], username: "box-user", credential: "box-credential" });
    const [server] = JSON.parse(readFileSync(join(dir, "given.json"), "utf8")) as [{ urls: string[] }];
    const bridge = Number(server.urls[0]?.match(/^turn:127\.0\.0\.1:(\d+)\?transport=udp$/)?.at(1));
    const pid = Number(readFileSync(join(dir, "pid"), "utf8"));
    const stop = async (): Promise<void> => {
      await neko.stop();
      relay.close();
      rmSync(dir, { recursive: true, force: true });
    };
    return { neko, relay, bridge, pid, asked, stop };
  }

  it("asks whose a port is of neko's own process, and carries nothing from another's", async () => {
    const box = await started({});
    try {
      const other = createSocket("udp4");
      await new Promise<void>((resolve) => other.bind(0, "127.0.0.1", () => resolve()));
      const allocate = Buffer.alloc(20);
      allocate.writeUInt16BE(0x0003, 0);
      allocate.writeUInt32BE(0x2112a442, 4);
      other.send(allocate, box.bridge, "127.0.0.1");
      await new Promise((resolve) => setTimeout(resolve, 300));
      other.close();
      expect(box.asked).toEqual([box.pid]);
      expect(box.pid).not.toBe(process.pid);
      expect(box.relay.connections).toHaveLength(0);
    } finally {
      await box.stop();
    }
  });

  it.runIf(process.platform === "linux")("carries what neko's own socket sends, by the kernel's own tables", async () => {
    const box = await started({ STAND_IN_SEND: "1" });
    try {
      const deadline = Date.now() + 5000;
      while (box.relay.connections.length === 0 && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      expect(box.relay.connections).toHaveLength(1);
      expect(new Set(box.asked)).toEqual(new Set([box.pid]));
    } finally {
      await box.stop();
    }
  });
});

describe("ending a view's session in neko (rule 52)", () => {
  /** neko's API on a port of its own, answering every call with `status`; the calls it got are returned with it. */
  async function api(status: number): Promise<{ readonly neko: Neko; readonly calls: string[]; readonly stop: () => void }> {
    const calls: string[] = [];
    const server = createHttpServer((request, response) => {
      calls.push(`${request.method} ${request.url}`);
      response.statusCode = status;
      response.end();
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    const port = typeof address === "object" && address !== null ? address.port : 0;
    const neko = new Neko({ binary: "none", args: [], env: {}, port, logFile: undefined });
    return { neko, calls, stop: () => server.close() };
  }

  it("is done when neko ends it, or no longer knows it, and fails when neko refuses, since the stream may still be up", async () => {
    const session = { id: "id/1", token: "t" };
    for (const [status, ok] of [
      [204, true],
      [404, true],
      [500, false],
      [401, false],
    ] as const) {
      const box = await api(status);
      try {
        if (ok) {
          await expect(box.neko.remove(session)).resolves.toBeUndefined();
        } else {
          await expect(box.neko.remove(session)).rejects.toThrow(`with ${status}`);
        }
        expect(box.calls).toEqual(["DELETE /api/sessions/id%2F1"]);
      } finally {
        box.stop();
      }
    }
  });
});

describe("a view's picture from neko's screencast (rule 126)", () => {
  async function screencast(respond: (request: IncomingMessage, response: ServerResponse) => void) {
    const requests: { url: string | undefined; authorization: string | undefined }[] = [];
    const server = createHttpServer((request, response) => {
      requests.push({ url: request.url, authorization: request.headers.authorization });
      respond(request, response);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    const port = typeof address === "object" && address !== null ? address.port : 0;
    return { neko: new Neko({ binary: "none", args: [], env: {}, port, logFile: undefined }), requests, stop: () => server.close() };
  }
  const session = { id: "id-1", token: "the-view-token" };

  it("asks for the screencast with the view's own token and returns the JPEG as neko made it", async () => {
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 5]);
    const box = await screencast((_request, response) => {
      response.setHeader("content-type", "image/jpeg");
      response.end(jpeg);
    });
    try {
      expect(Buffer.from(await box.neko.picture(session))).toEqual(jpeg);
      expect(box.requests).toEqual([{ url: "/api/room/screen/cast.jpg", authorization: "Bearer the-view-token" }]);
    } finally {
      box.stop();
    }
  });

  it("fails, saying only the status, when neko has no screencast, and refuses a picture past the limit", async () => {
    const none = await screencast((_request, response) => {
      response.statusCode = 400;
      response.end("screencast pipeline is not enabled");
    });
    const big = await screencast((_request, response) => response.end(Buffer.alloc(MAX_PICTURE_BYTES + 1)));
    try {
      await expect(none.neko.picture(session)).rejects.toThrow("with 400");
      await expect(none.neko.picture(session)).rejects.not.toThrow(/the-view-token|enabled/);
      await expect(big.neko.picture(session)).rejects.toThrow("too big");
    } finally {
      none.stop();
      big.stop();
    }
  });
});
