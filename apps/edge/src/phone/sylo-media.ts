// A call's media on the person's Sylo's side, in one place: the listen-ins it holds (listen.ts), the recordings it takes from each call's own
// object and stores (recordings.ts), and the news that object sends back (`phoneCallEvent`). Your Sylo holds one of these; the calls desk sets
// itself as `calls` once it exists, and counts its own call ops on `ops`, the minute's 60 of rule 708 that listen-in shares.

import type { PhoneCallEvent } from "@sylo/call/contract";
import { mintRelay, type RelayEnv, revokeRelay } from "../box/relay.ts";
import { drawId } from "../ids.ts";
import type { Log } from "../log.ts";
import { Allowance } from "../notes.ts";
import type { LiveIntent } from "../sylo-keys.ts";
import { type PhoneCallEnv, phoneCallFromSylo } from "./call-stub.ts";
import { CallListens, type ListenFrame } from "./listen.ts";
import type { LiveCalls } from "./live-calls.ts";
import { CallRecordings, type RecordingBackend, type RecordingKeys } from "./recordings.ts";
import { RealtimeSfu, type SfuEnv } from "./sfu.ts";

/** The call ops one person may send in any minute (client protocol, rule 708). */
export const CALL_OPS_A_MINUTE = 60;

export interface SyloCallMediaHost {
  readonly env: PhoneCallEnv & SfuEnv & RelayEnv;
  readonly storage: Pick<DurableObjectStorage, "sql" | "transactionSync">;
  /** The keys and the backend of an account's Sylo; a dev user's plaintext Sylo has neither, and keeps no recording. */
  readonly keys: RecordingKeys | undefined;
  readonly backend: RecordingBackend | undefined;
  /** A live intent naming the conversation, registered with the backend, or undefined while none is held. */
  readonly intent: () => Promise<LiveIntent | undefined>;
  readonly locked: () => boolean;
  readonly rekey: () => void;
  readonly send: (socket: WebSocket, frame: ListenFrame) => void;
  readonly log: Log;
}

export class SyloCallMedia {
  readonly ops = new Allowance(CALL_OPS_A_MINUTE);
  readonly listens: CallListens;
  readonly recordings: CallRecordings;
  /** The calls desk, which sets itself here: listen-in asks it about calls, and the recording's news goes to it. */
  calls: LiveCalls | undefined;
  readonly #host: SyloCallMediaHost;

  constructor(host: SyloCallMediaHost) {
    this.#host = host;
    const { env } = host;
    const object = (call: string) => (env.PHONE_CALL === undefined ? undefined : phoneCallFromSylo(env.PHONE_CALL, call));
    this.listens = new CallListens({
      calls: () => this.calls,
      phoneCall: object,
      sfu: () => RealtimeSfu.of(env),
      relay: () => mintRelay(env, "viewer", (url, init) => fetch(url, init)),
      revoke: (username) => revokeRelay(env, username, (url, init) => fetch(url, init)),
      locked: host.locked,
      rekey: host.rekey,
      ops: this.ops,
      send: host.send,
      newId: drawId,
      now: () => Date.now(),
      log: host.log,
    });
    this.recordings = new CallRecordings({
      storage: host.storage,
      phoneCall: object,
      keys: host.keys,
      backend: host.backend,
      intent: host.intent,
      partNamed: (call, part) => this.calls?.partNamed(call, part) === true,
      partCut: (call, part, into) => this.calls?.partCut(call, part, into) === true,
      log: host.log,
    });
  }

  /** What a call's own object reports; one about a call that isn't the person's is dropped. */
  async phoneCallEvent(event: PhoneCallEvent): Promise<void> {
    const calls = this.calls;
    if (calls?.call(event.call) === undefined) {
      this.#host.log("phone.call", { call: event.call, op: "event", type: event.type, outcome: "unknown_call" });
      return;
    }
    if (event.type === "listen_feed") {
      await this.listens.feedChanged(event.call, event.session === undefined ? {} : { session: event.session });
      return;
    }
    if (event.type === "stream_lost") {
      await this.listens.feedChanged(event.call, {});
    }
    await calls.recording(event);
  }

  /** A connection closed: its listen-in ends with it. */
  closed(socket: WebSocket): Promise<void> {
    return this.listens.closed(socket);
  }

  /** Keys came, or a session opened: recordings that waited for an intent are stored. */
  keysCame(): Promise<void> {
    return this.recordings.flush();
  }
}
