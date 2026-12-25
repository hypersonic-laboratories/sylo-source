// A scripted connection to the person's Sylo for the lab device's commands: the same session and socket as `pnpm chat`, with an awaitable face. A
// command applies the session's steps and waits for the answer it asked for; nothing here prints, and no word of the person's content is logged.
import { type ChatEvent, ChatSession, type SessionSigner, type Step } from "@sylo/protocol/client/session";
import { MAX_THUMB_WIDTH } from "@sylo/protocol/client/thumbs";
import { Connection, type ConnectionStatus } from "./connection.ts";
import type { Credentials } from "./credentials.ts";
import { SignInError } from "./sign-in.ts";
import type { StillEvent } from "./stills.ts";

/** What the lab device calls itself in `hello`. */
export const LAB_CLIENT = "sylo-chat-lab/0.1.0";
/** The least a page still's ask waits for its first answer. */
const STILL_ANSWER_MS = 10_000;

/** A command that could not finish: what was asked, and why, in words with no content in them. */
export class LabFailure extends Error {
  override readonly name: string = "LabFailure";
}

/** A wait that ran out of time: the connection itself may be fine (or down meanwhile, which `offlineSince` says). */
export class LabTimeout extends LabFailure {
  override readonly name = "LabTimeout";
}

/** The Sylo speaks a newer protocol than this terminal. */
export class LabOutdated extends LabFailure {
  override readonly name = "LabOutdated";
}

interface Waiter {
  readonly check: () => unknown;
  readonly resolve: (value: never) => void;
  readonly reject: (error: Error) => void;
  readonly timer: NodeJS.Timeout;
}

export interface LabClientInput {
  readonly url: string;
  readonly credentials: Credentials;
  /** How long any one wait lasts before the command gives up. */
  readonly timeoutMs: number;
  /** What the connection calls itself in `hello`; the lab device's name unless given. */
  readonly client?: string;
}

export class LabClient {
  readonly session: ChatSession;
  readonly #connection: Connection;
  readonly #timeoutMs: number;
  /** Whether it connects as the lab device, which a 401 most likely says was removed. */
  readonly #isRemovable: boolean;
  readonly #waiters = new Set<Waiter>();
  /** Every event but streaming noise, in order, since the connection began. */
  readonly events: ChatEvent[] = [];
  #failure: Error | undefined;
  /** Since when the socket has been down, being opened again or ended for good; undefined while it is open and synced. */
  #offlineSince: number | undefined;

