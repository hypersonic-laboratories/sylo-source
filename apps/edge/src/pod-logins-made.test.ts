import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { PodLogins } from "./pod-logins.ts";

describe("PodLogins.hasMade", { timeout: 30_000 }, () => {
  it("is true for a registrable domain a login your Sylo made is filed under, and false for another, and once a device's own copy replaced it", async () => {
    const stub = env.SYLO.get(env.SYLO.idFromName("pod-logins-has-made"));
    await runInDurableObject(stub, (_instance, state) => {
      const logins = new PodLogins(state.storage.sql);
      expect(logins.hasMade("example.com")).toBe(false);
      logins.keepMade({ item: "made-1", version: 1, epoch: 1, domains: ["example.com"], sealed: new Uint8Array([1, 2, 3]) });
      expect(logins.hasMade("example.com")).toBe(true);
      expect(logins.hasMade("example.net")).toBe(false);
      // a copy a device put (not made) filed under a domain is not "made"
      logins.put({ type: "pod_login_put", item: "put-1", version: 3, epoch: 1, domains: ["example.org"], sealed: "AQID" } as never);
      expect(logins.hasMade("example.org")).toBe(false);
      logins.put({ type: "pod_login_put", item: "made-1", version: 1, epoch: 1, domains: ["example.com"], sealed: "AQID" } as never);
      expect(logins.hasMade("example.com")).toBe(false);
    });
  });
});
