import { describe, expect, it } from "vitest";
import { filePathOf } from "../../../test-support/file-path";

const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: string, encoding: "utf8"): string };
const read = (file: string) => fs.readFileSync(filePathOf(new URL(file, import.meta.url)), "utf8");

describe("NewScreen", () => {
  const screen = read("./CodeScreen.tsx");
  it("opens the session at its own address at once: no cover, no hand-over, no second page behind the first", () => {
    expect(screen).toMatch(/router\.replace\(\{ pathname: "\/code\/\[id\]", params: \{ id: session \} \}\)/);
    expect(screen).not.toMatch(/useCovering|flushStarted|dropHandoff|startedAt|showAddress/);
  });
  it("makes the session id on the device and puts the first words in as any message goes in, and sends no run", () => {
    const thread = read("./NewThread.tsx");
    expect(thread).toMatch(/sendTo\(/);
    expect(thread).not.toMatch(/queueSaid|startHandoff|runId/);
  });
  it("refuses an older computer before anything is made, in words", () => {
    expect(read("./NewThread.tsx")).toMatch(/host\.first !== true/);
  });
});
