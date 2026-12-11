import { describe, expect, it } from "vitest";
import { page } from "./fake-web-page.ts";
import { writeTextOnWeb } from "./web-clipboard.ts";

describe("the web clipboard write says whether the text landed", () => {
  it("is true when the async Clipboard API takes it, and does not reach for the selection copy", async () => {
    const { env, log, state } = page({ api: "takes" });
    expect(await writeTextOnWeb("hello", env)).toBe(true);
    expect(state.clipboard).toBe("hello");
    expect(log).toEqual(["writeText"]);
  });

  it("is false when writeText is refused and the selection copy answers false without throwing", async () => {
    const { env, log, state } = page({ api: "refuses", copy: "refuses" });
    expect(await writeTextOnWeb("hello", env)).toBe(false);
    expect(log).toEqual(["writeText", "execCommand"]);
    expect(state.clipboard).toBe("");
  });

  it("is true when writeText is refused but the selection copy lands it, and leaves the page as it was", async () => {
    const { env, state } = page({ api: "refuses", copy: "takes" });
    expect(await writeTextOnWeb("hello", env)).toBe(true);
    expect(state.clipboard).toBe("hello");
    expect(state.appended).toBe(1);
    expect(state.removed).toBe(1);
    expect(state.focused).toBe(1);
  });

  it("is false when the selection copy throws, and still takes its field away and gives focus back", async () => {
    const { env, state } = page({ api: "refuses", copy: "throws" });
    expect(await writeTextOnWeb("hello", env)).toBe(false);
    expect(state.removed).toBe(1);
    expect(state.focused).toBe(1);
  });

  it("falls back when there is no async Clipboard API, and is false if that refuses too", async () => {
    expect(await writeTextOnWeb("hello", page({ api: "absent", copy: "takes" }).env)).toBe(true);
    expect(await writeTextOnWeb("hello", page({ api: "absent", copy: "refuses" }).env)).toBe(false);
  });
});
