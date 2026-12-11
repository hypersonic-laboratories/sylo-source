// What a scripted run of the client waits on besides its words: files brought in before the message that names them (`--attach`), a voice
// note held until it is acknowledged (`--voice`), an approval card answered and carried out (`--approve`, `--decline`), a routine card signed (`--sign-routine`), or options picked on a
// choice card (`--pick`), or a whole history brought in and followed to its end (`--import-history`).
import type { ChatEvent, ChatSession, Step } from "@sylo/protocol/client/session";
import type { Approver } from "./approver.ts";
import { CardAnswer } from "./card-answer.ts";
import { ChoiceAnswer } from "./choice-answer.ts";
import type { FileHistory } from "./history-file.ts";
import { HistoryImport, type ImportSummary } from "./history-import.ts";
import type { AttachFile, VoiceTake } from "./media.ts";
import type { Mode } from "./options.ts";
import { RoutineAnswer } from "./routine-answer.ts";
import { AttachedSend } from "./uploads.ts";

export interface ScriptWorkInput {
  readonly session: ChatSession;
  readonly mode: Mode;
  /** The files of `--attach` and the take of `--voice`, read before anything connected. */
  readonly files: readonly AttachFile[];
  readonly take: VoiceTake | undefined;
  /** The history of `--import-history`, read before anything connected. */
  readonly history?: FileHistory | undefined;
  /** The same history with the other side's answers (`history_replies`). */
  readonly answered?: FileHistory | undefined;
  /** What signs for `--approve`. */
  readonly approver: Approver | undefined;
  /** Sends what a step asks for: the connection's own `apply`. */
  readonly apply: (step: Step) => void;
  /** Prints lines for the person. */
  readonly say: (lines: readonly string[]) => void;
}

export class ScriptWork {
  readonly #input: ScriptWorkInput;
  readonly #uploads: AttachedSend | undefined;
  readonly #answer: CardAnswer | undefined;
  readonly #pick: ChoiceAnswer | undefined;
  readonly #routine: RoutineAnswer | undefined;
  readonly #history: HistoryImport | undefined;
  #voiceId: string | undefined;
  #voiceProblem: string | undefined;

  constructor(input: ScriptWorkInput) {
    this.#input = input;
    const { session, mode, files, apply, say } = input;
    this.#uploads =
      mode.kind === "send" && files.length > 0
        ? new AttachedSend({ session, apply, text: mode.texts[0] ?? "", files, say, ...(mode.thread === undefined ? {} : { thread: mode.thread }) })
        : undefined;
    this.#answer =
      mode.kind === "answer"
        ? new CardAnswer({
            session,
            apply,
            approver: input.approver,
            choice: mode.choice,
            cardId: mode.cardId,
            shouldWaitForReply: mode.shouldWaitForReply,
            say,
          })
        : undefined;
    this.#routine =
      mode.kind === "sign-routine"
        ? new RoutineAnswer({ session, apply, approver: input.approver, cardId: mode.cardId, shouldWaitForReply: mode.shouldWaitForReply, say })
        : undefined;
    this.#pick =
      mode.kind === "pick"
        ? new ChoiceAnswer({ session, apply, places: mode.places, cardId: mode.cardId, shouldWaitForReply: mode.shouldWaitForReply, say })
        : undefined;
    this.#history =
      mode.kind === "import-history" && input.history !== undefined
        ? new HistoryImport({
            session,
            apply,
            history: input.history,
            ...(input.answered === undefined ? {} : { answered: input.answered }),
            shouldWait: mode.shouldWait,
            carryOn: mode.carryOn,
            say,
          })
        : undefined;
  }

  /** How a history import stands, for the line the client prints as it leaves; undefined when it brings none in. */
  get importSummary(): ImportSummary | undefined {
    return this.#history?.summary;
  }

  /** Whether the words of `--send` go as they are: not when files go with them, as that message waits for the files. */
  get sendsWords(): boolean {
    return this.#uploads === undefined;
  }

  /** Hands the voice note to the session, which sends it once a connection is open and again after each reconnect (rule 527): its id. */
  start(): string | undefined {
    const { take, session } = this.#input;
    if (take === undefined) {
      return undefined;
    }
    const { mode } = this.#input;
    const sent = session.sendVoice(take, mode.kind === "voice" && mode.thread !== undefined ? { thread: mode.thread } : {});
    this.#voiceId = sent.clientMessageId;
    this.#input.apply(sent.step);
    return sent.clientMessageId;
  }

  heard(step: Step): void {
    this.#uploads?.heard(step);
    this.#answer?.heard(step);
    this.#routine?.heard(step);
    this.#pick?.heard(step);
    this.#history?.heard(step);
    this.#voiceProblem ??= voiceRefusal(step.events, this.#voiceId);
  }

  /** Why it can't finish, once it can't. */
  get problem(): string | undefined {
    return this.#uploads?.problem ?? this.#answer?.problem ?? this.#routine?.problem ?? this.#pick?.problem ?? this.#history?.problem ?? this.#voiceProblem;
  }

  /** Whether its own part is done: the files kept and their message handed on, or the card answered as asked (and replied to, if asked). */
  get isDone(): boolean {
    return (
      (this.#uploads?.isSent ?? true) &&
      (this.#answer?.isDone ?? true) &&
      (this.#routine?.isDone ?? true) &&
      (this.#pick?.isDone ?? true) &&
      (this.#history?.isDone ?? true)
    );
  }

  /** What it still waits on, for a timeout's words; undefined when only the message's delivery is left. */
  get waiting(): string | undefined {
    if (this.#answer !== undefined) {
      return this.#answer.waitingFor;
    }
    if (this.#routine !== undefined) {
      return this.#routine.waitingFor;
    }
    if (this.#pick !== undefined) {
      return this.#pick.waitingFor;
    }
    if (this.#history !== undefined) {
      return this.#history.waitingFor;
    }
    return this.#uploads?.isSent === false ? this.#uploads.waitingFor : undefined;
  }

  stop(): void {
    this.#uploads?.stop();
    this.#answer?.stop();
    this.#history?.stop();
  }
}

/** Why the voice note became no message: it couldn't go at all, or your Sylo refused it (rules 523 and 528). */
function voiceRefusal(events: readonly ChatEvent[], voiceId: string | undefined): string | undefined {
  for (const event of events) {
    if (event.kind === "voice_not_sent") {
      return `the voice note wasn't sent (${event.problem})`;
    }
    if (event.kind === "voice_refused" && event.clientMessageId === voiceId) {
      return `your Sylo didn't take the voice note (${event.code})`;
    }
  }
  return undefined;
}
