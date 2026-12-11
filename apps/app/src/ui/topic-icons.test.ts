import { feedTopicIconParent, feedTopicIcons, feedTopicKeys } from "@sylo/protocol/client/feed";
import { describe, expect, it } from "vitest";
import { type TopicIconKey, topicIconKey, topicIconParent, topicIconParents } from "./topic-icons.ts";

const keys = Object.keys(topicIconParents) as TopicIconKey[];

// the app's tests have no Node types: the one call this makes, typed here
const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readdirSync(path: URL): string[] };

describe("the topic icons", () => {
  it("name every original topic exactly once, each as its own parent", () => {
    const own = keys.filter((key) => topicIconParents[key] === key);
    expect([...own].sort()).toEqual([...feedTopicIcons].sort());
  });

  it("give every key a parent among the original topics", () => {
    for (const key of keys) expect(feedTopicIcons, key).toContain(topicIconParents[key]);
  });

  it("are the keys the wire can carry, no more and no fewer, each with the parent the wire names", () => {
    expect([...keys].sort()).toEqual([...feedTopicKeys].sort());
    expect(keys).toHaveLength(105);
    for (const key of feedTopicKeys) expect(topicIconParents[key], key).toBe(feedTopicIconParent(key));
  });

  it("have a picture in assets/topics each, and none without a key", () => {
    const files = fs
      .readdirSync(new URL("../../assets/topics/", import.meta.url))
      .filter((file) => file.endsWith(".webp"))
      .map((file) => file.replace(/\.webp$/, ""));
    expect([...files].sort()).toEqual([...keys].sort());
  });

  it("cover about a hundred keys, most of them specific objects", () => {
    expect(keys.length).toBeGreaterThanOrEqual(100);
    expect(keys.filter((key) => topicIconParents[key] !== key).length).toBeGreaterThanOrEqual(60);
  });

  it("draw an unknown name as spark, and say which original topic a key stands for", () => {
    expect(topicIconKey("rocket")).toBe("rocket");
    expect(topicIconKey("not-an-icon")).toBe("spark");
    expect(topicIconKey("toString")).toBe("spark");
    expect(topicIconParent("rocket")).toBe("space");
    expect(topicIconParent("football")).toBe("football");
  });
});
