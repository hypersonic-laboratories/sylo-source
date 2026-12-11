import { afterEach, describe, expect, test } from "vitest";

import { dropOrigin, hasOrigin, isOrigin, keepOrigin, ORIGIN_MS, takeOrigin } from "./origin";

afterEach(dropOrigin);

describe("the origin a button leaves from", () => {
  test("is the Tasks list or one to-do's page, and nothing else", () => {
    expect(isOrigin("/things")).toBe(true);
    expect(isOrigin("/things/t-abcdefghij")).toBe(true);
    for (const bad of ["", "/chat", "/things/", "/things/a/b", "/things?x=1", "/mepedia/import", "https://x.test/things", "/things/../chat"])
      expect(isOrigin(bad), bad).toBe(false);
  });

  test("is taken once", () => {
    keepOrigin("/things/t-abcdefghij", 1000);
    expect(takeOrigin(2000)).toBe("/things/t-abcdefghij");
    expect(takeOrigin(2000)).toBeUndefined();
  });

  test("is kept for ten minutes, and a taking lets it go either way", () => {
    keepOrigin("/things", 0);
    expect(takeOrigin(ORIGIN_MS - 1)).toBe("/things");
    keepOrigin("/things", 0);
    expect(takeOrigin(ORIGIN_MS)).toBeUndefined();
    keepOrigin("/things", 0);
    expect(takeOrigin(ORIGIN_MS)).toBeUndefined();
    expect(takeOrigin(1)).toBeUndefined();
  });

  test("keeps nothing from a clock that ran backwards, or an address it does not own", () => {
    keepOrigin("/things", 5000);
    expect(takeOrigin(1000)).toBeUndefined();
    keepOrigin("/things", 0);
    keepOrigin("/chat", 0);
    expect(takeOrigin(1)).toBeUndefined();
  });

  test("can be dropped", () => {
    keepOrigin("/things", 0);
    dropOrigin();
    expect(takeOrigin(1)).toBeUndefined();
  });
});

describe("whether an origin is kept", () => {
  test("is known without taking it, and only while fresh", () => {
    expect(hasOrigin(1)).toBe(false);
    keepOrigin("/things", 0);
    expect(hasOrigin(ORIGIN_MS - 1)).toBe(true);
    expect(hasOrigin(ORIGIN_MS - 1)).toBe(true);
    expect(hasOrigin(ORIGIN_MS)).toBe(false);
    expect(takeOrigin(1)).toBe("/things");
    expect(hasOrigin(1)).toBe(false);
  });
});

describe("one origin for each place that can be left this way", () => {
  test("Chat's and a page's are kept and taken apart from each other", () => {
    keepOrigin("/things/t-abcdefghij", 0);
    keepOrigin("/things", 0, "chat");
    expect(takeOrigin(1, "chat")).toBe("/things");
    expect(takeOrigin(1, "chat")).toBeUndefined();
    expect(hasOrigin(1)).toBe(true);
    expect(takeOrigin(1)).toBe("/things/t-abcdefghij");
  });

  test("Chat's can be dropped without touching a page's", () => {
    keepOrigin("/things", 0);
    keepOrigin("/things", 0, "chat");
    dropOrigin("chat");
    expect(hasOrigin(1, "chat")).toBe(false);
    expect(hasOrigin(1)).toBe(true);
  });
});
