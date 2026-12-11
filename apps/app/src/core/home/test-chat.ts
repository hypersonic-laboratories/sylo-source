// The phone's chat over a fake relay, for tests of the home channel and of what rides it.
import { HOME_MINOR } from "@sylo/protocol/client/home";
import { ChatSession } from "@sylo/protocol/client/session";
import { Connection, type ConnectionStatus } from "../chat/connection.ts";
import type { HomeDevice } from "./device.ts";
import type { FakeRelay, HomeWorld } from "./test-home.ts";
import { TicketShelf } from "./tickets.ts";
import { HomeReach } from "./transport.ts";

export const connections: Connection[] = [];

/** Stops every connection `chat` made since the last call: a test's `afterEach`. */
export function stopChats(): void {
  for (const connection of connections.splice(0)) {
    connection.stop();
  }
}

/** The phone's chat over `relay`: the session, its connection, and where its sockets go. */
export function chat(
  world: HomeWorld,
  relay: FakeRelay,
  options: { readonly tickets?: TicketShelf; readonly channelLifetimeMs?: number; readonly device?: HomeDevice } = {},
) {
  let ids = 0;
  const newId = () => `msg-${++ids}`;
  const session = new ChatSession({
    afterSeq: 0,
    newId,
    now: () => world.now,
    signer: { session: (activationKey) => world.phone.signSession(activationKey)?.frame },
  });
  const device = options.device ?? world.homeDevice();
  const reach = new HomeReach({
    device: () => device,
    tickets: options.tickets ?? new TicketShelf(),
    pending: () => session.pending,
    minor: HOME_MINOR,
    newId: () => `rec-${++ids}`,
    now: () => world.now,
    recordTimeoutMs: 5000,
    ...(options.channelLifetimeMs === undefined ? {} : { channelLifetimeMs: options.channelLifetimeMs }),
  });
  const statuses: ConnectionStatus[] = [];
  const connection = new Connection({
    url: "wss://edge.example.com/connect",
    token: async () => "token",
    session,
    onStep: () => reach.outboxChanged(),
    onStatus: (status) => statuses.push(status),
    speaksData: () => true,
    socket: reach.wrap(relay.factory),
    // a test waits for no retry: each one is asked for by name
    backoffMs: [60_000],
  });
  connections.push(connection);
  return { session, reach, connection, statuses, newId };
}
