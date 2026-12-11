import { describe, expect, it } from "vitest";
import { filePathOf } from "../../../../test-support/file-path";

// The desktop window's own path is the transport's business alone: thread, list, store and outbox never learn which path they are on, so no feature file may import
// the IPC link, and nothing outside the transport (and the link's own file and its tests) names it.
const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as {
  readdirSync(path: string, options: { recursive: true }): string[];
  readFileSync(path: string, encoding: "utf8"): string;
};
const root = filePathOf(new URL("../../..", import.meta.url));

describe("the IPC link", () => {
  it("is imported by transport.ts and by no other file of the app", () => {
    const importers = fs
      .readdirSync(root, { recursive: true })
      .filter((file) => /\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file))
      .filter((file) => /from "[^"]*ipc-link"/.test(fs.readFileSync(`${root}${file}`, "utf8")));
    expect(importers).toEqual(["apps/code/data/transport.ts"]);
  });

  it("is named by no feature file of the thread, its data, its outbox or its store", () => {
    const dir = filePathOf(new URL("./", import.meta.url));
    const feature = [`${dir}useThread.ts`, `${dir}outbox.ts`, `${dir}sessions.ts`, `${dir}rows.ts`, `${filePathOf(new URL("../store.ts", import.meta.url))}`];
    for (const file of feature) expect(fs.readFileSync(file, "utf8"), file).not.toMatch(/ipc-link|IpcLink|code_local|IPC_CHAN_BASE/);
    for (const file of fs.readdirSync(`${dir}../thread`, { recursive: true }).filter((name) => /\.tsx?$/.test(name))) {
      expect(fs.readFileSync(`${dir}../thread/${file}`, "utf8"), file).not.toMatch(/ipc-link|IpcLink|code_local|IPC_CHAN_BASE/);
    }
  });
});
