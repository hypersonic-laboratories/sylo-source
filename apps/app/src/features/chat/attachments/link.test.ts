/** The chat's attachments follow what its connection takes (capability `attach_eight`): the staging's most is 8 where the welcome named it and 6 where it did not. */
import { afterEach, describe, expect, it, vi } from "vitest";

import type { ChatStore } from "@/core/chat/store";

vi.mock("react-native-mmkv", () => ({ createMMKV: () => ({}) }));
vi.mock("@/core/errors/reporting", () => ({ reportError: () => {} }));
vi.mock("../live-chat", () => ({ liveChat: () => undefined, sendLine: { poke: () => {} } }));

import { linkAttachments } from "./link";
import { staging } from "./state";

function chat(limit: number) {
  const listeners = new Set<() => void>();
  const self = {
    attachLimit: limit,
    getSnapshot: () => ({ isSynced: true }),
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    onAttachments: () => () => {},
    requestAttachments: () => {},
    changed: () => {
      for (const listener of listeners) listener();
    },
  };
  return self;
}

let unlink: (() => void) | undefined;
afterEach(() => {
  unlink?.();
  unlink = undefined;
});

describe("the staging's most pictures and files", () => {
  it("is what the chat's connection takes when it is linked, and moves with a new connection", () => {
    const connection = chat(6);
    unlink = linkAttachments(connection as unknown as ChatStore);
    expect(staging.getSnapshot().max).toBe(6);
    connection.attachLimit = 8;
    connection.changed();
    expect(staging.getSnapshot().max).toBe(8);
  });

  it("is the build's own most again when the chat is let go", () => {
    unlink = linkAttachments(chat(6) as unknown as ChatStore);
    unlink();
    unlink = undefined;
    expect(staging.getSnapshot().max).toBe(8);
  });
});
