// The pinned install's gate (crypto objects spec, rule 365): until a proof with use "server" passed for a credential-bearing burst, the install
// sends its server nothing but the proof request and the health check. A burst is each sign-in step, each token renewal and the sign-out (both
// post the session's secret), each socket open (its upgrade carries the edge token) and each report; each takes a fresh proof of its own, sent
// just before it, and a retry takes another. A request that carries a backend or edge token belongs to the burst whose proof came before that
// token was minted: tokens are minted only by a renewal or a sign-in step, each proved, and last minutes.
//
// Nothing here accepts what the core refused: the verdict is the core's, and this file only holds a request back until it passed.
import type { FetchFn } from "../device/enroll.ts";
import type { ProvenServer, ServerCore } from "./core.ts";
import type { Pin } from "./pin.ts";
import { answeredHere, askProof, type ProofOutcome } from "./proof.ts";

/** What the last proof came to, for the screens that say so: the core's verdict, or why no verdict was asked for. */
export type GateOutcome =
  | ProofOutcome
  /** The device's crypto core can't check a server: nothing is sent. */
  | { readonly ok: false; readonly code: "no_core" }
  /** A passing proof named other addresses on the server's host: the install is rebuilt for them and this burst sends nothing. */
  | { readonly ok: false; readonly code: "addresses_moved"; readonly server: ProvenServer };

export class ServerUnproven extends Error {
  override readonly name = "ServerUnproven";
  readonly outcome: Exclude<GateOutcome, { readonly ok: true }>;

  constructor(outcome: Exclude<GateOutcome, { readonly ok: true }>) {
    super(`the server's proof didn't pass: ${outcome.code}`);
    this.outcome = outcome;
  }
}

export interface ServerGate {
  /** A fresh proof for one burst; throws `ServerUnproven` unless it passed, so nothing after it is sent. */
  prove(): Promise<void>;
  /** `base`, for the install's own calls: proves first unless the request carries a bearer token, never follows a redirect, and sends only to the server's host. */
  fetch(base: FetchFn): FetchFn;
  /** `base`, proving before every request, a bearer token or not: for a report, which carries what the person typed. */
  proving(base: FetchFn): FetchFn;
  /** The last proof's outcome, or undefined before the first. */
  last(): GateOutcome | undefined;
  subscribe(listener: () => void): () => void;
}

export interface GateDeps {
  readonly pin: Pin;
  /** The core's part, on an instance that names the pinned server, or undefined where the device's core can't check a server. */
  readonly core: () => Promise<ServerCore | undefined>;
  /** Where the proof request goes out: the platform's fetch unless given. */
  readonly fetch?: FetchFn;
  /** A passing proof stated another release, API version or code delivery than the pin keeps, at the same addresses: the pin takes it. */
  readonly onNewer?: (server: ProvenServer) => void;
  /** A passing proof named other addresses on the server's host. */
  readonly onMoved?: (server: ProvenServer) => void;
}

export function serverGate(deps: GateDeps): ServerGate {
  const { pin } = deps;
  const host = URL.parse(pin.origin)?.hostname;
  let last: GateOutcome | undefined;
  const listeners = new Set<() => void>();
  const tell = (outcome: GateOutcome) => {
    last = outcome;
    for (const listener of listeners) {
      listener();
    }
  };
  const refuse = (outcome: Exclude<GateOutcome, { readonly ok: true }>): never => {
    tell(outcome);
    throw new ServerUnproven(outcome);
  };
  const prove = async (): Promise<void> => {
    const core = await deps.core().catch(() => undefined);
    if (core === undefined) {
      return refuse({ ok: false, code: "no_core" });
    }
    const outcome = await askProof({ core, origin: pin.origin, ...(deps.fetch === undefined ? {} : { fetch: deps.fetch }) });
    if (!outcome.ok) {
      return refuse(outcome);
    }
    const { server } = outcome;
    if (server.connect !== pin.connect || server.api !== pin.api) {
      deps.onMoved?.(server);
      return refuse({ ok: false, code: "addresses_moved", server });
    }
    if (server.release !== pin.release || server.apiVersion !== pin.apiVersion || server.code !== pin.code) {
      deps.onNewer?.(server);
    }
    tell(outcome);
  };
  const toServer = (url: string): boolean => {
    const target = URL.parse(url);
    return host !== undefined && target !== null && target.protocol === "https:" && target.hostname === host;
  };
  const send = async (base: FetchFn, url: string, init: RequestInit): Promise<Response> => {
    if (!toServer(url)) {
      // the install's calls go to its server alone, over https: a request built otherwise is a fault, and nothing of it leaves
      throw new TypeError("a pinned install's call names another place");
    }
    return answeredHere(url, await base(url, { ...init, redirect: "error" }));
  };
  return {
    prove,
    fetch: (base) => async (url, init) => {
      if (!carriesBearer(init.headers)) {
        await prove();
      }
      return send(base, url, init);
    },
    proving: (base) => async (url, init) => {
      await prove();
      return send(base, url, init);
    },
    last: () => last,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

/** Whether a request's headers carry `authorization: Bearer <token>`, which only a token minted after a proof can fill. */
export function carriesBearer(headers: RequestInit["headers"]): boolean {
  let value: string | null | undefined;
  if (headers === undefined) {
    value = undefined;
  } else if (headers instanceof Headers) {
    value = headers.get("authorization");
  } else if (Array.isArray(headers)) {
    value = headers.find(([name]) => name.toLowerCase() === "authorization")?.[1];
  } else {
    value = Object.entries(headers).find(([name]) => name.toLowerCase() === "authorization")?.[1];
  }
  return typeof value === "string" && /^Bearer \S+$/.test(value);
}
