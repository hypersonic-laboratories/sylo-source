// A pasted secret (an API key) is masked and left alone by autofill and password managers; the field says so in every way each platform reads.
import { describe, expect, it } from "vitest";
import { secretField } from "./secret-field.ts";

describe("secretField", () => {
  it("stays masked and takes no capitals, correction or spell check", () => {
    for (const os of ["android", "ios", "web"]) {
      expect(secretField(os)).toMatchObject({ secureTextEntry: true, autoCapitalize: "none", autoCorrect: false, spellCheck: false });
    }
  });

  it("tells Android's autofill, and iOS's keychain, that it is no login", () => {
    expect(secretField("android")).toMatchObject({ importantForAutofill: "no", autoComplete: "off", textContentType: "none" });
    expect(secretField("ios")).toMatchObject({ autoComplete: "off", textContentType: "none" });
  });

  it("takes Android's Send action, the one return key the system's autofill skips, and leaves the other platforms' return key to the screen", () => {
    expect(secretField("android")).toMatchObject({ returnKeyType: "send" });
    expect(secretField("ios")).not.toHaveProperty("returnKeyType");
    expect(secretField("web")).not.toHaveProperty("returnKeyType");
  });

  it("opts the web out of the password managers, which only the web reads", () => {
    expect(secretField("web")).toMatchObject({
      autoComplete: "off",
      dataSet: { "1pIgnore": "true", lpignore: "true", bwignore: "true", formType: "other" },
    });
    expect(secretField("android")).not.toHaveProperty("dataSet");
    expect(secretField("ios")).not.toHaveProperty("dataSet");
  });
});
