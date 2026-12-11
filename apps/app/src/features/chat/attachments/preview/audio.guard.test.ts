// Audio of a file preview plays through the app's one audio session and never starts by itself; the preview routes audio to it.
import { describe, expect, it } from "vitest";
import { clock } from "./audio-time";

const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: URL, encoding: "utf8"): string };
const read = (name: string) => fs.readFileSync(new URL(name, import.meta.url), "utf8");

describe("the audio of a file preview", () => {
  it("is one body on every platform, bound to the session, with no player and no start of its own", () => {
    const body = read("./AudioBody.tsx");
    expect(body).toContain("SessionAudioBody");
    expect(body).not.toMatch(/useAudioPlayer|createAudioPlayer|createElement\("audio"|autoplay|data:audio|base64/i);
    const session = read("../../../../audio/SessionAudioBody.tsx");
    expect(session).not.toMatch(/autoplay|data:audio|base64/i);
    expect(session.match(/toggleAudio\(/g)).toHaveLength(1);
  });

  it("is where both the file preview and the Files panel's body send audio", () => {
    const preview = read("./FilePreview.tsx");
    expect(preview.match(/kind === "audio"/g)).toHaveLength(2);
    expect(preview).toMatch(/function Audio[\s\S]*<AudioBody/);
  });

  it("reads a length as the player's clock does", () => {
    expect(clock(0)).toBe("0:00");
    expect(clock(187.9)).toBe("3:07");
    expect(clock(3723)).toBe("1:02:03");
    expect(clock(Number.NaN)).toBe("0:00");
  });
});
