// The web build's import platform in a browser tab (no desktop window around the page): there is no chooser, so the pick says so rather than
// reading as a closed chooser, which would end the import as `cancelled` and show the person nothing.
import { describe, expect, it } from "vitest";
import { importPicked } from "./import-file.ts";
import { phoneImportPlatform } from "./import-platform.ts";

describe("importing in a browser tab", () => {
  it("reports that there is no chooser, not a closed one", async () => {
    expect(await phoneImportPlatform().pick()).toEqual({ unavailable: true });
  });

  it("ends the import as unsupported, which the screen words, and never touches the vault", async () => {
    const vault = new Proxy({}, { get: () => () => Promise.reject(new Error("the vault must not be asked")) });
    expect(await importPicked(vault as never, phoneImportPlatform())).toEqual({ ok: false, code: "unsupported" });
  });
});
