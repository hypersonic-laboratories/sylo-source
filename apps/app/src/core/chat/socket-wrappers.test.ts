// A transport between the app and its Sylo never drops a message it does not recognize (home spec, rule 17). Every wrapper around the chat's socket is
// walked here with a binary message and with text it has no use for; tools/src/socket-wrappers.test.ts fails when a wrapper exists that is not walked.
import { describe, expect, it } from "vitest";
import { TicketShelf } from "../home/tickets.ts";
import { HomeReach } from "../home/transport.ts";
import type { SocketLike } from "./connection.ts";
import { createThumbTap } from "./thumb-wire.ts";

function rawSocket(): SocketLike {
  return { readyState: 1, protocol: "sylo", onopen: null, onmessage: null, onclose: null, onerror: null, send: () => undefined, close: () => undefined };
}

const part = new Uint8Array([0, 0, 0, 7, 0, 0, 0, 1, 0, 0, 0, 1, 9, 8, 7]).buffer;
const unknownText = JSON.stringify({ v: 1, type: "a_frame_from_a_newer_server" });

function walk(wrapped: SocketLike, raw: SocketLike): void {
  const heard: unknown[] = [];
  wrapped.onmessage = (event) => void heard.push(event.data);
  raw.onmessage?.({ data: part });
  raw.onmessage?.({ data: unknownText });
  expect(heard).toEqual([part, unknownText]);
}

describe("every wrapper of the chat's socket hands on what it does not understand", () => {
  it("the thumbnail tap (core/chat/thumb-wire.ts)", () => {
    const raw = rawSocket();
    walk(createThumbTap(() => 162).wrap(() => raw)("wss://edge.example.com/connect", []), raw);
  });

  it("the home channel's wrapper, while the Sylo is in the cloud (core/home/transport.ts); its home mode is walked in core/home/channel.test.ts", () => {
    const raw = rawSocket();
    const reach = new HomeReach({
      device: () => undefined,
      tickets: new TicketShelf(),
      pending: () => [],
      minor: 0,
      newId: () => "id",
      now: () => 0,
      recordTimeoutMs: 1000,
    });
    walk(reach.wrap(() => raw)("wss://edge.example.com/connect", []), raw);
  });
});
