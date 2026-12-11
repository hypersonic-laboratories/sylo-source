/**
 * The voice messages this device is sending, as it sees them until your Sylo's own message for each is in the thread: on their way, or turned
 * away in words. The take's bytes are held here only while a try again could still be offered, and never written down.
 *
 *   const desk = new VoiceDesk(ports);
 *   desk.add(take, thread);        // a bubble at once; the id it will be acknowledged under, or a local one when nothing could go
 *   desk.hear(event);              // each voice event of the chat's `onVoice`
 *   desk.settle(rowIds);           // the rows the thread shows: a take whose message has come is let go
 *   desk.inChat(thread)            // what to draw
 *
 * A row made here has the id `p:<clientMessageId>`, the one your Sylo's message for the take will have, so the live row replaces it in place.
 */
import type { VoiceEvent, VoiceProblem } from "@/core/chat/store";

import type { HandedTake } from "./controller";
import { canSendAgain, notSentCode, type SentFailure } from "./phrases";

/** The failed takes whose bytes are kept for a try again: the newest few. */
const KEPT = 3;

export type DeskVoice = {
  /** The transcript row's id: the one your Sylo's message for this take will have. */
  readonly id: string;
  /** The chat it was recorded in: null for the main chat. */
  readonly thread: string | null;
  readonly at: number;
  readonly ms: number;
  readonly status: "sending" | "failed";
  readonly code?: SentFailure;
  /** The take is still in hand. */
  readonly again: boolean;
};

export type VoiceDeskPorts = {
  now(): number;
  newId(): string;
  /** Hands the take to the chat in `thread`; the id it will be acknowledged under, or undefined when it could not go. */
  send(take: HandedTake, thread: string | null): string | undefined;
};

type Entry = DeskVoice & { take: HandedTake | undefined };

export const rowIdOf = (clientMessageId: string): string => `p:${clientMessageId}`;

export class VoiceDesk {
  readonly #ports: VoiceDeskPorts;
  readonly #listeners = new Set<() => void>();
  #entries: readonly Entry[] = [];
  #view: readonly DeskVoice[] = [];
  /** Why the session said the last take could not go, told in the same call that returned no id. */
  #problem: VoiceProblem | undefined;

  constructor(ports: VoiceDeskPorts) {
    this.#ports = ports;
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  readonly getState = (): readonly DeskVoice[] => this.#view;

  /** What stands in the chat `thread`, oldest first. */
  inChat(thread: string | null): readonly DeskVoice[] {
    return this.#view.filter((each) => each.thread === thread);
  }

  /** Starts sending `take`: its bubble is drawn at once. */
  add(take: HandedTake, thread: string | null): string {
    return this.#start(take, thread, this.#ports.now(), undefined);
  }

  /** Sends a failed take again, where it stands in the thread. */
  retry(rowId: string): void {
    const was = this.#entries.find((each) => each.id === rowId);
    if (was?.status !== "failed" || was.take === undefined) return;
    this.#entries = this.#entries.filter((each) => each !== was);
    this.#start(was.take, was.thread, was.at, rowId);
  }

  /** Lets a failed take go: the bubble leaves the thread. */
  dismiss(rowId: string): void {
    this.#set(this.#entries.filter((each) => each.id !== rowId));
  }

  /** What the session says of a voice message this device sent (the chat's `onVoice`). */
  hear(event: VoiceEvent): void {
    if (event.kind === "voice_not_sent") {
      this.#problem = event.problem;
      return;
    }
    if (event.kind !== "voice_refused") return;
    const was = this.#entries.find((each) => each.id === rowIdOf(event.clientMessageId));
    if (was !== undefined) this.#replace(was, this.#failed(was, event.code));
  }

  /** The rows the thread shows now: a take whose message has come is let go, and so are its bytes. */
  settle(rowIds: ReadonlySet<string>): void {
    if (this.#entries.some((each) => rowIds.has(each.id))) this.#set(this.#entries.filter((each) => !rowIds.has(each.id)));
  }

  /** Forgets everything: the chat was let go. */
  reset(): void {
    if (this.#entries.length > 0) this.#set([]);
  }

  #start(take: HandedTake, thread: string | null, at: number, replacing: string | undefined): string {
    this.#problem = undefined;
    const sent = this.#ports.send(take, thread);
    const problem = this.#problem as VoiceProblem | undefined;
    this.#problem = undefined;
    const id = rowIdOf(sent ?? replacing?.slice(2) ?? `local-${this.#ports.newId()}`);
    const base = { id, thread, at, ms: take.ms, take };
    const entry: Entry =
      sent === undefined
        ? this.#failed({ ...base, status: "sending", again: true }, problem === undefined ? "offline" : notSentCode(problem))
        : { ...base, status: "sending", again: false };
    this.#set([...this.#entries.filter((each) => each.id !== id), entry].sort((a, b) => a.at - b.at));
    return id;
  }

  #failed(was: Entry, code: SentFailure): Entry {
    // a take that is mended by sending it again keeps its bytes; one your Sylo turned away for what is in it does not
    const keep = canSendAgain(code) && was.take !== undefined;
    return { ...was, status: "failed", code, again: keep, take: keep ? was.take : undefined };
  }

  #replace(was: Entry, next: Entry): void {
    this.#set(this.#entries.map((each) => (each === was ? next : each)));
  }

  #set(entries: readonly Entry[]): void {
    // only the newest few failed takes keep their bytes: the rest say why in words
    let kept = 0;
    const trimmed = [...entries].reverse().map((each) => {
      if (each.take === undefined || each.status !== "failed") return each;
      kept += 1;
      return kept <= KEPT ? each : { ...each, take: undefined, again: false };
    });
    this.#entries = trimmed.reverse();
    this.#view = this.#entries.map(({ take: _take, ...rest }) => rest);
    for (const listener of this.#listeners) listener();
  }
}
