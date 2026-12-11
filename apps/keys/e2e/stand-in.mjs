// The backend and the edge as the key page's end-to-end run needs them (virtual-authenticator.mjs starts this): one process, two ports, that
// answers the routes the key page calls itself (DESIGN-3 D4), by the same in-memory relay and scripted phone the page's unit tests use
// (src/page/relay.fixture.ts: the real crypto core on a dev device approves the join the way crypto/wasm/test/shared/web-join.ts does). It
// checks what the page sends (the head must extend the chain, a request proof must be signed by the entry's background key) and keeps what
// it received, for the run to read at /__state on the control port. The backend and the edge answer over TLS with the certificate the run made
// (the browser trusts it by its public key); the controls are plain HTTP.
//
// Run with `node --conditions=@sylo/source stand-in.mjs --api-port N --edge-port N --control-port N --tls <dir> --key-page <origin>`: it loads the
// repository's TypeScript sources, which Node strips of their types. It prints one line, `ready`, when its ports answer, and stops when its
// parent does.

import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { createServer as createTlsServer } from "node:https";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { encodeServerFrame } from "@sylo/protocol/client/codec";
import { world } from "../src/page/relay.fixture.ts";

const { values } = parseArgs({
  options: {
    "api-port": { type: "string" },
    "edge-port": { type: "string" },
    "control-port": { type: "string" },
    tls: { type: "string" },
    "key-page": { type: "string" },
  },
});
const tls = { key: readFileSync(join(values.tls, "e2e.key")), cert: readFileSync(join(values.tls, "e2e.crt")) };
const controlPort = Number(values["control-port"]);
const keyPage = values["key-page"];
const apiPort = Number(values["api-port"]);
const edgePort = Number(values["edge-port"]);
// A failure inside the scripted phone is reported and the run goes on (the page then waits, as it would for a phone that never answered).
// biome-ignore lint/suspicious/noConsole: the run reads the stand-in's stderr.
process.on("uncaughtException", (error) => console.error(`stand-in: ${error.message}`));
const state = await world("staging");
// The scripted phone approves without being asked twice, and the run says which code it reads from the page.
state.auto.type = true;
state.auto.approve = true;
const verified = [];

const CORS = {
  "access-control-allow-origin": keyPage,
  "access-control-allow-headers": "authorization, content-type, sylo-proof",
  "access-control-allow-methods": "GET, POST, PUT, OPTIONS",
  "access-control-max-age": "60",
  vary: "Origin",
};

const json = (response, status, value) => {
  response.writeHead(status, { ...CORS, "content-type": "application/json", "cache-control": "no-store" });
  response.end(JSON.stringify(value));
};
const refuse = (response, code) => json(response, code === "unauthenticated" ? 401 : 400, { error: code });
const answer = (response, outcome, shape) => (outcome.ok ? json(response, 200, shape(outcome.value)) : refuse(response, outcome.code));
const b64 = (bytes) => encodeBase64url(bytes);
const read = (request) =>
  new Promise((resolve) => {
    const chunks = [];
    request.on("data", (chunk) => chunks.push(chunk));
    request.on("end", () => resolve(Buffer.concat(chunks)));
  });
// Fresh bytes of their own: Node's decoders hand back views into a shared pool, which the crypto core's bindings would read whole.
const bytesOf = (text) => Uint8Array.from(typeof text === "string" ? (decodeBase64url(text) ?? []) : []);
// biome-ignore lint/suspicious/noUnnecessaryConditions: the header may be absent (untyped here).
const bearerOf = (request) => /^Bearer (.+)$/.exec(request.headers.authorization ?? "")?.[1] ?? "";

