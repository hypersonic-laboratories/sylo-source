import { describe, expect, it } from "vitest";

import { heldNote, startGate } from "./gate";

describe("startGate", () => {
  it("turns Start off, with the way on, when the connection is open and did not settle history_import", () => {
    expect(startGate(true, "no")).toEqual({ disabled: true, note: "Update your Sylo to import a full history" });
    expect(heldNote()).toBe("Update your Sylo to import a full history");
  });

  it("leaves Start to the rest of the screen when the cap is settled, or when there is no open connection to ask yet", () => {
    expect(startGate(true, "yes")).toEqual({ disabled: false });
    expect(startGate(true, "unknown")).toEqual({ disabled: false });
    expect(startGate(false, "yes")).toEqual({ disabled: true });
    expect(startGate(false, "unknown")).toEqual({ disabled: true });
  });
});
