/**
 * The takes this device has asked your Sylo to write down (client protocol, rule 789), each waiting for its words or for why not. A take is
 * written down when the person stops a recording: the words go to the composer, to edit and send as any text, and no message is made. The
 * take is held here no longer than the wait, and its bytes never outlive the controller that holds them.
 *
 *   const desk = new TranscriptDesk(ports);
 *   const writing = desk.write(take, thread);     // { result, cancel }
 *   desk.hear(event);                             // each voice event of the chat's `onVoice`
 */
import type { VoiceEvent, VoiceProblem } from "@/core/chat/store";

import type { HandedTake, TakeWriting, WriteResult } from "./controller";
import { notSentCode } from "./phrases";

/** How long a take may wait for its words: past the provider's own limit, which your Sylo answers inside, and a reconnect or two. */
export const WRITE_WAIT_MS = 75_000;

export type TranscriptPorts = {
  /** Sends the take to be written down in the chat `thread`; the id the words will come under, or undefined when it could not go. */
  draft(take: HandedTake, thread: string | null): string | undefined;
  /** Lets a drafted take go. */
  drop(clientMessageId: string): void;
  setTimeout(task: () => void, ms: number): unknown;
  clearTimeout(timer: unknown): void;
};

export class TranscriptDesk {
  readonly #ports: TranscriptPorts;
  readonly #waiting = new Map<string, (result: WriteResult) => void>();
  /** Why the session said the last take could not go, told in the same call that returned no id. */
  #problem: VoiceProblem | undefined;

  constructor(ports: TranscriptPorts) {
    this.#ports = ports;
  }

  /** Asks for the words of `take`. Never rejects: the result is the words, or why not. */
  write(take: HandedTake, thread: string | null): TakeWriting {
    this.#problem = undefined;
    const id = this.#ports.draft(take, thread);
    const problem = this.#problem as VoiceProblem | undefined;
    this.#problem = undefined;
    if (id === undefined) {
      return { result: Promise.resolve({ ok: false, code: problem === undefined ? "offline" : notSentCode(problem) }), cancel: () => {} };
    }
    let finish: (result: WriteResult) => void = () => {};
    const result = new Promise<WriteResult>((resolve) => {
      finish = resolve;
    });
    const timer = this.#ports.setTimeout(() => this.#settle(id, { ok: false, code: "offline" }, true), WRITE_WAIT_MS);
    this.#waiting.set(id, (outcome) => {
      this.#ports.clearTimeout(timer);
      finish(outcome);
    });
    return {
      result,
      cancel: () => {
        if (this.#waiting.delete(id)) {
          this.#ports.clearTimeout(timer);
          this.#ports.drop(id);
        }
      },
    };
  }

  /** What the session says of a take sent to be written down (the chat's `onVoice`). */
  hear(event: VoiceEvent): void {
    if (event.kind === "voice_not_sent") {
      this.#problem = event.problem;
    } else if (event.kind === "voice_text") {
      this.#settle(event.clientMessageId, { ok: true, text: event.text }, false);
    } else if (event.kind === "voice_refused") {
      this.#settle(event.clientMessageId, { ok: false, code: event.code }, false);
    }
  }

  /** Forgets everything: the chat was let go. */
  reset(): void {
    for (const [id, finish] of [...this.#waiting]) {
      this.#waiting.delete(id);
      this.#ports.drop(id);
      finish({ ok: false, code: "offline" });
    }
  }

  #settle(id: string, result: WriteResult, drop: boolean): void {
    const finish = this.#waiting.get(id);
    if (finish === undefined) return;
    this.#waiting.delete(id);
    if (drop) this.#ports.drop(id);
    finish(result);
  }
}
