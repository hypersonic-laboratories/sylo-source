// The move to the cloud without the computer, from the press on Pod to the signing: the press opens only its warning, Not now signs nothing, and
// only the warning's accept goes on to the presence check and the signing, once.
import { describe, expect, it } from "vitest";

import type { Removed } from "../../../core/devices/removal.ts";
import { dropAsker } from "./drop-ask.ts";
import { HOME_WORDS } from "./model.ts";

/** A device's drop that counts its calls and the prompt each showed, answering `answer` once `release` is called. */
function device(answer: Removed = { ok: true, state: "removed" }) {
  const prompts: string[] = [];
  let release: () => void = () => {};
  const held = new Promise<void>((done) => {
    release = done;
  });
  return {
    prompts,
    release: () => release(),
    dropHome: async (prompt: string): Promise<Removed> => {
      prompts.push(prompt);
      await held;
      return answer;
    },
  };
}

describe("the drop's warning", () => {
  it("opens at the press, and nothing is signed while it shows", () => {
    const phone = device();
    const ask = dropAsker(() => phone.dropHome(HOME_WORDS.dropPrompt));
    expect(ask.snapshot()).toEqual({ asking: false, busy: false });
    ask.press();
    expect(ask.snapshot()).toEqual({ asking: true, busy: false });
    expect(phone.prompts).toEqual([]);
  });

  it("signs nothing at Not now: the presence check is never asked for", async () => {
    const phone = device();
    const ask = dropAsker(() => phone.dropHome(HOME_WORDS.dropPrompt));
    ask.press();
    ask.cancel();
    expect(ask.snapshot()).toEqual({ asking: false, busy: false });
    // an accept that comes after (the closing sheet's other button) is no accept
    await ask.accept();
    expect(phone.prompts).toEqual([]);
  });

  it("goes on to the presence check once at its accept, with the drop's prompt, and is busy until the signing ends", async () => {
    const phone = device();
    const ask = dropAsker(() => phone.dropHome(HOME_WORDS.dropPrompt));
    ask.press();
    const accepted = ask.accept();
    const again = ask.accept();
    expect(ask.snapshot()).toEqual({ asking: false, busy: true });
    phone.release();
    await Promise.all([accepted, again]);
    expect(phone.prompts).toEqual(["Move your Sylo to the cloud"]);
    expect(ask.snapshot()).toEqual({ asking: false, busy: false });
  });

  it("asks nothing without a press first, and opens no second warning while a drop is under way", async () => {
    const phone = device();
    const ask = dropAsker(() => phone.dropHome(HOME_WORDS.dropPrompt));
    await ask.accept();
    expect(phone.prompts).toEqual([]);
    ask.press();
    const accepted = ask.accept();
    ask.press();
    expect(ask.snapshot().asking).toBe(false);
    phone.release();
    await accepted;
    expect(phone.prompts).toHaveLength(1);
  });

  it("says why a signing stopped short, but not the person's own no at the check, and clears it at the next press", async () => {
    const refused = device({ ok: false, code: "unavailable_here" });
    const ask = dropAsker(() => refused.dropHome(HOME_WORDS.dropPrompt));
    ask.press();
    refused.release();
    await ask.accept();
    expect(ask.snapshot()).toEqual({ asking: false, busy: false, refused: "unavailable_here" });
    ask.press();
    expect(ask.snapshot()).toEqual({ asking: true, busy: false });

    for (const code of ["cancelled", "declined"]) {
      const no = device({ ok: false, code });
      const asked = dropAsker(() => no.dropHome(HOME_WORDS.dropPrompt));
      asked.press();
      no.release();
      await asked.accept();
      expect(asked.snapshot()).toEqual({ asking: false, busy: false });
    }
  });

  it("closes without asking anything where this device can't sign, and opens at once in the sample that starts with it open", async () => {
    const ask = dropAsker(() => undefined);
    ask.press();
    await ask.accept();
    expect(ask.snapshot()).toEqual({ asking: false, busy: false });
    expect(dropAsker(() => undefined, { asking: true, busy: false }).snapshot().asking).toBe(true);
  });

  it("tells its listeners each change, and no longer once they stop listening", () => {
    const ask = dropAsker(() => undefined);
    let told = 0;
    const stop = ask.subscribe(() => {
      told += 1;
    });
    ask.press();
    ask.cancel();
    stop();
    ask.press();
    expect(told).toBe(2);
  });
});
