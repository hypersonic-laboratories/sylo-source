// The guided start in the conversation, in the object (client protocol, rules 284 to 296): the marker of where it stands, the fixed messages
// the server says in your Sylo's voice, a device's skip and the answer to it, and the account that lands while the email step is asked. The
// marker lives in this object's own storage, outside what it seals, holding states and numbers and no word, so it holds for every device and
// every reinstall. The words are the server's, committed under ids that name their beat, so a restart says none twice.

import {
  type Beat,
  beatMessageId,
  beatText,
  EMAIL_PROVIDER,
  importEndedMessageId,
  keptOnboarding,
  type OnboardingHost,
  type OnboardingMarker,
  type OnboardingSkip,
  type PromptOnboarding,
} from "@sylo/loop/onboarding";
import type { KeptValues } from "@sylo/loop/reaction-turns";
import type { OnboardingAnswerFrame, OnboardingFrame, OnboardingStep, ServerFrame } from "@sylo/protocol/client/frames";
import type { ImportTold, UnreadEnd } from "./import-brought.ts";
import { type Log, logEvent } from "./log.ts";

export interface OnboardingDeskHost {
  /** This object's own storage, where the marker is kept: plain, written at once. */
  readonly kept: KeptValues;
  /** Whether a message can be committed now: always for a plaintext Sylo, and for a sealed one while it holds a session's keys. */
  readonly ready: () => boolean;
  /**
   * Commits your Sylo's message in the main thread under `messageId` and sends it to every connection; a repeat of an id is not said again. `source` is the import the
   * message ends (client protocol, change `import_status`): an id, kept with the message.
   */
  readonly say: (text: string, messageId: string, source?: string) => Promise<void>;
  /** The names a beat may use: your Sylo's, and what it calls the person. */
  readonly names: () => { readonly name: string | undefined; readonly person: string | undefined };
  /** The language of the person's app (`ko`), where one is held and the mode keeps it (lab only): the beats are then said in it. None says them in English. */
  readonly language?: () => string | undefined;
  /** Whether the mode in effect asks where the person is based (lab only): the place step is owed only where it is true. */
  readonly openingPlace?: () => boolean;
  /** Every open connection of a client of minor 24 or more gets the frame (rule 285). */
  readonly broadcast: (frame: ServerFrame) => void;
  readonly sendTo: (socket: WebSocket, frame: ServerFrame) => void;
  /** Where events go: Workers Logs, and your Sylo's record. Workers Logs alone when absent. */
  readonly log?: Log;
  /** A beat could not be committed: reported for the error tracker, never anything of the message. The beat stays owed. */
  readonly failed: (error: unknown) => void;
}

export class OnboardingDesk implements OnboardingHost {
  readonly #host: OnboardingDeskHost;
  readonly #marker: OnboardingMarker;
  readonly #log: Log;
  /** The marker as last told to the connections, so a change that leaves it as it was is not told again. */
  #told: string | undefined;
  /** The names the import's filing used, for beat 9 alone; lost on a restart, which then says the beat without them. */
  #filedUnder: readonly string[] = [];
  /** What the import came to, said in beat 9; lost with a restart, then made again from the counts. */
  #said: string | undefined;
  #draining: Promise<void> | undefined;
  #again = false;

  constructor(host: OnboardingDeskHost) {
    this.#host = host;
    this.#marker = keptOnboarding(host.kept);
    this.#log = host.log ?? logEvent;
    this.#told = JSON.stringify(this.frame());
  }

  /** The `onboarding` frame (rule 285), or undefined for a person who has no guided start. */
  frame(): OnboardingFrame | undefined {
    const mark = this.#marker.mark();
    return mark === undefined
      ? undefined
      : { type: "onboarding", email: mark.email, import: mark.import, ...(mark.place === undefined ? {} : { place: mark.place }) };
  }

  /** Where the start stands for a turn's prompt (rule 289). */
  prompt(): PromptOnboarding | undefined {
    const mark = this.#marker.mark();
    return mark === undefined ? undefined : { email: mark.email, import: mark.import };
  }

