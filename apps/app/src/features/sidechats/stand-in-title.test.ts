/**
 * A new side chat keeps the English stand-in "New Side Chat" as its stored title until it is named (./title.ts `NEW_TITLE`), and only the sidebar
 * and the chat's menu turned it into the person's language. The composer read "Mensaje en New Side Chat" in Spanish, Search listed it and matched it
 * in English, and a task's page and Today named its chat in English too. Each of those surfaces now reads a side chat's title through ./title.ts.
 */
import { afterEach, describe, expect, it } from "vitest";

import { setLocale } from "@/i18n";
import { readFileSync } from "../../ui/headlessChrome";
import { searchConversations } from "../search/local";
import { NEW_TITLE, threadTitle, titleShown } from "./title";

afterEach(() => setLocale("en"));

const read = (file: string) => readFileSync(new URL(file, import.meta.url), "utf8");

describe("a side chat's title as a surface draws it", () => {
  it("is the stand-in in the person's language", () => {
    expect(threadTitle(NEW_TITLE)).toBe("New Side Chat");
    setLocale("es");
    expect(threadTitle(NEW_TITLE)).toBe("Nuevo chat lateral");
    setLocale("ko");
    expect(threadTitle(NEW_TITLE)).not.toBe(NEW_TITLE);
  });

  it("is the words alone for any other title", () => {
    expect(threadTitle("🌴 **Lisbon** in May")).toBe("Lisbon in May");
    expect(threadTitle("🌴")).toBe("Untitled");
  });

  it("is what Search finds a new chat by", () => {
    setLocale("es");
    const chats = [{ id: "a", title: titleShown(NEW_TITLE), at: 1 }];
    expect(searchConversations("nuevo", chats).map((hit) => hit.id)).toEqual(["a"]);
  });
});

describe("the surfaces that name a side chat", () => {
  it("read its title through ./title.ts, never the stored one", () => {
    const sites: [file: string, line: string][] = [
      ["../../app/(app)/chat/index.tsx", "title: threadTitle(side.title) }}`"],
      ["../search/Search.tsx", "title: titleShown(t.title), at: t.updatedAt"],
      ["../background/TaskDetail.tsx", "threads.map((t) => [t.id, threadTitle(t.title)])"],
      ["../today/live.ts", "threads.map((t) => [t.id, threadTitle(t.title)])"],
    ];
    for (const [file, line] of sites) expect(read(file), file).toContain(line);
  });
});
