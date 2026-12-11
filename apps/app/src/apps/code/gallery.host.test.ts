import { describe, expect, it } from "vitest";
import { filePathOf } from "../../../test-support/file-path";

const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: string, encoding: "utf8"): string };
const read = (path: string) => fs.readFileSync(filePathOf(new URL(path, import.meta.url)), "utf8");

// The host's own test (`a_senduserfile_record_is_described_as_the_apps_gallery_fixture_says_it`) pins the lines it writes for a SendUserFile record; the
// app's `?fixture=gallery` must say the same lines, or the fixture proves a shape no host writes.
describe("the gallery fixture speaks the host's lines", () => {
  const fixture = read("./fixture.ts");
  const host = read("../../../../desktop/src-tauri/host-core/src/code/sessions.rs");
  it("says the sent block and the picture blocks the host's test pins", () => {
    for (const line of [
      "sent: 1 2",
      "picture: 63 1 image/png site-plan.png",
      "picture: 63 7 image/png tower.png",
      "picture: 66 1 image/png section-a.png",
      "picture: 66 2 image/png section-b.PNG",
    ]) {
      expect(fixture, line).toContain(`"${line}"`);
      expect(host, line).toContain(line);
    }
    expect(fixture).toContain('"sent: 1 7 Site plan, ground floor');
    expect(host).toContain('"sent: 1 7 {caption}"');
    expect(host).toContain('"uses SendUserFile: "');
  });
});
