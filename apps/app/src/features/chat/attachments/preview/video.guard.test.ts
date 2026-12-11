// A video of the file preview plays from the held copy's address with the player's own controls and never starts by itself; the preview routes a video to it.
import { describe, expect, it } from "vitest";

// the app's tests have no Node types: the one call this makes, typed here
const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: URL, encoding: "utf8"): string };
const read = (name: string) => fs.readFileSync(new URL(name, import.meta.url), "utf8");

describe("the video of a file preview", () => {
  const body = read("./VideoBody.tsx");

  it("plays from an address with native controls, full screen allowed, and does not start by itself", () => {
    expect(body).toMatch(/useVideoPlayer\(\{ uri \}/);
    expect(body).toContain("nativeControls");
    expect(body).toMatch(/fullscreenOptions=\{\{ enable: true \}\}/);
    expect(body).not.toMatch(/autoplay|\.play\(\)|data:video|base64/i);
  });

  it("is where both the file preview and the Files panel's body send a video, and it lets its address go on leaving", () => {
    const preview = read("./FilePreview.tsx");
    expect(preview.match(/kind === "video"/g)).toHaveLength(2);
    expect(preview).toMatch(/function Video[\s\S]*addressOf\(file\.source\)[\s\S]*release\(address\)[\s\S]*<VideoBody/);
  });
});
