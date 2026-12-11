// The screen follows the sessions store's `openKey` (a switch is not a navigation) and the wait comes down in a layout effect, in the frame the thread is first drawn.
import { describe, expect, it } from "vitest";
import { filePathOf } from "../../../test-support/file-path";

const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: string, encoding: "utf8"): string };
const read = (name: string) => fs.readFileSync(filePathOf(new URL(name, import.meta.url)), "utf8");

describe("the screen's switch", () => {
  it("names the session from the store's openKey, unless the address moved by other means", () => {
    const screen = read("CodeScreen.tsx");
    expect(screen).toMatch(/useSessions\(\(s\) => s\.openKey\)/);
    expect(screen).toMatch(/\(opened \?\? addressed\)/);
    expect(screen).toMatch(/!isEcho\(asked\)/);
  });
  it("releases the wait with a layout effect, never an effect", () => {
    const screen = read("CodeScreen.tsx");
    expect(screen).toMatch(/useReleaseWhen\(sessionKey \?\? NEW_KEY, drawn && sessionKey !== undefined, "drawn"\)/);
    expect(screen).not.toMatch(/useEffect\(\(\) => \{\s*if \(drawn && sessionKey !== undefined\) wait\?\.release/);
    expect(read("waitLayer.tsx")).toMatch(/export function useReleaseWhen[\s\S]*?useLayoutEffect/);
  });
  it("tells the sessions store to the marks: a tap, the stream's open and first blocks, the cache's open", () => {
    expect(read("data/sessions.ts")).toMatch(/benchStart\("switch"\)/);
    expect(read("data/transport.ts")).toMatch(/benchData\("dataOpen"\)[\s\S]*benchData\("firstBlocks"\)/);
    expect(read("data/cache.ts")).toMatch(/benchStage\("cold", "cacheOpen"\)/);
  });
});
