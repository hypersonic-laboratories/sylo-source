// A chat store on a socket that never touches the network, for tests that feed it frames as the edge would (shared by the render-churn guards).

import { ADVERTISED_CAPS, CAP_NAMES } from "@sylo/protocol/client/caps";
import { decodeClientFrame, encodeServerFrame } from "@sylo/protocol/client/codec";
import type { ClientFrame, ServerFrame } from "@sylo/protocol/client/frames";
import { SESSION_MINOR } from "@sylo/protocol/client/session";
import { expect, vi } from "vitest";
import type { SocketLike } from "./connection.ts";
import { ChatStore, type ChatStoreOptions } from "./store.ts";

export const AT = Date.UTC(2026, 10, 2, 12, 0, 0);

/** A WebSocket that never touches the network: the test opens it and feeds it frames, as the edge would. */
export class FakeSocket implements SocketLike {
  readyState = 0;
  protocol = "";
  readonly sent: ClientFrame[] = [];
  onopen: SocketLike["onopen"] = null;
  onmessage: SocketLike["onmessage"] = null;
  onclose: SocketLike["onclose"] = null;
  onerror: SocketLike["onerror"] = null;

  send(data: string): void {
    const decoded = decodeClientFrame(data);
    if (!decoded.ok) {
      throw new Error(`the app wrote a frame the server would refuse: ${decoded.code}`);
    }
    this.sent.push(decoded.frame);
  }

  close(): void {
    this.readyState = 3;
  }

  accept(): void {
    this.readyState = 1;
    this.protocol = "sylo";
    this.onopen?.({});
  }

  receive(...frames: ServerFrame[]): void {
    for (const frame of frames) {
      this.onmessage?.({ data: encodeServerFrame(frame, { minor: SESSION_MINOR, caps: new Set<string>([...CAP_NAMES, "requests"]) }) });
    }
  }
}

/** A store whose socket is accepted and has heard nothing yet: the test sends the `welcome` and the sync itself. `sockets` holds the ones a reconnect opens, too. */
export async function accepted(
  options: Pick<ChatStoreOptions, "signer"> = {},
): Promise<{ store: ChatStore; socket: FakeSocket; sockets: readonly FakeSocket[] }> {
  const sockets: FakeSocket[] = [];
  let next = 0;
  const store = new ChatStore({
    url: "wss://edge.example.com/connect",
    token: () => Promise.resolve("t".repeat(40)),
    socket: () => {
      const socket = new FakeSocket();
      sockets.push(socket);
      return socket;
    },
    newId: () => {
      next += 1;
      return `msg-${next}`;
    },
    random: () => 0.5,
    now: () => AT,
    ...options,
  });
  store.start();
  await vi.waitFor(() => expect(sockets.at(-1)).toBeDefined());
  const socket = sockets.at(-1);
  if (socket === undefined) {
    throw new Error("no socket");
  }
  socket.accept();
  return { store, socket, sockets };
}

export async function opened(minor = SESSION_MINOR, ...synced: ServerFrame[]): Promise<{ store: ChatStore; socket: FakeSocket }> {
  const { store, socket } = await accepted();
  socket.receive(
    { type: "welcome", minor, latestSeq: 0, serverMinor: minor, caps: ADVERTISED_CAPS.filter((cap) => cap !== "guest_view") },
    { type: "presence", state: "idle", since: AT },
    ...synced,
    { type: "pong" },
  );
  return { store, socket };
}
