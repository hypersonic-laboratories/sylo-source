import { describe, expect, it } from "vitest";

// the app's tests have no Node types: the one call this makes, typed here
const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: URL, encoding: "utf8"): string };
const source = fs.readFileSync(new URL("./PrototypeKeys.tsx", import.meta.url), "utf8");

describe("the sample keys screen", () => {
  it("asks the person for nothing: no fingerprint, face or passcode sheet stands in for a passkey", () => {
    expect(source).not.toContain("expo-local-authentication");
    expect(source).not.toContain("authenticateAsync");
    expect(source).not.toContain("Make your Sylo passkey");
  });

  it("does not promise a passkey step that is no longer there", () => {
    expect(source).not.toContain("passkey comes next");
  });
});
