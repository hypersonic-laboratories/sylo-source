// Every notification tap reaches the chat through useOpenMessageHost. The chat it names is put on screen by placeChat (./open-message-chat.ts), which
// waits for the first sync to list a side chat; the host must not read a card in place the moment the chat is unknown ("This message can't be opened
// from here yet." on a cold start).
import { describe, expect, test } from "vitest";

import { readFileSync } from "../../ui/headlessChrome";

const host = readFileSync(new URL("./open-message-host.ts", import.meta.url), "utf8");

describe("the host waits for a tapped chat", () => {
  test("it puts the chat on screen through placeChat", () => {
    expect(host).toContain("placeChat(useSideChats");
  });
  test("it waits the whole first sync only while the side chats are not yet listed", () => {
    expect(host).toContain("chatWaitMs(useChat.getState().drewSynced)");
  });
  test("it never opens a side chat directly", () => {
    expect(host).not.toMatch(/useSideChats\.getState\(\)\.open\(named\)/);
  });
  test("a tap that names no chat and no card lands on the chat that holds a waiting sign-in, once the first sync has listed it", () => {
    expect(host).toContain("signinHomeOf(snapshot, useSideChats.getState().current)");
    expect(host).toContain("target.card.id === undefined && target.thread === undefined");
    expect(host).toContain("afterSyncWait(liveChat()?.chat, SYNC_WAIT_MS");
    expect(host).toContain("card: { id: home.id }");
  });
});
