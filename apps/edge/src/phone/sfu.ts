// Listen-in's media server: Cloudflare Realtime SFU, reached over its HTTPS API with the app's id and secret (`REALTIME_APP_ID`,
// `REALTIME_APP_SECRET`), which only this Worker holds. Two sides use it:
// - the call's `PhoneCall` opens a feed: a WebSocket adapter the SFU itself connects to, at an address of ours, taking 48 kHz stereo PCM and
//   publishing it as a WebRTC track (`openFeed`, `closeFeed`). It doesn't reconnect: after a restart `PhoneCall` opens a new one.
// - the person's Sylo gives each listener a session of its own that pulls that track (`newSession`, `pull`), finishes the offer with the
//   listener's answer (`answer`) and closes the pull when the listen-in ends (`closeTrack`).
// Each request has a time limit; a refusal is an `SfuError` with the status and the SFU's error code, never its description. Nothing here holds
// a person's key or sees their words: the audio goes through the SFU only while someone listens (design: listen-in), and nothing is logged.

/** The SFU's API, under which each app's routes are. */
export const SFU_API = "https://rtc.live.cloudflare.com/v1/apps";

export type SfuFetch = (url: string, init: RequestInit) => Promise<Response>;

/** The Realtime SFU app listen-in streams through: its id, a var, and its secret, a Worker secret. Without both nobody can listen in. */
export interface SfuEnv {
  readonly REALTIME_APP_ID?: string;
  readonly REALTIME_APP_SECRET?: string;
}

/** How long one request may take: each answers in well under a second. */
const REQUEST_TIMEOUT_MS = 10_000;
const APP_ID = /^[A-Za-z0-9_-]{1,128}$/u;
const SECRET = /^[\x21-\x7e]{16,512}$/u;
/** The SFU's ids (sessions, adapters, transceivers' mids) and our track names, as far as we take them. */
const SFU_ID = /^[A-Za-z0-9_-]{1,128}$/u;
/** The longest session description taken, as the client protocol's listen-in offer carries at most (rule 721). */
const MAX_SDP = 16_384;

/** The SFU refused, or answered something we can't use: its status and its error code when it gave one. */
export class SfuError extends Error {
  override readonly name = "SfuError";
  readonly status: number;
  readonly code: string | undefined;
  constructor(status: number, code: string | undefined) {
    super(`the SFU answered ${status}${code === undefined ? "" : ` (${code})`}`);
    this.status = status;
    this.code = code;
  }
}

/** A feed as the SFU took it: the adapter that closes it, and the session and track a listener pulls. */
export interface OpenedFeed {
  readonly adapter: string;
  readonly session: string;
  readonly track: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function sfuId(value: unknown): string | undefined {
  return typeof value === "string" && SFU_ID.test(value) ? value : undefined;
}

function sdpOf(value: unknown): string | undefined {
  const description = isRecord(value) ? value : {};
  return typeof description.sdp === "string" && description.sdp.length > 0 && description.sdp.length <= MAX_SDP ? description.sdp : undefined;
}

/** The first track item of an answer, which a request of one track gets back; a failed item carries the SFU's code. */
function firstTrack(body: Record<string, unknown>, status: number): Record<string, unknown> {
  const tracks = Array.isArray(body.tracks) ? body.tracks : [];
  const [track] = tracks;
  if (!isRecord(track)) {
    throw new SfuError(status, typeof body.errorCode === "string" ? body.errorCode : "no_track");
  }
  if (typeof track.errorCode === "string") {
    throw new SfuError(status, track.errorCode);
  }
  return track;
}

/** The SFU for one app, or undefined (`RealtimeSfu.of`) when listen-in isn't configured here. */
export class RealtimeSfu {
  readonly #app: string;
  readonly #secret: string;
  readonly #fetch: SfuFetch;

  private constructor(app: string, secret: string, send: SfuFetch) {
    this.#app = app;
    this.#secret = secret;
    this.#fetch = send;
  }

  /** The SFU when both bindings hold values it can use; `send` is the Worker's fetch, or a fake SFU's in tests. */
  static of(env: SfuEnv, send: SfuFetch = (url, init) => fetch(url, init)): RealtimeSfu | undefined {
    const app = env.REALTIME_APP_ID ?? "";
    const secret = env.REALTIME_APP_SECRET ?? "";
    return APP_ID.test(app) && SECRET.test(secret) ? new RealtimeSfu(app, secret, send) : undefined;
  }

