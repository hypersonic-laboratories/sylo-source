// A task's act that takes the person to Chat closes the task's sheet first (./acts.ts `leadsAway`, ./ThingPage.tsx `leave`). Staging build 11:
// Answer in Chat left the sheet over Chat; closing it then left its route up over the whole app, and nothing could be touched.
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { filePathOf } from "../../../test-support/file-path";
import { leadsAway } from "./acts.ts";

const read = (path: string) => ts.sys.readFile(filePathOf(new URL(path, import.meta.url))) ?? "";

describe("a task's act from its sheet", () => {
  it("leads away when it opens Chat: Answer or Open in Chat, Open chat, Reply to it", () => {
    expect(leadsAway({ id: "chat" })).toBe(true);
    expect(leadsAway({ id: "open-chat" })).toBe(true);
    expect(leadsAway({ id: "reply" })).toBe(true);
  });

  it("stays when it acts in place: Mark done, Stop, Cancel", () => {
    expect(leadsAway({ id: "close" })).toBe(false);
    expect(leadsAway({ id: "stop" })).toBe(false);
    expect(leadsAway({ id: "cancel" })).toBe(false);
  });

  it("goes through the sheet's close when it leads away, and the sheet hands its close to the page", () => {
    const page = read("./ThingPage.tsx");
    expect(page).toContain("if (leave && leadsAway(act)) leave(act.run);");
    // the page's own "Open chat" beside the chat it is in goes the same way
    expect(page).toContain("onPress={() => (leave ? leave(chat.run) : chat.run())}");
    const sheet = read("./ThingSheet.tsx");
    expect(sheet).toContain("leave={close}");
  });
});