  /**
   * The greeting started for a connection of minor 24 or more (rule 286): the opening is owed, and said as soon as it can be. `placeSpoken`: the connection that started
   * it speaks `opening_place`; the start asks where the person is based only when the mode in effect asks it too.
   */
  async begin(placeSpoken = false): Promise<void> {
    if (this.#marker.begin(this.#asksPlace(placeSpoken))) {
      this.#log("onboarding.begun", {});
    }
    await this.drain();
  }

  /** Starts over from no marker at all, and says the opening again: the staging reset (rule 286 is unchanged by it). No connection started it, so the mode alone decides the place step. */
  async restart(): Promise<void> {
    this.#marker.restart(this.#asksPlace(true));
    this.#log("onboarding.begun", { again: true });
    await this.drain();
  }

  /** A device skips a step (rule 290): answered on its connection alone. The marker moves at once; the beat that follows is said when it can be. */
  async answer(socket: WebSocket, frame: OnboardingAnswerFrame, started?: () => void): Promise<void> {
    const outcome = this.#marker.skip(frame.step);
    if (outcome === "done") {
      started?.();
    }
    this.#log("onboarding.answered", { step: frame.step, outcome });
    this.#host.sendTo(socket, resultOf(frame.opId, outcome));
    await this.#changed();
  }

  /** The person told their place (`place_set`): while the place step is asked it is set, and beat 11 follows. */
  async placeSet(): Promise<void> {
    if (this.#marker.placeSet()) {
      this.#log("onboarding.place", { stage: "set" });
      await this.#changed();
    } else {
      this.#log("onboarding.place", { stage: "ignored" });
    }
  }

  /** A `place_set` that kept nothing: no key opens the sealed place yet (`locked`), or the words are no place (`not_place`). Said in the log so a silent drop can be told apart. */
  placeRefused(code: "locked" | "not_place"): void {
    this.#log("onboarding.place", { stage: "refused", code });
  }

