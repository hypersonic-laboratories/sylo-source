// Listening in, on the person's Sylo's side (client protocol, rules 721 and 722). A connection asks with `call_listen`; your Sylo checks the
// call is up and keeps audio, has the call's own object start (or keep) its feed to the media server, gives the listener a session of its own
// there that pulls the feed's track, and answers `call_listen_offer` with the SFU's offer and a TURN credential minted for this listener
// alone. The client's `call_listen_answer` finishes the offer (`call_result` `done`), and the call's audio plays through the relay, one way.
//
// Each connection holds one listen-in at most; a second `call_listen` from it ends the first. One ends with `call_listen_end` when the client
// closes it, when the call ends, or when the feed it pulls goes (a restart of the call's object or the SFU's adapter dropping: `unavailable`,
// after which the client may ask again); a connection that closes takes its listen-in with it, unannounced. Ending one closes its pull at the
// SFU and revokes its credential; the last one for a call stops the call's feed. While any is held your Sylo renews the feed's lease every
// 20 seconds, so a Sylo that restarted (and so holds none) stops paying for the feed within the lease.
//
// Nothing of the call's audio passes through here; logs carry the call's id, counts and codes.

import { LISTEN_RENEW_MS, type ListenFeed, type PhoneCallApi } from "@sylo/call/contract";
import type {
  CallListenAnswerFrame,
  CallListenCloseFrame,
  CallListenEndFrame,
  CallListenFrame,
  CallListenOfferFrame,
  CallResultFrame,
} from "@sylo/protocol/client/call";
import { type RelayCredential, VIEWER_RELAY_TTL_S } from "../box/relay.ts";
import { errorName, type Log } from "../log.ts";
import type { Allowance } from "../notes.ts";
import type { LiveCalls } from "./live-calls.ts";
import type { RealtimeSfu } from "./sfu.ts";

export type ListenFrame = CallListenOfferFrame | CallListenEndFrame | CallResultFrame;

export interface CallListensHost {
  /** The calls desk, once your Sylo has one. */
  readonly calls: () => Pick<LiveCalls, "call"> | undefined;
  /** The call's own object, or undefined where none is bound. */
  readonly phoneCall: (call: string) => Pick<PhoneCallApi, "listen"> | undefined;
  /** The media server, or undefined where listen-in isn't configured. */
  readonly sfu: () => RealtimeSfu | undefined;
  /** A TURN credential for one listener, or undefined where no TURN key is held. */
  readonly relay: () => Promise<RelayCredential | undefined>;
  readonly revoke: (username: string) => Promise<void>;
  /** Whether a sealed Sylo is without keys now (`no_keys`), and asking the person's devices for a session when it is. */
  readonly locked: () => boolean;
  readonly rekey: () => void;
  /** The minute's call ops for the person (rule 708: 60). */
  readonly ops: Allowance;
  readonly send: (socket: WebSocket, frame: ListenFrame) => void;
  readonly newId: () => string;
  readonly now: () => number;
  readonly log: Log;
}

interface Listening {
  readonly socket: WebSocket;
  readonly listen: string;
  readonly callId: string;
  readonly session: string;
  readonly mid: string;
  readonly relay: string;
  /** The feed's session it pulls: a feed opened again is another, and this one hears nothing more. */
  readonly feed: string;
}

type Code = "unavailable" | "no_keys" | "busy" | "not_found" | "ended" | "no_audio" | "refused";

/** The listen-ins your Sylo holds (see the file's comment). */
export class CallListens {
  readonly #host: CallListensHost;
  readonly #held = new Map<WebSocket, Listening>();
  /** Connections that closed while their `call_listen` was being answered, so what it opened is let go. */
  readonly #gone = new WeakSet<WebSocket>();
  readonly #renewals = new Map<string, ReturnType<typeof setInterval>>();

  constructor(host: CallListensHost) {
    this.#host = host;
  }

  /** How many listen-ins are held: for tests and the log. */
  get count(): number {
    return this.#held.size;
  }

