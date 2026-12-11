/**
 * A screen of the Hub entered after the catalogue is open draws the catalogue in its first frame: it used to start on "loading" and draw twice (the page, then the
 * page again), a second mount of the whole screen on every Open and every Back-and-open. Fails on `useState({ status: "loading" })`.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("./seeds", () => ({ hubEnvironment: () => "staging", loadSeed: async () => ({}) }));
vi.mock("./catalogue", () => ({ readSeed: async () => ({ entries: [], souls: [] }) }));

import { openHub, useHub } from "./use-hub";

const first = (): string => {
  let status = "";
  renderToStaticMarkup(
    createElement(() => {
      status = useHub().status;
      return null;
    }),
  );
  return status;
};

describe("useHub", () => {
  it("starts on loading until the catalogue has been opened once, then on ready", async () => {
    expect(first()).toBe("loading");
    await openHub();
    expect(first()).toBe("ready");
  });
});
