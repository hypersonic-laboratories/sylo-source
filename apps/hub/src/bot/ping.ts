// Tells the signer `community main moved` over its socket, the one word the socket takes (apps/hub/src/signer/main.ts). A failure is not an error: the signer also looks at
// `main` every five minutes on its own, so a missed ping only costs the wait.

import { createConnection } from "node:net";

export function pingSigner(socket: string, timeoutMs = 2000): Promise<boolean> {
  return new Promise((resolve) => {
    const connection = createConnection(socket);
    const done = (ok: boolean): void => {
      connection.destroy();
      resolve(ok);
    };
    connection.setTimeout(timeoutMs, () => done(false));
    connection.once("error", () => done(false));
    connection.once("connect", () => connection.end("community-moved", () => done(true)));
  });
}
