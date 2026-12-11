// A line your Sylo sent is held like any bubble: its row goes through the chat's one `Holdable` (the full menu and Select), and the bubble's file holds no press or long press of its own.
import { describe, expect, it } from "vitest";
import { filePathOf } from "../../../test-support/file-path";

const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: string, encoding: "utf8"): string };
const read = (name: string) => fs.readFileSync(filePathOf(new URL(name, import.meta.url)), "utf8");

describe("the Sylo-sent row", () => {
  it("is held by the chat's Holdable, with a tap that opens what asked", () => {
    const messages = read("./Messages.tsx");
    const row = messages.slice(messages.indexOf("const SyloSentRow"), messages.indexOf("export const UserBubble"));
    expect(row).toContain("<Holdable");
    expect(row).toContain("press={");
    expect(row).toContain("useWordSelectedAt");
    expect(messages).toContain("<SyloSentRow item={item} />");
    // the face is outlined on the surface, not filled: Select's words take the primary ink, never the filled bubble's white
    expect(row).not.toContain("bubbleInk");
  });
  it("is not given a long press that only copies", () => {
    const bubble = read("./SyloSentBubble.tsx");
    expect(bubble).not.toContain("onLongPress");
    expect(bubble).not.toContain("writeDeviceClipboard");
  });
});
