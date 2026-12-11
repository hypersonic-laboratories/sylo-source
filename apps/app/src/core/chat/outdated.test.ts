import { describe, expect, it } from "vitest";

import { onOutdated, tellOutdated } from "./outdated.ts";

describe("the chat's refusal as too old", () => {
  it("is heard by each listener until it stops", () => {
    let heard = 0;
    const stop = onOutdated(() => heard++);
    tellOutdated();
    tellOutdated();
    stop();
    tellOutdated();
    expect(heard).toBe(2);
  });
});
