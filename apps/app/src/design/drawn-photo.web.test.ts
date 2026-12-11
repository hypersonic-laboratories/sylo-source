/** The picture behind the app as the web draws it: what changes at once, what waits to be read, and that a newer picture always wins. */
import { describe, expect, it } from "vitest";

import type { BackdropPhoto } from "./backdrop-store";
import { drawnPhoto, follow } from "./drawn-photo.web";

const pic = (uri: string, extra: Partial<BackdropPhoto> = {}) => ({ uri, surround: `${uri}-s`, ...extra }) as unknown as BackdropPhoto;

/** A decode that finishes when told. */
function reads() {
  const waiting = new Map<string, () => void>();
  return {
    read: (uri: string) => new Promise<void>((done) => waiting.set(uri, done)),
    finish: async (uri: string) => {
      waiting.get(uri)?.();
      waiting.get(`${uri}-s`)?.();
      await new Promise((r) => setTimeout(r, 0));
    },
  };
}

describe("the picture as it is drawn", () => {
  it("takes the first picture, none, and the same files at once", () => {
    follow(null);
    follow(pic("a"));
    expect(drawnPhoto()?.uri).toBe("a");
    const veiled = pic("a", { ground: "#123456" });
    follow(veiled);
    expect(drawnPhoto()).toBe(veiled);
    follow(null);
    expect(drawnPhoto()).toBeNull();
  });

  it("keeps the one before until a new picture is read, and a slower older one never replaces a newer one", async () => {
    follow(pic("a"));
    const r = reads();
    follow(pic("b"), r.read);
    expect(drawnPhoto()?.uri).toBe("a");
    follow(pic("c"), r.read);
    await r.finish("b");
    expect(drawnPhoto()?.uri).toBe("a");
    await r.finish("c");
    expect(drawnPhoto()?.uri).toBe("c");
  });
});
