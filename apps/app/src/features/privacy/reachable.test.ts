// The list of who receives what (Recipients, with the Computer use line `onYourMac`) is not drawn in Computer use any more; it stays reachable
// in one quiet place, Legal info in Settings, so the app always tells a person which companies get what.
import { describe, expect, it } from "vitest";

// the app's tests have no Node types: the two calls this makes, typed here
const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
type Entry = { name: string; isDirectory(): boolean };
const fs = node.getBuiltinModule("node:fs") as {
  readdirSync(path: URL, options: { withFileTypes: true }): Entry[];
  readFileSync(path: URL, enc: "utf8"): string;
};

const SRC = new URL("../../", import.meta.url);

function sources(dir: URL): URL[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.isDirectory()) return sources(new URL(`${entry.name}/`, dir));
    return entry.name.endsWith(".tsx") ? [new URL(entry.name, dir)] : [];
  });
}

describe("who receives what", () => {
  it("is drawn in Settings › Legal info, with the Mac's line where this Mac has it", () => {
    const screen = fs.readFileSync(new URL("features/settings/LegalScreen.tsx", SRC), "utf8");
    expect(screen).toMatch(/<Recipients\b[^>]*\bmac=\{mac\}/);
    expect(screen).toContain("useMacLine()");
  });

  it("is drawn by some screen: the component is not left unused", () => {
    const users = sources(SRC).filter((path) => !path.pathname.endsWith("Recipients.tsx") && fs.readFileSync(path, "utf8").includes("<Recipients"));
    expect(users.length).toBeGreaterThan(0);
  });
});
