import { ALL_COMMAND_CAPS } from "@sylo/cli/catalog";
import { describe, expect, test } from "vitest";
import { capsOffered } from "./offered.ts";

describe("the capabilities a turn carries", () => {
  test("music is dropped where the place has no maker, and every other capability stays", () => {
    expect([...capsOffered(false)].sort()).toEqual([...ALL_COMMAND_CAPS].filter((cap) => cap !== "music").sort());
  });

  test("music stays where the place has a maker", () => {
    expect([...capsOffered(true)].sort()).toEqual([...ALL_COMMAND_CAPS].sort());
  });
});
