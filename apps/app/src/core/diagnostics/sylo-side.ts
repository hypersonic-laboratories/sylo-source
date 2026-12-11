// Your Sylo's side of the developer screen: the highest minor it speaks, from its `welcome`, and its own record of what it tried and how each
// thing ended, a page at a time (client protocol, rules 10 and 166 to 171). The record is content-free by the protocol's own rule 170.
import { DIAGNOSTICS_MINOR, type DiagnosticsEntry, type DiagnosticsFrame, type WelcomeFrame } from "@sylo/protocol/client/frames";
import type { DiagnosticsEvent } from "../chat/store.ts";

/** The client protocol minor in which your Sylo says what it speaks and what it did. */
export const SYLO_DIAGNOSTICS_MINOR = DIAGNOSTICS_MINOR;

/** The highest minor your Sylo speaks: what its `welcome` says, or else the connection's, as a Sylo that doesn't say speaks no newer one. */
export function syloMinorOf(welcome: WelcomeFrame): number {
  return welcome.serverMinor ?? welcome.minor;
}

/** How your Sylo stands as its latest answer said (rule 169). */
export type SyloSummary = Omit<DiagnosticsFrame, "type" | "requestId" | "entries" | "more">;

export interface SyloRecordView {
  /** `asking` until the first answer; `offline` when it couldn't be asked; `unsupported` when your Sylo is older than its record. */
  readonly state: "asking" | "answered" | "offline" | "unsupported";
  readonly summary: SyloSummary | undefined;
  /** The entries held, newest first. */
  readonly entries: readonly DiagnosticsEntry[];
  /** Whether older entries are left to ask for. */
  readonly more: boolean;
  /** Whether an ask is on its way. */
  readonly isAsking: boolean;
}

/** What the record needs of the chat: asking for a page, and hearing the answer. */
export interface RecordChat {
  askDiagnostics(requestId: string, before?: number): void;
  onDiagnostics(listener: (event: DiagnosticsEvent) => void): () => void;
}

const START: SyloRecordView = Object.freeze({ state: "asking", summary: undefined, entries: [], more: false, isAsking: false });

/** Your Sylo's record as the screen holds it: the newest page when asked again, older pages added below. */
export class SyloRecord {
  readonly #chat: RecordChat;
  readonly #newId: () => string;
  readonly #listeners = new Set<() => void>();
  readonly #stopHearing: () => void;
  #view: SyloRecordView = START;
  /** The ask on its way, and whether it is for older entries. */
  #asked: { readonly requestId: string; readonly isOlder: boolean } | undefined;

  constructor(chat: RecordChat, newId: () => string) {
    this.#chat = chat;
    this.#newId = newId;
    this.#stopHearing = chat.onDiagnostics((event) => this.#heard(event));
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  readonly getSnapshot = (): SyloRecordView => this.#view;

  /** Asks for the newest page, which replaces what is held. */
  refresh(): void {
    this.#ask(false);
  }

  /** Asks for the page below the oldest entry held. */
  older(): void {
    if (this.#view.more) {
      this.#ask(true);
    }
  }

  dispose(): void {
    this.#stopHearing();
    this.#listeners.clear();
  }

  #ask(isOlder: boolean): void {
    if (this.#asked !== undefined) {
      return;
    }
    const requestId = this.#newId();
    this.#asked = { requestId, isOlder };
    this.#set({ isAsking: true });
    this.#chat.askDiagnostics(requestId, isOlder ? this.#view.entries.at(-1)?.n : undefined);
  }

  #heard(event: DiagnosticsEvent): void {
    const asked = this.#asked;
    if (asked?.requestId !== event.requestId) {
      return;
    }
    this.#asked = undefined;
    if (event.outcome !== "answered") {
      this.#set({ state: event.outcome, isAsking: false });
      return;
    }
    const answer = event.diagnostics;
    const summary: SyloSummary = {
      serverMinor: answer.serverMinor,
      model: answer.model,
      keys: answer.keys,
      approvals: answer.approvals,
      routineCards: answer.routineCards,
      routines: answer.routines,
      ...(answer.version === undefined ? {} : { version: answer.version }),
    };
    const below = asked.isOlder ? this.#view.entries : [];
    this.#set({ state: "answered", summary, entries: [...below, ...answer.entries], more: answer.more, isAsking: false });
  }

  #set(patch: Partial<SyloRecordView>): void {
    this.#view = Object.freeze({ ...this.#view, ...patch });
    for (const listener of this.#listeners) {
      listener();
    }
  }
}
