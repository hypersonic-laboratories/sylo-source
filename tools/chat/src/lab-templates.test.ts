import { describe, expect, it } from "vitest";
import { LAB_TEMPLATE_VARS, unfilledIn } from "./lab-templates.ts";

describe("the lab's templates still standing", () => {
  it("names each variable left in the words once, in the order it first appears", () => {
    expect(unfilledIn(["When is my {tag} dentist appointment?"])).toEqual(["{tag}"]);
    expect(unfilledIn(["Move my {nothing} 3pm, {tag} and {n4}", "{n4} again, and {self} {self2} {slackself} {tag}"])).toEqual([
      "{tag}",
      "{n4}",
      "{self}",
      "{self2}",
      "{slackself}",
    ]);
    expect(LAB_TEMPLATE_VARS.map((name) => unfilledIn([`a {${name}} b`]))).toEqual(LAB_TEMPLATE_VARS.map((name) => [`{${name}}`]));
  });

  it("names none once the words are filled, and takes any other braces as words", () => {
    expect(unfilledIn(["When is my L7Q2 dentist appointment?"])).toEqual([]);
    expect(unfilledIn(["{nothing} {TAG} { tag } {tag-x} {}", ""])).toEqual([]);
    expect(unfilledIn([])).toEqual([]);
  });
});