  #asksPlace(placeSpoken: boolean): boolean {
    return placeSpoken && this.#host.openingPlace?.() === true;
  }

  /** Your Sylo's own turn skips a step the person declined in words (rule 289). */
  async skip(step: OnboardingStep): Promise<OnboardingSkip> {
    const outcome = this.#marker.skip(step);
    this.#log("onboarding.answered", { step, outcome, by: "turn" });
    await this.#changed();
    return outcome;
  }

  /** An account of `provider` was connected, on any device (rule 288): only the email provider's moves the start. */
  async connected(provider: string): Promise<void> {
    if (provider === EMAIL_PROVIDER && this.#marker.connected()) {
      this.#log("onboarding.connected", {});
      await this.#changed();
    }
  }

  /** An import began as a task (rule 302): while the import step is asked, the step is done and the person is told where to follow it. */
  async importStarted(runId: string): Promise<void> {
    if (this.#marker.importStarted(runId)) {
      this.#log("onboarding.import", { stage: "started" });
      await this.#changed();
    }
  }

  /**
   * The import ended (rule 302): `brought` memories came in out of the `read` lines it read, filed under `filedUnder` when the filing told them
   * (kept in memory for the beat alone), its reading `failed` or not. `said` is Sylo's words for how it ended (`importEndText`), where it ended done or failed;
   * `unread`, how a reading that finished none of its parts ended (its stored status), which the marker keeps so beat 9 says it right after a restart too.
   * When the guided start led to this import, beat 9 is those words and the question; any other import ending says `said` as one message of its own, under the run's
   * id so a run that ends twice says it once, and never for the run the guided start owns (that is beat 9's, however late it is told again).
   *
   * Never silent: it answers what became of the end and logs one content-free line, `onboarding.import` with its `stage` and a `reason` code, for every way it
   * ends. `said` and `beat` are done; `none` is an end with nothing owed to say (stopped, cut, forgotten meanwhile); `owed` is an end that could not be said
   * now (no keys) and stays owed to the one that told it (`OwedEnds`), which runs it again when they return.
   */
  async importEnded(
    runId: string,
    brought: number,
    filedUnder: readonly string[],
    read: number,
    failed = false,
    said?: string,
    source?: string,
    unread?: UnreadEnd,
  ): Promise<ImportTold> {
    // An allowance spent before the first part is stored as failed (its status), so the marker and every log line say failed too.
    const failedEnd = failed || unread === "failed";
    if (!this.#host.ready()) {
      this.#log("onboarding.import", { stage: "owed", reason: "not_ready", notes: brought, lines: read, failed: failedEnd });
      return "owed";
    }
    if (this.#marker.importEnded(runId, brought, read, failedEnd, source, unread === "stopped")) {
      this.#filedUnder = filedUnder;
      this.#said = said;
      this.#log("onboarding.import", { stage: "beat", reason: "owned", notes: brought, lines: read, failed: failedEnd });
      await this.#changed();
      return "beat";
    }
    if (this.#marker.brought()?.run === runId) {
      this.#log("onboarding.import", { stage: "beat", reason: "owned_again", notes: brought, lines: read, failed: failedEnd });
      return "beat";
    }
    if (said === undefined) {
      this.#log("onboarding.import", { stage: "none", reason: "no_words", notes: brought, lines: read, failed: failedEnd });
      return "none";
    }
    this.#log("onboarding.import", { stage: "told", reason: "own_message", notes: brought, lines: read, failed: failedEnd });
    await this.#host.say(said, importEndedMessageId(runId), source);
    return "said";
  }

  /** Keys went: the names kept for beat 9 are the person's words and go with them. */
  forget(): void {
    this.#filedUnder = [];
    this.#said = undefined;
  }

  /** Says the beats owed, in order, while messages can be committed; a call while one runs makes it look once more before it ends. */
  drain(): Promise<void> {
    this.#again = true;
    this.#draining ??= this.#run();
    return this.#draining;
  }

  async #run(): Promise<void> {
    try {
      // Yields once so `#draining` is set before anything can clear it; the loop's last check and the clearing then happen in one step.
      await Promise.resolve();
      while (this.#askedAgain()) {
        this.#again = false;
        for (let beat = this.#marker.next(); beat !== undefined && this.#host.ready(); beat = this.#marker.next()) {
          await this.#sayBeat(beat);
        }
      }
    } catch (error) {
      // Never fails what asked for the drain (a greet, an unlock): the beat stays owed and is said at the next chance.
      this.#host.failed(error);
    } finally {
      this.#draining = undefined;
    }
  }

  #askedAgain(): boolean {
    return this.#again;
  }

  async #sayBeat(beat: Beat): Promise<void> {
    const epoch = this.#marker.mark()?.epoch ?? 1;
    const brought = this.#marker.brought();
    const names = {
      ...this.#host.names(),
      language: this.#host.language?.(),
      // beats 7 and 9 leave the plate question to the place step's beats while that step is owed after them
      ...(this.#marker.mark()?.owed.includes(10) === true ? { placeFollows: true } : {}),
      ...(brought === undefined ? {} : { brought }),
      filedUnder: this.#filedUnder,
      ...(this.#said === undefined ? {} : { said: this.#said }),
    };
    await this.#host.say(beatText(beat, names), beatMessageId(epoch, beat, brought?.run), beat === 9 ? brought?.source : undefined);
    if (beat === 9) {
      this.#filedUnder = [];
    }
    this.#marker.committed(beat, epoch);
    this.#log("onboarding.said", { beat });
    this.#tell();
  }

  async #changed(): Promise<void> {
    this.#tell();
    await this.drain();
  }

  /** Tells every connection where the start stands now, when that is not what they were last told. */
  #tell(): void {
    const frame = this.frame();
    const now = JSON.stringify(frame);
    if (frame !== undefined && now !== this.#told) {
      this.#told = now;
      this.#host.broadcast(frame);
    }
  }
}

function resultOf(opId: string, outcome: OnboardingSkip): ServerFrame {
  return outcome === "done" ? { type: "onboarding_result", opId, outcome: "done" } : { type: "onboarding_result", opId, outcome: "refused", code: outcome };
}
