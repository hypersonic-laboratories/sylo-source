// A fake Realtime SFU for the tests, in workerd: the WebSocket adapter's create and close, and sessions that pull a published track, finish
// the offer with an answer and close the pull, in the shapes of Cloudflare's reference. It keeps what it was asked and what is open, and lets
// a test play the SFU's side of a feed by connecting to the adapter's endpoint itself. Test-only: nothing in the Worker imports it.

import type { SfuFetch } from "./sfu.ts";

export const FAKE_SFU_APP = "sfu-app-test";
export const FAKE_SFU_SECRET = "sfu-secret-test-aaaaaaaaaaaaaaaa";

/** An adapter the fake made: its endpoint, the publishing session it allocated, the track, and whether it was closed. */
export interface FakeAdapter {
  readonly id: string;
  readonly endpoint: string;
  readonly session: string;
  readonly track: string;
  closed: boolean;
}

/** A listener's session: the tracks it pulls by transceiver, its answer once given, and which pulls were closed. */
export interface FakeSession {
  readonly id: string;
  readonly pulls: Map<string, { readonly session: string; readonly track: string; closed: boolean }>;
  answer: string | undefined;
}

function hex(bytes: number): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

export class FakeSfu {
  readonly adapters = new Map<string, FakeAdapter>();
  readonly sessions = new Map<string, FakeSession>();
  /** Every request: its method and path under the app. */
  readonly asked: { readonly method: string; readonly path: string }[] = [];
  /** A refusal the next request gets, once. */
  refuseNext: { readonly status: number; readonly code: string } | undefined;

  /** The adapters open now. */
  open(): FakeAdapter[] {
    return [...this.adapters.values()].filter((adapter) => !adapter.closed);
  }

  readonly fetch: SfuFetch = async (url, init) => {
    const parsed = new URL(url);
    const prefix = `/v1/apps/${FAKE_SFU_APP}`;
    if (parsed.origin !== "https://rtc.live.cloudflare.com" || !parsed.pathname.startsWith(prefix)) {
      return json(404, { errorCode: "not_found" });
    }
    if (new Headers(init.headers).get("authorization") !== `Bearer ${FAKE_SFU_SECRET}`) {
      return json(401, { errorCode: "unauthorized" });
    }
    const method = init.method ?? "GET";
    const path = parsed.pathname.slice(prefix.length);
    this.asked.push({ method, path });
    const refused = this.refuseNext;
    if (refused !== undefined) {
      this.refuseNext = undefined;
      return json(refused.status, { errorCode: refused.code });
    }
    const body = JSON.parse(typeof init.body === "string" ? init.body : "{}") as Record<string, unknown>;
    return this.#route(method, path, body);
  };

  #route(method: string, path: string, body: Record<string, unknown>): Response {
    const tracks = (Array.isArray(body.tracks) ? body.tracks : []) as Record<string, unknown>[];
    if (method === "POST" && path.startsWith("/adapters/websocket/")) {
      return this.#adapter(path, tracks);
    }
    if (method === "POST" && path === "/sessions/new") {
      const session: FakeSession = { id: hex(16), pulls: new Map(), answer: undefined };
      this.sessions.set(session.id, session);
      return json(201, { sessionId: session.id });
    }
    // A typed null: a path of no session's route matches nothing.
    const match: RegExpExecArray | null = /^\/sessions\/([0-9a-f]+)\/(tracks\/new|renegotiate|tracks\/close)$/u.exec(path);
    const session = this.sessions.get(match?.[1] ?? "");
    if (session === undefined) {
      return json(404, { errorCode: "session_not_found" });
    }
    switch (match?.[2]) {
      case "tracks/new":
        return this.#pull(session, tracks);
      case "renegotiate": {
        const description = body.sessionDescription as { type?: unknown; sdp?: unknown } | undefined;
        session.answer = description?.type === "answer" && typeof description.sdp === "string" ? description.sdp : undefined;
        return json(200, {});
      }
      default:
        return this.#close(session, tracks);
    }
  }

  #adapter(path: string, tracks: readonly Record<string, unknown>[]): Response {
    if (path === "/adapters/websocket/new") {
      return json(200, {
        tracks: tracks.map((track) => {
          const adapter: FakeAdapter = { id: hex(16), endpoint: String(track.endpoint), session: hex(16), track: String(track.trackName), closed: false };
          this.adapters.set(adapter.id, adapter);
          return { trackName: adapter.track, adapterId: adapter.id, sessionId: adapter.session, endpoint: adapter.endpoint };
        }),
      });
    }
    for (const track of tracks) {
      const adapter = this.adapters.get(String(track.adapterId));
      if (adapter !== undefined) {
        adapter.closed = true;
      }
    }
    return json(200, { tracks: tracks.map((track) => ({ adapterId: track.adapterId })) });
  }

  #close(session: FakeSession, tracks: readonly Record<string, unknown>[]): Response {
    return json(200, {
      requiresImmediateRenegotiation: false,
      tracks: tracks.map((track) => {
        const pull = session.pulls.get(String(track.mid));
        if (pull === undefined || pull.closed) {
          return { mid: track.mid, errorCode: "close_track_error", errorDescription: "Track doesn't exist or was already closed" };
        }
        pull.closed = true;
        return { mid: track.mid };
      }),
    });
  }

  #pull(session: FakeSession, tracks: readonly Record<string, unknown>[]): Response {
    const published = [...this.adapters.values()].find((adapter) => adapter.session === tracks[0]?.sessionId && adapter.track === tracks[0]?.trackName);
    if (published === undefined || published.closed) {
      return json(200, { tracks: [{ trackName: tracks[0]?.trackName, errorCode: "track_not_found" }] });
    }
    const mid = String(session.pulls.size);
    session.pulls.set(mid, { session: published.session, track: published.track, closed: false });
    return json(200, {
      requiresImmediateRenegotiation: true,
      tracks: [{ sessionId: published.session, trackName: published.track, mid }],
      sessionDescription: { type: "offer", sdp: `v=0\r\no=- 0 0 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=mid:${mid}\r\n` },
    });
  }
}
