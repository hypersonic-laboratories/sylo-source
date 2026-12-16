// The connection proofs' wiring (`activations: "proven"`, crypto objects spec, rule 369) is asked of a crypto instance in one place: the options every
// instance of an install pinned to a server is made with (core.ts `instanceOptions`), beside its server and never without it. An install with no pin makes
// its instances exactly as before, so the core marks nothing there.
import ts from "typescript";
import { describe, expect, it } from "vitest";

function pathOf(url: URL): string {
  const path = decodeURIComponent(url.pathname);
  return /^\/[A-Za-z]:\//.test(path) ? path.slice(1) : path;
}

const SRC = pathOf(new URL("../../", import.meta.url));
const sources = ts.sys
  .readDirectory(SRC, [".ts", ".tsx"])
  .map((file) => ({ name: file.slice(SRC.length), text: ts.sys.readFile(file) ?? "" }))
  .filter((file) => !/\.test\.tsx?$/.test(file.name));
const WIRING = /\bactivations\s*:\s*["']proven["']/;
const EVERY = new RegExp(WIRING.source, "g");

describe("the connection proofs' wiring", () => {
  it("is asked of a crypto instance only by a pinned install's options, beside its server", () => {
    expect(sources.filter((file) => WIRING.test(file.text)).map((file) => file.name)).toEqual(["core/server/core.ts"]);
    const core = sources.find((file) => file.name === "core/server/core.ts")?.text ?? "";
    expect(core.match(EVERY) ?? []).toHaveLength(1);
    expect(core).toContain('return { environment, server: id, activations: "proven" } as InstanceOptions;');
  });

  it("is seen (the check can fail)", () => {
    expect(sources.length).toBeGreaterThan(500);
  });
});
