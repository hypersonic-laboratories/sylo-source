// The Worker a home runs on the person's own computer, which apps/home builds from this commit: your Sylo's own class, and on the home's one
// loopback socket a front door with these routes and nothing else (docs/specs/home/v1.md, rules 35, 43, 45, 47 and 48; device-host spec, rule 89):
// - `GET /health`, the agent's health check, which carries no secret and reaches no object;
// - `POST /package` and `POST /package/stored`, the agent's backups (rule 45), `POST /notice`, its notices (start, sleep, wake, update and
//   the drive's room, rule 47), `POST /activity`, what the runtime is working on, for the agent's updates (rule 48), and `POST /move`, a move in from the cloud
//   (rule 50), each with the agent's secret in `Sylo-Agent`, which only the agent and this runtime know (the keeper gives it over the bridge
//   alone): the object of the account the body names checks it, so the front door holds nothing;
// - `/host`, the desktop app's hands on this computer, a WebSocket with the per-boot secret in `Sylo-Local`, which the same object checks.
// A request a browser sends (`Origin`), without its secret, or of any other shape, is refused with 403 and nothing said. The person's devices
// reach their Sylo through the relay's end-to-end channel, which the object opens itself (./runtime.ts).

import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { syloStub } from "../sylo.ts";
import type { SyloEnv } from "../sylo-env.ts";
import { DISK_SPACES, type DiskSpace } from "./disk.ts";
import type { Notice } from "./runtime.ts";

// biome-ignore lint/performance/noBarrelFile: the runtime finds the Durable Object class among the main module's exports.
export { Sylo } from "../sylo.ts";

/** The header the agent's secret comes in; not exported, as every named export of this module is a handler to the runtime. */
const AGENT_HEADER = "Sylo-Agent";

/** The most an agent's request body holds: an account and a manifest of at most 65536 bytes, in base64url, as rule 41's bodies are read. */
const MAX_AGENT_BODY = 90_000;
/** The largest notice: an account and a word, as rule 41's bodies are read. */
const MAX_NOTICE_BODY = 8192;
/** The largest move's request (rule 50): a statement, a manifest of at most 65536 bytes and an activation key object, in base64url. */
const MAX_MOVE_BODY = 131_072;
const MOVE_STEPS = Object.freeze(["import", "sweep", "state", "leave", "stay", "dropped"] as const);

const ROUTES: Readonly<Record<string, "package" | "stored">> = Object.freeze({ "/package": "package", "/package/stored": "stored" });
const NOTICES: readonly Notice[] = Object.freeze(["start", "sleep", "wake", "update"] as const);
const ACCOUNT_TEXT = /^[A-Za-z0-9_-]{43}$/;

/**
 * The object the hands connect to: the account of the last notice its object took, and so the agent's own, since only a notice whose secret
 * the object checked is remembered. One home serves one account; nothing here is a key or a secret.
 */
// biome-ignore lint/plugin: the account a home serves, one per computer and never a key or a secret, learned from a notice its object checked.
let hosting: string | undefined;

function refused(): Response {
  return new Response(null, { status: 403 });
}

/** A JSON object of members `allowed` lists, each text but `again`, a boolean, or undefined. */
function bodyOf(text: string, allowed: readonly string[]): Readonly<Record<string, string | boolean>> | undefined {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (typeof json !== "object" || json === null || Array.isArray(json)) {
    return undefined;
  }
  const entries = Object.entries(json);
  const fits = ([key, value]: [string, unknown]): boolean => allowed.includes(key) && typeof value === (key === "again" ? "boolean" : "string");
  return entries.every(fits) ? (json as Record<string, string | boolean>) : undefined;
}

/** What an agent's request asks, read from its body: undefined for a body out of its route's form. */
interface AgentAsk {
  readonly account: Uint8Array;
  readonly again: boolean;
  readonly manifest?: Uint8Array;
  /** A move back's package (the home spec, rule 66): the leave record's statement id. */
  readonly move?: Uint8Array;
}