  private constructor(input: LabClientInput, signer: SessionSigner | undefined) {
    this.#timeoutMs = input.timeoutMs;
    this.#isRemovable = input.credentials.isRemovable === true;
    this.session = new ChatSession({
      afterSeq: 0,
      client: input.client ?? LAB_CLIENT,
      newId: () => crypto.randomUUID(),
      zone: () => Intl.DateTimeFormat().resolvedOptions().timeZone,
      ...(signer === undefined ? {} : { signer }),
    });
    this.#connection = new Connection({
      url: input.url,
      token: () => input.credentials.token(),
      session: this.session,
      onStep: (step) => this.#stepped(step),
      onStatus: (status) => this.#status(status),
    });
  }

  /** Connects and waits for the thread to sync. */
  static async open(input: LabClientInput): Promise<LabClient> {
    const signer = await input.credentials.signer?.();
    if (signer === undefined) {
      throw new SignInError("the lab device has no signing device");
    }
    return LabClient.#started(new LabClient(input, signer));
  }

  /** Connects with the credentials' signing device, or with none for a dev token's plaintext Sylo, and waits for the thread to sync. */
  static async connect(input: LabClientInput): Promise<LabClient> {
    return LabClient.#started(new LabClient(input, await input.credentials.signer?.()));
  }

  static async #started(client: LabClient): Promise<LabClient> {
    client.#connection.start();
    try {
      await client.until("your Sylo to answer", () => (client.session.isOpen && !client.session.isSyncing ? true : undefined));
    } catch (error) {
      client.close();
      throw error;
    }
    return client;
  }

  /** Sends what a step asks for. */
  apply(step: Step): void {
    this.#connection.apply(step);
  }

  /** Resolves with the first non-undefined `check` returns, tried now and after every step; rejects when the connection is refused or `ms` pass. */
  until<T>(what: string, check: () => T | undefined, ms: number = this.#timeoutMs): Promise<T> {
    if (this.#failure !== undefined) {
      return Promise.reject(this.#failure);
    }
    const found = check();
    if (found !== undefined) {
      return Promise.resolve(found);
    }
    return new Promise<T>((resolve, reject) => {
      const waiter: Waiter = {
        check,
        resolve: resolve as (value: never) => void,
        reject,
        timer: setTimeout(() => {
          this.#waiters.delete(waiter);
          reject(new LabTimeout(`timed out waiting for ${what}`));
        }, ms),
      };
      this.#waiters.add(waiter);
    });
  }

  /** Since when the connection has been down (it is opened again and again meanwhile, unless it ended for good); undefined while it is up. */
  get offlineSince(): number | undefined {
    return this.#offlineSince;
  }

  /** The events of one kind, in order. */
  of<K extends ChatEvent["kind"]>(kind: K): Extract<ChatEvent, { readonly kind: K }>[] {
    return this.events.filter((event): event is Extract<ChatEvent, { readonly kind: K }> => event.kind === kind);
  }

  /**
   * The best page still your Sylo holds for browser task `runId` (client protocol, rules 890 to 892), sealed: asked once the connection is
   * open, and done when the page at near full size comes. A small still or a `still_none` answers at once while the page is still being taken,
   * and the page follows, so until `settleBy` (milliseconds since the epoch) the page is waited for past either; after it, the answer stands.
   * The latest still heard, or undefined for none, or a Sylo that takes no `still_get`.
   */
  async still(runId: string, settleBy: number): Promise<StillEvent | undefined> {
    await this.until("your Sylo's connection", () => (this.session.isOpen ? true : undefined));
    if (!this.session.takesStills) {
      return undefined;
    }
    const from = this.events.length;
    this.apply(this.session.getStill(runId));
    const heard = () => this.events.slice(from).filter((event) => (event.kind === "still" || event.kind === "still_none") && event.runId === runId);
    const latest = (): StillEvent | undefined =>
      heard()
        .filter((event): event is StillEvent => event.kind === "still")
        .reduce<StillEvent | undefined>((best, event) => (best === undefined || event.at >= best.at ? event : best), undefined);
    const full = (): true | undefined => ((latest()?.w ?? 0) > MAX_THUMB_WIDTH ? true : undefined);
    await this.#untilOrNot(`an answer about ${runId}'s page`, () => (heard().length > 0 ? true : undefined), STILL_ANSWER_MS);
    const left = settleBy - Date.now();
    if (full() === undefined && left > 0) {
      await this.#untilOrNot(`${runId}'s page at near full size`, full, left);
    }
    return latest();
  }

  /** `until`, where time running out is an answer too. */
  async #untilOrNot(what: string, check: () => true | undefined, ms: number): Promise<void> {
    try {
      await this.until(what, check, ms);
    } catch (error) {
      if (!(error instanceof LabTimeout)) {
        throw error;
      }
    }
  }

  close(): void {
    this.#connection.stop();
    for (const waiter of this.#waiters) {
      clearTimeout(waiter.timer);
    }
    this.#waiters.clear();
  }

  #stepped(step: Step): void {
    for (const event of step.events) {
      if (event.kind === "welcome") {
        this.#offlineSince = undefined;
      }
      if (event.kind !== "delta" && event.kind !== "presence") {
        this.events.push(event);
      }
    }
    if (this.session.isOutdated) {
      this.#fail(new LabOutdated("your Sylo speaks a newer protocol than this terminal: update the repository"));
      return;
    }
    if (this.session.hasEnded) {
      this.#fail(new LabFailure("your Sylo ended this device's connection, and it connects no more"));
      return;
    }
    this.#wake();
  }

  #status(status: ConnectionStatus): void {
    if (status.kind === "retrying") {
      this.#offlineSince ??= Date.now();
    } else if (status.kind === "refused") {
      this.#fail(
        new SignInError(
          status.httpStatus === 401 && this.#isRemovable
            ? "the edge refused this lab device (401): it was probably removed from the device list. Join again with: pnpm chat lab join"
            : `the edge refused the connection (HTTP ${status.httpStatus})`,
        ),
      );
    } else if (status.kind === "wrong_protocol") {
      this.#fail(new LabFailure("that address isn't your Sylo's edge"));
    }
  }

  #fail(error: Error): void {
    this.#failure ??= error;
    this.#offlineSince ??= Date.now();
    for (const waiter of this.#waiters) {
      clearTimeout(waiter.timer);
      waiter.reject(error);
    }
    this.#waiters.clear();
  }

  #wake(): void {
    for (const waiter of [...this.#waiters]) {
      let found: unknown;
      try {
        found = waiter.check();
      } catch (error) {
        clearTimeout(waiter.timer);
        this.#waiters.delete(waiter);
        waiter.reject(error instanceof Error ? error : new LabFailure("a check failed"));
        continue;
      }
      if (found !== undefined) {
        clearTimeout(waiter.timer);
        this.#waiters.delete(waiter);
        waiter.resolve(found as never);
      }
    }
  }
}
