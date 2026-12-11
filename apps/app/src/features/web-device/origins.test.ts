import { PRODUCTION_KEY_PAGE, STAGING_KEY_PAGE } from "@sylo/protocol/deployments";
import { describe, expect, it } from "vitest";
import { KEY_PAGE_PRODUCTION, KEY_PAGE_STAGING, keyPageOrigin } from "./origins.ts";
import { readSource } from "./source-files.ts";

describe("keyPageOrigin", () => {
  it("is fixed for staging and production and read from the build for a local one", () => {
    expect(keyPageOrigin({ env: "staging" })).toBe(KEY_PAGE_STAGING);
    expect(keyPageOrigin({ env: "staging", keyPage: "https://evil.example" })).toBe(KEY_PAGE_STAGING);
    expect(keyPageOrigin({ env: "production" })).toBe(KEY_PAGE_PRODUCTION);
    expect(keyPageOrigin({ env: "local", keyPage: "http://localhost:8788" })).toBe("http://localhost:8788");
    expect(keyPageOrigin({ keyPage: "http://localhost:8788" })).toBe("http://localhost:8788");
  });

  it("names no key page for a build that gives none, or an address that is not an origin", () => {
    expect(keyPageOrigin({ env: "local" })).toBeUndefined();
    expect(keyPageOrigin({ env: "local", keyPage: "http://example.com" })).toBeUndefined();
    expect(keyPageOrigin({ env: "local", keyPage: "https://keys.example/path" })).toBeUndefined();
    expect(keyPageOrigin({ env: "local", keyPage: "https://localhost:1/#x" })).toBeUndefined();
    expect(keyPageOrigin({ env: "other" })).toBeUndefined();
  });

  // origins_match_key_page_config
  it("mirrors the key page's own configuration", () => {
    const config = readSource("../../../../keys/src/config.ts", import.meta.url);
    const named = (environment: string) => new RegExp(`${environment}: \\{\\s*keyPage: ([A-Z_]+),`).exec(config)?.[1];
    expect(named("production")).toBe("PRODUCTION_KEY_PAGE");
    expect(named("staging")).toBe("STAGING_KEY_PAGE");
    expect([KEY_PAGE_PRODUCTION, KEY_PAGE_STAGING]).toEqual([PRODUCTION_KEY_PAGE, STAGING_KEY_PAGE]);
  });
});
