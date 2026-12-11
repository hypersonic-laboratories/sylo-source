import { describe, expect, it } from "vitest";

import { type CameraPermission, cameraStep } from "./camera-ask.ts";

const never: CameraPermission = { granted: false, status: "undetermined", canAskAgain: true };
const allowed: CameraPermission = { granted: true, status: "granted", canAskAgain: true };
// Android after a first "Don't allow": refused, and the system still asks
const refusedOnce: CameraPermission = { granted: false, status: "denied", canAskAgain: true };
// iOS after any refusal, Android after a second one
const refused: CameraPermission = { granted: false, status: "denied", canAskAgain: false };

describe("cameraStep", () => {
  it("waits while the permission is read", () => {
    expect(cameraStep(null, "none")).toBe("asking");
  });

  it("asks a camera never asked for, and waits for the answer", () => {
    expect(cameraStep(never, "none")).toBe("ask");
    expect(cameraStep(never, "pending")).toBe("asking");
  });

  it("scans once allowed, whatever this opening asked", () => {
    for (const asks of ["none", "pending", "done"] as const) {
      expect(cameraStep(allowed, asks)).toBe("allowed");
    }
  });

  it("asks again on Android after a first refusal, rather than saying asking for ever or sending to Settings", () => {
    expect(cameraStep(refusedOnce, "none")).toBe("ask");
    expect(cameraStep(refusedOnce, "pending")).toBe("asking");
  });

  it("asks only once in an opening: refused again, or put away unanswered, it is off", () => {
    expect(cameraStep(refusedOnce, "done")).toBe("off");
  });

  it("is off once the system no longer asks", () => {
    expect(cameraStep(refused, "none")).toBe("off");
    expect(cameraStep(refused, "done")).toBe("off");
  });
});
