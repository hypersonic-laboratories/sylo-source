import { describe, expect, test } from "vitest";

import { codeInputProps } from "./codeInput";

describe("codeInputProps", () => {
  test("offers a code of a server of the person's own nothing to fill in, on any platform, and a letter keyboard in capitals", () => {
    for (const os of ["ios", "android", "web"]) {
      const props = codeInputProps("letters", os);
      expect(props).toEqual({
        keyboardType: "default",
        inputMode: "text",
        autoCapitalize: "characters",
        textContentType: "none",
        autoComplete: "off",
        importantForAutofill: "no",
      });
      expect(JSON.stringify(props)).not.toMatch(/one-time|oneTime|otp|numeric|number/i);
    }
  });

  test("keeps the number pad and the one-time code's autofill for digits", () => {
    expect(codeInputProps("digits", "ios")).toMatchObject({ keyboardType: "number-pad", textContentType: "oneTimeCode", autoComplete: "one-time-code" });
    expect(codeInputProps("digits", "android")).toMatchObject({ autoComplete: "sms-otp", importantForAutofill: "yes" });
    expect(codeInputProps("digits", "web")).toMatchObject({ inputMode: "numeric", autoComplete: "one-time-code" });
  });
});
