// The username a login fill typed (the browser-box spec, rule 81): wiped from every result as `your account`, an address whole and escaped, anything else as a whole word.
import { afterEach, describe, expect, it } from "vitest";
import { filledValues } from "./wipe.ts";

afterEach(() => {
  filledValues.forget();
});

describe("the username a fill typed", () => {
  it("wipes an address whole and in its %40 form, in any case, as `your account`", () => {
    filledValues.addAccount("Ana.Lopez@Example.com");
    expect(filledValues.wipe("Signed in as ana.lopez@example.com")).toBe("Signed in as your account");
    expect(filledValues.wipe("?email=ANA.LOPEZ%40EXAMPLE.COM&x=1")).toBe("?email=your account&x=1");
    expect(filledValues.wipe("ana.lopez@example.org stays")).toBe("ana.lopez@example.org stays");
  });

  it("wipes a handle as a whole word only, in any case, its white space read as any white space", () => {
    filledValues.addAccount("jack");
    expect(filledValues.wipe("Hello Jack, jack's and (JACK) but not jackets or jacket9")).toBe(
      "Hello your account, your account's and (your account) but not jackets or jacket9",
    );
    filledValues.addAccount("Ana  Lopez");
    expect(filledValues.wipe("by ana\n lopez.")).toBe("by your account.");
  });

  it("wipes a handle with characters a pattern would read", () => {
    filledValues.addAccount("a.b+c(d)");
    expect(filledValues.wipe("user a.b+c(d) and axb+c(d)")).toBe("user your account and axb+c(d)");
  });

  it("takes nothing under 4 code points, and counts code points, not units", () => {
    filledValues.addAccount("abc");
    expect(filledValues.wipe("abc")).toBe("abc");
    filledValues.addAccount("𝔞𝔟𝔠𝔡");
    expect(filledValues.wipe("x 𝔞𝔟𝔠𝔡 y")).toBe("x your account y");
  });

  it("is gone once the box forgets", () => {
    filledValues.addAccount("ana@example.com");
    filledValues.forget();
    expect(filledValues.wipe("ana@example.com")).toBe("ana@example.com");
  });

  it("leaves a password's wipe as it was, and wipes both from one text", () => {
    filledValues.add("hunter22");
    filledValues.addAccount("ana@example.com");
    expect(filledValues.wipe("ana@example.com hunter22")).toBe("your account [secret]");
  });
});
