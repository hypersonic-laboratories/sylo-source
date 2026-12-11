import { describe, expect, it } from "vitest";
import { filePathOf } from "../../../test-support/file-path";

// Remote's layout is a bare Stack, so the screens' bar claims (nav/under-bar.ts) have a tab to land in only if the layout gives them one: a claim with nowhere to land says
// nothing, and the bar keeps its live blur, which re-draws the whole thread into a screen-sized layer on every frame of a scroll.
const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: string, encoding: "utf8"): string };
const src = (file: string) => fs.readFileSync(`${filePathOf(new URL("./", import.meta.url))}${file}`, "utf8");

describe("Remote's bar claim has a key to land under", () => {
  it("the layout wraps its stack in the page app's bar key, and the screen claims clear", () => {
    const app = src("CodeApp.tsx");
    expect(app).toMatch(/<BarKeyContext value="remote">[\s\S]*<Stack\b[\s\S]*<\/Stack>[\s\S]*<\/BarKeyContext>/);
    expect(src("CodeScreen.tsx")).toMatch(/useBarClaim\(false\)/);
  });

  it("the key is the one the shell's focused app has, which is what the bar reads", () => {
    expect(src("../../nav/tabs.ts")).toMatch(/BarKeyContext = createContext<AppId \| null>/);
    expect(src("../../nav/under-bar.ts")).toMatch(/use\(TabContext\) \?\? use\(BarKeyContext\)/);
  });
});
