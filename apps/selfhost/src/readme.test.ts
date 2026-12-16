// The README's hardened run line and the caps trial name one set of capabilities: the trial tries exactly what a person is told to run.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { LEAST_CAPS } from "./trials.ts";

const README = readFileSync(new URL("../README.md", import.meta.url), "utf8");

describe("the README's capabilities", () => {
  it("gives the hardened run line exactly the set the caps trial starts and stops the image with", () => {
    const line = README.split("\n").find((text) => text.includes("--cap-drop=ALL")) ?? "";
    expect(line.match(/--cap-(?:drop|add)=[A-Z_]+/g)).toEqual(LEAST_CAPS);
    expect(README.split("\n").filter((text) => text.includes("--cap-drop"))).toHaveLength(1);
  });
});
