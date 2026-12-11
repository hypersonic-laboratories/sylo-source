// The permission read from expo-notifications: Android 13 and later answer `denied` for a phone never asked, which the core must see as
// `undetermined` for the system's prompt ever to show; a phone that was asked and said no stays denied.
import { describe, expect, it } from "vitest";
import { permissionRead } from "./push-permission.ts";

describe("permissionRead", () => {
  it("reads an Android phone never asked (denied, can ask again) as undetermined", () => {
    expect(permissionRead({ status: "denied", canAskAgain: true }, "android", false)).toBe("undetermined");
  });

  it("reads one the prompt was shown to, and which said no, as denied, whether or not the system would show it again", () => {
    expect(permissionRead({ status: "denied", canAskAgain: true }, "android", true)).toBe("denied");
    expect(permissionRead({ status: "denied", canAskAgain: false }, "android", false)).toBe("denied");
  });

  it("keeps allowed, and undetermined, as the module says", () => {
    expect(permissionRead({ status: "granted", canAskAgain: true }, "android", false)).toBe("granted");
    expect(permissionRead({ status: "granted", canAskAgain: true }, "ios", true)).toBe("granted");
    expect(permissionRead({ status: "undetermined", canAskAgain: true }, "ios", false)).toBe("undetermined");
  });

  it("takes iOS's denied at its word: a refusal there is final", () => {
    expect(permissionRead({ status: "denied", canAskAgain: true }, "ios", false)).toBe("denied");
  });
});
