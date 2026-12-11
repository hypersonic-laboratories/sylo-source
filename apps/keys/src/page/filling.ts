// The key page's fill session: while the page is unlocked it keeps the edge connection, the records and the engine together, and when it locks all
// three go in one synchronous step. This is the only place the three meet; each holds nothing of the others (`connection.ts`, `records.ts`, `fill.ts`).

import type { SyloCrypto } from "@sylo/crypto";
import { type ConnectionDeps, type ConnectionVault, VaultConnection } from "./connection.ts";
import { FillEngine, type FillVault } from "./fill.ts";
import type { HeldLock } from "./lock-custody.ts";
import { LockedRelay } from "./locked-relay.ts";
import { type FetchLike, type RecordsVault, VaultRecords } from "./records.ts";

/** What the session consumes of an unlocked page: the part of PR7's `UnlockedVault` the three use, which the real one is assignable to (start.ts). */
export type FillingVault = ConnectionVault & RecordsVault & FillVault;

/** The page's unlock and lock, as `KeyPage.onUnlocked` and `onLocked` give them. */
export interface FillingPage {
  onUnlocked(listener: (vault: FillingVault) => void): () => void;
  onLocked(listener: () => void): () => void;
  /** Where the page sends the app's `locked_relay` frame; the handler goes with the returned function. */
  onRelay(handler: (wire: string) => ReturnType<LockedRelay["relay"]>): () => void;
  /** Where the page asks for the lock's vault item (`locked_open` with no sealed copy); the handler goes with the returned function. */
  onLockFinder(handler: (want: { readonly lock: Uint8Array; readonly kid: Uint8Array }) => Promise<HeldLock | undefined>): () => void;
}

export interface FillingDeps {
  readonly crypto: Pick<SyloCrypto, "checkFillKey" | "loginMatch" | "registrableDomain" | "decodeObject">;
  /** The backend's origin and the edge's, as the page is configured with them. */
  readonly api: string;
  readonly edge: string;
  readonly fetch: FetchLike;
  readonly createSocket: ConnectionDeps["createSocket"];
  /** `AppLink.ask`: whether the app's chat holds the run. */
  readonly ask: (run: string) => Promise<boolean>;
  /** Hands the app tab one answer to a relayed frame, as wire text (`AppLink.relay`). */
  readonly forward: (wire: string) => void;
  /** The server says this device is no longer the person's: the page wipes. */
  readonly onRemoved: () => void;
  /** The server ended this unlock (statement spent or ended): the page locks. */
  readonly onLocked: () => void;
  readonly now: () => number;
  readonly setTimeout: (run: () => void, ms: number) => unknown;
  readonly clearTimeout: (timer: unknown) => void;
  readonly log?: (code: string) => void;
}

/** The id of the activation key object `welcome` carried, or none where it isn't one. */
export function activationIdOf(crypto: FillingDeps["crypto"]): ConnectionDeps["activationId"] {
  return (key) => {
    const decoded = crypto.decodeObject("activation-key", key);
    return decoded.ok ? decoded.id : undefined;
  };
}

/** Starts filling for `page`; the returned function stops it, for good. */
export function startFilling(page: FillingPage, deps: FillingDeps): () => void {
  let connection: VaultConnection | undefined;
  let records: VaultRecords | undefined;
  const relay = new LockedRelay({ send: (wire) => connection?.sendWire(wire) ?? false, forward: (wire) => deps.forward(wire) });
  const engine = new FillEngine({
    crypto: deps.crypto,
    ask: deps.ask,
    send: (frame) => connection?.send(frame) ?? false,
    now: deps.now,
    setTimeout: deps.setTimeout,
    clearTimeout: deps.clearTimeout,
    ...(deps.log === undefined ? {} : { log: deps.log }),
  });
  /** Everything the unlock held, gone before this returns. */
  const stop = (): void => {
    engine.detach();
    connection?.stop();
    connection = undefined;
    relay.clear();
    records?.drop();
    records = undefined;
  };
  const stopUnlocked = page.onUnlocked((vault) => {
    stop();
    records = new VaultRecords(vault, { api: deps.api, fetch: deps.fetch, now: deps.now, ...(deps.log === undefined ? {} : { log: deps.log }) });
    connection = new VaultConnection(vault, {
      edge: deps.edge,
      createSocket: deps.createSocket,
      activationId: activationIdOf(deps.crypto),
      caps: ["signin_hold", "signin_username", "drive_folders", "drive_locked"],
      onFrame: (frame) => engine.take(frame),
      onAnswer: (frame, wire) => relay.answer(frame, wire),
      onClosed: () => relay.clear(),
      onRemoved: () => {
        stop();
        deps.onRemoved();
      },
      onLocked: () => {
        stop();
        deps.onLocked();
      },
      setTimeout: deps.setTimeout,
      clearTimeout: deps.clearTimeout,
      ...(deps.log === undefined ? {} : { log: deps.log }),
    });
    engine.attach(vault, records);
    connection.start();
  });
  const stopLocked = page.onLocked(stop);
  const stopRelay = page.onRelay((wire) => relay.relay(wire));
  const stopFinder = page.onLockFinder((want) => records?.findLock(want) ?? Promise.resolve(undefined));
  return () => {
    stopRelay();
    stopFinder();
    stopUnlocked();
    stopLocked();
    stop();
  };
}
