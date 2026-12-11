// What Send does with the staged chips in a Remote thread's composer (./port-send.ts), over the real staging: the chips go with the very next send or nowhere, are
// never left behind by a words-alone send and never hidden while staged. Four pictures once rode the second message after the first went without them.
import { describe, expect, it, vi } from "vitest";
import { listenForFiles } from "./attachments/paste";
import { chipsHeldBack, chipsHeldWords, type Picked, type Prepared, portSendPlan, Staging } from "./attachments/staging";
import { slotMode } from "./composer-rules";
import { type PortSend, portSendable, sendOverPort } from "./port-send";

const photo = (name: string): Picked => ({ name, mime: "image/jpeg", size: 500_000, kind: "image", source: name, w: 4000, h: 3000 });

/** The staging every composer shares, whose chips go up and are kept at once: four pictures staged and ready. */
async function staged(count = 4) {
  let n = 0;
  const staging: Staging = new Staging({
    newId: () => `chip-${++n}`,
    takes: () => true,
    put: (part) =>
      queueMicrotask(() =>
        staging.hear({ kind: "attach_result", opId: part.opId, attach: part.attach, outcome: "done", what: "image", mime: part.mime, size: part.total }),
      ),
    prepare: async (chip): Promise<Prepared> => ({ bytes: new Uint8Array(100).fill(1), name: chip.name, mime: chip.mime }),
    sent: () => {},
  });
  staging.add(Array.from({ length: count }, (_, i) => photo(`p${i + 1}.jpg`)));
  await vi.waitFor(() => expect(staging.getSnapshot().chips.every((chip) => chip.ref !== undefined)).toBe(true));
  return { staging };
}

function composer(staging: Staging, attaches: () => boolean, typed: { text: string }) {
  const port = { send: vi.fn<(text: string, typed: string, attachments?: readonly unknown[]) => void>() };
  const press = () =>
    sendOverPort({
      port: port as unknown as PortSend["port"],
      attaches: attaches(),
      staging,
      draft: { get: () => typed.text, set: (text) => void (typed.text = text) },
      reference: { get: () => null, clear: () => {} },
    });
  return { port, press };
}

describe("a Remote composer's Send over staged chips", () => {
  it("takes a web paste of plain text with four chips staged as the browser does: nothing claimed, every chip still staged, and the very next send carries all four", async () => {
    const { staging } = await staged();
    // the composer's column, as the page has it, with a paste of text only sent at it (a long message copied from elsewhere)
    const column = new EventTarget();
    const claimed = vi.fn();
    listenForFiles(column, claimed, "paste");
    const text = { text: "" };
    const paste = Object.assign(new Event("paste", { cancelable: true }), {
      clipboardData: {
        files: [],
        items: [{ kind: "string", getAsFile: () => null }],
        types: ["text/plain"],
        getData: (t: string) => (t === "text/plain" ? "A long message pasted in." : ""),
      },
    });
    column.dispatchEvent(paste);
    expect(paste.defaultPrevented).toBe(false);
    expect(claimed).not.toHaveBeenCalled();
    text.text = "A long message pasted in.";
    expect(staging.getSnapshot().chips).toHaveLength(4);
    const { port, press } = composer(staging, () => true, text);
    press();
    expect(port.send).toHaveBeenCalledTimes(1);
    const [words, typedWords, refs] = port.send.mock.calls[0] ?? [];
    expect(words).toBe("A long message pasted in.");
    expect(typedWords).toBe("A long message pasted in.");
    expect(refs).toHaveLength(4);
    expect(staging.getSnapshot().chips).toHaveLength(0);
  });

  it("sends nothing while the port does not carry attachments (its connection dropped), keeps every chip shown and the words typed, and the same chips go with the send after it carries them again", async () => {
    const { staging } = await staged();
    let attaches = false;
    const text = { text: "Look at these." };
    const { port, press } = composer(staging, () => attaches, text);
    press();
    // not a words-alone send, not a send at all: the chips are shown with the reason and the field keeps the words
    expect(port.send).not.toHaveBeenCalled();
    expect(text.text).toBe("Look at these.");
    expect(staging.getSnapshot().chips).toHaveLength(4);
    expect(chipsHeldBack(attaches, staging.getSnapshot())).toBe(true);
    expect(chipsHeldWords()).not.toContain("—");
    // the connection is back: the very next send carries all four, once
    attaches = true;
    expect(chipsHeldBack(attaches, staging.getSnapshot())).toBe(false);
    press();
    expect(port.send).toHaveBeenCalledTimes(1);
    expect(port.send.mock.calls[0]?.[2]).toHaveLength(4);
    expect(text.text).toBe("");
  });

  it("sends the words alone only when nothing is staged, and holds nothing back once the chips are taken away", async () => {
    const { staging } = await staged();
    const text = { text: "Just words." };
    const { port, press } = composer(staging, () => false, text);
    for (const chip of staging.getSnapshot().chips) staging.remove(chip.id);
    expect(portSendPlan(false, staging.getSnapshot())).toBe("words");
    press();
    expect(port.send).toHaveBeenCalledWith("Just words.", "Just words.");
  });
});

