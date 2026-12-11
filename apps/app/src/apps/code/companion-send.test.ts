// A send from a browser's companion, from the protocol session to the row (client protocol, rules 253 and 844). On a connection whose `welcome` said
// `remote_any_client` the words go on the wire as a full device's do and the row settles on the answer; on an older Sylo's the connection refuses them in the step
// they are asked, the link passes the refusal on, and the row is "failed" at once with the reason, with no timer advanced. Nothing here is faked but the socket.
import { decodeClientFrame, encodeServerFrame } from "@sylo/protocol/client/codec";
import { type ClientFrame, PROTOCOL_MINOR, type ServerFrame } from "@sylo/protocol/client/frames";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { SocketLike } from "@/core/chat/connection";
import { ChatStore } from "@/core/chat/store";
import { chipsHeldBack, Staging } from "@/features/chat/attachments/staging";
import { offersAttach } from "./attach";
import { createCodeLink, type RemoteChat } from "./link";
import { useListKept } from "./listKept";
import { createLive } from "./live";
import type { Session } from "./model";
import { type CodeSource, EMPTY } from "./source";
import { forgetStartKey, resetCode, useCode } from "./store";
import { useWords } from "./words";

// biome-ignore-start lint/style/useNamingConvention: the modules' own names
vi.mock("react-native", () => ({ AppState: { addEventListener: () => ({ remove: () => undefined }) }, Platform: { OS: "web" } }));
vi.mock("react-native-mmkv", () => ({ createMMKV: () => ({}) }));
// biome-ignore-end lint/style/useNamingConvention: the modules' own names
vi.mock("@/core/diagnostics/start", () => ({ chatObserver: undefined }));

const AT = Date.UTC(2026, 10, 9, 12, 0, 0);
const person: Session = {
  key: "00000000-0000-4000-8000-0000000000b1",
  hostId: "h1",
  run: undefined,
  session: "00000000-0000-4000-8000-0000000000b1",
  folder: "~/a",
  title: "Fix it",
  state: "waiting",
  at: 1,
  harness: "claude",
};

class FakeSocket implements SocketLike {
  readyState = 0;
  protocol = "";
  readonly sent: ClientFrame[] = [];
  onopen: SocketLike["onopen"] = null;
  onmessage: SocketLike["onmessage"] = null;
  onclose: SocketLike["onclose"] = null;
  onerror: SocketLike["onerror"] = null;
  send(data: string): void {
    const decoded = decodeClientFrame(data);
    if (decoded.ok) this.sent.push(decoded.frame);
  }
  close(): void {
    this.readyState = 3;
  }
  receive(...frames: ServerFrame[]): void {
    for (const frame of frames) this.onmessage?.({ data: encodeServerFrame(frame, PROTOCOL_MINOR) });
  }
}

/**
 * The app's own chat store as Remote sees it, over its real protocol session: a companion's (its proof stubbed, nothing else) or a full device's, on a Sylo that
 * says `caps` in its welcome.
 */
async function chatOver(companion: boolean, caps: readonly string[] = []) {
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
    newId: () => `id-${++next}`,
    random: () => 0.5,
    now: () => AT,
    ...(companion
      ? {
          companion: { prove: () => Promise.resolve({ ok: true as const, proof: { grant: "g".repeat(200), proof: "p".repeat(100) } }), ended: () => undefined },
        }
      : {}),
  });
  vi.useRealTimers();
  store.start();
  await vi.waitFor(() => expect(sockets.at(-1)).toBeDefined());
  const socket = sockets.at(-1) as FakeSocket;
  socket.readyState = 1;
  socket.protocol = "sylo";
  socket.onopen?.({});
  if (companion) {
    socket.receive({ type: "welcome", minor: PROTOCOL_MINOR, serverMinor: PROTOCOL_MINOR, activationKey: "A".repeat(40), challenge: "c".repeat(43) });
    await vi.waitFor(() => expect(socket.sent.some((frame) => frame.type === "companion")).toBe(true));
    socket.receive({
      type: "welcome",
      minor: PROTOCOL_MINOR,
      latestSeq: 0,
      serverMinor: PROTOCOL_MINOR,
      activationKey: "A".repeat(40),
      caps: [...caps],
    } as ServerFrame);
  } else {
    socket.receive({ type: "welcome", minor: PROTOCOL_MINOR, latestSeq: 0, serverMinor: PROTOCOL_MINOR, caps: [...caps] } as ServerFrame);
  }
  socket.receive({ type: "presence", state: "idle", since: AT }, { type: "pong" });
  vi.useFakeTimers();
  return { chat: store as unknown as RemoteChat, store, wire: socket.sent, socket };
}

