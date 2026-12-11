import { describe, expect, it } from "vitest";
import { fitsBoxArg } from "./ops.ts";

describe("what a tab may be sent to", () => {
  it.each([
    "https://example.com/",
    "https://example.com:8443/a?b=c#d",
    "http://localhost:3000/",
    "http://localhost:3334/oauth/callback?code=abc&state=s",
    "http://localhost",
    "http://127.0.0.1:53682/",
    "http://[::1]:3000/",
  ])("takes %s", (address) => {
    for (const op of ["open", "tabs_new", "window_new"]) {
      expect(fitsBoxArg(op, "url", address), op).toBe(true);
    }
  });

  it.each([
    "http://example.com/",
    "http://localhost.example.com:3000/",
    "http://localhost@example.com/",
    "http://user@localhost:3000/",
    "http://127.0.0.1.example.com/",
    "http://127.0.0.2:3000/",
    "http://0.0.0.0:3000/",
    "http://169.254.169.254/",
    "http://10.0.0.1:3000/",
    "http://[::2]:3000/",
    "http://localhost:0/",
    "http://localhost:70000/",
    "ftp://localhost:3000/",
    "file:///etc/passwd",
    "localhost:3000",
  ])("refuses %s", (address) => {
    for (const op of ["open", "tabs_new", "window_new"]) {
      expect(fitsBoxArg(op, "url", address), op).toBe(false);
    }
  });

  it("is longer than no address may be", () => {
    expect(fitsBoxArg("open", "url", `http://localhost:3000/${"a".repeat(2048)}`)).toBe(false);
  });
});

describe("what a read may read", () => {
  it("is a page of the web, never one of the box's own by http", () => {
    expect(fitsBoxArg("read", "url", "https://example.com/")).toBe(true);
    for (const address of ["http://localhost:3000/", "http://127.0.0.1:3000/", "http://[::1]:3000/"]) {
      expect(fitsBoxArg("read", "url", address), address).toBe(false);
    }
  });
});
