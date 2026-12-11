import { Agent, get, type Server } from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import type { LogEvent, LogFields } from "./log.ts";
import { boundPort, listen } from "./server.ts";
import { createShutdown } from "./shutdown.ts";

interface Fixture {
  readonly server: Server;
  readonly port: number;
  readonly release: () => void;
  /** Settles once the server holds the slow request: a shutdown begun before then would refuse it rather than drain it. */
  readonly arrived: Promise<void>;
  readonly logged: { readonly event: LogEvent; readonly fields: LogFields }[];
}

const agents: Agent[] = [];
const servers: Server[] = [];

afterEach(() => {
  for (const agent of agents.splice(0)) {
    agent.destroy();
  }
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    server.close();
  }
});

async function start(): Promise<Fixture> {
  let release = (): void => undefined;
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  let arrive = (): void => undefined;
  const arrived = new Promise<void>((resolve) => {
    arrive = resolve;
  });
  const logged: { readonly event: LogEvent; readonly fields: LogFields }[] = [];
  const log = { event: (event: LogEvent, fields: LogFields = {}) => logged.push({ event, fields }) };
  const server = await listen(
    async (incoming, outgoing) => {
      if (incoming.url === "/slow") {
        arrive();
        await released;
      }
      outgoing.end("done");
    },
    { port: 0, host: "127.0.0.1", log },
  );
  servers.push(server);
  return { server, port: boundPort(server), release, arrived, logged };
}

function request(port: number, path: string, agent?: Agent): Promise<string> {
  return new Promise((resolve, reject) => {
    get({ host: "127.0.0.1", port, path, ...(agent === undefined ? {} : { agent }) }, (response) => {
      let body = "";
      response.setEncoding("utf8");
      response.on("data", (chunk: string) => {
        body += chunk;
      });
      response.on("end", () => resolve(`${response.statusCode} ${body}`));
      response.on("error", reject);
    }).on("error", reject);
  });
}

describe("createShutdown", () => {
  it("stops taking connections, lets a request in flight finish, then closes the pool, once", async () => {
    const { server, port, release, arrived, logged } = await start();
    const agent = new Agent({ keepAlive: true });
    agents.push(agent);
    // A keep-alive connection left idle must not hold the shutdown up.
    expect(await request(port, "/fast", agent)).toBe("200 done");
    const slow = request(port, "/slow");
    await arrived;
    let ends = 0;
    let draining = false;
    const shutdown = createShutdown({
      server,
      pool: { end: async () => void ends++ },
      graceMs: 5_000,
      log: { event: (event, fields = {}) => logged.push({ event, fields }) },
      onDraining: () => {
        draining = true;
      },
    });
    const stopping = shutdown();
    expect(shutdown()).toBe(stopping);
    expect(draining).toBe(true);
    await expect(request(port, "/fast")).rejects.toThrow();
    release();
    expect(await slow).toBe("200 done");
    await stopping;
    expect(ends).toBe(1);
    expect(logged).toEqual([{ event: "server.stopped", fields: { ms: expect.any(Number), forced: false } }]);
  });

  it("cuts a request that outlasts the grace period", async () => {
    const { server, port, arrived, logged } = await start();
    const slow = request(port, "/slow");
    await arrived;
    let ends = 0;
    // the request never ends by itself: the shutdown ending at all is the grace period cutting it
    await createShutdown({
      server,
      pool: { end: async () => void ends++ },
      graceMs: 200,
      log: { event: (event, fields = {}) => logged.push({ event, fields }) },
      onDraining: () => undefined,
    })();
    await expect(slow).rejects.toThrow();
    expect(ends).toBe(1);
    expect(logged).toEqual([{ event: "server.stopped", fields: { ms: expect.any(Number), forced: true } }]);
  });
});