function sourceOver(chat: RemoteChat): CodeSource {
  const live = createLive(createCodeLink(chat));
  return { ...live, snapshot: () => ({ ...EMPTY, loaded: true, sessions: [person] }) };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  resetCode();
  useWords.getState().clear();
  useListKept.getState().clear();
  forgetStartKey();
  vi.useRealTimers();
});

describe("words sent from a browser's companion", () => {
  it("go on the wire as a full device's do when the Sylo said remote_any_client, and the row settles on the answer", async () => {
    const { chat, wire, socket } = await chatOver(true, ["remote_any_client"]);
    const source = sourceOver(chat);
    useCode.getState().attach(source);
    useCode.getState().open(person.key);
    wire.length = 0;
    const sending = useCode.getState().send("Hello from the browser");
    await vi.advanceTimersByTimeAsync(0);
    const frame = wire.find((each) => each.type === "remote_send");
    expect(frame).toMatchObject({ type: "remote_send", hostId: "h1", session: person.session, text: "Hello from the browser" });
    socket.receive({ type: "remote_result", requestId: (frame as { requestId: string }).requestId, outcome: "ok" });
    expect(await sending).toMatchObject({ ok: true });
    expect(useCode.getState().threads[person.key]?.sent[0]?.state.kind).not.toBe("not_sent");
  });

  it("are failed at once with device_required on a Sylo that did not say it, before any timer advances, and nothing went on the wire", async () => {
    const { chat, wire } = await chatOver(true);
    const source = sourceOver(chat);
    useCode.getState().attach(source);
    useCode.getState().open(person.key);
    wire.length = 0;
    const outcome = await useCode.getState().send("Hello from the browser");
    expect(outcome).toMatchObject({ ok: false, code: "device_required", refused: true });
    const row = useCode.getState().threads[person.key]?.sent[0];
    expect(row).toMatchObject({ text: "Hello from the browser", state: { kind: "not_sent" } });
    expect(useCode.getState().threads[person.key]?.problem).toMatchObject({ code: "device_required" });
    expect(wire.filter((frame) => frame.type === "remote_send")).toEqual([]);
  });
});

// The trigger of the staged pictures that vanished: what a Remote composer's "+" and chips follow is the live connection, so when the connection is not
// open for a while the composer stops offering attachments, hid the chips and sent the words alone, and the chips rode the message after. Measured on the real chat here.
describe("a Remote composer's attachments follow the live connection", () => {
  it("are not offered while the connection is closed, and the staged chips are held back then, not hidden and not left behind", async () => {
    const { chat, store, socket } = await chatOver(false, ["remote_session_attach"]);
    const source = sourceOver(chat);
    expect(store.takesRemoteSessionAttach).toBe(true);
    expect(offersAttach(person, source, false)).toBe(true);
    const staging = new Staging({
      newId: () => "chip",
      takes: () => true,
      put: () => {},
      prepare: () => new Promise(() => {}),
      sent: () => {},
    });
    staging.add([{ name: "a.jpg", mime: "image/jpeg", size: 1000, kind: "image", source: "a.jpg", w: 10, h: 10 }]);
    expect(chipsHeldBack(offersAttach(person, source, false), staging.getSnapshot())).toBe(false);
    socket.readyState = 3;
    socket.onclose?.({ code: 1006 } as never);
    expect(store.takesRemoteSessionAttach).toBe(false);
    expect(offersAttach(person, source, false)).toBe(false);
    // the chip is still staged, and the composer holds the send instead of sending the words past it
    expect(staging.getSnapshot().chips).toHaveLength(1);
    expect(chipsHeldBack(offersAttach(person, source, false), staging.getSnapshot())).toBe(true);
  });
});
