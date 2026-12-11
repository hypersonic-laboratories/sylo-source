/** The scripted usage app is the bundle standard's own example, byte for byte, and a pod made of it hands the app the profiles. */
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { filePathOf } from "../../../test-support/file-path";
import { USAGE_FILES_TEXT, usageFixtureChat } from "./fixture";
import { fetchPodBundle, podArtOf, podForwarder, resetPodFetch } from "./index";

// TypeScript's own reader: the app's tests have no Node types
const pathOf = (relative: string): string => filePathOf(new URL(relative, import.meta.url));

describe("the usage fixture", () => {
  it("holds the example's files as they are in packages/bundle/examples/usage", () => {
    for (const [path, text] of Object.entries(USAGE_FILES_TEXT)) {
      const example = ts.sys.readFile(pathOf(`../../../../../packages/bundle/examples/usage/${path}`)) ?? "";
      // the manifest is kept as an object, so it is held equal as data
      expect(path === "sylo.json" ? JSON.parse(text) : text, path).toEqual(path === "sylo.json" ? JSON.parse(example) : example);
    }
  });

  it("is fetched whole, draws the pack glyph it names, and answers host.fetch with the profiles once it is allowed", async () => {
    resetPodFetch();
    const chat = usageFixtureChat();
    const item = chat.bundles?.items[0];
    const got = await fetchPodBundle(chat, { id: "usage", hash: item?.hash ?? "" });
    expect("files" in got).toBe(true);
    expect("files" in got ? podArtOf(got.files).glyphs.selected : undefined).toContain("<path");
    const { handlers, dispose } = podForwarder(chat, "usage");
    const reply = (await (handlers["host.fetch"] as (a: unknown) => Promise<unknown>)({ url: "http://127.0.0.1:4317/api/profiles" })) as {
      status: number;
      body: { profiles: unknown[] };
    };
    expect(reply.status).toBe(200);
    expect(reply.body.profiles).toHaveLength(3);
    dispose();
  });
});
