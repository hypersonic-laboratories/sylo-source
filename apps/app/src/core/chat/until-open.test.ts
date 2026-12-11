// A read asked while the connection is coming back waits for it (client protocol, rule 444), and what couldn't be had is asked for again each time
// the connection opens: open now goes at once, on its way back waits, stopped or signed out refuses at once, and a wait has its end.
import { describe, expect, it, vi } from "vitest";

import { onOpen, untilOpen } from "./until-open.ts";

type Kind = "connecting" | "retrying" | "stopped" | "no_credentials";

function connection(kind: Kind, open = false) {
  const watchers = new Set<() => void>();
  const state = { open, kind };
  const tell = () => {
    for (const watcher of [...watchers]) {
      watcher();
    }
  };
  return {
    takes: () => state.open,
    chat: {
      getSnapshot: () => ({ isOpen: state.open, status: { kind: state.kind } }),
      subscribe: (watcher: () => void) => {
        watchers.add(watcher);
        return () => watchers.delete(watcher);
      },
    } as unknown as Parameters<typeof untilOpen>[0],
    open: () => {
      state.open = true;
      tell();
    },
    close: (next: Kind) => {
      state.open = false;
      state.kind = next;
      tell();
    },
    watching: () => watchers.size,
  };
}

describe("waiting for the connection", () => {
  it("goes at once on an open connection, and refuses at once on one that isn't coming back", async () => {
    const open = connection("connecting", true);
    expect(await untilOpen(open.chat, open.takes)).toBe(true);
    for (const kind of ["stopped", "no_credentials"] as const) {
      const gone = connection(kind);
      expect(await untilOpen(gone.chat, gone.takes)).toBe(false);
      expect(gone.watching()).toBe(0);
    }
  });

  it("waits for one connecting or retrying, and lets go of it after", async () => {
    for (const kind of ["connecting", "retrying"] as const) {
      const back = connection(kind);
      const waited = untilOpen(back.chat, back.takes);
      back.open();
      expect(await waited).toBe(true);
      expect(back.watching()).toBe(0);
    }
  });

  it("refuses when the wait runs out, when the connection stops coming back, or when the asker lets go", async () => {
    vi.useFakeTimers();
    try {
      const slow = connection("retrying");
      const late = untilOpen(slow.chat, slow.takes, 1_000);
      await vi.advanceTimersByTimeAsync(1_001);
      expect(await late).toBe(false);
      expect(slow.watching()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
    const stopping = connection("connecting");
    const stopped = untilOpen(stopping.chat, stopping.takes);
    stopping.close("stopped");
    expect(await stopped).toBe(false);
    const leaving = connection("connecting");
    const abort = new AbortController();
    const left = untilOpen(leaving.chat, leaving.takes, undefined, abort.signal);
    abort.abort();
    expect(await left).toBe(false);
  });
});

describe("each time it opens", () => {
  it("tells of every opening after a time closed, not of the one it was already in", () => {
    const link = connection("connecting", true);
    const opened = vi.fn();
    const stop = onOpen(link.chat, link.takes, opened);
    link.open();
    expect(opened).not.toHaveBeenCalled();
    link.close("retrying");
    link.open();
    link.close("connecting");
    link.open();
    expect(opened).toHaveBeenCalledTimes(2);
    stop();
    link.close("connecting");
    link.open();
    expect(opened).toHaveBeenCalledTimes(2);
  });
});
