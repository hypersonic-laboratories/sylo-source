// What the Import screen says of a paste your Sylo turned away: why, and the ways on. A paste that went through is the Importing view's (./routes.test).
import { describe, expect, test } from "vitest";

import { ImportDesk, type ImportPorts, type LocalImport } from "../../chat/paste/import-desk";
import { progressView, refusedOf } from "./progress-view";

const entry = (more: Partial<LocalImport> = {}): LocalImport => ({
  importId: "i1",
  id: "p:i1",
  surface: "screen",
  thread: null,
  at: 1,
  from: "chatgpt",
  lines: 148,
  parts: 8,
  received: 3,
  status: "sending",
  again: false,
  ...more,
});
const ids = (view: ReturnType<typeof progressView>) => view?.buttons.map((button) => button.id);

describe("progressView", () => {
  test("says nothing of a paste that is going through or was made: that is the Importing view", () => {
    expect(progressView(entry())).toBeUndefined();
    expect(progressView(entry({ status: "made", source: "src1", received: 8 }))).toBeUndefined();
    expect(progressView(entry({ status: "made", source: "src1", full: true }))).toBeUndefined();
  });
  test("a refusal says why, with a try again where one can help, and a way to start over", () => {
    const busy = progressView(entry({ status: "refused", code: "busy", again: true }));
    expect(busy).toMatchObject({ kind: "refused", body: ["Your Sylo is busy reading another one. Try again in a moment."] });
    expect(ids(busy)).toEqual(["again", "more"]);
    const off = progressView(entry({ status: "refused", code: "unavailable" }));
    expect(off?.body[0]).toBe("Your Sylo isn’t keeping new facts right now (Remember is off).");
    expect(ids(off)).toEqual(["more"]);
  });
});

// a refusal comes after Import has handed over to the Importing view, which is where it must be said (it is drawn from `refusedOf`)
describe("refusedOf: a paste turned away after Import was left", () => {
  const TEXT = "My sister Ana lives in Porto.\nMy dog Biscuit is a spaniel.\nI am allergic to penicillin.";
  function desk(more: Partial<ImportPorts> = {}) {
    let ids = 0;
    return new ImportDesk({
      now: () => 1000,
      newId: () => `imp-${++ids}`,
      thread: () => null,
      takes: () => true,
      connecting: () => false,
      wait: async () => undefined,
      send: () => true,
      ...more,
    });
  }
  test("is nothing while the paste is on its way or made", () => {
    const d = desk();
    expect(d.start(TEXT, "chatgpt", "asked", "screen")).toBe("taken");
    expect(refusedOf(d.getState().imports)).toBeUndefined();
    d.hear({ outcome: "done", import: "imp-1", source: "s1", received: 1 });
    expect(refusedOf(d.getState().imports)).toBeUndefined();
  });
  test("offline: the paste could not be sent, said with Try again", () => {
    const d = desk();
    d.start(TEXT, "chatgpt", "asked", "screen");
    d.hear({ outcome: "offline", import: "imp-1" });
    const entry = refusedOf(d.getState().imports);
    expect(entry).toMatchObject({ importId: "imp-1", status: "refused", code: "offline", again: true });
    expect(ids(progressView(entry as LocalImport))).toEqual(["again", "more"]);
  });
  test("refused by your Sylo: its words, and Try again where one can help", () => {
    const d = desk();
    d.start(TEXT, "claude", "asked", "screen");
    d.hear({ outcome: "refused", import: "imp-1", code: "busy" });
    const entry = refusedOf(d.getState().imports);
    expect(entry?.code).toBe("busy");
    expect(progressView(entry as LocalImport)?.title).toBe("Couldn’t bring it in");
    expect(ids(progressView(entry as LocalImport))).toEqual(["again", "more"]);
  });
  test("a part refused after others went through is still a refusal, and later answers do not mend it", () => {
    const d = desk();
    d.start(`${TEXT}\n`.repeat(5_000), "gemini", "asked", "screen");
    const parts = d.getState().imports[0]?.parts ?? 0;
    expect(parts).toBeGreaterThan(1);
    d.hear({ outcome: "done", import: "imp-1", part: 1, received: 1 });
    d.hear({ outcome: "refused", import: "imp-1", part: 2, code: "full" });
    d.hear({ outcome: "done", import: "imp-1", part: 3, received: 3 });
    const entry = refusedOf(d.getState().imports);
    expect(entry).toMatchObject({ status: "refused", code: "full", again: false });
    expect(ids(progressView(entry as LocalImport))).toEqual(["more"]);
  });
  test("Try again puts it back to sending: it is no longer refused, and the view carries on", () => {
    const d = desk();
    d.start(TEXT, "chatgpt", "asked", "screen");
    d.hear({ outcome: "offline", import: "imp-1" });
    d.again("imp-1");
    expect(refusedOf(d.getState().imports)).toBeUndefined();
    expect(d.getState().imports[0]?.status).toBe("sending");
  });
  test("an again that cannot be sent is the same refusal, offline", () => {
    let up = true;
    const d = desk({ send: () => up });
    d.start(TEXT, "chatgpt", "asked", "screen");
    d.hear({ outcome: "offline", import: "imp-1" });
    up = false;
    d.again("imp-1");
    expect(refusedOf(d.getState().imports)).toMatchObject({ status: "refused", code: "offline" });
  });
  test("Start over lets it go", () => {
    const d = desk();
    d.start(TEXT, "chatgpt", "asked", "screen");
    d.hear({ outcome: "offline", import: "imp-1" });
    d.dismiss("imp-1");
    expect(refusedOf(d.getState().imports)).toBeUndefined();
  });
  test("a chat's paste is not the Import screen's: only the newest screen paste counts", () => {
    const d = desk();
    d.start(TEXT, "chatgpt", "asked", "chat");
    d.hear({ outcome: "offline", import: "imp-1" });
    expect(refusedOf(d.getState().imports)).toBeUndefined();
  });
  test("too large is refused at once, and the view says so from the first frame", () => {
    const d = desk();
    d.start("My word is long. ".repeat(80_000), "claude", "asked", "screen");
    expect(refusedOf(d.getState().imports)).toMatchObject({ code: "too_large", again: false });
  });
});

// a refusal stays on the desk until Start over: it must not stand in front of the import the person came for
describe("refusedOf: a refusal left on the desk", () => {
  const refused = entry({ importId: "r", status: "refused", code: "offline", again: true });
  const made = (importId: string, source: string) => entry({ importId, status: "made", source });

  test("is said when nothing else is on", () => {
    expect(refusedOf([refused], undefined)).toBe(refused);
  });
  test("is not said ahead of an import made after it (the person left with Back, and a later import is going)", () => {
    const later = made("later", "src-later");
    expect(refusedOf([refused, later], { key: "src-later" })).toBeUndefined();
    const sending = entry({ importId: "now", status: "sending" });
    expect(refusedOf([refused, sending], { key: "now" })).toBeUndefined();
  });
  test("is not said ahead of an import this desk did not start (a chat paste, another device's)", () => {
    expect(refusedOf([refused], { key: "src-elsewhere" })).toBeUndefined();
  });
  test("is still said ahead of an older import that was not let go of: the paste the person just made is the news", () => {
    const older = made("older", "src-older");
    expect(refusedOf([older, refused], { key: "src-older" })).toBe(refused);
  });
});
