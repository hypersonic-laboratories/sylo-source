// Words written before a chat links (a cold start's wait, ./live-chat.ts) outlive the app being killed in that wait: they are kept with the messages your
// Sylo hasn't taken (core/chat/kept-outbox.ts), and the next launch's chat sends them. Each launch is the app's own wiring on one shelf in memory
// (core/chat/test-launch.ts).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AT, type FakeWebSocket, launch, memoryShelf, welcome } from "../../core/chat/test-launch.ts";

const world = vi.hoisted(() => ({ appState: (_state: string): void => undefined }));

// biome-ignore-start lint/style/useNamingConvention: the modules' own names
vi.mock("react-native", () => ({ AppState: { addEventListener: () => ({ remove: () => undefined }) }, Platform: { OS: "android" } }));
// biome-ignore-end lint/style/useNamingConvention: the modules' own names
vi.mock("../../core/diagnostics/start.ts", () => ({ chatObserver: undefined }));
// a phone asks the edge's health check while its socket isn't open: no network here
vi.mock("../../core/chat/health.ts", () => ({
  healthUrlOf: () => undefined,
  healthCheck: () => undefined,
  healthProbe: () => undefined,
  chatProbe: () => undefined,
}));
vi.mock("../../core/app-presence-platform.ts", async () => {
  const { createAppPresence } = await import("../../core/app-presence.ts");
  return {
    appPresence: createAppPresence({
      onState: (listener) => {
        world.appState = listener;
        return () => undefined;
      },
      later: (ms, run) => {
        const timer = setTimeout(run, ms);
        return () => clearTimeout(timer);
      },
    }),
  };
});
// what the held words reach that has nothing to do with them (a screen's answers to cards)
vi.mock("./thread-map.ts", () => ({ cardThread: () => null, newMemo: () => ({}), recordAnswer: () => undefined }));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
  vi.setSystemTime(AT);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("words written before the chat linked, and the app killed before it did", () => {
  // breaks if the words held before a chat links (a cold start's wait) stay in memory only
  it("are sent after the next launch's welcome, under the id they were held with", async () => {
    const shelf = memoryShelf();
    const first = await launch(shelf, { chat: false });
    const { useSession } = await import("../../session/session.ts");
    useSession.setState({ loaded: true, credential: { kind: "session", session: "s", user: "u" } as never });
    const live = await import("./live-chat.ts");
    live.sendLive("Words from a cold start");
    const [held] = live.heldSends();
    expect(held?.text).toBe("Words from a cold start");
    first.kill();

    const second = await launch(shelf);
    const socket = second.sockets.at(-1) as FakeWebSocket;
    socket.accept();
    socket.receive(...welcome());
    expect(second.sent("send")).toEqual([{ type: "send", clientMessageId: held?.clientMessageId, text: "Words from a cold start" }]);
  });
});