function askOf(text: string, route: "package" | "stored"): AgentAsk | undefined {
  const body = bodyOf(text, route === "package" ? ["account", "purpose", "move", "again"] : ["account", "manifest"]);
  const bytes = (value: string | boolean | undefined): Uint8Array | undefined => (typeof value === "string" ? decodeBase64url(value) : undefined);
  const account = bytes(body?.account);
  if (body === undefined || account?.length !== 32) {
    return undefined;
  }
  if (route === "package") {
    // A backup names no statement; a move back's package names its leave's, 32 bytes (rule 66).
    const statement = bytes(body.move);
    if (body.purpose === "backup" && !Object.hasOwn(body, "move")) {
      return { account, again: body.again === true };
    }
    return body.purpose === "move" && statement?.length === 32 ? { account, again: true, move: statement } : undefined;
  }
  const manifest = bytes(body.manifest);
  return manifest !== undefined && manifest.length > 0 ? { account, again: false, manifest } : undefined;
}

/** The agent's routes: the object of the account the body names answers, once it has checked the secret. */
async function agentRoute(request: Request, env: SyloEnv, route: "package" | "stored"): Promise<Response> {
  const secret = decodeBase64url(request.headers.get(AGENT_HEADER) ?? "");
  if (request.method !== "POST" || request.headers.has("Origin") || secret?.length !== 32) {
    return refused();
  }
  const text = await request.text();
  const ask = text.length > MAX_AGENT_BODY ? undefined : askOf(text, route);
  if (ask === undefined) {
    return Response.json({ error: "invalid_request" }, { status: 400 });
  }
  const { account, again, manifest, move: statement } = ask;
  const answer = await syloStub(env, `${encodeBase64url(account)}.main`).agentRoute({
    route,
    secret,
    again,
    ...(manifest === undefined ? {} : { manifest }),
    ...(statement === undefined ? {} : { move: statement }),
  });
  return answer.status === 403 ? refused() : new Response(answer.body, { status: answer.status, headers: { "content-type": "application/json" } });
}

/** What the agent tells the runtime: one of the computer's notices, or what is free on the store's drive (rule 47). */
type AgentNotice = { readonly notice: Notice } | { readonly notice: "disk"; readonly space: DiskSpace };

/** A notice's body: exactly `account` (base64url of 32 bytes) and `notice`, and `space` with `disk` alone, or undefined. */
function noticeOf(text: string): (AgentNotice & { readonly account: string }) | undefined {
  const body = bodyOf(text, ["account", "notice", "space"]);
  const account = body?.account;
  const asked = body?.notice;
  if (typeof account !== "string" || !ACCOUNT_TEXT.test(account)) {
    return undefined;
  }
  if (asked === "disk") {
    return DISK_SPACES.includes(body?.space as DiskSpace) ? { account, notice: "disk", space: body?.space as DiskSpace } : undefined;
  }
  return NOTICES.includes(asked as Notice) && !Object.hasOwn(body ?? {}, "space") ? { account, notice: asked as Notice } : undefined;
}

/** The agent's notice (rule 47): the object of the account the body names answers, once it has checked the secret. */
async function notice(request: Request, env: SyloEnv): Promise<Response> {
  const secret = decodeBase64url(request.headers.get(AGENT_HEADER) ?? "");
  if (request.headers.has("Origin") || secret?.length !== 32) {
    return refused();
  }
  const text = await request.text();
  const asked = text.length > MAX_NOTICE_BODY ? undefined : noticeOf(text);
  if (asked === undefined) {
    return Response.json({ error: "invalid_request" }, { status: 400 });
  }
  const name = `${asked.account}.main`;
  const { account: _, ...told } = asked;
  const answer = await syloStub(env, name).homeNotice({ name, secret, ...told });
  if (answer.status === 403) {
    return refused();
  }
  if (answer.status === 200) {
    hosting = name;
  }
  return new Response(answer.body, { status: answer.status, headers: { "content-type": "application/json" } });
}

/** What the runtime is working on (rule 48): exactly `account`; the object of that account answers once it has checked the secret. */
async function activity(request: Request, env: SyloEnv): Promise<Response> {
  const secret = decodeBase64url(request.headers.get(AGENT_HEADER) ?? "");
  if (request.headers.has("Origin") || secret?.length !== 32) {
    return refused();
  }
  const text = await request.text();
  const account = text.length > MAX_NOTICE_BODY ? undefined : bodyOf(text, ["account"])?.account;
  if (typeof account !== "string" || !ACCOUNT_TEXT.test(account)) {
    return Response.json({ error: "invalid_request" }, { status: 400 });
  }
  const name = `${account}.main`;
  const answer = await syloStub(env, name).homeActivity({ name, secret });
  return answer.status === 403 ? refused() : new Response(answer.body, { status: answer.status, headers: { "content-type": "application/json" } });
}

