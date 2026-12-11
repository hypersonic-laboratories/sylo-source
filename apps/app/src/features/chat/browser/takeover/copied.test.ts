import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearCopyNote, confirmCopy, deliverCopy, NOTE_MS, useCopyNote } from "./copied.ts";

describe("what the page copied, on its way to this device's clipboard", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    clearCopyNote();
  });
  afterEach(() => {
    clearCopyNote();
    vi.useRealTimers();
  });

  it("writes the text and says Copied for a moment when the device takes it", async () => {
    const writes: string[] = [];
    await deliverCopy({ text: "sk-fixture-1234" }, async (text) => {
      writes.push(text);
      return true;
    });
    expect(writes).toEqual(["sk-fixture-1234"]);
    expect(useCopyNote.getState().note).toBe("copied");
    vi.advanceTimersByTime(NOTE_MS.copied);
    expect(useCopyNote.getState().note).toBeUndefined();
  });

  it("holds the text for the person's tap when the device refuses it (a web page needs a tap), writes it then, and forgets it after", async () => {
    const writes: string[] = [];
    let allowed = false;
    const write = async (text: string) => {
      if (!allowed) return false;
      writes.push(text);
      return true;
    };
    await deliverCopy({ text: "sk-fixture-1234" }, write);
    expect(useCopyNote.getState().note).toBe("ready");
    expect(writes).toEqual([]);
    allowed = true;
    await confirmCopy(write);
    expect(writes).toEqual(["sk-fixture-1234"]);
    expect(useCopyNote.getState().note).toBe("copied");
    // nothing is left to write twice
    await confirmCopy(write);
    expect(writes).toEqual(["sk-fixture-1234"]);
  });

  it("lets go of a text nobody tapped for, and of the one a throwing device refused", async () => {
    const write = vi.fn(async () => {
      throw new Error("denied");
    });
    await deliverCopy({ text: "waiting" }, write);
    expect(useCopyNote.getState().note).toBe("ready");
    vi.advanceTimersByTime(NOTE_MS.ready);
    expect(useCopyNote.getState().note).toBeUndefined();
    await confirmCopy(async () => true);
    expect(useCopyNote.getState().note).toBeUndefined();
  });

  it("does not bring a text or a word back when the hold ended while the device was still writing", async () => {
    let finish: (written: boolean) => void = () => undefined;
    const slow = new Promise<boolean>((resolve) => {
      finish = resolve;
    });
    const delivered = deliverCopy({ text: "late" }, () => slow);
    clearCopyNote();
    finish(false);
    await delivered;
    expect(useCopyNote.getState().note).toBeUndefined();
    await confirmCopy(async () => true);
    expect(useCopyNote.getState().note).toBeUndefined();
  });

  it("says a text was too long without holding or writing any of it", async () => {
    const write = vi.fn(async () => true);
    await deliverCopy({ tooLong: true }, write);
    expect(write).not.toHaveBeenCalled();
    expect(useCopyNote.getState().note).toBe("long");
    await confirmCopy(write);
    expect(write).not.toHaveBeenCalled();
  });
});
