/**
 * A store selector that returns a new array or object on every call makes zustand draw again for ever ("Maximum update depth exceeded"): the settings page
 * drew a blank "Something went wrong" over exactly that. A selector picks what the store holds (or a boolean, a number); anything built is made with
 * `useMemo` over what was picked.
 */
import { describe, expect, it } from "vitest";
import { filePathOf } from "../../../test-support/file-path";

const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readdirSync(path: string): string[]; readFileSync(path: string, encoding: "utf8"): string };
const dir = filePathOf(new URL(".", import.meta.url));

describe("Remote's store selectors", () => {
  it("never build an array in the selector", () => {
    const offenders: string[] = [];
    for (const file of fs.readdirSync(dir).filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f))) {
      const text = fs.readFileSync(`${dir}${file}`, "utf8");
      for (const match of text.matchAll(/use(?:Remote|CodeUi|RemoteSettings|Setup)\(\(s\) => [^;\n]*\.(?:filter|map|slice|flatMap)\(/g)) {
        offenders.push(`${file}: ${match[0].slice(0, 80)}`);
      }
    }
    expect(offenders).toEqual([]);
  });
});
