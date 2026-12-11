// Where importing runs: the words for a browser tab, where no chooser exists and the crypto core can't read the file, so the page says where to go.
import { describe, expect, it } from "vitest";
import { answerRepeatsNote, importInApp, importNote } from "./import-where.ts";

describe("the words about importing in a browser tab", () => {
  it("say importing runs in the Sylo app on a phone or computer, and where to find it", () => {
    expect(importInApp()).toContain("Sylo app");
    expect(importInApp()).toContain("phone or computer");
    expect(importInApp()).toContain("Import from another password manager");
  });

  it("keep the copy rules: no em dash, never agent, assistant or bot", () => {
    expect(importInApp()).not.toMatch(/—|–/u);
    expect(importInApp()).not.toMatch(/\b(agent|assistant|bot)\b/iu);
  });

  it("are the note under the button in a tab, and leave the desktop window's and the phone's alone", () => {
    expect(importNote("tab")).toBe(importInApp());
    expect(importNote("desktop")).toBe(
      "Pick the export file on this computer. It’s read here and never uploaded. The file stays where it is until you delete it.",
    );
    expect(importNote("phone")).toBe("Pick the export file on this phone. It’s read here, never uploaded, and deleted from the app afterwards.");
  });

  it("show the answer to a press in a browser tab once: it is the note under the button, so it is not said again beneath it", () => {
    const pressed = { ok: false, message: importInApp() } as const;
    expect(answerRepeatsNote(pressed, "tab")).toBe(true);
    // Another answer (a refusal, a summary) is shown, and so is this one where the note says something else.
    expect(answerRepeatsNote({ ok: false, message: "You’re offline. Try again once you’re back." }, "tab")).toBe(false);
    expect(answerRepeatsNote(pressed, "desktop")).toBe(false);
    expect(answerRepeatsNote({ ok: true }, "tab")).toBe(false);
  });
});
