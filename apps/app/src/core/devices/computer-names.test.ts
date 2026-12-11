// What a computer is called is one thing everywhere: the label of the device record that runs on it, else what the computer says of itself.
import { describe, expect, it } from "vitest";

import { computerNames, nameOfComputer } from "./computer-names.ts";

describe("what the person calls their computers", () => {
  it("is each device record's label, by the computer it says it runs on", () => {
    const names = computerNames([{ machine: "m1", label: "Cody MacBook" }, { machine: "m2", label: "Studio" }, { label: "Pixel 9 on Android 17" }]);
    expect([...names]).toEqual([
      ["m1", "Cody MacBook"],
      ["m2", "Studio"],
    ]);
  });

  it("leaves out what the desktop app calls itself, which no one chose: the Mac's own name is better", () => {
    for (const label of ["Sylo on Mac", "Sylo on Windows", "Sylo on Linux"]) {
      expect(computerNames([{ machine: "m1", label }]).size, label).toBe(0);
    }
    expect(computerNames([{ machine: "m1", label: "" }]).size).toBe(0);
    expect(computerNames([{ machine: "m1" }]).size).toBe(0);
  });

  it("is the first device that says a machine, so two never fight over a name", () => {
    expect(
      computerNames([
        { machine: "m1", label: "Cody MacBook" },
        { machine: "m1", label: "Other" },
      ]).get("m1"),
    ).toBe("Cody MacBook");
  });

  it("outranks what a Mac says of itself, which is what the rename was written to change", () => {
    const names = computerNames([{ machine: "m1", label: "Cody MacBook" }]);
    expect(nameOfComputer("m1", "Jack's MacBook Pro", names)).toBe("Cody MacBook");
    // a computer no record names, or that says no machine, keeps the name it gives
    expect(nameOfComputer("m9", "Jack's MacBook Pro", names)).toBe("Jack's MacBook Pro");
    expect(nameOfComputer(undefined, "Jack's MacBook Pro", names)).toBe("Jack's MacBook Pro");
    expect(nameOfComputer("m1", undefined, undefined)).toBeUndefined();
  });
});
