// What a build with a backend hands Mepedia (./live-link `liveMepedia`): the list, and with it the app's one live holder of the
// person's setting, the same object Chat's receipts read and the session links. So the page that changes the setting, the sentence
// over the list and the receipts can never go by two settings.
import { expect, test, vi } from "vitest";

import { leadsBackToList } from "./source";

vi.mock("@/core/platform/random", () => {
  let ids = 0;
  return { newId: () => `id-${++ids}` };
});
// the sealed cache the notes and pages open on (../cached) keeps its shelf on the device: here, none
vi.mock("react-native", () => ({ Platform: { OS: "ios" } }));
vi.mock("react-native-mmkv", () => ({
  createMMKV: () => {
    throw new Error("no device in a test");
  },
}));
// handing a file over needs a device: nothing here exports
vi.mock("./hand-over", () => ({ handOver: async () => "shared" as const, clearHandOvers: () => undefined }));
// the device's key for a page's id lives in the device's storage: here, one made up, counted when it is read
const keyRead = vi.hoisted(() => ({ times: 0 }));
vi.mock("../pages/key", () => ({
  pageKey: () => {
    keyRead.times += 1;
    return "the-device-key";
  },
}));

const { liveMepedia, liveNoted, livePages, livePageId } = await import("./live-link");
const { derivedEntries } = await import("../pages/derived");
const { keyedPageIds, pageId } = await import("../pages/derive");
const { liveKeeping } = await import("../keeping/live-link");

test("a build with a backend's Mepedia has the one live setting, the list, the pages its facts make, and the way to the setting's page", () => {
  expect(liveMepedia.keeping).toBe(liveKeeping);
  expect(liveMepedia.noted).toBe(liveNoted);
  // no sample pages: the page of the setting keeps the words that are true of a real Sylo (the route's `preview` is `hasPages`)
  expect(liveMepedia.hasPages).toBe(false);
  // the pages its notes make, over the same list: what is done to a page's note is the list's
  expect(liveMepedia.pages).toBe(livePages);
  expect(livePages.notes).toBe(liveNoted);
  // a page opens; its history, which pages of notes haven't, leads back to the globe
  expect(leadsBackToList(["(app)", "mepedia", "[id]"], liveMepedia)).toBe(false);
  expect(leadsBackToList(["(app)", "mepedia", "[id]", "history"], liveMepedia)).toBe(true);
  expect(leadsBackToList(["(app)", "mepedia", "keeping"], liveMepedia)).toBe(false);
  // and a source with no setting has no such page
  expect(leadsBackToList(["(app)", "mepedia", "keeping"], { noted: liveNoted, hasPages: false, pages: livePages })).toBe(true);
});

test("a live page's id is keyed with the device's own key, read once, and never the unkeyed id anyone could make from a name", () => {
  // nothing worked out yet: the key isn't read
  expect(livePages.getState().pages.map((page) => page.id)).toEqual(["you"]);
  expect(keyRead.times).toBe(0);
  const ana = livePageId("ana");
  expect(ana).toBe(keyedPageIds("the-device-key")("ana"));
  expect(ana).not.toBe(pageId("ana"));
  // the same subject, the same id, and the key read once
  expect(livePageId("ana")).toBe(ana);
  expect(keyRead.times).toBe(1);
  // and the live pages make their ids with it
  const made = derivedEntries([{ id: "1", text: "Ana is your vegetarian friend", at: 1, about: [{ name: "Ana", kind: "person" }] }], 1, livePageId)[1]?.id;
  expect(made).toBe(ana);
});