describe("a thread that holds its sends (a computer that must be updated)", () => {
  it("keeps the words and every staged file where they are, and sends nothing", async () => {
    const { staging } = await staged(2);
    const typed = { text: "look at these" };
    const { port, press } = composer(staging, () => true, typed);
    (port as unknown as { holds: boolean }).holds = true;
    press();
    expect(port.send).not.toHaveBeenCalled();
    expect(typed.text).toBe("look at these");
    expect(staging.getSnapshot().chips).toHaveLength(2);
  });

  it("sends the words with the files' references once it no longer holds", async () => {
    const { staging } = await staged(2);
    const typed = { text: "look at these" };
    const { port, press } = composer(staging, () => true, typed);
    (port as unknown as { holds: boolean }).holds = true;
    press();
    (port as unknown as { holds: boolean }).holds = false;
    press();
    expect(port.send).toHaveBeenCalledTimes(1);
    expect(port.send.mock.calls[0]?.[2]).toHaveLength(2);
    expect(typed.text).toBe("");
  });
});

describe("a second send while a picture uploads", () => {
  /** A staging whose one chip stays uploading until `finish()`. */
  function slow() {
    let n = 0;
    const parts: { attach: string; opId: string; mime: string; total: number }[] = [];
    const staging: Staging = new Staging({
      newId: () => `chip-${++n}`,
      takes: () => true,
      put: (part) => void parts.push({ attach: part.attach, opId: part.opId, mime: part.mime, total: part.total }),
      prepare: async (chip): Promise<Prepared> => ({ bytes: new Uint8Array(100).fill(1), name: chip.name, mime: chip.mime }),
      sent: () => {},
    });
    const finish = () => {
      for (const part of parts)
        staging.hear({ kind: "attach_result", opId: part.opId, attach: part.attach, outcome: "done", what: "image", mime: part.mime, size: part.total });
    };
    return { staging, finish, parts };
  }

  it("a_second_send_while_a_picture_uploads_goes_to_the_port_at_once", async () => {
    const { staging, finish, parts } = slow();
    staging.add([photo("one.jpg")]);
    await vi.waitFor(() => expect(parts.length).toBeGreaterThan(0));
    expect(staging.getSnapshot().chips[0]?.phase).toBe("uploading");
    const typed = { text: "ONE" };
    const { port, press } = composer(staging, () => true, typed);
    press();
    // ONE is the port's at the tap, carrying its pictures still going up; the field and the "+" are free
    expect(port.send).toHaveBeenCalledTimes(1);
    expect(typed.text).toBe("");
    expect(staging.getSnapshot().chips).toHaveLength(0);
    expect(staging.getSnapshot().leaving).toBeGreaterThan(0);
    typed.text = "TWO";
    press();
    // TWO goes at once too, before the upload ends, and in that order; only ONE carries the bundle
    expect(port.send.mock.calls.map((call) => call[0])).toEqual(["ONE", "TWO"]);
    expect(typed.text).toBe("");
    const bundle = (port.send.mock.calls[0] as unknown[])[3] as { settled: Promise<{ refs: unknown[]; failed: number }>; refs(): unknown[] } | undefined;
    expect(bundle).toBeDefined();
    expect(bundle?.refs()).toHaveLength(0);
    expect((port.send.mock.calls[1] as unknown[])[3]).toBeUndefined();
    finish();
    const end = await bundle?.settled;
    expect(end?.failed).toBe(0);
    expect(end?.refs).toHaveLength(1);
  });

  it("reset settles the pictures of a message on its way as failed, never as nothing", async () => {
    const { staging, parts } = slow();
    staging.add([photo("one.jpg")]);
    await vi.waitFor(() => expect(parts.length).toBeGreaterThan(0));
    const typed = { text: "ONE" };
    const { port, press } = composer(staging, () => true, typed);
    press();
    const bundle = (port.send.mock.calls[0] as unknown[])[3] as { settled: Promise<{ refs: unknown[]; failed: number }> };
    staging.reset();
    expect(await bundle.settled).toEqual({ refs: [], failed: 1 });
  });
});

describe("Send over a port while a message waits for its pictures", () => {
  it("send_is_offered_while_a_send_waits_for_its_pictures", async () => {
    let n = 0;
    const parts: unknown[] = [];
    const staging: Staging = new Staging({
      newId: () => `chip-${++n}`,
      takes: () => true,
      put: (part) => void parts.push(part),
      prepare: async (chip): Promise<Prepared> => ({ bytes: new Uint8Array(100).fill(1), name: chip.name, mime: chip.mime }),
      sent: () => {},
    });
    staging.add([photo("one.jpg")]);
    await vi.waitFor(() => expect(parts.length).toBeGreaterThan(0));
    const typed = { text: "ONE" };
    const { port, press } = composer(staging, () => true, typed);
    press();
    // a bundle is in flight and the field holds new words: the slot is Send, and the press reaches the port
    const view = staging.getSnapshot();
    expect(portSendable(port as unknown as PortSend["port"], true, true, view)).toBe(true);
    expect(slotMode(portSendable(port as unknown as PortSend["port"], true, true, view), false, false)).toBe("send");
    typed.text = "TWO";
    press();
    expect(port.send).toHaveBeenCalledTimes(2);
  });
});
