// How each device opens the chats' sockets (the chats spec, rule 37): a phone puts the pass or proof in a header, and the desktop app's window, whose web view
// sets none, offers it as a subprotocol beside `sylo.chat`.
import { afterEach, describe, expect, it, vi } from "vitest";
import { openPhoneSocket, openWindowSocket } from "./phone-socket.ts";

/** Each socket opened, with what it was opened with. */
const opened: unknown[][] = [];

afterEach(() => {
  opened.length = 0;
  vi.unstubAllGlobals();
});

function stubSocket(): void {
  vi.stubGlobal(
    "WebSocket",
    class {
      constructor(...given: unknown[]) {
        opened.push(given);
      }
    },
  );
}

describe("the chats' sockets", () => {
  it("from the desktop window offer `sylo.chat` and the pass or the proof beside it, and nothing in a header", () => {
    stubSocket();
    openWindowSocket({ url: "wss://edge.example.com/chat/d.x/live", headers: { "sylo-pass": "cGFzcw" } });
    openWindowSocket({ url: "wss://edge.example.com/chats/a/live", headers: { "sylo-proof": "cHJvb2Y" } });
    expect(opened).toEqual([
      ["wss://edge.example.com/chat/d.x/live", ["sylo.chat", "sylo.pass.cGFzcw"]],
      ["wss://edge.example.com/chats/a/live", ["sylo.chat", "sylo.proof.cHJvb2Y"]],
    ]);
  });

  it("from a phone go on with the header, offering nothing", () => {
    stubSocket();
    openPhoneSocket({ url: "wss://edge.example.com/chat/d.x/live", headers: { "sylo-pass": "cGFzcw" } });
    expect(opened).toEqual([["wss://edge.example.com/chat/d.x/live", [], { headers: { "sylo-pass": "cGFzcw" } }]]);
  });
});
