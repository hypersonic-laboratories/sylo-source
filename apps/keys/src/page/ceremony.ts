// A passkey ceremony, run where the person can see what they are asked (backend API rule 147; DESIGN-3 section 2.7): in the key page's frame
// when the click that starts it came after 500 ms of the button being visible and unobscured, else in a window of the key page's own origin,
// at the top level, with its own button and words. Either way it is started by a trusted click on the page's own button, and the app's
// origin cannot make one.
//
// The window and the frame share the origin's storage partition (same site), so a BroadcastChannel of this origin joins them: the app's
// origin cannot open that channel. The frame sends the options with a nonce the window's URL carries; the window answers with the raw
// fields (PRF bytes cross this same-origin channel only) and closes. Without the nonce, a message is ignored.

import { buffer, type Passkeys } from "./passkey.ts";
import type { VisibilityGate } from "./visible.ts";

export type Kind = "create" | "get";

export const CHANNEL = "sylo-keys-ceremony";
export const CEREMONY_PATH = "/ceremony";
/** A window that never answers is `cancelled` after this long. */
export const WINDOW_MS = 120_000;
/** The words a window's button is held back for. */
export const ENABLE_AFTER_MS = 500;

/** The words of a check: the three of the page's own, and one for each thing Locked asks a fresh check for. */
export type Words = "unlock" | "join" | "fill" | "lock_keep" | "lock_open" | "lock_put" | "lock_allow";

/** What a ceremony's window shows the person, naming the action in words that can't be mistaken for another. */
export interface Action {
  readonly kind: Kind;
  /** Which words the window shows: `fill` is the check before a sign-in. */
  readonly words: Words;
  /** What the action is for, in a line the window shows (a Locked statement: how many items it names). */
  readonly detail?: string;
}

/** The raw fields of a credential, in a form that structured-clones across the channel. */
export interface Wire {
  readonly rawId: ArrayBuffer;
  readonly authenticatorData?: ArrayBuffer;
  // biome-ignore lint/style/useNamingConvention: WebAuthn's own member name.
  readonly clientDataJSON?: ArrayBuffer;
  readonly signature?: ArrayBuffer;
  readonly publicKey?: ArrayBuffer;
  readonly algorithm?: number;
  readonly prfFirst?: ArrayBuffer;
  readonly prfEnabled: boolean;
}

export interface ChannelLike {
  postMessage(message: unknown): void;
  addEventListener(type: "message", listener: (event: { readonly data: unknown }) => void): void;
  removeEventListener(type: "message", listener: (event: { readonly data: unknown }) => void): void;
  close(): void;
}

export interface WindowLike {
  readonly closed: boolean;
  close(): void;
}

export interface CeremonyDeps {
  readonly passkeys: Passkeys;
  readonly gate: VisibilityGate;
  /** Opens the key page's `/ceremony#nonce` window on the click; null where the browser refuses. */
  readonly openWindow: (nonce: string) => WindowLike | null;
  readonly channel: () => ChannelLike;
  readonly random: (length: number) => Uint8Array;
  readonly setTimeout: (run: () => void, ms: number) => unknown;
  readonly clearTimeout: (timer: unknown) => void;
}

function notAllowed(message: string): Error {
  return Object.assign(new Error(message), { name: "NotAllowedError" });
}

