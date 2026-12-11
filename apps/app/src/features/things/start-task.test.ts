// Tasks' +: the start of a message in Chat's composer, never a form of its own.
import { beforeEach, describe, expect, it, vi } from "vitest";

const { openInChat } = vi.hoisted(() => ({ openInChat: vi.fn() }));
vi.mock("./handoff", () => ({ openInChat }));

import { startTask, startTaskDraft } from "./start-task";

beforeEach(() => openInChat.mockClear());

describe("starting a task", () => {
  it("puts the start of the person's own sentence in Chat when pressed, and nothing else happens", () => {
    startTask().onPress();
    expect(openInChat).toHaveBeenCalledTimes(1);
    expect(openInChat).toHaveBeenCalledWith("I want to start a task: ");
  });

  it("leaves the cursor after a colon and a space, where the person's words begin", () => {
    expect(startTaskDraft()).toMatch(/: $/);
  });

  it("says what it does and that nothing is sent", () => {
    expect(startTask().label).toBe("Start a task");
    expect(startTask().hint).toMatch(/Nothing is sent/);
  });
});
