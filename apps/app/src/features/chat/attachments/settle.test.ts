import { errorCode } from "@sylo/diagnostics/error-event";
import { describe, expect, it, vi } from "vitest";

import { failedFileWords, failedPhotoWords, failedWords, settle } from "./settle";

const deps = () => ({ take: vi.fn(), say: vi.fn(), report: vi.fn() });

describe("settle", () => {
  it("stages what the picker gave back and says nothing", async () => {
    const d = deps();
    const result = { picked: [] };
    await settle(Promise.resolve(result), "photos", d);
    expect(d.take).toHaveBeenCalledWith(result);
    expect(d.say).not.toHaveBeenCalled();
    expect(d.report).not.toHaveBeenCalled();
  });

  it("reports a picker that fails and says so once, whichever road it was on", async () => {
    for (const kind of ["camera", "photos", "files"] as const) {
      const d = deps();
      const failure = Object.assign(new Error("Failed to write a file"), { code: "ERR_FAILED_TO_WRITE_FILE" });
      await settle(Promise.reject(failure), kind, d);
      expect(d.take).not.toHaveBeenCalled();
      expect(d.report).toHaveBeenCalledExactlyOnceWith(failure, kind);
      expect(d.say).toHaveBeenCalledExactlyOnceWith(failedWords(kind));
    }
  });

  it("hands the report a native picker error whose code the tracker's tag can carry", async () => {
    const d = deps();
    // a native picker's rejection reaches JS as an Error carrying its code (expo's CodedError)
    const native = Object.assign(new Error("Failed to write a file"), { name: "CodedError", code: "ERR_FAILED_TO_WRITE_FILE" });
    await settle(Promise.reject(native), "photos", d);
    expect(errorCode(d.report.mock.calls[0]?.[0])).toBe("ERR_FAILED_TO_WRITE_FILE");
  });

  it("treats a pick that cannot be staged the same as a pick that failed, where it used to be an unhandled rejection", async () => {
    const d = deps();
    const broken = new Error("staging");
    d.take.mockImplementation(() => {
      throw broken;
    });
    await expect(settle(Promise.resolve({ picked: [] }), "photos", d)).resolves.toBeUndefined();
    expect(d.report).toHaveBeenCalledExactlyOnceWith(broken, "photos");
    expect(d.say).toHaveBeenCalledExactlyOnceWith(failedPhotoWords());
  });

  it("points a failed photo or camera at Files, and a failed file at nothing it cannot offer", () => {
    expect(failedWords("photos")).toBe(failedPhotoWords());
    expect(failedWords("camera")).toBe(failedPhotoWords());
    expect(failedWords("files")).toBe(failedFileWords());
    for (const words of [failedFileWords(), failedPhotoWords()]) expect(words).not.toMatch(/agent|assistant|bot|—/iu);
  });
});
