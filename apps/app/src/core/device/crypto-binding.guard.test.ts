// The phone's crypto opener imports its binding with no extension: Metro then takes crypto-binding.native.ts on a phone and Node the plain file.
// With `.ts` written, a phone build would load the Node binding; a lint suppression is all that keeps the formatter from writing it, so this holds it.
import { describe, expect, it } from "vitest";

const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: URL, encoding: "utf8"): string };

describe("the phone's crypto opener", () => {
  it("imports its binding with no extension", () => {
    const opener = fs.readFileSync(new URL("./crypto.native.ts", import.meta.url), "utf8");
    expect(opener).toMatch(/^import \{[^}]*\} from "\.\/crypto-binding";$/m);
    expect(opener).not.toContain('"./crypto-binding.ts"');
  });
});
