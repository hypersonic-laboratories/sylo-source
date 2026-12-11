import { describe, expect, it } from "vitest";
import { signedInLine } from "./signin-flow.ts";

describe("the line a task reads when a sign-in succeeded", () => {
  it("names the site and tells the model to say what shows it is in, never the account's name, username or email", () => {
    expect(signedInLine("example.com")).toBe(
      "Signed in to example.com. The page as it is now (say what shows you're in, never the account's name, username or email):",
    );
  });
});
