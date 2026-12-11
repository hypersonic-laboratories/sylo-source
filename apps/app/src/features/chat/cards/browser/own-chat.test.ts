// Taking a hand-over opens the chat that owns the task first, and the live screen's "closed" reads no held still.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { filePathOf } from "../../../../../test-support/file-path";

const open = vi.fn();
const state = { current: null as string | null };
let book = { going: [{ runId: "run-1", thread: "s1" }], ended: [] as { runId: string; thread: string | null }[] };

vi.mock("@/features/sidechats/store", () => ({ useSideChats: { getState: () => ({ current: state.current, open }) } }));
vi.mock("@/features/things/run-link", () => ({ useRuns: { getState: () => ({ book }) } }));
vi.mock("../../browser/live/use-task", () => ({ browserTasksNow: () => ({ get: () => undefined }) }));

const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: string, encoding: "utf8"): string };

describe("opening the chat that owns a hand-over", () => {
  beforeEach(() => {
    open.mockClear();
    state.current = null;
    book = { going: [{ runId: "run-1", thread: "s1" }], ended: [] };
  });

  it("switches to the run book's chat before the live view opens, from the main chat", async () => {
    const { openOwningChat } = await import("./own-chat");
    openOwningChat("run-1");
    expect(open).toHaveBeenCalledWith("s1");
  });

  it("does nothing when the owning chat is already on screen", async () => {
    const { openOwningChat } = await import("./own-chat");
    state.current = "s1";
    openOwningChat("run-1");
    expect(open).not.toHaveBeenCalled();
  });

  it("is called by the card's take before it opens the live view", () => {
    const card = fs.readFileSync(filePathOf(new URL("./HandoffCard.tsx", import.meta.url)), "utf8");
    expect(card.indexOf("openOwningChat(")).toBeGreaterThan(-1);
    expect(card.indexOf("openOwningChat(turn")).toBeLessThan(card.indexOf("openBrowser(holder.id"));
  });

  it("is never closed by a held full still: the screen's closed reads the run's own end", () => {
    const screen = fs.readFileSync(filePathOf(new URL("../../browser/LiveBrowserScreen.tsx", import.meta.url)), "utf8");
    const line = screen.split("\n").find((each) => each.includes("const closed ="));
    expect(line).toBeDefined();
    expect(line).not.toContain("holdsFull");
  });
});