  receive(socket: WebSocket, frame: CallListenFrame | CallListenAnswerFrame | CallListenCloseFrame): Promise<void> {
    switch (frame.type) {
      case "call_listen":
        return this.#listen(socket, frame);
      case "call_listen_answer":
        return this.#answer(socket, frame);
      case "call_listen_close":
        return this.#closeAsked(socket, frame);
    }
  }

  /** A connection closed: its listen-in ends with it, with nothing sent. */
  closed(socket: WebSocket): Promise<void> {
    this.#gone.add(socket);
    const held = this.#held.get(socket);
    return held === undefined ? Promise.resolve() : this.#end(held, undefined);
  }

  /** A call ended: everyone listening hears `ended`. */
  async callEnded(callId: string): Promise<void> {
    await Promise.all(this.#of(callId).map((held) => this.#end(held, "ended")));
  }

  /** The call's object opened its feed again, or closed it: a listener on another feed hears `unavailable` and may ask again. */
  async feedChanged(callId: string, feed: Partial<ListenFeed>): Promise<void> {
    await Promise.all(
      this.#of(callId)
        .filter((held) => held.feed !== feed.session)
        .map((held) => this.#end(held, "unavailable")),
    );
  }

  async #listen(socket: WebSocket, frame: CallListenFrame): Promise<void> {
    const refuse = (code: Code) => this.#host.send(socket, { type: "call_result", opId: frame.opId, outcome: "refused", code });
    const host = this.#host;
    const sfu = host.sfu();
    const object = host.phoneCall(frame.callId);
    const calls = host.calls();
    if (sfu === undefined || object === undefined || calls === undefined) {
      return refuse("unavailable");
    }
    if (host.locked()) {
      host.rekey();
      return refuse("no_keys");
    }
    if (!host.ops.take(host.now())) {
      return refuse("busy");
    }
    const call = calls.call(frame.callId);
    if (call === undefined) {
      return refuse("not_found");
    }
    if (!call.up) {
      return refuse("ended");
    }
    if (!call.records) {
      return refuse("no_audio");
    }
    // A second listen-in from a connection ends its first; on the same call, the feed stays up for the one that replaces it.
    const earlier = this.#held.get(socket);
    if (earlier !== undefined) {
      await this.#end(earlier, "closed", { keepFeed: earlier.callId === frame.callId });
    }
    let opened: { session: string; mid?: string; relay?: RelayCredential } | undefined;
    try {
      const feed = await object.listen(true);
      if (feed === undefined) {
        return refuse("no_audio");
      }
      opened = { session: await sfu.newSession() };
      const pulled = await sfu.pull(opened.session, feed);
      opened.mid = pulled.mid;
      const relay = await host.relay();
      if (relay === undefined) {
        await this.#letGo(frame.callId, opened);
        return refuse("unavailable");
      }
      opened.relay = relay;
      if (this.#gone.has(socket)) {
        await this.#letGo(frame.callId, opened);
        return;
      }
      const held: Listening = {
        socket,
        listen: host.newId(),
        callId: frame.callId,
        session: opened.session,
        mid: pulled.mid,
        relay: relay.username,
        feed: feed.session,
      };
      this.#held.set(socket, held);
      this.#renew(frame.callId);
      host.send(socket, {
        type: "call_listen_offer",
        opId: frame.opId,
        callId: frame.callId,
        listen: held.listen,
        sdp: pulled.sdp,
        ice: [{ urls: [...relay.urls], username: relay.username, credential: relay.credential }],
        iceExpires: host.now() + VIEWER_RELAY_TTL_S * 1000,
      });
      host.log("phone.listen", { call: frame.callId, op: "offer", listening: this.#of(frame.callId).length });
    } catch (error) {
      host.log("phone.listen", { call: frame.callId, op: "offer", outcome: "failed", error: errorName(error) });
      if (opened !== undefined) {
        await this.#letGo(frame.callId, opened);
      }
      refuse("refused");
    }
  }

  async #answer(socket: WebSocket, frame: CallListenAnswerFrame): Promise<void> {
    const held = this.#held.get(socket);
    const sfu = this.#host.sfu();
    if (held === undefined || held.listen !== frame.listen || sfu === undefined) {
      this.#host.send(socket, { type: "call_result", opId: frame.opId, outcome: "refused", code: "ended" });
      return;
    }
    try {
      await sfu.answer(held.session, frame.sdp);
      this.#host.send(socket, { type: "call_result", opId: frame.opId, outcome: "done" });
      this.#host.log("phone.listen", { call: held.callId, op: "answer" });
    } catch (error) {
      this.#host.log("phone.listen", { call: held.callId, op: "answer", outcome: "failed", error: errorName(error) });
      this.#host.send(socket, { type: "call_result", opId: frame.opId, outcome: "refused", code: "refused" });
      await this.#end(held, "unavailable");
    }
  }

  async #closeAsked(socket: WebSocket, frame: CallListenCloseFrame): Promise<void> {
    const held = this.#held.get(socket);
    if (held !== undefined && held.listen === frame.listen) {
      await this.#end(held, "closed");
    }
  }

  #of(callId: string): Listening[] {
    return [...this.#held.values()].filter((held) => held.callId === callId);
  }

  /** Ends a listen-in: told to its connection (unless it closed), its pull closed, its credential revoked, and the feed stopped after the last. */
  async #end(held: Listening, reason: CallListenEndFrame["reason"] | undefined, options: { readonly keepFeed?: boolean } = {}): Promise<void> {
    if (this.#held.get(held.socket) !== held) {
      return;
    }
    this.#held.delete(held.socket);
    if (reason !== undefined) {
      this.#host.send(held.socket, { type: "call_listen_end", listen: held.listen, reason });
    }
    this.#host.log("phone.listen", { call: held.callId, op: "end", reason: reason ?? "gone" });
    await this.#letGo(held.callId, { session: held.session, mid: held.mid, relayUsername: held.relay }, options);
  }

