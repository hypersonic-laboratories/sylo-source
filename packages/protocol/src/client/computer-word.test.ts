// The one source of the word for a person's computer: a Mac, a PC or a computer, and words written for a Mac said for each.
import { describe, expect, it } from "vitest";
import { computersWord, computerWord, forComputer, pcListsNoOp } from "./frames.ts";

describe("the word for a computer", () => {
  it("is a Mac for macOS and for no platform, a PC for Windows, and a computer for Linux or any other", () => {
    expect(computerWord("macos")).toBe("Mac");
    expect(computerWord(undefined)).toBe("Mac");
    expect(computerWord("windows")).toBe("PC");
    expect(computerWord("linux")).toBe("computer");
  });

  it("is the one kind's for several of a kind, a computer for kinds that differ, and a Mac for none", () => {
    expect(computersWord(["macos", undefined])).toBe("Mac");
    expect(computersWord(["windows", "windows"])).toBe("PC");
    expect(computersWord(["linux"])).toBe("computer");
    expect(computersWord(["macos", "windows"])).toBe("computer");
    expect(computersWord([])).toBe("Mac");
  });
});

describe("words written for a Mac", () => {
  const text = "Their Mac's screen is locked. The person's Macs are away, on the MacBook and the iMac, and macOS says so.";

  it("read byte for byte as written on a Mac", () => {
    expect(forComputer(text, "Mac")).toBe(text);
  });

  it("name a PC or a computer in each whole Mac and Macs, and leave every other word whole", () => {
    expect(forComputer(text, "PC")).toBe("Their PC's screen is locked. The person's PCs are away, on the MacBook and the iMac, and macOS says so.");
    expect(forComputer(text, "computer")).toBe(
      "Their computer's screen is locked. The person's computers are away, on the MacBook and the iMac, and macOS says so.",
    );
  });
});

describe("a PC that lists no op", () => {
  it("is a PC online with an empty list, and never a Mac, a PC that lists one, or a computer whose ops aren't known", () => {
    expect(pcListsNoOp("windows", [])).toBe(true);
    expect(pcListsNoOp("windows", new Set<string>())).toBe(true);
    expect(pcListsNoOp("windows", ["look"])).toBe(false);
    expect(pcListsNoOp("macos", [])).toBe(false);
    expect(pcListsNoOp("linux", [])).toBe(false);
    expect(pcListsNoOp("windows", undefined)).toBe(false);
  });
});
