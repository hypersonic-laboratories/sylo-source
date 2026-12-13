// The process's inbox and where the session runs it (session/owner.ts): heard from the install's body, which outlives a sign-out, and each account
// attached in the account's body, whose every effect cleanup runs at sign-out before the next account exists.
import { describe, expect, it } from "vitest";
import { filePathOf } from "../../../../test-support/file-path.ts";
import type { BillingApi } from "../billing-api.ts";
import { appleDeps, appleInbox } from "./live.ts";

const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: string, encoding: "utf8"): string };
const read = (path: string) => fs.readFileSync(filePathOf(new URL(path, import.meta.url)), "utf8");

describe("the session's inbox", () => {
  const owner = read("../../../session/owner.ts");
  const install = owner.slice(owner.indexOf("function installBody("), owner.indexOf("function accountBody("));
  const account = owner.slice(owner.indexOf("function accountBody("));

  it("is started once per process in the install's body, and each account is attached in its own body, with its billing", () => {
    expect(install).toContain("useEffect(() => appleInbox.start(), []);");
    expect(install).toContain("useEffect(() => postOnReturn(appPresence, appleInbox), []);");
    expect(install).not.toContain("appleInbox.attach(");
    // the effect's cleanup is the detach: it runs as the account's body is thrown away at sign-out
    expect(account).toContain("useEffect(() => (billing === undefined ? undefined : appleInbox.attach(billing)), [billing]);");
    expect(account).not.toContain("appleInbox.start(");
  });

  it("gives the flows the session's own billing, so a Restore reads the token of the account attached", () => {
    const api = { state: () => Promise.reject(new Error("unused")) } as unknown as BillingApi;
    const deps = appleDeps(api);
    expect(deps.api).toBe(api);
    expect(deps.inbox).toBe(appleInbox);
    // a test in Node has no application id, and so no products of its own
    expect(deps.ids).toEqual([]);
  });

  it("has no App Store off the iPhone: the platform's purchases there are the null ones", async () => {
    expect(await appleDeps({} as BillingApi).purchases.available()).toBe(false);
  });
});
