import { describe, expect, it } from "vitest";
import { page } from "../../../../core/platform/fake-web-page.ts";
import { writeTextOnWeb } from "../../../../core/platform/web-clipboard.ts";
import { clearCopyNote, confirmCopy, deliverCopy, useCopyNote } from "./copied.ts";

describe("what the person sees when the page copies and the device refuses", () => {
  it("says Tap to copy (never Copied) over a refused write, then writes inside the person's own tap", async () => {
    clearCopyNote();
    // the browser lets a write through only while a tap is under way
    const { env, state, log } = page({ api: "needs-tap", copy: "refuses" });
    const write = (text: string) => writeTextOnWeb(text, env);

    await deliverCopy({ text: "ad4c84 f3e030 falcon" }, write);
    expect(useCopyNote.getState().note).toBe("ready");
    expect(state.clipboard).toBe("");

    state.tapping = true;
    log.length = 0;
    const tap = confirmCopy(write);
    // the write began before anything was awaited: it is inside the tap
    expect(log).toEqual(["writeText"]);
    await tap;
    state.tapping = false;
    expect(state.clipboard).toBe("ad4c84 f3e030 falcon");
    expect(useCopyNote.getState().note).toBe("copied");
    clearCopyNote();
  });

  it("never says Copied when both ways of writing refuse", async () => {
    clearCopyNote();
    const { env } = page({ api: "refuses", copy: "refuses" });
    await deliverCopy({ text: "secret words" }, (text) => writeTextOnWeb(text, env));
    expect(useCopyNote.getState().note).toBe("ready");
    clearCopyNote();
  });
});
