// The app has one player (the audio session): nothing makes its own, except under audio and the two voice clip players, which stay short-lived on purpose.
import { describe, expect, it } from "vitest";

type Fs = {
  readdirSync(path: URL, options: { withFileTypes: true }): { name: string; isDirectory(): boolean }[];
  readFileSync(path: URL, encoding: "utf8"): string;
};
const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as Fs;

const root = new URL("../../", import.meta.url);
function sources(dir: URL, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const url = new URL(entry.name + (entry.isDirectory() ? "/" : ""), dir);
    if (entry.isDirectory()) {
      if (!["locales", "mock", "dev"].includes(entry.name)) {
        sources(url, out);
      }
    } else if (/\.(ts|tsx)$/u.test(entry.name) && !/\.test\.tsx?$/u.test(entry.name)) {
      out.push(url.pathname);
    }
  }
  return out;
}

describe("one player", () => {
  it("is made only under audio and in the two voice clip players", () => {
    const allowed = (path: string) => path.includes("/src/audio/") || /\/src\/features\/voice\/clip-player\.(native|web)\.ts$/u.test(path);
    const makers = sources(root).filter(
      (path) => !allowed(path) && /createAudioPlayer|useAudioPlayer|new Audio\(/u.test(fs.readFileSync(new URL(`file://${path}`), "utf8")),
    );
    // the call's listen-in element carries a live stream, not an item: it holds the session's `call` interruption and is the one other place
    expect(makers.filter((path) => !path.endsWith("/src/features/call/listen-audio.ts"))).toEqual([]);
  });

  it("has a preview body that makes no player of its own", () => {
    const body = fs.readFileSync(new URL("../features/chat/attachments/preview/AudioBody.tsx", import.meta.url), "utf8");
    expect(body).not.toMatch(/expo-audio|createElement\("audio"|new Audio/u);
  });
});
