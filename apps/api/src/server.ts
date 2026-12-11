import { createServer, type Server } from "node:http";
import type { NodeListener } from "./app.ts";
import { errFields } from "./errors.ts";
import type { Logger } from "./log.ts";

export interface ListenOptions {
  readonly port: number;
  readonly host: string;
  readonly log: Logger;
}

/** An HTTP server for `listener`, listening once this resolves. Its timeouts outlast a proxy's usual 60 s idle timeout, so the proxy closes first. */
export async function listen(listener: NodeListener, options: ListenOptions): Promise<Server> {
  // 16 KiB of headers at least: a request under a routine intent carries about 11.5 KiB of them (rule 82).
  const server = createServer({ requestTimeout: 120_000, headersTimeout: 66_000, keepAliveTimeout: 65_000, maxHeaderSize: 32_768 }, (request, response) => {
    listener(request, response).catch((error: unknown) => {
      options.log.event("request.failed", errFields(error));
      response.destroy();
    });
  });
  server.maxRequestsPerSocket = 1_000;
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.port, options.host, () => {
      server.off("error", reject);
      resolve();
    });
  });
  return server;
}

/** The port the server listens on: the configured one, or the one the OS picked for port 0. */
export function boundPort(server: Server): number {
  const address = server.address();
  if (address === null || typeof address === "string") {
    throw new RangeError("server isn't listening on a TCP port");
  }
  return address.port;
}
