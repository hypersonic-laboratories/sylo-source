/**
 * What the Devices page says of the account's talk keys (./TalkNotice.tsx): the sentence of the last look, read again as each one ends, "Remove and lock
 * out" under the one it ends, and nothing at all while chats are closed, which is every build now (release.ts `chats`).
 */
import { createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { TalkSource } from "../../core/device/this-device.ts";
import type { DevicesState } from "../../core/devices/use-devices.ts";
import type { TalkLook } from "../../core/people/talk-keys.ts";
import { hookRoot } from "../../fx/test-hook-root.ts";
import { readFileSync } from "../../ui/headlessChrome.ts";

const drawn = vi.hoisted(() => ({ source: undefined as unknown, lines: [] as string[], rows: 0, reads: [] as boolean[] }));

vi.mock("@/i18n/Provider", () => ({ useLanguageUpdates: () => undefined }));
vi.mock("@/session/session", () => ({ useSession: (pick: (session: { talk: unknown }) => unknown) => pick({ talk: drawn.source }) }));
vi.mock("./parts", () => ({
  ErrorLine: ({ text }: { text: string }) => {
    drawn.lines.push(text);
    return null;
  },
}));
vi.mock("./LockOut", () => ({
  LockOutPanel: () => null,
  LockOutRow: () => {
    drawn.rows += 1;
    return null;
  },
  useLockOut: (_state: unknown, on: boolean) => {
    drawn.reads.push(on);
    return { flow: undefined, snapshot: { step: "closed" } };
  },
}));

import { TalkNotice } from "./TalkNotice.tsx";

/** The notice over a source whose look a test changes, and what it draws after each. */
function notice(first: TalkLook | undefined) {
  let look = first;
  const listeners = new Set<() => void>();
  const source: TalkSource = {
    seen: async () => look,
    look: async () => look,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  drawn.source = source;
  const root = hookRoot();
  const shows = async (): Promise<{ readonly lines: readonly string[]; readonly rows: number }> => {
    drawn.lines = [];
    drawn.rows = 0;
    await Promise.resolve();
    await Promise.resolve();
    root.render(createElement(TalkNotice, { state: {} as DevicesState }));
    root.flush();
    return { lines: [...new Set(drawn.lines)], rows: drawn.rows };
  };
  root.render(createElement(TalkNotice, { state: {} as DevicesState }));
  const ends = (next: TalkLook): void => {
    look = next;
    for (const listener of listeners) {
      listener();
    }
  };
  return { root, shows, ends, listeners };
}

afterEach(() => {
  drawn.source = undefined;
  drawn.reads = [];
});

describe("the Devices page's word on the account's talk keys", () => {
  it("offers the lock-out under the sentence it ends, and reads whether this phone can only then", async () => {
    const { shows, ends, root, listeners } = notice({ state: "update" });
    expect(await shows()).toMatchObject({ lines: ["Update Sylo to chat with people."], rows: 0 });
    expect(drawn.reads).not.toContain(true);
    ends({ state: "lock_out" });
    const after = await shows();
    expect(after.lines).toEqual(["Someone else may have your account's keys. Lock out your other devices to get new ones."]);
    expect(after.rows).toBeGreaterThan(0);
    expect(drawn.reads).toContain(true);
    root.unmount();
    expect(listeners.size).toBe(0);
  });

  it("goes once a look finds nothing to say", async () => {
    const { shows, ends } = notice({ state: "clock" });
    expect((await shows()).lines).toHaveLength(1);
    ends({ state: "waiting", why: "network" });
    expect((await shows()).lines).toEqual([]);
  });

  it("says nothing while the session gives no source", async () => {
    drawn.lines = [];
    const root = hookRoot();
    root.render(createElement(TalkNotice, { state: {} as DevicesState }));
    await Promise.resolve();
    root.flush();
    expect(drawn.lines).toEqual([]);
  });

  it("the session gives one only where chats are open", () => {
    const owner = readFileSync(new URL("../../session/owner.ts", import.meta.url), "utf8");
    expect(owner.match(/device\?\.talk\?\./g) ?? []).toHaveLength(1);
    expect(owner).toMatch(/RELEASE\.chats && isSignedIn && [^:]*\? device\?\.talk\?\./);
  });
});
