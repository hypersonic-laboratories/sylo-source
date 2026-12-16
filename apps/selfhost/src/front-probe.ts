// The front door alone, tried inside the image by trials.ts (`frontdoor`), never part of a server: the image's Caddy with the Caddyfile the start
// writes, and a stand-in on each upstream's port that records the target and the address headers it was sent. It asks the cases below itself, then
// waits for one request from outside the container (through a published port), and prints what each upstream received as one JSON line.
import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { createServer, type IncomingHttpHeaders } from "node:http";
import { request } from "node:https";
import { connect } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import { caddyfile } from "./caddyfile.ts";
import { IMAGE, PORTS } from "./layout.ts";

/** The tunnel's prefix, one of the edge's paths, which the cases below follow with a dot segment. */
const TUNNEL = "/home/";

/** Targets the path split must send to no edge route it doesn't name, and the routes beside them that show each way it does send. */
export const PATH_CASES = [
  "/connect",
  "/health",
  "/dev/x",
  `${TUNNEL}../dev/x`,
  `${TUNNEL}%2e%2e/dev/x`,
  `${TUNNEL}../dev/x/`,
  "//connect",
  "/CONNECT",
  "/connect/",
  "/v1/map/..%2f..%2fdev",
  "/.well-known/sylo-server",
  // The front door's matcher ignores case and decodes escapes, so these reach the edge, which has no route by another spelling: its plain 404.
  "/.WELL-KNOWN/SYLO-SERVER",
  "/%2ewell-known/sylo-server",
  "/.well-known/sylo-server/",
  "/.well-known/sylo-serverx",
  "/.well-known/acme-challenge/probe",
  // The edge's site icons, which a server's front door doesn't send it: the backend's 404, and no fetch.
  "/v1/favicon",
] as const;

/** What a client forges, each from a documentation range, on an edge route and a backend one. */
export const FORGED = {
  "cf-connecting-ip": "198.51.100.7",
  "x-real-ip": "198.51.100.8",
  "x-forwarded-for": "198.51.100.9",
  forwarded: "for=198.51.100.10",
} as const;

export interface Received {
  readonly upstream: "edge" | "backend";
  readonly target: string;
  readonly headers: Readonly<Record<string, string | undefined>>;
}

export interface ProbeCase {
  readonly asked: string;
  readonly forged: boolean;
  readonly status: number;
  readonly received: Received | undefined;
}

const ADDRESS_HEADERS = ["cf-connecting-ip", "x-real-ip", "x-forwarded-for", "forwarded"] as const;

function addressHeaders(headers: IncomingHttpHeaders): Record<string, string | undefined> {
  return Object.fromEntries(ADDRESS_HEADERS.map((name) => [name, headers[name]?.toString()]));
}

function ask(path: string, id: string, extra: Readonly<Record<string, string>>): Promise<number> {
  return new Promise((resolve) => {
    const asked = request(
      { host: "127.0.0.1", port: PORTS.https, path, headers: { ...extra, "x-probe": id }, agent: false, rejectUnauthorized: false, timeout: 5_000 },
      (answer) => {
        answer.resume();
        answer.on("end", () => resolve(answer.statusCode ?? 0));
      },
    );
    asked.once("error", () => resolve(0));
    asked.once("timeout", () => asked.destroy(new Error("timed out")));
    asked.end();
  });
}

function opens(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect({ host: "127.0.0.1", port }, () => {
      socket.end();
      resolve(true);
    });
    socket.once("error", () => resolve(false));
  });
}

async function probe(): Promise<void> {
  const received = new Map<string, Received>();
  for (const [upstream, port] of [
    ["edge", PORTS.edge],
    ["backend", PORTS.backend],
  ] as const) {
    createServer((incoming, answer) => {
      received.set(String(incoming.headers["x-probe"]), { upstream, target: incoming.url ?? "", headers: addressHeaders(incoming.headers) });
      answer.end(upstream);
    }).listen(port, "127.0.0.1");
  }
  mkdirSync("/tmp/front", { recursive: true });
  writeFileSync("/tmp/front/Caddyfile", caddyfile({ address: { kind: "ipv4", host: "127.0.0.1" }, certificates: { kind: "internal" }, renewInterval: "10m" }));
  const front = spawn(IMAGE.caddy, ["run", "--config", "/tmp/front/Caddyfile", "--adapter", "caddyfile"], {
    env: { HOME: "/tmp/front", XDG_CONFIG_HOME: "/tmp/front", XDG_DATA_HOME: "/data/caddy" },
    stdio: "ignore",
  });
  for (let waited = 0; !(await opens(PORTS.https)); waited += 1) {
    if (waited > 60) {
      throw new Error("the front door never listened");
    }
    await sleep(500);
  }
  const cases: ProbeCase[] = [];
  const asks = [...PATH_CASES.map((path) => ({ path, forged: false })), { path: "/v1/place", forged: true }, { path: "/health", forged: true }];
  for (const [index, { path, forged }] of asks.entries()) {
    const id = `case-${index}`;
    const status = await ask(path, id, forged ? FORGED : {});
    cases.push({ asked: path, forged, status, received: received.get(id) });
  }
  process.stdout.write("probe.ready\n");
  let outside: Received | undefined;
  for (let waited = 0; outside === undefined && waited < 120; waited += 1) {
    outside = received.get("outside");
    await sleep(500);
  }
  front.kill("SIGTERM");
  process.stdout.write(`probe.report ${JSON.stringify({ cases, outside })}\n`);
  process.exit(0);
}

if (process.argv[2] === "--probe") {
  await probe();
}
