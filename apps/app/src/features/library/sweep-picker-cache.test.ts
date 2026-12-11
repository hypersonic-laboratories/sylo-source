// The launch sweep names the two picker folders under the app's cache, and does nothing on the web.
import { beforeEach, describe, expect, it, vi } from "vitest";

const fake = vi.hoisted(() => ({ os: "ios", opened: [] as string[], gone: [] as string[] }));
vi.mock("react-native", () => ({
  Platform: {
    get OS() {
      return fake.os;
    },
  },
}));
vi.mock("expo-file-system", () => ({
  Paths: { cache: "file:///cache" },
  Directory: class {
    readonly exists = true;
    constructor(parent: string, name: string) {
      fake.opened.push(`${parent}/${name}`);
    }
    list() {
      return [{ delete: () => void fake.gone.push("one") }];
    }
  },
}));

const { sweepPickerCache } = await import("./sweep-picker-cache");

describe("sweepPickerCache", () => {
  beforeEach(() => {
    fake.opened.length = 0;
    fake.gone.length = 0;
  });

  it("empties the document and photo picker folders on a phone", () => {
    sweepPickerCache();
    expect(fake.opened).toEqual(["file:///cache/DocumentPicker", "file:///cache/ImagePicker"]);
    expect(fake.gone).toEqual(["one", "one"]);
  });

  it("does nothing on the web", () => {
    fake.os = "web";
    sweepPickerCache();
    fake.os = "ios";
    expect(fake.opened).toEqual([]);
  });
});
