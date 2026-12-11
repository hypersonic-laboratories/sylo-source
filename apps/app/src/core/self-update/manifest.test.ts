import { describe, expect, it } from "vitest";
import { CHECK_EVERY_MS, checkDue, checkFailure, formatSize, isNewer, manifestAddress, originOf, parseManifest, versionCodeOf } from "./manifest.ts";

const ADDRESS = "https://m.example.com/update";
const good = {
  versionCode: 14,
  versionName: "1.0.0",
  url: "/dl-abc123/sylo-dev-14.apk",
  sha256: "a".repeat(64),
  size: 94371840,
  commit: "e1e158e1",
  publishedAt: "2026-10-19T08:00:00Z",
};

describe("parseManifest", () => {
  it("reads a published manifest, naming the file on the manifest's own host", () => {
    expect(parseManifest(good, ADDRESS)).toEqual({
      versionCode: 14,
      versionName: "1.0.0",
      url: "https://m.example.com/dl-abc123/sylo-dev-14.apk",
      sha256: "a".repeat(64),
      size: 94371840,
      commit: "e1e158e1",
      publishedAt: "2026-10-19T08:00:00Z",
    });
  });

  it("keeps the manifest's scheme and port, which a local test server needs", () => {
    expect(parseManifest(good, "http://10.0.2.2:8123/update")?.url).toBe("http://10.0.2.2:8123/dl-abc123/sylo-dev-14.apk");
  });

  it.each([
    ["not an object", "x"],
    ["null", null],
    ["no versionCode", { ...good, versionCode: undefined }],
    ["a fractional versionCode", { ...good, versionCode: 1.5 }],
    ["a zero versionCode", { ...good, versionCode: 0 }],
    ["an empty versionName", { ...good, versionName: " " }],
    ["a url on another host", { ...good, url: "https://evil.example/x.apk" }],
    ["a url that is not an apk", { ...good, url: "/dl-abc123/latest.html" }],
    ["a url that climbs out", { ...good, url: "/dl-abc123/../x.apk" }],
    ["a url with a query", { ...good, url: "/dl-abc123/x.apk?x=1" }],
    ["an upper-case digest", { ...good, sha256: "A".repeat(64) }],
    ["a short digest", { ...good, sha256: "abc" }],
    ["a zero size", { ...good, size: 0 }],
    ["a size that is not a number", { ...good, size: "big" }],
  ])("refuses %s", (_, raw) => {
    expect(parseManifest(raw, ADDRESS)).toBeNull();
  });

  it("refuses any manifest fetched from an address that is not http(s)", () => {
    expect(parseManifest(good, "file:///update")).toBeNull();
  });

  it("leaves out an empty commit and date", () => {
    const m = parseManifest({ ...good, commit: "", publishedAt: 5 }, ADDRESS);
    expect(m).not.toHaveProperty("commit");
    expect(m).not.toHaveProperty("publishedAt");
  });
});

describe("isNewer", () => {
  const m = parseManifest(good, ADDRESS);
  it("is newer only for a strictly higher versionCode", () => {
    expect(isNewer(m, 13)).toBe(true);
    expect(isNewer(m, 14)).toBe(false);
    expect(isNewer(m, 15)).toBe(false);
  });
  it("is never newer without a manifest or a known build", () => {
    expect(isNewer(null, 1)).toBe(false);
    expect(isNewer(m, null)).toBe(false);
  });
});

describe("checkDue", () => {
  it("is due when never checked, after ten minutes, or when the clock went back", () => {
    expect(checkDue(undefined, 1000)).toBe(true);
    expect(checkDue(1000, 1000 + CHECK_EVERY_MS)).toBe(true);
    expect(checkDue(5000, 1000)).toBe(true);
  });
  it("is not due sooner", () => {
    expect(checkDue(1000, 1000 + CHECK_EVERY_MS - 1)).toBe(false);
  });
});

describe("versionCodeOf", () => {
  it("reads a numeric build and nothing else", () => {
    expect(versionCodeOf("13")).toBe(13);
    expect(versionCodeOf("1.0")).toBeNull();
    expect(versionCodeOf(null)).toBeNull();
    expect(versionCodeOf("")).toBeNull();
  });
});

describe("checkFailure", () => {
  it("treats a 404 as nothing published", () => {
    expect(checkFailure(Object.assign(new Error("x"), { status: 404 }))).toBeNull();
  });
  it("says why in lower case, and never leaves it empty", () => {
    expect(checkFailure(new Error("The preview didn't answer in time."))).toBe("the preview didn't answer in time.");
    expect(checkFailure("nope")).toBe("something went wrong.");
  });
});

describe("manifestAddress", () => {
  it("takes the address Metro's environment names", () => {
    expect(manifestAddress("http://10.0.2.2:8123/update", "https://other.example/index.bundle")).toBe("http://10.0.2.2:8123/update");
  });
  it("otherwise looks on the https host that served the JavaScript, the preview's tunnel", () => {
    expect(manifestAddress(undefined, "https://m.example.com/index.bundle")).toBe("https://m.example.com/update");
  });
  it("has none for a local or unknown bundle, nor a setting that is not an address", () => {
    expect(manifestAddress(undefined, "http://192.0.2.4:19082/index.bundle")).toBeNull();
    expect(manifestAddress(undefined, null)).toBeNull();
    expect(manifestAddress("nonsense", null)).toBeNull();
  });
});

describe("originOf and formatSize", () => {
  it("reads the scheme and host", () => {
    expect(originOf("https://m.example.com:8443/update?x=1")).toBe("https://m.example.com:8443");
    expect(originOf("ftp://x")).toBeNull();
  });
  it("says megabytes, or kilobytes under one", () => {
    expect(formatSize(94371840)).toBe("90 MB");
    expect(formatSize(2048)).toBe("2 KB");
  });
});
