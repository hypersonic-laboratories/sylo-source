import { describe, expect, it } from "vitest";

import { keysAsk } from "./ask";

describe("keysAsk", () => {
  it("settles an earlier ask when a second comes, and the last when the sheet closes", async () => {
    const { wait, settle } = keysAsk();
    let first = false;
    let second = false;
    const a = wait().then(() => (first = true));
    await Promise.resolve();
    expect(first).toBe(false);
    const b = wait().then(() => (second = true));
    await a;
    expect(first).toBe(true);
    expect(second).toBe(false);
    settle();
    await b;
    expect(second).toBe(true);
  });
});
