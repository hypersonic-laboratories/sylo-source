import { describe, expect, it } from "vitest";
import { page } from "../../core/platform/fake-web-page.ts";
import { writeTextOnWeb } from "../../core/platform/web-clipboard.ts";
import { type ChatNote, COULDNT_COPY, COULDNT_COPY_YET, copyMessageWords } from "./copy-message.ts";

function screen(env: Parameters<typeof writeTextOnWeb>[1], isWeb = true) {
  const said: string[] = [];
  const notes: ChatNote[] = [];
  const ports = {
    write: (text: string) => writeTextOnWeb(text, env),
    announce: (words: string) => void said.push(words),
    say: (note: ChatNote) => void notes.push(note),
    isWeb,
  };
  return { ports, said, notes };
}

describe("the message menu's Copy", () => {
  it("says Copied once the clipboard has the words", async () => {
    const web = page({ api: "takes", copy: "takes" });
    const { ports, said, notes } = screen(web.env);
    expect(await copyMessageWords("see you at 7", ports)).toBe(true);
    expect(web.state.clipboard).toBe("see you at 7");
    expect(said).toEqual(["Copied"]);
    expect(notes).toEqual([{ words: "Copied", again: null }]);
  });

  it("never says Copied over a clipboard that stayed empty: it offers Tap to copy with the words", async () => {
    const web = page({ api: "refuses", copy: "refuses" });
    const { ports, said, notes } = screen(web.env);
    expect(await copyMessageWords("see you at 7", ports)).toBe(false);
    expect(web.state.clipboard).toBe("");
    expect(said).toEqual(["Tap to copy"]);
    expect(notes).toEqual([{ words: COULDNT_COPY_YET(), again: "see you at 7" }]);
    expect(JSON.stringify([said, notes])).not.toContain("Copied");
  });

  it("writes again in the tap on that offer, and Copied follows only when it lands", async () => {
    const web = page({ api: "needs-tap", copy: "refuses" });
    const { ports, notes } = screen(web.env);
    await copyMessageWords("see you at 7", ports);
    web.state.tapping = true;
    const tap = copyMessageWords("see you at 7", ports, true);
    await tap;
    web.state.tapping = false;
    expect(web.state.clipboard).toBe("see you at 7");
    expect(notes.at(-1)).toEqual({ words: "Copied", again: null });
  });

  it("a second refusal is final and points to Select", async () => {
    const web = page({ api: "refuses", copy: "refuses" });
    const { ports, notes } = screen(web.env);
    await copyMessageWords("see you at 7", ports, true);
    expect(notes).toEqual([{ words: COULDNT_COPY(), again: null }]);
  });

  it("a browser that refuses the async write but takes the selection copy is Copied, truthfully", async () => {
    const web = page({ api: "refuses", copy: "takes" });
    const { ports, notes } = screen(web.env);
    expect(await copyMessageWords("see you at 7", ports)).toBe(true);
    expect(notes).toEqual([{ words: "Copied", again: null }]);
  });

  it("on a phone the system says it landed; only a refusal shows a note", async () => {
    const web = page({ api: "takes", copy: "takes" });
    const { ports, notes, said } = screen(web.env, false);
    await copyMessageWords("hi", ports);
    expect(notes).toEqual([]);
    expect(said).toEqual(["Copied"]);
  });
});