function nonceText(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function view(value: unknown): ArrayBuffer | undefined {
  const bytes = buffer(value);
  return bytes === undefined ? undefined : (bytes.buffer as ArrayBuffer);
}

function callOn(target: unknown, name: string): unknown {
  const method: unknown = typeof target === "object" && target !== null ? Reflect.get(target, name) : undefined;
  return typeof method === "function" ? Reflect.apply(method, target, []) : undefined;
}

/** A credential's raw fields, for the channel. */
// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: each of a credential's fields read defensively, since the browser's object is not ours.
export function toWire(credential: unknown): Wire {
  const response: unknown = typeof credential === "object" && credential !== null ? Reflect.get(credential, "response") : undefined;
  const field = (name: string): ArrayBuffer | undefined => view(typeof response === "object" && response !== null ? Reflect.get(response, name) : undefined);
  const results = callOn(credential, "getClientExtensionResults");
  const prf: unknown = typeof results === "object" && results !== null ? Reflect.get(results, "prf") : undefined;
  const outputs: unknown = typeof prf === "object" && prf !== null ? Reflect.get(prf, "results") : undefined;
  const first = typeof outputs === "object" && outputs !== null ? view(Reflect.get(outputs, "first")) : undefined;
  // biome-ignore lint/security/noSecrets: WebAuthn's method name.
  const algorithm = callOn(response, "getPublicKeyAlgorithm");
  const authenticatorData = field("authenticatorData") ?? view(callOn(response, "getAuthenticatorData"));
  const publicKey = view(callOn(response, "getPublicKey"));
  const clientData = field("clientDataJSON");
  const signature = field("signature");
  const rawId = view(typeof credential === "object" && credential !== null ? Reflect.get(credential, "rawId") : undefined) ?? new ArrayBuffer(0);
  return {
    rawId,
    ...(authenticatorData === undefined ? {} : { authenticatorData }),
    // biome-ignore lint/style/useNamingConvention: WebAuthn's own member name.
    ...(clientData === undefined ? {} : { clientDataJSON: clientData }),
    ...(signature === undefined ? {} : { signature }),
    ...(publicKey === undefined ? {} : { publicKey }),
    ...(typeof algorithm === "number" ? { algorithm } : {}),
    ...(first === undefined ? {} : { prfFirst: first }),
    prfEnabled: typeof prf === "object" && prf !== null && (Reflect.get(prf, "enabled") === true || first !== undefined),
  };
}

/** The credential `toWire` described, as the readers in passkey.ts take it. */
export function fromWire(wire: Wire): unknown {
  const prf = wire.prfEnabled ? { enabled: true, ...(wire.prfFirst === undefined ? {} : { results: { first: wire.prfFirst } }) } : undefined;
  return {
    rawId: wire.rawId,
    response: {
      ...(wire.authenticatorData === undefined ? {} : { authenticatorData: wire.authenticatorData, getAuthenticatorData: () => wire.authenticatorData }),
      // biome-ignore lint/style/useNamingConvention: WebAuthn's own member name.
      ...(wire.clientDataJSON === undefined ? {} : { clientDataJSON: wire.clientDataJSON }),
      ...(wire.signature === undefined ? {} : { signature: wire.signature }),
      ...(wire.publicKey === undefined ? {} : { getPublicKey: () => wire.publicKey }),
      ...(wire.algorithm === undefined ? {} : { getPublicKeyAlgorithm: () => wire.algorithm }),
    },
    getClientExtensionResults: () => (prf === undefined ? {} : { prf }),
  };
}

export class Ceremonies {
  readonly #deps: CeremonyDeps;

  constructor(deps: CeremonyDeps) {
    this.#deps = deps;
  }

  /** Runs the ceremony for `click`, the trusted click on the sheet's button. In the frame when the gate allows it; else in the key page's own
   * window, opened on this click. Rejects with a `NotAllowedError` when the person cancels, the window is refused or nobody answers. */
  run(kind: "create", options: PublicKeyCredentialCreationOptions, click: ClickLike, action: Action): Promise<unknown>;
  run(kind: "get", options: PublicKeyCredentialRequestOptions, click: ClickLike, action: Action): Promise<unknown>;
  run(kind: Kind, options: PublicKeyCredentialCreationOptions | PublicKeyCredentialRequestOptions, click: ClickLike, action: Action): Promise<unknown> {
    if (this.#deps.gate.clickAllowed(click)) {
      return kind === "create"
        ? this.#deps.passkeys.create(options as PublicKeyCredentialCreationOptions)
        : this.#deps.passkeys.get(options as PublicKeyCredentialRequestOptions);
    }
    return this.#inWindow(kind, options, action);
  }

  async #inWindow(kind: Kind, options: unknown, action: Action): Promise<unknown> {
    const nonce = nonceText(this.#deps.random(16));
    // The window is opened before anything is awaited: it needs the click's activation.
    const opened = this.#deps.openWindow(nonce);
    if (opened === null) {
      throw notAllowed("the window was refused");
    }
    const channel = this.#deps.channel();
    return new Promise<unknown>((resolve, reject) => {
      let timer: unknown;
      const end = (done: () => void): void => {
        this.#deps.clearTimeout(timer);
        channel.removeEventListener("message", listen);
        channel.close();
        try {
          opened.close();
        } catch {
          // Gone already.
        }
        done();
      };
      const listen = (event: { readonly data: unknown }): void => {
        const data = event.data;
        if (typeof data !== "object" || data === null || Reflect.get(data, "nonce") !== nonce) {
          return;
        }
        if (Reflect.get(data, "ready") === true) {
          channel.postMessage({ nonce, request: { kind, options, action } });
          return;
        }
        if (Reflect.get(data, "cancelled") === true) {
          end(() => reject(notAllowed("the window was cancelled")));
          return;
        }
        const wire = Reflect.get(data, "credential");
        if (typeof wire === "object" && wire !== null) {
          end(() => resolve(fromWire(wire as Wire)));
        }
      };
      channel.addEventListener("message", listen);
      timer = this.#deps.setTimeout(() => end(() => reject(notAllowed("the window never answered"))), WINDOW_MS);
    });
  }
}

/** The click that starts a ceremony. */
export interface ClickLike {
  readonly timeStamp: number;
  readonly isTrusted: boolean;
}

/** The window's side: waits on the channel for the frame's request with its nonce, shows its own button, runs the ceremony on its click and
 * answers with the raw fields. `button` shows the action's words and resolves on a trusted click once enabled (500 ms visible and focused). */
export async function serveCeremony(deps: {
  readonly nonce: string;
  readonly channel: ChannelLike;
  readonly passkeys: Passkeys;
  readonly button: (action: Action) => Promise<void>;
  readonly close: () => void;
}): Promise<void> {
  const request = await new Promise<{ kind: Kind; options: unknown; action: Action } | undefined>((resolve) => {
    const listen = (event: { readonly data: unknown }): void => {
      const data = event.data;
      if (typeof data !== "object" || data === null || Reflect.get(data, "nonce") !== deps.nonce) {
        return;
      }
      const asked = Reflect.get(data, "request");
      if (typeof asked === "object" && asked !== null) {
        deps.channel.removeEventListener("message", listen);
        resolve(asked as { kind: Kind; options: unknown; action: Action });
      }
    };
    deps.channel.addEventListener("message", listen);
    deps.channel.postMessage({ nonce: deps.nonce, ready: true });
  });
  if (request === undefined) {
    return;
  }
  try {
    await deps.button(request.action);
    const credential =
      request.kind === "create"
        ? await deps.passkeys.create(request.options as PublicKeyCredentialCreationOptions)
        : await deps.passkeys.get(request.options as PublicKeyCredentialRequestOptions);
    deps.channel.postMessage({ nonce: deps.nonce, credential: toWire(credential) });
  } catch {
    deps.channel.postMessage({ nonce: deps.nonce, cancelled: true });
  } finally {
    deps.close();
  }
}
