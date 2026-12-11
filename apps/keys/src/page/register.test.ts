import { describe, expect, it } from "vitest";
import { registerWorker, type TrustedTypesApi } from "./register.ts";

// biome-ignore-start lint/style/useNamingConvention: the Trusted Types API's own names.
describe("registering the service worker", () => {
  it("registers /sw.js at the root scope, not cached, through a Trusted Types policy that makes a script URL of /sw.js and of nothing else", () => {
    const registered: unknown[] = [];
    let rules: { createScriptURL(url: string): string } | undefined;
    const trustedTypes: TrustedTypesApi = {
      createPolicy: (name, made) => {
        expect(name).toBe("keys-sw");
        rules = made;
        return { createScriptURL: (url) => `trusted:${made.createScriptURL(url)}` };
      },
    };
    registerWorker({
      trustedTypes,
      navigator: { serviceWorker: { register: async (url, options) => void registered.push([url, options]) } },
    });
    expect(registered).toEqual([["trusted:/sw.js", { scope: "/", updateViaCache: "none" }]]);
    expect(rules?.createScriptURL("/sw.js")).toBe("/sw.js");
    for (const other of ["/other.js", "//elsewhere.example/sw.js", "/sw.js?x", "https://evil.example/sw.js", ""]) {
      expect(() => rules?.createScriptURL(other), other).toThrow("registers /sw.js alone");
    }
  });

  it("registers the plain URL where there are no Trusted Types, and does nothing where there is no service worker or it refuses", async () => {
    const registered: string[] = [];
    registerWorker({ navigator: { serviceWorker: { register: async (url) => void registered.push(url) } } });
    expect(registered).toEqual(["/sw.js"]);
    expect(() => registerWorker({ navigator: {} })).not.toThrow();
    expect(() => registerWorker({ navigator: { serviceWorker: { register: () => Promise.reject(new Error("blocked")) } } })).not.toThrow();
  });
});
// biome-ignore-end lint/style/useNamingConvention: the Trusted Types API's own names.
