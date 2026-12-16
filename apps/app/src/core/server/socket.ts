// A pinned install's socket (client protocol, rule 1168): its edge token, then the device opened, then a proof of the server of its own just before the
// upgrade. Whether the connection is proven is that proof's word alone, carried with the attempt: no other burst's proof, before or after it, changes what
// this socket's hello says.
import type { ProvingToken } from "../chat/connection.ts";
import type { ServerCore } from "./core.ts";
import type { ServerGate } from "./gate.ts";

export interface SocketProof {
  /** The edge token, minted by a burst of its own. */
  readonly token: () => Promise<string>;
  readonly gate: Pick<ServerGate, "prove">;
  /** Opens the device, so the proof is checked on its own instance and a server that proves its connections marks it before any hello (rule 369). */
  readonly open: () => Promise<unknown>;
}

/**
 * Each attempt's token and its own proof's word: proven where that proof says the server proves its connections or the instance it was checked on is
 * marked, whose device seals only to a proven activation whatever the server says. A proof that doesn't pass throws, so no socket opens.
 */
export function provedSocket({ token, gate, open }: SocketProof): () => Promise<ProvingToken> {
  return async () => {
    const edgeToken = await token();
    await open().catch(() => undefined);
    const passed = await gate.prove();
    return { token: edgeToken, proves: passed.proves || passed.marked };
  };
}

/**
 * The core a pinned install's gate checks a proof on: the open device's own, so a proof marks it there (rule 369); while none is open, one of the gate's
 * for the install's life, opened at the first burst that needs it and again after it failed to open.
 */
export function gateCore(device: () => ServerCore | undefined, own: () => Promise<ServerCore | undefined>): () => Promise<ServerCore | undefined> {
  let opened: Promise<ServerCore | undefined> | undefined;
  return () => {
    const held = device();
    if (held !== undefined) {
      return Promise.resolve(held);
    }
    opened ??= own().catch((error: unknown) => {
      opened = undefined;
      throw error;
    });
    return opened;
  };
}
