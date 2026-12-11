/** A page's below-the-fold content is not part of the first frame: it draws after the transition, so entering a page and leaving it are not spent on it. */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("react-native", () => ({ InteractionManager: { runAfterInteractions: () => ({ cancel: () => {} }) } }));

import { Later } from "./later";

describe("Later", () => {
  it("draws nothing in the first frame", () => {
    expect(renderToStaticMarkup(createElement(Later, null, createElement("p", null, "below the fold")))).toBe("");
  });
});
