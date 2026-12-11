import { describe, expect, it } from "vitest";

import { fieldKey, plusDrawn, portHasSomething, portTakes, slotMode, withWords } from "./composer-rules";

describe("slotMode", () => {
  it("offers send whenever there are words, even while your Sylo works", () => {
    expect(slotMode(true, false, false)).toBe("send");
    expect(slotMode(true, true, false)).toBe("send");
    expect(slotMode(true, true, true)).toBe("send");
  });

  it("offers stop while your Sylo works, and the quiet arrow otherwise", () => {
    expect(slotMode(false, true, false)).toBe("stop");
    expect(slotMode(false, false, false)).toBe("idle");
  });

  it("gives up the stop square as soon as stop is pressed, before the run ends", () => {
    expect(slotMode(false, true, true)).toBe("idle");
  });
});

describe("fieldKey", () => {
  const desk = { replying: false, finePointer: () => true };

  it("sends on Enter with a mouse and keyboard, and keeps Shift+Enter as a new line", () => {
    expect(fieldKey({ key: "Enter" }, desk)).toBe("enter");
    expect(fieldKey({ key: "Enter", shiftKey: true }, desk)).toBeNull();
  });

  it("leaves Enter alone on a touch device", () => {
    expect(fieldKey({ key: "Enter" }, { replying: false, finePointer: () => false })).toBeNull();
  });

  it("never sends on the Enter that picks an input-method word", () => {
    expect(fieldKey({ key: "Enter", isComposing: true }, desk)).toBeNull();
    // WebKit: composition already ended, keyCode 229 still marks it
    expect(fieldKey({ key: "Enter", isComposing: false, keyCode: 229 }, desk)).toBeNull();
    expect(fieldKey({ key: "Enter", keyCode: 13 }, desk)).toBe("enter");
  });

  it("lets go of the message you're replying to on Esc, and only then", () => {
    expect(fieldKey({ key: "Escape" }, { ...desk, replying: true })).toBe("cancel-reply");
    expect(fieldKey({ key: "Escape" }, desk)).toBeNull();
  });

  it("keeps the reply when Esc only drops an input-method word", () => {
    expect(fieldKey({ key: "Escape", isComposing: true }, { ...desk, replying: true })).toBeNull();
    expect(fieldKey({ key: "Escape", keyCode: 229 }, { ...desk, replying: true })).toBeNull();
  });

  it("ignores every other key", () => {
    expect(fieldKey({ key: "a" }, { ...desk, replying: true })).toBeNull();
  });
});

describe("withWords", () => {
  it("fills an empty field, or one of white space, with the words as they are", () => {
    expect(withWords("", "Call the dentist")).toBe("Call the dentist");
    expect(withWords("  \n", "Call the dentist")).toBe("Call the dentist");
  });

  it("adds to what is typed with one space, and keeps what was typed", () => {
    expect(withWords("Also", "call the dentist")).toBe("Also call the dentist");
    expect(withWords("Also \n", "call the dentist")).toBe("Also call the dentist");
  });
});

describe("portTakes", () => {
  it("takes words with a port that is open, and never from one that is disabled (a session that takes none now keeps the draft)", () => {
    expect(portTakes({}, true, true)).toBe(true);
    expect(portTakes({ disabled: false }, true, true)).toBe(true);
    expect(portTakes({ disabled: true }, true, true)).toBe(false);
    expect(portTakes({}, false, true)).toBe(false);
    expect(portTakes({}, true, false)).toBe(false);
  });
});

describe("portHasSomething", () => {
  it("has words, and has pictures alone only in a thread that says attachAlone", () => {
    expect(portHasSomething({}, true, 0)).toBe(true);
    expect(portHasSomething({}, false, 0)).toBe(false);
    // a thread that does not say it still needs words, with any number of pictures staged (a new session's first words, an older Sylo)
    expect(portHasSomething({}, false, 2)).toBe(false);
    expect(portHasSomething({ attachAlone: false }, false, 2)).toBe(false);
    expect(portHasSomething({ attachAlone: true }, false, 2)).toBe(true);
    expect(portHasSomething({ attachAlone: true }, false, 0)).toBe(false);
  });

  it("takes pictures alone through portTakes when the thread is open and its pictures are ready", () => {
    const alone = { attachAlone: true };
    expect(portTakes(alone, portHasSomething(alone, false, 1), true)).toBe(true);
    expect(portTakes(alone, portHasSomething(alone, false, 1), false)).toBe(false);
    expect(portTakes({ ...alone, disabled: true }, portHasSomething(alone, false, 1), true)).toBe(false);
    expect(portTakes({}, portHasSomething({}, false, 1), true)).toBe(false);
  });
});

describe("plusDrawn", () => {
  it("draws the + for the main chat, a thread that takes attachments and one that shows it off, never only a port that says nothing", () => {
    expect(plusDrawn(undefined)).toBe(true);
    expect(plusDrawn({ attach: true })).toBe(true);
    expect(plusDrawn({ attachOff: "why" })).toBe(true);
    expect(plusDrawn({ lead: () => null })).toBe(true);
    expect(plusDrawn({})).toBe(false);
  });
});
