// For the home's tests only: a home's configuration with a stand-in edge beside it, in the same workerd process. The edge service the
// tunnel opens through becomes a Worker of the test's own (a fake relay), reached as the real edge is, and given a loopback socket of its
// own so the test can speak to it as a device would. And where a test's keeper listens, chosen here for all of them.

import type { Server } from "node:http";
import type { KeeperAddress } from "./config.ts";

/** Whether this computer's workerd is Windows's: a keeper on a loopback port, and the proofs of Windows's own paths. */
export const WINDOWS = process.platform === "win32";

/** The home's configuration, with its `edge` service replaced by the Worker in `relayModule`, which binds `RELAY` to its class `Relay`. */
export function withRelay(config: string, relayModule: string, compatibilityDate: string): string {
  const network = /\(name = "edge", network = \([^\n]*\)\),/;
  if (!network.test(config)) {
    throw new Error("the configuration has no edge service to replace");
  }
  return config
    .replace(network, '(name = "edge", worker = .relay),')
    .replace("  sockets = [", '  sockets = [(name = "relay", http = (), service = "edge"), ')
    .concat(`
const relay :Workerd.Worker = (
  modules = [(name = "${relayModule}", esModule = embed "${relayModule}")],
  compatibilityDate = "${compatibilityDate}",
  durableObjectNamespaces = [(className = "Relay", uniqueKey = "sylo-test-relay")],
  durableObjectStorage = (inMemory = void),
  bindings = [(name = "RELAY", durableObjectNamespace = "Relay")],
);
`);
}

/**
 * Puts a test's keeper where this computer's workerd can reach it, and gives its address: on the unix socket at `socket`, or on Windows, whose
 * workerd takes neither a unix socket nor a named pipe, on a loopback port the system picks.
 */
export function listenKeeper(server: Server, socket: string): Promise<KeeperAddress> {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    const listening = () => {
      server.off("error", reject);
      const address = server.address();
      resolve(typeof address === "object" && address !== null ? { port: address.port } : socket);
    };
    if (WINDOWS) {
      server.listen(0, "127.0.0.1", listening);
    } else {
      server.listen(socket, listening);
    }
  });
}

/** Resolves once `test` holds, checking every 50 ms, or rejects after `ms`. */
export async function until(test: () => boolean, ms = 10_000, what = "a condition"): Promise<void> {
  for (const started = Date.now(); !test(); ) {
    if (Date.now() - started > ms) {
      throw new Error(`waited ${ms} ms for ${what}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}
