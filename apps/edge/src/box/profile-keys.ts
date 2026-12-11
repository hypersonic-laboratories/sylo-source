// A sub-intent's scope's keys, such as `profile`, which open and seal the person's browser logins, or `files`, their Files: held under a live
// sub-intent a device signed, or asked for with `intent_request` (client protocol, rules 102 to 104) and waited for a short while, as a device
// signs one by its own policy or the person says yes. A browser task that doesn't get `profile` goes on without the logins, and its box's
// aren't kept; a save that doesn't get `files` waits in your Sylo's own storage (client protocol, rule 773).
import { frameMinor, type IntentRequestFrame } from "@sylo/protocol/client/frames";
import type { Log } from "../log.ts";
import type { LiveIntent } from "../sylo-keys.ts";

/** How long a load or a save of the logins, or of a file, waits for a device's sub-intent naming its scope before it goes on without one. */
export const PROFILE_WAIT_MS = 15_000;

/** How long after a wait that ran out the scope's keys are not waited for again: a call made then goes on at once, the request staying open. */
export const PROFILE_COOLDOWN_MS = 60_000;

/** The scopes asked for this way; `workspace`, the box's home folder, only of a connection of `WORKSPACE_MINOR` or more (client protocol, rule 102). */
export type AskedScope = "profile" | "files" | "workspace" | "logins";

export interface ProfileKeysParts<Scope extends AskedScope = AskedScope> {
  liveFor(scope: Scope): LiveIntent | undefined;
  /** Registers an intent with the backend before anything is read or written under it (backend API spec, rule 27): false when it wasn't. */
  register(intent: LiveIntent): Promise<boolean>;
  broadcast(frame: IntentRequestFrame): void;
  newId(): string;
  readonly log: Log;
  wait(ms: number): Promise<void>;
  now(): number;
}

export class ScopeKeys<Scope extends AskedScope = AskedScope> {
  readonly #scope: Scope;
  readonly #parts: ProfileKeysParts<Scope>;
  /** The open request's id, while one is open. */
  #request: string | undefined;
  readonly #waiters = new Set<(intent: LiveIntent | undefined) => void>();
  /** Until when a wait that ran out is not repeated. */
  #coolUntil = 0;

  constructor(scope: Scope, parts: ProfileKeysParts<Scope>) {
    this.#scope = scope;
    this.#parts = parts;
  }

  /** A live intent naming the scope, registered: one held, or one a device sends within `PROFILE_WAIT_MS` of asking; else undefined. */
  async intent(): Promise<LiveIntent | undefined> {
    const held = this.#parts.liveFor(this.#scope) ?? (await this.#asked());
    return held !== undefined && (await this.#parts.register(held)) ? held : undefined;
  }

  async #asked(): Promise<LiveIntent | undefined> {
    if (this.#parts.now() < this.#coolUntil) {
      return undefined;
    }
    this.#ask();
    const came = Promise.withResolvers<LiveIntent | undefined>();
    this.#waiters.add(came.resolve);
    const timer = this.#parts.wait(PROFILE_WAIT_MS).then(() => came.resolve(undefined));
    const intent = await came.promise;
    this.#waiters.delete(came.resolve);
    void timer;
    // Every call would otherwise wait the whole time again for a device that isn't answering.
    if (intent === undefined && this.#request !== undefined) {
      this.#coolUntil = this.#parts.now() + PROFILE_COOLDOWN_MS;
    }
    return intent;
  }

  /** Opens the request for the devices and leaves it open, with no wait (the pod's make waits on its own clock): one a device that connects later is told of in its sync. */
  request(): void {
    this.#ask();
  }

  /** Closes the request the caller opened with `request` and waits no longer on it. */
  end(): void {
    this.#close();
  }

  #ask(): void {
    if (this.#request !== undefined) {
      return;
    }
    this.#request = this.#parts.newId();
    this.#parts.log("intent.requested", { scope: this.#scope });
    this.#parts.broadcast({ type: "intent_request", requestId: this.#request, state: "open", scope: this.#scope, reason: "use" });
  }

  #close(): void {
    const requestId = this.#request;
    if (requestId === undefined) {
      return;
    }
    this.#request = undefined;
    this.#parts.broadcast({ type: "intent_request", requestId, state: "closed", scope: this.#scope, reason: "use" });
  }

  /** A device's sub-intent came: one naming the scope closes the request, and what waited for it goes on. */
  intentOpened(intent: LiveIntent): void {
    if (!intent.scopes.some((granted) => granted.scope === this.#scope)) {
      return;
    }
    this.#close();
    this.#coolUntil = 0;
    for (const waiter of [...this.#waiters]) {
      waiter(intent);
    }
  }

  /** The person said no on a device (rule 104): the request closes, and what waited goes on without the keys. */
  declined(requestId: string): void {
    if (requestId !== this.#request) {
      return;
    }
    this.#close();
    for (const waiter of [...this.#waiters]) {
      waiter(undefined);
    }
  }

  /**
   * The open request, for the sync (rule 39) of a connection of `minor`: none to a connection below the minor that added the scope, which
   * would refuse it, as `workspace` is only from `WORKSPACE_MINOR` (rule 102). Live requests are held to the same minors as they are sent.
   */
  syncFrames(minor: number = Number.POSITIVE_INFINITY): IntentRequestFrame[] {
    if (this.#request === undefined) {
      return [];
    }
    const frame: IntentRequestFrame = { type: "intent_request", requestId: this.#request, state: "open", scope: this.#scope, reason: "use" };
    return frameMinor(frame) <= minor ? [frame] : [];
  }
}

/** The `profile` scope's keys, which open and seal the person's browser logins. */
export class ProfileKeys extends ScopeKeys<"profile"> {
  constructor(parts: ProfileKeysParts<"profile">) {
    super("profile", parts);
  }
}
