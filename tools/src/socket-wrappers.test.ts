// Every wrapper around the chat's socket is walked with a binary message (apps/app/src/core/chat/socket-wrappers.test.ts): a new `wrap(factory)` that
// is not named there fails here, so a transport that drops what it does not recognize cannot arrive unwalked.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const APP = join(import.meta.dirname, "../../apps/app/src");
const WALKED = ["core/chat/thumb-wire.ts", "core/home/transport.ts"];

function sources(dir: string, base = ""): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const rel = base ? `${base}/${entry}` : entry;
    if (statSync(join(dir, entry)).isDirectory()) {
      return entry === "node_modules" ? [] : sources(join(dir, entry), rel);
    }
    return /\.tsx?$/.test(entry) && !/\.test\.tsx?$/.test(entry) ? [rel] : [];
  });
}

describe("the chat socket's wrappers", () => {
  it("are all walked with a binary message", () => {
    const wrappers = sources(APP).filter((file) => /\(\s*factory: SocketFactory\s*\): SocketFactory/.test(readFileSync(join(APP, file), "utf8")));
    expect(wrappers.sort()).toEqual(WALKED);
    const walks = readFileSync(join(APP, "core/chat/socket-wrappers.test.ts"), "utf8");
    for (const file of WALKED) {
      expect(walks).toContain(file);
    }
  });
});
