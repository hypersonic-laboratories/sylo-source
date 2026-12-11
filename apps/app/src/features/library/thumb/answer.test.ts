// The only thing the app takes from the thumbnailer's document: one small JPEG address, in answer to the job it was given.
import { describe, expect, it } from "vitest";

import { isThumbUri, THUMB_URI_MAX, thumbAnswer } from "./answer";

const URI = "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQ==";

describe("thumbAnswer", () => {
  it("takes the picture the job's own answer holds, as the native bridge sends it (a string) or the web frame (an object)", () => {
    expect(thumbAnswer(JSON.stringify({ id: "a", ok: true, uri: URI }), "a")).toEqual({ uri: URI });
    expect(thumbAnswer({ id: "a", ok: true, uri: URI }, "a")).toEqual({ uri: URI });
  });
  it("takes a page that could not be drawn as 'not drawn'", () => {
    expect(thumbAnswer({ id: "a", ok: false, why: "canvas" }, "a")).toEqual({ uri: undefined });
  });
  it("drops another job's answer, a message that is not JSON, and a shape that is not an answer", () => {
    expect(thumbAnswer({ id: "b", ok: true, uri: URI }, "a")).toBeNull();
    expect(thumbAnswer("not json", "a")).toBeNull();
    expect(thumbAnswer(null, "a")).toBeNull();
    expect(thumbAnswer(7, "a")).toBeNull();
    expect(thumbAnswer({ ready: true }, "a")).toBeNull();
  });
  it("takes no address a page's markup could have made: only a small JPEG as base64", () => {
    expect(isThumbUri(URI)).toBe(true);
    for (const bad of [
      "https://evil.test/x.jpg",
      "data:text/html;base64,PHNjcmlwdD4=",
      "data:image/svg+xml;base64,PHN2Zz4=",
      "javascript:alert(1)",
      'data:image/jpeg;base64,AA" onerror="x',
      `${URI}${"A".repeat(THUMB_URI_MAX)}`,
      5,
      undefined,
    ]) {
      expect(isThumbUri(bad), String(bad)).toBe(false);
    }
    expect(thumbAnswer({ id: "a", ok: true, uri: "https://evil.test/x.jpg" }, "a")).toEqual({ uri: undefined });
  });
});