// The vault the phone keeps for the account: one login the key page's fill engine can answer a request with (PASSWORD never leaves this process, and
// the run is told only whether an answer opened to it).
const LOGIN_ORIGIN = "https://login.example.com";
const PASSWORD = "e2e horse battery staple";
let sealedLogin;
const loginRecord = () => {
  if (sealedLogin === undefined) {
    const made = state.phone.device.sealVaultItem({
      chain: state.phone.chain,
      id: null,
      version: 1,
      now: state.time.now,
      contents: { kind: "login", origins: [LOGIN_ORIGIN], username: "ana@example.com", password: PASSWORD },
    });
    if (!made.ok) {
      throw new Error(`the stand-in could not seal a login: ${made.code}`);
    }
    sealedLogin = { scope: "vault", kind: "login", id: made.id, version: 1, at: state.time.now, envelope: b64(made.envelope) };
  }
  return sealedLogin;
};

// The edge's vault connection (client protocol rules 1077 and 1078) as far as the key page speaks it: the welcome with an activation key, the
// connection proof and the unlock statement each checked against the account's newest chain by the core's own checks, then the level and the
// requests the run sends, and the answers kept. Nothing here decides anything: it checks, tells and records.
const vault = {
  connections: 0,
  proofs: 0,
  unlocks: 0,
  locks: 0,
  closed: 0,
  unlocked: false,
  refused: [],
  answers: [],
  listed: [],
  socket: undefined,
};
const SPEECH = { minor: 273, caps: new Set(["web_vault", "autonomy"]) };

/** A text frame of RFC 6455 from a client (masked, a small payload) and the rest of the bytes, or none yet. */
function readFrame(buffer) {
  if (buffer.length < 2) {
    return undefined;
  }
  const opcode = buffer[0] & 0x0f;
  let length = buffer[1] & 0x7f;
  let at = 2;
  if (length === 126) {
    if (buffer.length < 4) {
      return undefined;
    }
    length = buffer.readUInt16BE(2);
    at = 4;
  } else if (length === 127) {
    if (buffer.length < 10) {
      return undefined;
    }
    length = Number(buffer.readBigUInt64BE(2));
    at = 10;
  }
  if (buffer.length < at + 4 + length) {
    return undefined;
  }
  const mask = buffer.subarray(at, at + 4);
  const payload = Buffer.from(buffer.subarray(at + 4, at + 4 + length));
  for (let index = 0; index < payload.length; index += 1) {
    payload[index] ^= mask[index % 4];
  }
  return { opcode, payload, rest: buffer.subarray(at + 4 + length) };
}

function writeFrame(socket, opcode, payload) {
  const head =
    payload.length < 126 ? Buffer.from([0x80 | opcode, payload.length]) : Buffer.from([0x80 | opcode, 126, payload.length >> 8, payload.length & 0xff]);
  socket.write(Buffer.concat([head, payload]));
}

