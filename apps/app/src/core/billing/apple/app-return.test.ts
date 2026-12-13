// The app's return to the front nudges the inbox to post what waits; going to the background does nothing.
import { describe, expect, it, vi } from "vitest";
import type { PresenceEvent } from "../../app-presence.ts";
import { postOnReturn } from "./app-return.ts";

function presence() {
  const listeners = new Set<(event: PresenceEvent, backgroundMs: number) => void>();
  return {
    listeners,
    tell: (event: PresenceEvent) => {
      for (const listener of listeners) {
        listener(event, 0);
      }
    },
    subscribe: (listener: (event: PresenceEvent, backgroundMs: number) => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

describe("the app back in front", () => {
  it("nudges the inbox on each return, after a long trip or a short one, and not as the app leaves", () => {
    const app = presence();
    const inbox = { nudge: vi.fn() };
    const stop = postOnReturn(app, inbox);
    app.tell("hidden");
    app.tell("away");
    expect(inbox.nudge).not.toHaveBeenCalled();
    app.tell("back");
    app.tell("front");
    expect(inbox.nudge).toHaveBeenCalledTimes(2);
    stop();
    expect(app.listeners.size).toBe(0);
    app.tell("back");
    expect(inbox.nudge).toHaveBeenCalledTimes(2);
  });
});
