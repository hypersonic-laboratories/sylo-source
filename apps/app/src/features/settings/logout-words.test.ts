import { describe, expect, it } from "vitest";

import { logOutLine } from "./logout-words";

describe("what Log out says", () => {
  it("says the person comes back with their email, never a passkey, whoever the device is", () => {
    for (const keeps of [true, false]) {
      const line = logOutLine("this Mac", keeps);
      expect(line).toMatch(/sign in with your email/);
      expect(line).not.toMatch(/passkey|password|pod/i);
    }
  });

  it("promises the keys stay only where a device holds its own", () => {
    expect(logOutLine("this Mac", true)).toMatch(/your keys stay on this Mac/);
    expect(logOutLine("this browser", false)).not.toMatch(/keys/);
  });
});