function onUpgrade(request, socket) {
  const url = new URL(request.url ?? "/", "http://stand-in");
  const offered = String(request.headers["sec-websocket-protocol"] ?? "")
    .split(",")
    .map((each) => each.trim());
  const bearer = offered.find((each) => each.startsWith("sylo.bearer."));
  if (
    url.pathname !== "/connect" ||
    url.searchParams.get("role") !== "vault" ||
    bearer !== `sylo.bearer.${state.session.edgeToken}` ||
    !offered.includes("sylo")
  ) {
    socket.end("HTTP/1.1 400 Bad Request\r\n\r\n");
    return;
  }
  const accept = createHash("sha1").update(`${request.headers["sec-websocket-key"]}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest("base64");
  socket.write(
    `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\nSec-WebSocket-Protocol: sylo\r\n\r\n`,
  );
  vault.connections += 1;
  const crypto = state.phone.crypto;
  const activation = crypto.createActivation();
  const challenge = new Uint8Array(randomBytes(32));
  let proved;
  let pending = Buffer.alloc(0);
  const say = (frame) => writeFrame(socket, 1, Buffer.from(encodeServerFrame(frame, SPEECH)));
  const chain = () => {
    const opened = crypto.openChain({ heads: state.heads, pinned: null });
    if (!opened.ok) {
      throw new Error(`the stand-in could not open the chain: ${opened.code}`);
    }
    return opened.chain;
  };
  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: one case for each frame the key page sends, each checked and told.
  const heard = (frame) => {
    const now = Date.now();
    if (frame.type === "hello") {
      say({
        type: "welcome",
        minor: 273,
        serverMinor: 273,
        caps: ["web_vault"],
        activationKey: b64(activation.keyObject),
        challenge: b64(challenge),
      });
    } else if (frame.type === "vault_proof") {
      const checked = chain().verifyConnection({ proof: bytesOf(frame.proof), activation: activation.id, challenge, now });
      if (!checked.ok || checked.role !== "background") {
        vault.refused.push(`proof:${checked.ok ? checked.role : checked.code}`);
        say({ type: "vault_refused", code: "wrong_device" });
        return;
      }
      proved = checked.device;
      vault.proofs += 1;
      say({ type: "vault_state", unlocked: false });
    } else if (frame.type === "vault_unlock") {
      if (proved === undefined) {
        return;
      }
      const checked = chain().verifyWebUnlock({
        statement: bytesOf(frame.statement),
        resume: bytesOf(frame.resume),
        proved,
        activation: activation.id,
        challenge,
        now,
      });
      if (!checked.ok) {
        vault.refused.push(`unlock:${checked.code}`);
        say({ type: "vault_refused", code: checked.code });
        return;
      }
      vault.unlocks += 1;
      vault.unlocked = true;
      vault.socket = { say };
      say({ type: "vault_state", unlocked: true, until: checked.until });
    } else if (frame.type === "vault_lock") {
      vault.locks += 1;
      vault.unlocked = false;
      vault.socket = undefined;
    } else if (frame.type === "signin_answer") {
      vault.answers.push(frame);
    }
  };
  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: a client's frames cut out of the bytes read, each by its opcode.
  socket.on("data", (chunk) => {
    pending = Buffer.concat([pending, chunk]);
    for (let frame = readFrame(pending); frame !== undefined; frame = readFrame(pending)) {
      pending = frame.rest;
      if (frame.opcode === 8) {
        socket.end();
      } else if (frame.opcode === 9) {
        writeFrame(socket, 10, frame.payload);
      } else if (frame.opcode === 1) {
        try {
          heard(JSON.parse(frame.payload.toString("utf8")));
        } catch (error) {
          vault.refused.push(`threw:${error instanceof Error ? error.message : String(error)}`);
        }
      }
    }
  });
  socket.on("close", () => {
    vault.closed += 1;
    vault.unlocked = false;
    vault.socket = undefined;
  });
  socket.on("error", () => undefined);
}

/** The run asks for a sign-in: the level at Transcendence and a request for the login, sent to the unlocked connection; the page's answer is opened with the box's key. */
async function signin() {
  if (vault.socket === undefined) {
    return { sent: false };
  }
  const crypto = state.phone.crypto;
  const run = `run-${vault.answers.length + 1}`;
  const made = crypto.createFillKey({ run, start: b64(new Uint8Array(16).fill(9)) });
  if (!made.ok) {
    throw new Error(`the stand-in could not make a fill key: ${made.code}`);
  }
  const fill = new Uint8Array(16).fill(5);
  const now = Date.now();
  const before = vault.answers.length;
  vault.socket.say({ type: "autonomy", version: 1, level: "transcendence", acts: "transcendence", actsFirst: true, at: now, store: "stand-in" });
  vault.socket.say({
    type: "signin",
    requestId: `request-${before + 1}`,
    state: "open",
    runId: run,
    fill: b64(fill),
    key: b64(made.fillKey.key),
    origin: LOGIN_ORIGIN,
    top: LOGIN_ORIGIN,
    field: "password",
    username: false,
    expires: now + 3_600_000,
  });
  for (let waited = 0; waited < 10_000 && vault.answers.length === before; waited += 100) {
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  const given = vault.answers[before];
  if (given === undefined) {
    return { sent: true, answered: false };
  }
  const opened = made.fillKey.openFill({ fill, field: "password", origin: LOGIN_ORIGIN, top: LOGIN_ORIGIN, now: Date.now(), sealed: bytesOf(given.sealed) });
  return { sent: true, answered: true, requestId: given.requestId === `request-${before + 1}`, opens: opened.ok && JSON.stringify(opened).includes(PASSWORD) };
}

// The routes the key page calls (DESIGN-3 D4), each answered by the relay the unit tests use.
const ROUTES = [
  {
    method: "POST",
    pattern: /^\/v1\/pairings$/,
    run: async ({ response, parsed }) =>
      answer(
        response,
        await state.relay.postPairing({
          id: bytesOf(parsed.id),
          kind: parsed.kind,
          exp: parsed.exp,
          share: bytesOf(parsed.share),
          ticket: bytesOf(parsed.ticket),
        }),
        (value) => ({ id: parsed.id, lookup: value.lookup, exp: value.exp }),
      ),
  },
  {
    method: "POST",
    pattern: /^\/v1\/pairings\/([^/]+)\/poll$/,
    run: async ({ response, parsed, match }) =>
      answer(response, await state.relay.pollPairing(bytesOf(match[1]), bytesOf(parsed.ticket)), (value) => ({
        state: value.state,
        ...(value.share === undefined ? {} : { share: b64(value.share) }),
        ...(value.transfer === undefined ? {} : { transfer: b64(value.transfer) }),
        ...(value.session === undefined ? {} : { session: value.session }),
      })),
  },
  {
    method: "POST",
    pattern: /^\/v1\/pairings\/([^/]+)\/offer$/,
    run: async ({ response, parsed, match }) =>
      answer(
        response,
        await state.relay.postOffer(bytesOf(match[1]), { ticket: bytesOf(parsed.ticket), offer: bytesOf(parsed.offer), place: parsed.place }),
        () => ({}),
      ),
  },
  { method: "GET", pattern: /^\/v1\/place$/, run: async ({ response }) => answer(response, await state.relay.place(), (value) => ({ place: value })) },
  {
    method: "GET",
    pattern: /^\/v1\/bundle$/,
    run: async ({ request, response }) => answer(response, await state.relay.getBundle(bearerOf(request)), (heads) => ({ heads: heads.map(b64) })),
  },
  {
    method: "POST",
    pattern: /^\/v1\/bundle$/,
    run: async ({ request, response, parsed }) => answer(response, await state.relay.postHead(bearerOf(request), bytesOf(parsed.head)), () => ({})),
  },
  {
    method: "PUT",
    pattern: /^\/v1\/devices\/([^/]+)$/,
    run: async ({ request, response, parsed, match }) => {
      const proof = bytesOf(request.headers["sylo-proof"]);
      answer(response, await state.relay.putDevice(bearerOf(request), bytesOf(match[1]), parsed.platform, async () => proof), () => ({}));
    },
  },
  {
    method: "GET",
    pattern: /^\/v1\/scope-wraps\/([^/]+)$/,
    run: async ({ request, response, match }) => {
      const proof = bytesOf(request.headers["sylo-proof"]);
      answer(response, await state.relay.getScopeWraps(bearerOf(request), bytesOf(match[1]), async () => proof), (wraps) => ({
        wraps: wraps.map((wrap) => ({ scope: wrap.scope, epoch: wrap.epoch, envelope: b64(wrap.envelope) })),
      }));
    },
  },
  {
    method: "POST",
    pattern: /^\/v1\/cancel\/([^/]+)$/,
    run: async ({ response, parsed, match, now }) => {
      const cancel = bytesOf(parsed.cancel);
      const outcome = state.phone.chain.verifyCancel(cancel, now);
      verified.push(outcome.ok ? { ok: true, names: outcome.names } : { ok: false, code: outcome.code });
      answer(response, await state.relay.edgeCancel(bytesOf(match[1]), cancel), () => ({}));
    },
  },
  {
    method: "GET",
    pattern: /^\/v1\/records\/vault\/(login|never-fill|otp)$/,
    run: async ({ request, response, match }) => {
      if (bearerOf(request) !== state.session.backendToken) {
        refuse(response, "unauthenticated");
        return;
      }
      vault.listed.push(match[1]);
      json(response, 200, { records: match[1] === "login" ? [loginRecord()] : [] });
    },
  },
  {
    method: "POST",
    pattern: /^\/auth\/token$/,
    run: async ({ response, parsed }) => answer(response, await state.relay.renew(parsed.session), (value) => value),
  },
];

/** The run's controls for the vault connection: what it saw, and a sign-in request for it to answer. Whether `url` was one. */
async function vaultControl(url, request, response) {
  if (url.pathname === "/__vault") {
    const { connections, proofs, unlocks, locks, closed, unlocked, refused } = vault;
    json(response, 200, { connections, proofs, unlocks, locks, closed, unlocked, refused, answers: vault.answers.length, listed: vault.listed });
    return true;
  }
  if (url.pathname === "/__signin" && request.method === "POST") {
    json(response, 200, await signin());
    return true;
  }
  return false;
}

async function handle(request, response) {
  const url = new URL(request.url ?? "/", "http://stand-in");
  if (request.headers.origin !== undefined && request.headers.origin !== keyPage) {
    response.writeHead(403).end();
    return;
  }
  if (request.method === "OPTIONS") {
    response.writeHead(204, CORS).end();
    return;
  }
  // The run's own controls: never called by the page, and refused for any request with an Origin that isn't the key page's.
  if (url.pathname === "/__state") {
    json(response, 200, {
      registered: state.registered,
      cancels: state.cancels.length,
      verified,
      asked: state.asked,
      heads: state.heads.length,
      renewed: state.renewed,
    });
    return;
  }
  if (await vaultControl(url, request, response)) {
    return;
  }
  if (url.pathname === "/__shown" && request.method === "POST") {
    state.shown = JSON.parse((await read(request)).toString("utf8")).display;
    json(response, 200, {});
    return;
  }
  if (url.pathname === "/__wipe" && request.method === "POST") {
    state.registered.length = 0;
    state.cancels.length = 0;
    verified.length = 0;
    state.asked.length = 0;
    json(response, 200, {});
    return;
  }
  // biome-ignore lint/style/noProcessEnv: a debugging switch of the run.
  if (process.env.SYLO_STAND_IN_DEBUG !== undefined) {
    // biome-ignore lint/suspicious/noConsole: the debugging switch prints.
    console.error(`${request.method} ${url.pathname}`);
  }
  const now = Date.now();
  state.time.now = now;
  state.session.expires = now + 3_600_000;
  const body = await read(request);
  const parsed = body.length === 0 ? {} : JSON.parse(body.toString("utf8"));
  const route = ROUTES.find((candidate) => candidate.method === request.method && candidate.pattern.test(url.pathname));
  if (route === undefined) {
    json(response, 404, { error: "not_found" });
    return;
  }
  const match = route.pattern.exec(url.pathname) ?? [];
  await route.run({ request, response, parsed, match, now });
}

const serve = (request, response) =>
  handle(request, response).catch((error) => json(response, 500, { error: "stand_in", detail: String(error?.message ?? error) }));
// The backend and the edge answer over TLS (the browser reaches them by their names); the run's own controls, over plain HTTP on a port of their own.
const edgeServer = createTlsServer(tls, serve);
edgeServer.on("upgrade", onUpgrade);
const listeners = [
  [createTlsServer(tls, serve), apiPort],
  [edgeServer, edgePort],
  [createServer(serve), controlPort],
];
await Promise.all(
  listeners.map(
    ([server, port]) =>
      new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(port, "localhost", resolve);
      }),
  ),
);
// biome-ignore lint/suspicious/noConsole: the parent waits for this line.
console.log("ready");
process.stdin.resume();
process.stdin.on("end", () => process.exit(0));