/** A move's request as rule 50 reads one: its account, step, and for `import` exactly its statement, manifest and activation. */
interface MoveAsk {
  readonly account: string;
  readonly step: (typeof MOVE_STEPS)[number];
  readonly statement?: Uint8Array;
  readonly manifest?: Uint8Array;
  readonly activation?: Uint8Array;
}

function moveAskOf(text: string): MoveAsk | undefined {
  const body = text.length > MAX_MOVE_BODY ? undefined : bodyOf(text, ["account", "step", "statement", "manifest", "activation"]);
  const account = body?.account;
  const step = MOVE_STEPS.find((each) => each === body?.step);
  if (body === undefined || typeof account !== "string" || !ACCOUNT_TEXT.test(account) || step === undefined) {
    return undefined;
  }
  const bytes = (value: string | boolean | undefined): Uint8Array | undefined => (typeof value === "string" ? decodeBase64url(value) : undefined);
  const [statement, manifest, activation] = [bytes(body.statement), bytes(body.manifest), bytes(body.activation)];
  if (step === "leave") {
    // A leave carries its move statement alone (the home spec, rule 65).
    return statement !== undefined && manifest === undefined && activation === undefined ? { account, step, statement } : undefined;
  }
  if (step !== "import") {
    return ["statement", "manifest", "activation"].some((name) => Object.hasOwn(body, name)) ? undefined : { account, step };
  }
  return statement !== undefined && manifest !== undefined && activation !== undefined ? { account, step, statement, manifest, activation } : undefined;
}

/** A move in (rule 50): `account`, `step`, and for `import` its statement, manifest and activation; the account's object answers. */
async function move(request: Request, env: SyloEnv): Promise<Response> {
  const secret = decodeBase64url(request.headers.get(AGENT_HEADER) ?? "");
  if (request.headers.has("Origin") || secret?.length !== 32) {
    return refused();
  }
  const ask = moveAskOf(await request.text());
  if (ask === undefined) {
    return Response.json({ error: "invalid_request" }, { status: 400 });
  }
  const { account, step, statement, manifest, activation } = ask;
  const name = `${account}.main`;
  const stub = syloStub(env, name);
  const answer = await stub.homeMove({
    name,
    secret,
    step,
    ...(statement === undefined ? {} : { statement }),
    ...(manifest === undefined ? {} : { manifest }),
    ...(activation === undefined ? {} : { activation }),
  });
  if (answer.status === 403) {
    return refused();
  }
  if (step === "import" && answer.status === 200) {
    // The object starts again on the storage it took, once this answer is out: a separate call, which the restart fails.
    await stub.restartAfterImport().catch(() => undefined);
  }
  return new Response(answer.body, { status: answer.status, headers: { "content-type": "application/json" } });
}

/** The desktop app's hands (device-host spec, rule 89): handed to the object of the account the agent hosts, which checks the secret. */
function host(request: Request, env: SyloEnv): Promise<Response> | Response {
  if (hosting === undefined || request.headers.has("Origin")) {
    return refused();
  }
  return syloStub(env, hosting).fetch(new Request("https://home.invalid/home/host", request));
}

// biome-ignore lint/style/noDefaultExport: the runtime takes a module Worker's handlers from its default export.
export default {
  fetch(request: Request, env: SyloEnv): Response | Promise<Response> {
    const path = new URL(request.url).pathname;
    if (request.method === "GET" && path === "/health") {
      return Response.json({ ok: true });
    }
    const route = ROUTES[path];
    if (route !== undefined) {
      return agentRoute(request, env, route);
    }
    if (request.method === "POST" && path === "/notice") {
      return notice(request, env);
    }
    if (request.method === "POST" && path === "/activity") {
      return activity(request, env);
    }
    if (request.method === "POST" && path === "/move") {
      return move(request, env);
    }
    if (request.method === "GET" && path === "/host") {
      return host(request, env);
    }
    return new Response("Not found\n", { status: 404 });
  },
} satisfies ExportedHandler<SyloEnv>;