  /** What a listen-in held at the SFU and the relay, let go; with no listener left, the call's feed and its renewal stop. */
  async #letGo(
    callId: string,
    opened: { readonly session: string; readonly mid?: string; readonly relay?: RelayCredential; readonly relayUsername?: string },
    options: { readonly keepFeed?: boolean } = {},
  ): Promise<void> {
    const host = this.#host;
    const username = opened.relayUsername ?? opened.relay?.username;
    const work: Promise<void>[] = [];
    if (opened.mid !== undefined) {
      work.push(host.sfu()?.closeTrack(opened.session, opened.mid) ?? Promise.resolve());
    }
    if (username !== undefined) {
      work.push(host.revoke(username));
    }
    if (this.#of(callId).length === 0) {
      const timer = this.#renewals.get(callId);
      if (timer !== undefined) {
        clearInterval(timer);
        this.#renewals.delete(callId);
      }
      const object = options.keepFeed === true ? undefined : host.phoneCall(callId);
      if (object !== undefined) {
        work.push(object.listen(false).then(() => undefined));
      }
    }
    for (const outcome of await Promise.allSettled(work)) {
      if (outcome.status === "rejected") {
        host.log("phone.listen", { call: callId, op: "let_go", outcome: "failed", error: errorName(outcome.reason) });
      }
    }
  }

  /** Keeps the call's feed up while anyone listens; a feed that went (or moved) ends the listen-ins on it. */
  #renew(callId: string): void {
    if (this.#renewals.has(callId)) {
      return;
    }
    const timer = setInterval(() => {
      const object = this.#host.phoneCall(callId);
      void (object?.listen(true) ?? Promise.resolve(undefined))
        .then((feed) => this.feedChanged(callId, feed ?? {}))
        .catch((error: unknown) => this.#host.log("phone.listen", { call: callId, op: "renew", outcome: "failed", error: errorName(error) }));
    }, LISTEN_RENEW_MS);
    this.#renewals.set(callId, timer);
  }
}
