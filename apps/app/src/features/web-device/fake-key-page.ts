// A stand-in for the key page: a window that speaks the app <-> key page protocol (version 1, DESIGN-3 section 2.2) with scripted states, so the app's
// side is built, tested and drawn (the sample-data build's Devices screen) before a real key page answers. It checks nothing a real page checks beyond
// the message shapes; its answers carry only `state` and `device`, as the real one's do.
import type { FrameMessage, FrameTarget, KeyCode, KeyState, MessageHub } from "./key-frame.ts";

type Request = Readonly<Record<string, unknown>> & { readonly v: 1; readonly id: string; readonly op: string };

/** What a scripted op does: answer with a state, refuse with a code, or stay pending until the test settles it. */
export type Answer =
  | {
      readonly state: KeyState;
      readonly device?: string;
      readonly held?: { readonly lock: string; readonly kid: string; readonly ls: string };
      readonly statement?: string;
    }
  | { readonly code: KeyCode };
export type Step = Answer | "hold" | ((page: FakeKeyPage) => Answer | "hold");

export interface FakeKeyPageOptions {
  readonly origin: string;
  /** The state it starts in. */
  readonly state: KeyState;
  /** What each op does; an op without a step answers the state it already has. */
  readonly script?: Partial<Record<string, Step>>;
}

export class FakeKeyPage {
  readonly origin: string;
  /** Every request it received, in order. */
  readonly received: Request[] = [];
  /** The window the app posts to. */
  readonly window: FrameTarget;
  /** The hub the app listens on: what this page sends arrives here as from `origin`, from `window`. */
  readonly hub: MessageHub;
  readonly #script: Partial<Record<string, Step>>;
  readonly #handlers = new Set<(message: FrameMessage) => void>();
  readonly #held = new Map<string, Request>();
  #state: KeyState;

  constructor(options: FakeKeyPageOptions) {
    this.origin = options.origin;
    this.#state = options.state;
    this.#script = options.script ?? {};
    this.window = { postMessage: (message, targetOrigin) => this.#receive(message, targetOrigin) };
    this.hub = {
      listen: (handler) => {
        this.#handlers.add(handler);
        return () => this.#handlers.delete(handler);
      },
    };
  }

  get state(): KeyState {
    return this.#state;
  }

  /** The state changed on its own (an idle lock, a freeze): pushed to the app. */
  push(state: KeyState): void {
    this.#state = state;
    this.#emit({ v: 1, event: "state", state });
  }

  /** Asks the app whether it holds run `run`, as the page does at a sign-in request. */
  ask(id: string, run: string): void {
    this.#emit({ v: 1, id, ask: "holds_run", run });
  }

  /** Settles a request left pending by a `hold` step. */
  settle(op: string, step: Answer): void {
    for (const [id, request] of this.#held) {
      if (request.op === op) {
        this.#held.delete(id);
        this.#answer(id, step);
        return;
      }
    }
  }

  /** Sends a message exactly as given, from the page's window and origin: for a test of what the app does with a hostile one. */
  raw(data: unknown, from: { origin?: string; source?: unknown } = {}): void {
    for (const handler of [...this.#handlers]) {
      handler({ data, origin: from.origin ?? this.origin, source: "source" in from ? from.source : this.window });
    }
  }

  #receive(message: unknown, targetOrigin: string): void {
    if (targetOrigin !== this.origin || typeof message !== "object" || message === null) {
      return;
    }
    const request = message as Request;
    this.received.push(request);
    if (request.op === "holds_run") {
      return;
    }
    const scripted = this.#script[request.op];
    const step = typeof scripted === "function" ? scripted(this) : scripted;
    if (step === "hold") {
      this.#held.set(request.id, request);
      return;
    }
    this.#answer(request.id, step ?? { state: this.#state });
  }

  #answer(id: string, step: Answer): void {
    if ("code" in step) {
      this.#emit({ v: 1, id, ok: false, code: step.code });
      return;
    }
    this.#state = step.state;
    const { state, device, held, statement } = step;
    this.#emit({
      v: 1,
      id,
      ok: true,
      result: {
        state,
        ...(device === undefined ? {} : { device }),
        ...(held === undefined ? {} : { held }),
        ...(statement === undefined ? {} : { statement }),
      },
    });
  }

  #emit(data: unknown): void {
    this.raw(data);
  }
}

/**
 * The sample-data build's key page: starts as asked, and answers each op the way a real one would for a person who finishes everything. A join
 * shows `joining` for 1.5 s, an unlock and a sign-in take 0.8 s each.
 */
export function sampleKeyPage(
  origin: string,
  state: KeyState,
  wait: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
): FakeKeyPage {
  const after = (op: string, answer: Answer, ms: number) => (page: FakeKeyPage) => {
    void wait(ms).then(() => page.settle(op, answer));
    return "hold" as const;
  };
  const page: FakeKeyPage = new FakeKeyPage({
    origin,
    state,
    script: {
      join: (self) => {
        self.push("joining");
        return after("join", { state: "locked", device: "sample" }, 1500)(self);
      },
      unlock: after("unlock", { state: "unlocked", device: "sample" }, 800),
      signin: after("signin", { state: "unlocked", device: "sample" }, 800),
      lock: { state: "locked", device: "sample" },
      retire: { state: "empty" },
      cancel: (self) => {
        self.settle("join", { code: "cancelled" });
        self.settle("unlock", { code: "cancelled" });
        self.settle("signin", { code: "cancelled" });
        if (self.state === "joining") self.push("empty");
        return { state: self.state };
      },
    },
  });
  return page;
}
