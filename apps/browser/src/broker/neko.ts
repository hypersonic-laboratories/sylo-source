// neko in the box: the broker starts it with credentials it makes itself and the relay your Sylo set, and makes each view's session through
// neko's own interface (the browser-box spec, rules 48 to 55). neko's password login isn't used: no viewer is ever given a password, an API
// token or the relay's credential.
import { type ChildProcess, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { closeSync, openSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import type { BrokerLog } from "./calls.ts";
import { type BridgedRelay, bridgeRelay, heldBy } from "./relay-bridge.ts";
import { SCREEN_RATE } from "./screens.ts";

const START_TIMEOUT_MS = 30_000;
const ADMIN_PASSWORD = "NEKO_MEMBER_MULTIUSER_ADMIN_PASSWORD";
/** Where a local box's runner asks neko to listen, so its page is published for a developer; never set on Cloudflare. */
export const LOCAL_BIND = "SYLO_BOX_NEKO_BIND";
const STOP_TIMEOUT_MS = 5000;

/** The relay credential the box's side of every view streams through (rule 48). */
export interface Relay {
  readonly urls: readonly string[];
  readonly username: string;
  readonly credential: string;
}

export interface NekoOptions {
  readonly binary: string;
  readonly args: readonly string[];
  /** neko's environment: the box's own, without the start's id and secret. */
  readonly env: Readonly<Record<string, string>>;
  /** neko's port on the box's loopback. */
  readonly port: number;
  readonly logFile: string | undefined;
  /** Whether the process `pid` holds the UDP port `port`, for the relay's bridge: Linux's `/proc` unless a test gives its own. */
  readonly holds?: (pid: number, port: number) => Promise<boolean | "unreadable">;
  /** The broker's log, for the relay bridge's counts. */
  readonly log?: BrokerLog;
  /** neko's secrets the box's entry took out of everyone's environment (`NEKO_SECRET_NAMES`), given to neko alone. */
  readonly secrets?: Readonly<Record<string, string>>;
  /** Called with neko's pid once it is started: it throws when neko's process can be read by the box's user, and neko is then stopped and the start fails. */
  readonly sealed?: (pid: number) => Promise<void>;
}

/** The names of neko's secrets a runtime may give the box; the entry moves them to a file only root reads, and no process but neko holds them. */
export const NEKO_SECRET_NAMES: readonly string[] = [
  "NEKO_SESSION_API_TOKEN",
  "NEKO_MEMBER_MULTIUSER_ADMIN_PASSWORD",
  "NEKO_MEMBER_MULTIUSER_USER_PASSWORD",
  "NEKO_WEBRTC_ICESERVERS_BACKEND",
  "NEKO_WEBRTC_ICESERVERS_FRONTEND",
];

/** The secrets in the file the box's entry wrote (`NAME=value` lines), those named in `NEKO_SECRET_NAMES` alone. */
export function readNekoSecrets(text: string): Record<string, string> {
  const found: Record<string, string> = {};
  for (const line of text.split("\n")) {
    const at = line.indexOf("=");
    const name = at < 0 ? "" : line.slice(0, at);
    if (NEKO_SECRET_NAMES.includes(name)) {
      found[name] = line.slice(at + 1);
    }
  }
  return found;
}

/** A view's session in neko: its id, and the token its connection presents, which stays in the broker. */
export interface NekoSession {
  readonly id: string;
  readonly token: string;
}

// A viewer may watch and may be given control; locked controls keep it from taking control on its own (only the broker gives it). It may use the
// box's clipboard, which neko lets only the session that holds control do (rule 128): the person's copy and paste between the page and their device.
const VIEWER_PROFILE = {
  can_login: true,
  can_connect: true,
  can_watch: true,
  can_host: true,
  can_share_media: false,
  can_access_clipboard: true,
  sends_inactive_cursor: false,
  can_see_inactive_cursors: false,
};

/**
 * What neko offers that the live view doesn't use, off whatever the box's environment says: the chat, file transfer and open-in-app plugins,
 * plugins loaded at runtime, and the metrics page on its port.
 */
export const NEKO_OFF: Readonly<Record<string, string>> = {
  NEKO_CHAT_ENABLED: "false",
  NEKO_FILETRANSFER_ENABLED: "false",
  NEKO_OPENINAPP_ENABLED: "false",
  NEKO_PLUGINS_ENABLED: "false",
  NEKO_SERVER_METRICS: "false",
  NEKO_SERVER_PPROF: "false",
};

/** What the broker makes for neko at its start, held in its memory only. */
export interface NekoCredentials {
  readonly apiToken: string;
  readonly viewerPassword: string;
  readonly port: number;
}

/**
 * neko's environment: the box's own settings (NEKO_*, such as a local box's UDP port) under the broker's credentials, the viewers' profile and
 * the relay. neko listens on the box's loopback (the browser-box spec, rule 6), unless a local box's runner opens its page for a developer.
 */
export function nekoEnv(env: Readonly<Record<string, string>>, made: NekoCredentials, relay: Relay | undefined): Record<string, string> {
  const backend = relay === undefined ? undefined : [{ urls: relay.urls, username: relay.username, credential: relay.credential }];
  return {
    ...env,
    NEKO_SERVER_BIND: Object.hasOwn(env, LOCAL_BIND) ? String(env[LOCAL_BIND]) : `127.0.0.1:${made.port}`,
    NEKO_SESSION_API_TOKEN: made.apiToken,
    NEKO_MEMBER_PROVIDER: "multiuser",
    NEKO_MEMBER_MULTIUSER_USER_PASSWORD: made.viewerPassword,
    // A local box's runner may give the admin password, for a developer to watch on neko's own page; otherwise none can log in as admin.
    NEKO_MEMBER_MULTIUSER_ADMIN_PASSWORD: Object.hasOwn(env, ADMIN_PASSWORD) ? String(env[ADMIN_PASSWORD]) : randomBytes(32).toString("base64url"),
    NEKO_MEMBER_MULTIUSER_USER_PROFILE: JSON.stringify(VIEWER_PROFILE),
    NEKO_SESSION_COOKIE_ENABLED: "false",
    NEKO_SESSION_IMPLICIT_HOSTING: "false",
    NEKO_SESSION_LOCKED_CONTROLS: "true",
    // neko's JPEG screencast, which a window with no WebRTC watches instead (rule 126, `sylo/pictures`); its pipeline starts on the first picture asked for
    // and stops five seconds after the last, so a box nobody watches that way runs none. Its pipeline and rate are in neko.yaml.
    NEKO_CAPTURE_SCREENCAST_ENABLED: "true",
    ...NEKO_OFF,
    // Once your Sylo set a relay, the viewer's comes from your Sylo too, with a credential of its own: neko hands viewers none. Until then, a
    // local box keeps what its runner gave.
    ...(backend === undefined ? {} : { NEKO_WEBRTC_ICESERVERS_BACKEND: JSON.stringify(backend), NEKO_WEBRTC_ICESERVERS_FRONTEND: "[]" }),
  };
}

/** The most a picture may be, in bytes: Cloudflare takes a WebSocket message of 1 MiB at most, and the view's connection crosses it. */
export const MAX_PICTURE_BYTES = 900 * 1024;
const PICTURE_TIMEOUT_MS = 3000;

/** neko answered a call with a status other than a success. */
class NekoStatusError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

export class Neko {
  readonly #options: NekoOptions;
  /** neko's admin token and viewers' password, made at each start of the broker and held in its memory only (rule 3). */
  readonly #apiToken = randomBytes(32).toString("base64url");
  readonly #viewerPassword = randomBytes(32).toString("base64url");
  #child: ChildProcess | undefined;
  #exited: Promise<void> = Promise.resolve();
  /** The relay as neko was given it, its stream addresses bridged on the box's loopback (relay-bridge.ts); it closes when neko stops. */
  #bridged: BridgedRelay | undefined;

  constructor(options: NekoOptions) {
    this.#options = options;
  }

  get running(): boolean {
    return this.#child !== undefined && this.#child.exitCode === null && this.#child.signalCode === null;
  }

  /** Starts neko with the relay, when there is one, and waits until it answers. */
  async start(relay: Relay | undefined): Promise<void> {
    this.#unbridge();
    // The bridge carries only what comes from a socket neko holds; neko's process is the one started below.
    // Its counts and the first refusal of each kind go to the broker's log (`box.relay`), so a box whose fence refuses neko says why.
    const brokerLog = this.#options.log;
    this.#bridged =
      relay === undefined
        ? undefined
        : await bridgeRelay(relay, {
            check: (port) => this.#holds(port),
            ...(brokerLog === undefined ? {} : { log: (fields) => brokerLog("box.relay", fields) }),
          });
    const log = this.#options.logFile === undefined ? "ignore" : openSync(this.#options.logFile, "a");
    const child = spawn(this.#options.binary, [...this.#options.args], { env: this.#env(this.#bridged?.relay), stdio: ["ignore", log, log] });
    if (typeof log === "number") {
      closeSync(log);
    }
    this.#child = child;
    this.#exited = new Promise((resolve) => child.once("exit", () => resolve()));
    if (this.#options.sealed !== undefined && child.pid !== undefined) {
      try {
        await this.#options.sealed(child.pid);
      } catch (error) {
        await this.stop();
        throw error;
      }
    }
    const deadline = Date.now() + START_TIMEOUT_MS;
    while (Date.now() < deadline) {
      if (!this.running) {
        throw new Error("neko exited as it started");
      }
      if (await this.#answers()) {
        return;
      }
      await delay(250);
    }
    throw new Error("neko didn't answer");
  }

  async stop(): Promise<void> {
    const child = this.#child;
    if (child === undefined || !this.running) {
      this.#unbridge();
      return;
    }
    child.kill("SIGINT");
    const stopped = await Promise.race([this.#exited.then(() => true), delay(STOP_TIMEOUT_MS).then(() => false)]);
    if (!stopped) {
      child.kill("SIGKILL");
      await this.#exited;
    }
    this.#child = undefined;
    this.#unbridge();
  }

  /**
   * What the relay's bridge counted since neko started with the relay, content-free (relay-bridge.ts): undefined when no address of the relay
   * is bridged. `view_close` answers with it (rule 52), so your Sylo's log says how far the box's side of a view got.
   */
  relayCounts(): Readonly<Record<string, number>> | undefined {
    const bridged = this.#bridged;
    if (bridged === undefined || bridged.bridged === 0) {
      return undefined;
    }
    return { ...bridged.counts, ...bridged.kinds, open: bridged.open() };
  }

  #holds(port: number): Promise<boolean | "unreadable"> {
    const pid = this.running ? this.#child?.pid : undefined;
    return pid === undefined ? Promise.resolve(false) : (this.#options.holds ?? heldBy)(pid, port);
  }

  #unbridge(): void {
    this.#bridged?.close();
    this.#bridged = undefined;
  }

  #env(relay: Relay | undefined): Record<string, string> {
    return nekoEnv(
      { ...this.#options.env, ...this.#options.secrets },
      { apiToken: this.#apiToken, viewerPassword: this.#viewerPassword, port: this.#options.port },
      relay,
    );
  }

  async #answers(): Promise<boolean> {
    try {
      const response = await fetch(`http://127.0.0.1:${this.#options.port}/health`, { signal: AbortSignal.timeout(2000) });
      await response.body?.cancel();
      return response.ok;
    } catch {
      return false;
    }
  }

  async #api(method: string, path: string, body?: unknown, token = this.#apiToken): Promise<unknown> {
    const response = await fetch(`http://127.0.0.1:${this.#options.port}${path}`, {
      method,
      headers: { authorization: `Bearer ${token}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(5000),
    });
    const text = await response.text();
    if (!response.ok) {
      throw new NekoStatusError(`neko answered ${method} ${path.replace(/\/[^/]*$/, "/…")} with ${response.status}`, response.status);
    }
    return text === "" ? undefined : JSON.parse(text);
  }

  /** A session of the view's own, watching only (rule 49). */
  async login(view: string): Promise<NekoSession> {
    const login = (await this.#api("POST", "/api/login", { username: view, password: this.#viewerPassword }, "")) as { id?: unknown; token?: unknown };
    if (typeof login.id !== "string" || typeof login.token !== "string") {
      throw new Error("neko made no session");
    }
    return { id: login.id, token: login.token };
  }

  /** Gives a view's session control of the window; the control any other held moves to it (rule 50). */
  /** Empties the box's clipboard, so whatever an earlier click left on it is not what a person pastes (rule 128); best effort. */
  async clearClipboard(): Promise<void> {
    await this.#api("POST", "/api/room/clipboard", { text: "" }).catch(() => undefined);
  }

  async give(session: NekoSession): Promise<void> {
    await this.#api("POST", `/api/room/control/give/${encodeURIComponent(session.id)}`);
  }

  /** Takes control back from every view, for your Sylo's calls. */
  async reset(): Promise<void> {
    await this.#api("POST", "/api/room/control/reset");
  }

  /** The box's screen takes this shape (rule 126): neko changes the X screen, and Chrome's maximised window follows it. */
  async setScreen(screen: { readonly width: number; readonly height: number }): Promise<void> {
    await this.#api("POST", "/api/room/screen", { width: screen.width, height: screen.height, rate: SCREEN_RATE });
  }

  /**
   * Ends a view's session in neko (rule 52), which is what stops its stream. A session neko does not know is gone already; any other failure
   * (neko's refusal, no answer within its time) throws, as the stream may still be up and the caller must not say it is closed.
   */
  async remove(session: NekoSession): Promise<void> {
    try {
      await this.#api("DELETE", `/api/sessions/${encodeURIComponent(session.id)}`);
    } catch (error) {
      if (!(error instanceof NekoStatusError && error.status === 404)) {
        throw error;
      }
    }
  }

  /**
   * The latest picture of the box's screen as neko's screencast has it (`GET /api/room/screen/cast.jpg`, which a session that may watch is allowed, with
   * its own token), one JPEG as neko made it. neko starts the screencast's pipeline on the first call and stops it five seconds after the last.
   * Throws when neko has none, answers anything else, or the body is not under `MAX_PICTURE_BYTES`; the error says which, never anything of the picture.
   */
  async picture(session: NekoSession): Promise<Uint8Array> {
    const response = await fetch(`http://127.0.0.1:${this.#options.port}/api/room/screen/cast.jpg`, {
      headers: { authorization: `Bearer ${session.token}` },
      signal: AbortSignal.timeout(PICTURE_TIMEOUT_MS),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new NekoStatusError(`neko answered the screencast with ${response.status}`, response.status);
    }
    const length = Number(response.headers.get("content-length") ?? 0);
    if (length > MAX_PICTURE_BYTES) {
      await response.body?.cancel();
      throw new Error("neko's picture is too big");
    }
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.byteLength > MAX_PICTURE_BYTES) {
      throw new Error("neko's picture is too big");
    }
    return bytes;
  }

  /** neko's signalling for a view's session, which the broker joins to the view's connection (rule 55). */
  signallingUrl(session: NekoSession): string {
    return `ws://127.0.0.1:${this.#options.port}/api/ws?token=${encodeURIComponent(session.token)}`;
  }
}
