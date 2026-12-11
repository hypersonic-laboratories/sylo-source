// Where "Needs you" goes when nothing waits in the chat on screen: to the chat where an ask does (core/chat/asks-by-chat.ts), else Chat with a note in the log.
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  navigate: vi.fn(),
  open: vi.fn(() => true),
  away: { current: null as { thread: string | null; count: number } | null },
  record: vi.fn(),
}));

vi.mock("expo-router", () => ({ router: { navigate: mocks.navigate } }));
vi.mock("@/core/diagnostics/app-log", () => ({ appLog: { record: mocks.record } }));
vi.mock("@/features/sidechats/store", () => ({ useSideChats: { getState: () => ({ open: mocks.open, current: null }) } }));
vi.mock("./approval/source", () => ({ asksOutsideNow: () => mocks.away.current }));
vi.mock("./browser/session", () => ({ openBrowser: vi.fn() }));
vi.mock("./open-message-store", () => ({ useOpenMessage: { getState: () => ({ open: vi.fn() }) } }));
vi.mock("./store", () => ({ useChat: { getState: () => ({ items: [] }) } }));

import { goToNeed } from "./needs";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.away.current = null;
});

describe("going to what Needs you says", () => {
  it("opens the side chat an ask waits in when nothing waits on screen, then Chat", () => {
    mocks.away.current = { thread: "side-1", count: 1 };
    goToNeed();
    expect(mocks.open).toHaveBeenCalledWith("side-1");
    expect(mocks.navigate).toHaveBeenCalledWith("/chat");
    expect(mocks.record).not.toHaveBeenCalled();
  });

  it("opens the main chat for an ask that waits there", () => {
    mocks.away.current = { thread: null, count: 2 };
    goToNeed();
    expect(mocks.open).toHaveBeenCalledWith(null);
    expect(mocks.navigate).toHaveBeenCalledWith("/chat");
  });

  it("goes to Chat and notes it when nothing waits anywhere", () => {
    goToNeed();
    expect(mocks.open).not.toHaveBeenCalled();
    expect(mocks.navigate).toHaveBeenCalledWith("/chat");
    expect(mocks.record).toHaveBeenCalledWith("needs.unfound", { rows: 0 });
  });
});