  /** Opens a feed the SFU takes from `endpoint` (a `wss://` address of ours) as the track `track`. */
  async openFeed(endpoint: string, track: string): Promise<OpenedFeed> {
    const { status, body } = await this.#request("POST", "/adapters/websocket/new", {
      tracks: [{ location: "local", trackName: track, endpoint, inputCodec: "pcm" }],
    });
    const item = firstTrack(body, status);
    const adapter = sfuId(item.adapterId);
    const session = sfuId(item.sessionId);
    if (adapter === undefined || session === undefined) {
      throw new SfuError(status, "malformed");
    }
    return { adapter, session, track };
  }

  /** Closes a feed; closing one already closed is done. */
  async closeFeed(adapter: string): Promise<void> {
    const { status, body } = await this.#request("POST", "/adapters/websocket/close", { tracks: [{ adapterId: adapter }] });
    firstTrack(body, status);
  }

  /** A new session, one listener's peer connection. */
  async newSession(): Promise<string> {
    const { status, body } = await this.#request("POST", "/sessions/new", {});
    const session = sfuId(body.sessionId);
    if (session === undefined) {
      throw new SfuError(status, "malformed");
    }
    return session;
  }

  /** Pulls a feed's track into a listener's session: the SFU's offer for the listener to answer, and the transceiver that closes the pull. */
  async pull(session: string, feed: { readonly session: string; readonly track: string }): Promise<{ readonly sdp: string; readonly mid: string }> {
    const { status, body } = await this.#request("POST", `/sessions/${this.#id(session)}/tracks/new`, {
      tracks: [{ location: "remote", sessionId: feed.session, trackName: feed.track, kind: "audio" }],
    });
    const item = firstTrack(body, status);
    const mid = sfuId(item.mid);
    const sdp = sdpOf(body.sessionDescription);
    const offered = isRecord(body.sessionDescription) && body.sessionDescription.type === "offer";
    if (mid === undefined || sdp === undefined || !offered || body.requiresImmediateRenegotiation !== true) {
      throw new SfuError(status, "malformed");
    }
    return { sdp, mid };
  }

  /** The listener's answer to the SFU's offer. */
  async answer(session: string, sdp: string): Promise<void> {
    await this.#request("PUT", `/sessions/${this.#id(session)}/renegotiate`, { sessionDescription: { type: "answer", sdp } });
  }

  /** Stops a pull at once, with no new offer; one already closed is done. */
  async closeTrack(session: string, mid: string): Promise<void> {
    const { status, body } = await this.#request("PUT", `/sessions/${this.#id(session)}/tracks/close`, { tracks: [{ mid }], force: true });
    const [track] = Array.isArray(body.tracks) ? body.tracks : [];
    const code = isRecord(track) && typeof track.errorCode === "string" ? track.errorCode : undefined;
    if (code !== undefined && code !== "close_track_error") {
      throw new SfuError(status, code);
    }
  }

  #id(session: string): string {
    if (!SFU_ID.test(session)) {
      throw new SfuError(0, "bad_session");
    }
    return session;
  }

  async #request(method: "POST" | "PUT", path: string, body: unknown): Promise<{ readonly status: number; readonly body: Record<string, unknown> }> {
    // A timer of the request's own, cleared once it is answered: a timer left running holds the object that sent it from being evicted.
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(new DOMException("the SFU took too long", "TimeoutError")), REQUEST_TIMEOUT_MS);
    let response: Response;
    let parsed: unknown;
    try {
      response = await this.#fetch(`${SFU_API}/${this.#app}${path}`, {
        method,
        headers: { authorization: `Bearer ${this.#secret}`, "content-type": "application/json" },
        body: JSON.stringify(body),
        signal: abort.signal,
      });
      parsed = await response.json().catch(() => undefined);
    } finally {
      clearTimeout(timer);
    }
    const answer = isRecord(parsed) ? parsed : {};
    if (!response.ok) {
      throw new SfuError(response.status, typeof answer.errorCode === "string" ? answer.errorCode : undefined);
    }
    if (typeof answer.errorCode === "string") {
      throw new SfuError(response.status, answer.errorCode);
    }
    return { status: response.status, body: answer };
  }
}
