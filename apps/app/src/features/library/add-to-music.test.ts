import type { MusicClientFrame, MusicServerFrame } from "@sylo/protocol/client/session";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ADD_TO_MUSIC_MS, addToMusic, addToMusicWords, type MusicWire } from "./add-to-music";

function wire(takes = true) {
  const sent: MusicClientFrame[] = [];
  let hear: ((event: { frame: MusicServerFrame }) => void) | undefined;
  const stopped = vi.fn();
  const link: MusicWire = {
    takesMusic: takes,
    sendMusic: (frame) => void sent.push(frame),
    onMusic: (listener) => {
      hear = listener;
      return stopped;
    },
  };
  return { link, sent, stopped, tell: (frame: MusicServerFrame) => hear?.({ frame }) };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("add to Music from the Drive", () => {
  it("sends the add and settles with the result that names it", async () => {
    const { link, sent, tell, stopped } = wire();
    const done = addToMusic(link, "f1", "op9");
    expect(sent).toEqual([{ type: "music_add", opId: "op9", files: ["f1"], source: "drive" }]);
    tell({ type: "music_result", ref: "op9", outcome: "done" });
    expect(await done).toEqual({ ok: true });
    expect(stopped).toHaveBeenCalled();
  });

  it("ignores a result that names another add", async () => {
    const { link, tell } = wire();
    const settled = vi.fn();
    void addToMusic(link, "f1", "op9").then(settled);
    tell({ type: "music_result", ref: "other", outcome: "done" });
    await vi.advanceTimersByTimeAsync(0);
    expect(settled).not.toHaveBeenCalled();
    tell({ type: "music_result", ref: "op9", outcome: "done" });
    await vi.advanceTimersByTimeAsync(0);
    expect(settled).toHaveBeenCalledWith({ ok: true });
  });

  it("says offline on silence, and at once when the connection does not take Music", async () => {
    const { link } = wire();
    const done = addToMusic(link, "f1", "op9");
    await vi.advanceTimersByTimeAsync(ADD_TO_MUSIC_MS);
    expect(await done).toEqual({ ok: false, code: "offline" });
    const closed = wire(false);
    expect(await addToMusic(closed.link, "f1", "op1")).toEqual({ ok: false, code: "offline" });
    expect(closed.sent).toEqual([]);
  });

  it.each([["limit_reached"], ["no_keys"], ["invalid"]] as const)("carries the refusal %s", async (code) => {
    const { link, tell } = wire();
    const done = addToMusic(link, "f1", "op9");
    tell({ type: "music_result", ref: "op9", outcome: "refused", code });
    expect(await done).toEqual({ ok: false, code });
  });

  it("words an add as in Music and a refusal as its own line", () => {
    expect(addToMusicWords("Song.mp3", { ok: true })).toBe("Song.mp3 is in your Music");
    expect(addToMusicWords("Song.mp3", { ok: false, code: "no_keys" })).not.toContain("Song.mp3");
    expect(addToMusicWords("Song.mp3", { ok: false, code: "no_keys" })).not.toBe(addToMusicWords("Song.mp3", { ok: false, code: "offline" }));
  });
});
