/** The person's messages wait only for their own pictures and for an earlier message of their chat that is still putting its pictures up, and go in the order written. */
import type { AttachmentRef } from "@sylo/protocol/client/attachments";
import { describe, expect, it } from "vitest";

import type { Chip, Uploading } from "./attachments/staging";
import { drawnRef, type LineMessage, SendLine } from "./send-line";

type Settle = { refs: AttachmentRef[]; failed: number };

/** A message's chips still going up, ended by hand: `up` keeps some, `fail` fails the rest. */
function going(names: readonly string[], tag = "a") {
  const chips: Chip[] = names.map((name, at) => ({
    id: `chip-${tag}${at}`,
    attach: `att-${tag}${at}`,
    name,
    mime: "image/jpeg",
    size: 10,
    kind: "image",
    source: name,
    preview: `blob:${name}`,
    w: 40,
    h: 30,
    phase: "uploading",
    percent: 0,
  }));
  const ref = (chip: Chip): AttachmentRef => ({ id: chip.attach, kind: "image", name: chip.name, mime: "image/jpeg", size: 10, w: 40, h: 30 });
  const tries: { end: (settle: Settle) => void; chips: Chip[] }[] = [];
  const released: string[][] = [];
  const bundle = (of: Chip[]): Uploading => {
    let end: (settle: Settle) => void = () => {};
    const settled = new Promise<Settle>((done) => {
      end = done;
    });
    tries.push({ end, chips: of });
    return {
      chips: of,
      refs: () => [],
      onUp: () => () => {},
      settled,
      retryFailed: () => {
        const failed = of
          .filter((chip) => chip.phase === "failed")
          .map((chip, at) => ({ ...chip, attach: `${chip.attach}-again${at}`, phase: "uploading" as const }));
        return failed.length === 0 ? undefined : bundle(failed);
      },
      release: () => released.push(of.map((chip) => chip.name)),
    };
  };
  const uploading = bundle(chips);
  return {
    uploading,
    /** The chips of each try the line let go, by name. */
    released,
    /** The latest try ends: the chips named fail, the rest are kept. */
    end: async (failing: readonly string[] = []) => {
      const last = tries.at(-1);
      if (last === undefined) throw new Error("no try");
      for (const chip of last.chips) chip.phase = failing.includes(chip.name) ? "failed" : "ready";
      last.end({ refs: last.chips.filter((chip) => chip.phase === "ready").map(ref), failed: last.chips.filter((chip) => chip.phase === "failed").length });
      await Promise.resolve();
      await Promise.resolve();
    },
  };
}

function line(options: { takes?: () => boolean } = {}) {
  const sent: { text: string; ids: readonly string[]; id: string }[] = [];
  const drawn: string[] = [];
  let n = 0;
  const sends = new SendLine<LineMessage>({
    send: (message, ids) => {
      if (options.takes?.() === false) return false;
      sent.push({ text: message.text, ids, id: message.clientMessageId });
      return true;
    },
    draw: (chips) => drawn.push(...chips.map((chip) => chip.ref.id)),
  });
  const message = (text: string, thread: string | null = null): LineMessage => ({ clientMessageId: `m${++n}`, thread, text, at: n });
  return { sends, sent, drawn, message, words: () => sent.map((each) => each.text) };
}

