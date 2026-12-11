// Where the paint slot is written and drawn from, held in the source: only a web login's cache writes it, nothing on a device's path starts the keeper, the shelf and
// owner names the stage reads by are the cache's own, and every surface that shows a secret on the web is marked out of the snapshot.
import { describe, expect, it } from "vitest";
import { filePathOf } from "../../../test-support/file-path";

const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const { readdirSync, readFileSync } = node.getBuiltinModule("node:fs") as {
  readdirSync(path: string, options: { withFileTypes: true }): { name: string; isDirectory(): boolean }[];
  readFileSync(path: string, encoding: "utf8"): string;
};
const SRC = filePathOf(new URL("../../", import.meta.url));
const read = (path: string) => readFileSync(`${SRC}${path}`, "utf8");

function sources(dir: string): string[] {
  return readdirSync(`${SRC}${dir}`, { withFileTypes: true }).flatMap((entry) => {
    const path = `${dir}/${entry.name}`;
    return entry.isDirectory() ? sources(path) : /\.(ts|tsx)$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

describe("who writes the paint slot", () => {
  it("is the keeper's cache write alone, which only a web login's cache effect starts", () => {
    const writers = sources(".").filter((file) => /PAINT_SLOT/.test(read(file)) && /writeCached|\.write\(/.test(read(file)));
    expect(writers.sort()).toEqual(["./boot/keep/app.ts"]);
    const starters = sources(".").filter((file) => /\bstartPaint\(/.test(read(file)) && file !== "./boot/keep/app.ts");
    expect(starters).toEqual(["./session/owner.ts"]);
  });

  it("is started in the companion's cache effect and in none of the device's", () => {
    const bridge = read("session/owner.ts");
    const calls = [...bridge.matchAll(/startPaint\(\)/g)];
    expect(calls).toHaveLength(1);
    const at = calls[0]?.index ?? -1;
    const effectStart = bridge.lastIndexOf("useEffect(() => {", at);
    const effectEnd = bridge.indexOf("}, [companionCore, companionKey]);", at);
    expect(effectEnd).toBeGreaterThan(at);
    const effect = bridge.slice(effectStart, effectEnd);
    expect(effect).toMatch(/companionCore\s*\.cache\(\)/);
    expect(effect).toContain("if (companionCore === undefined || companionKey === undefined) return;");
    expect(effect).not.toContain("device.cache()");
    expect(effect).toContain("stopPaint();");
  });

  it("reads the stage's names from the cache's own: the shelf's database and the owner's key", () => {
    expect(read("core/cache/cache.ts")).toContain('const CACHE_ID = "sylo-cache";');
    expect(read("core/cache/sealed-cache.ts")).toContain('const OWNER_KEY = "owner";');
  });
});

describe("the main chat's signals", () => {
  it("the web transcript says drawn only for the main chat's list at its newest message, and its end to the keeper", () => {
    const web = read("features/chat/Transcript.web.tsx");
    expect(web).toContain('listKey === "main"');
    expect(web).toContain('leavePaint("drawn")');
    expect(web).toContain("endGap(l.getState()) <= AT_END");
    expect(web).toContain("setChatAtEnd(atEnd)");
  });

  it("the composer marks its field and send button, and performs a painted send only as Chat's own composer", () => {
    const composer = read("features/chat/Composer.tsx");
    expect(composer).toContain('dataSet: { paint: "composer" }');
    expect(composer).toContain('dataSet: { paint: "send" }');
    expect(composer).toContain('dataSet: { paint: "hint" }');
    expect(composer).toContain("if (port || draft !== chatDraft) return;");
  });
});

describe("secrets on screen are marked out of the snapshot", () => {
  it.each(["features/vault/parts.tsx", "features/vault/ItemScreen.tsx", "features/pairing/PairingQr.tsx", "core/recovery/recovery-words-screen.tsx"])(
    "%s",
    (file) => {
      const source = read(file);
      expect(source).toMatch(/from "(@\/core\/ui|\.\.\/ui)\/no-paint(\.ts)?"/);
      expect(source).toContain("{...noPaint}");
    },
  );
});
