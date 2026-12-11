// A video says how long it is: as a clock on its tile's pill, and in the facts line under its name in a list (change drive_media).
import type { FileRef } from "@sylo/protocol/client/files";
import { describe, expect, it, vi } from "vitest";

import { itemFromFile } from "./stored";
import { factsLine, lengthLabel, videoLength } from "./words";

vi.mock("react-native-mmkv", () => ({ createMMKV: () => ({}) }));

const clip = (thumb?: FileRef["thumb"]): FileRef =>
  ({
    id: "fAAAAAAAAAAAAAAAAAAAAA",
    name: "clip.mp4",
    media: "video/mp4",
    size: 8_000_000,
    sha256: "A".repeat(43),
    source: { kind: "device" },
    at: "2026-11-02T10:00:00.000Z",
    waiting: false,
    words: false,
    ...(thumb === undefined ? {} : { thumb }),
  }) as FileRef;

describe("lengthLabel", () => {
  it("is minutes and seconds, hours past an hour, and never reads a clip as empty", () => {
    expect(lengthLabel(42_000)).toBe("0:42");
    expect(lengthLabel(83_000)).toBe("1:23");
    expect(lengthLabel(83_999)).toBe("1:23");
    expect(lengthLabel(3_723_000)).toBe("1:02:03");
    expect(lengthLabel(86_400_000)).toBe("24:00:00");
    expect(lengthLabel(300)).toBe("0:01");
  });
});

describe("a video's line", () => {
  it("says Video, its length and its size", () => {
    const item = itemFromFile(clip({ of: "A".repeat(43), r: 4, kind: "image", size: 900, ms: 83_000 }));
    expect(videoLength(item)).toBe("1:23");
    expect(factsLine(item).replaceAll(" ", " ")).toMatch(/^Video · 1:23 · 8(\.\d)? MB$/);
  });

  it("has no length until its thumbnail says one, and no other file has one", () => {
    const item = itemFromFile(clip());
    expect(videoLength(item)).toBeNull();
    expect(factsLine(item).replaceAll(" ", " ")).toMatch(/^Video · 8(\.\d)? MB$/);
    const picture = itemFromFile({ ...clip({ of: "A".repeat(43), r: 4, kind: "image", size: 900, ms: 5_000 }), name: "a.png", media: "image/png" });
    expect(videoLength(picture)).toBeNull();
  });
});
