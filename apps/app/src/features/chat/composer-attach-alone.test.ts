// Pictures and files with no words, in a Remote thread's composer: Send goes where the connection says it takes them alone (`remote_attach_alone`), as one message
// carrying the chip; where it does not, Send stays off, the chip stays staged, and the composer says in one line that words are needed (./composer-rules.ts).
import { describe, expect, it, vi } from "vitest";
import { type Picked, type Prepared, Staging } from "./attachments/staging";
import { CHIPS_NEED_WORDS, chipsNeedWords, portHasSomething, portTakes, slotMode } from "./composer-rules";
import { type PortSend, sendOverPort } from "./port-send";

const photo: Picked = { name: "p.jpg", mime: "image/jpeg", size: 500_000, kind: "image", source: "p", w: 4000, h: 3000 };

/** The staging every composer shares, with one picture staged, up and kept. */
async function stagedOne() {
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
  staging.add([photo]);
  await vi.waitFor(() => expect(staging.getSnapshot().chips.every((chip) => chip.ref !== undefined)).toBe(true));
  return staging;
}

function press(staging: Staging, attachAlone: boolean, typed = "") {
  const send = vi.fn<(text: string, typed: string, attachments?: readonly unknown[]) => void>();
  const draft = { text: typed };
  sendOverPort({
    port: { send, ...(attachAlone ? { attachAlone: true } : {}) } as unknown as PortSend["port"],
    attaches: true,
    staging,
    draft: { get: () => draft.text, set: (text) => void (draft.text = text) },
    reference: { get: () => null, clear: () => {} },
  });
  return send;
}

describe("Remote: a picture with no words", () => {
  it("goes as one message carrying the picture, where the connection says it takes pictures alone", async () => {
    const staging = await stagedOne();
    const send = press(staging, true);
    expect(send).toHaveBeenCalledTimes(1);
    const [words, typed, refs] = send.mock.calls[0] ?? [];
    // never words made up for the person: the port is given none, and the edge's own lead is its business
    expect(words).toBe("");
    expect(typed).toBe("");
    expect(refs).toHaveLength(1);
    expect(staging.getSnapshot().chips).toHaveLength(0);
  });

  it("is never sent where the connection does not say so: nothing goes, and the picture stays staged", async () => {
    const staging = await stagedOne();
    const send = press(staging, false);
    expect(send).not.toHaveBeenCalled();
    expect(staging.getSnapshot().chips).toHaveLength(1);
  });

  it("offers Send for it only where the connection says so, and says one line why not where it does not", () => {
    const alone = { attachAlone: true };
    const older = {};
    // the composer's own composition: Send is on (mode send) or off (mode idle)
    const mode = (port: { attachAlone?: boolean }) => slotMode(portTakes(port, portHasSomething(port, false, 1), true), false, false);
    expect(mode(alone)).toBe("send");
    expect(mode(older)).toBe("idle");
    expect(chipsNeedWords(older, true, 1, false)).toBe(true);
    expect(chipsNeedWords(alone, true, 1, false)).toBe(false);
    expect(CHIPS_NEED_WORDS()).toBe("Add a few words to send these here.");
  });

  it("says nothing when there is nothing to explain: words typed, no picture, a thread that takes none, or one closed for words", () => {
    expect(chipsNeedWords({}, true, 1, true)).toBe(false);
    expect(chipsNeedWords({}, true, 0, false)).toBe(false);
    expect(chipsNeedWords({}, false, 1, false)).toBe(false);
    expect(chipsNeedWords({ disabled: true }, true, 1, false)).toBe(false);
  });
});