describe("the person's messages in the live chat", () => {
  it("go at once when nothing waits ahead of them", () => {
    const t = line();
    t.sends.add(t.message("one"));
    t.sends.add(t.message("two"));
    expect(t.sent).toEqual([
      { text: "one", ids: [], id: "m1" },
      { text: "two", ids: [], id: "m2" },
    ]);
    expect(t.sends.inChat(null)).toEqual([]);
  });

  it("draw a message whose pictures are still going up at once, as on its way, its pictures from the bytes chosen, and send it with them once they are up", async () => {
    const t = line();
    const pictures = going(["a.jpg", "b.jpg"]);
    t.sends.add(t.message("look"), pictures.uploading);
    expect(t.sent).toEqual([]);
    expect(t.drawn).toEqual(["att-a0", "att-a1"]);
    expect(t.sends.inChat(null)).toEqual([
      { id: "p:m1", thread: null, text: "look", at: 1, delivery: "sending", attachments: pictures.uploading.chips.map(drawnRef) },
    ]);
    expect(t.sends.busy).toBe(true);
    await pictures.end();
    expect(t.sent).toEqual([{ text: "look", ids: ["att-a0", "att-a1"], id: "m1" }]);
    expect(t.sends.inChat(null)).toEqual([]);
    expect(t.sends.busy).toBe(false);
  });

  it("keep the order they were written: words sent while an earlier picture goes up wait behind it, then go after it", async () => {
    const t = line();
    const pictures = going(["a.jpg"]);
    t.sends.add(t.message("this one"), pictures.uploading);
    t.sends.add(t.message("what is it?"));
    t.sends.add(t.message("and where?"));
    expect(t.sent).toEqual([]);
    expect(t.sends.inChat(null).map((row) => [row.text, row.delivery])).toEqual([
      ["this one", "sending"],
      ["what is it?", "sending"],
      ["and where?", "sending"],
    ]);
    await pictures.end();
    expect(t.words()).toEqual(["this one", "what is it?", "and where?"]);
  });

  it("send a second message with pictures while the first one's are still going up, each with its own", async () => {
    const t = line();
    const first = going(["a.jpg"], "a");
    const second = going(["b.jpg"], "b");
    t.sends.add(t.message("first"), first.uploading);
    t.sends.add(t.message("second"), second.uploading);
    await second.end();
    // the second is up, but the first is not: it waits, so the thread reads as written
    expect(t.sent).toEqual([]);
    await first.end();
    expect(t.sent.map((each) => [each.text, each.ids])).toEqual([
      ["first", ["att-a0"]],
      ["second", ["att-b0"]],
    ]);
  });

  it("keep each chat's order on its own: a side chat's words never wait on the main chat's pictures", async () => {
    const t = line();
    const pictures = going(["a.jpg"]);
    t.sends.add(t.message("main"), pictures.uploading);
    t.sends.add(t.message("side", "side-1"));
    expect(t.words()).toEqual(["side"]);
    await pictures.end();
    expect(t.words()).toEqual(["side", "main"]);
  });

  it("say Not sent for a message whose picture failed, hold nothing behind it, and Try again sends it whole once the picture is up", async () => {
    const t = line();
    const pictures = going(["a.jpg", "b.jpg"]);
    t.sends.add(t.message("both"), pictures.uploading);
    t.sends.add(t.message("after"));
    await pictures.end(["b.jpg"]);
    expect(t.words()).toEqual(["after"]);
    expect(t.sends.inChat(null).map((row) => [row.id, row.delivery, row.attachments.length])).toEqual([["p:m1", "not_sent", 2]]);
    expect(t.sends.busy).toBe(false);
    expect(t.sends.retry("p:m1")).toBe(true);
    expect(t.sends.inChat(null)[0]?.delivery).toBe("sending");
    await pictures.end();
    expect(t.sent.at(-1)).toEqual({ text: "both", ids: ["att-a0", "att-a1-again0"], id: "m1" });
    expect(t.sends.inChat(null)).toEqual([]);
  });

  it("let a failed message go on Delete, and answer neither for a row that is not theirs", async () => {
    const t = line();
    const pictures = going(["a.jpg"]);
    t.sends.add(t.message("gone"), pictures.uploading);
    expect(t.sends.dismiss("p:m1")).toBe(false);
    await pictures.end(["a.jpg"]);
    expect(t.sends.retry("p:other")).toBe(false);
    expect(t.sends.dismiss("p:m1")).toBe(true);
    expect(t.sends.inChat(null)).toEqual([]);
    expect(t.sent).toEqual([]);
    // the chips it held for Try again are let go with it
    expect(pictures.released).toEqual([["a.jpg"]]);
  });

  it("keep a message whose pictures are up while no chat can take it, in its place, and send it and those behind it on the next poke", async () => {
    let takes = false;
    const t = line({ takes: () => takes });
    const pictures = going(["a.jpg"]);
    t.sends.add(t.message("picture"), pictures.uploading);
    await pictures.end();
    t.sends.add(t.message("words"));
    expect(t.sends.inChat(null).map((row) => row.text)).toEqual(["picture", "words"]);
    takes = true;
    t.sends.poke();
    expect(t.words()).toEqual(["picture", "words"]);
  });

  it("keep their order when a message is put back, even two sent in the same millisecond", () => {
    let takes = false;
    const sent: string[] = [];
    const sends = new SendLine<LineMessage>({
      send: (message) => {
        if (!takes) return false;
        sent.push(message.text);
        return true;
      },
      draw: () => {},
    });
    sends.add({ clientMessageId: "m1", thread: null, text: "first", at: 5 });
    sends.add({ clientMessageId: "m2", thread: null, text: "second", at: 5 });
    expect(sends.inChat(null).map((row) => row.text)).toEqual(["first", "second"]);
    takes = true;
    sends.poke();
    expect(sent).toEqual(["first", "second"]);
  });

  it("send nothing twice when the send itself pokes the line again", async () => {
    const sent: string[] = [];
    const sends: SendLine<LineMessage> = new SendLine<LineMessage>({
      send: (message) => {
        sent.push(message.text);
        sends.poke();
        return true;
      },
      draw: () => {},
    });
    const pictures = going(["a.jpg"]);
    sends.add({ clientMessageId: "m1", thread: null, text: "picture", at: 1 }, pictures.uploading);
    sends.add({ clientMessageId: "m2", thread: null, text: "words", at: 2 });
    await pictures.end();
    expect(sent).toEqual(["picture", "words"]);
  });

  it("forget everything on reset", () => {
    const t = line();
    t.sends.add(t.message("look"), going(["a.jpg"]).uploading);
    t.sends.reset();
    expect(t.sends.inChat(null)).toEqual([]);
    expect(t.sends.busy).toBe(false);
  });
});
