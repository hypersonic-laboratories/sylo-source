import { describe, expect, it } from "vitest";

import { ASK_HOLD } from "../../../state/celebration-holds";

import { celebrationGate, coversAsk, type GateFacts, isCelebrationRoute, takesTyping } from "./gate";

const OPEN: GateFacts = { foreground: true, route: ["(app)", "chat"], keyboard: false, call: false, holds: [] };

describe("the celebration's gate", () => {
  it("opens on a tab's own screen, in front, with nothing in the way", () => {
    expect(celebrationGate(OPEN)).toBe("open");
    for (const tab of ["chat", "things", "mepedia", "today", "drive"]) {
      expect(celebrationGate({ ...OPEN, route: ["(app)", tab] })).toBe("open");
    }
  });

  it("opens over the guide", () => {
    expect(celebrationGate({ ...OPEN, route: ["(onboarding)", "guide"] })).toBe("open");
  });

  it("waits while the app is in the background, or the web page is hidden or unfocused", () => {
    expect(celebrationGate({ ...OPEN, foreground: false })).toBe("background");
  });

  it("opens on a page pushed inside a tab (a Mepedia page, its history, a thing, Import, What Sylo keeps)", () => {
    for (const route of [
      ["(app)", "mepedia", "[id]"],
      ["(app)", "mepedia", "[id]", "history"],
      ["(app)", "mepedia", "import"],
      ["(app)", "mepedia", "keeping"],
      ["(app)", "things", "[id]"],
      ["(app)", "drive", "[id]"],
    ]) {
      expect(isCelebrationRoute(route), route.join("/")).toBe(true);
      expect(celebrationGate({ ...OPEN, route })).toBe("open");
    }
  });

  it("waits on a page that is itself a confirmation (Forget everything, Remove an import), and anywhere not a tab", () => {
    for (const route of [
      ["(app)", "mepedia", "forget"],
      ["(app)", "mepedia", "remove"],
      ["(app)", "elsewhere"],
      ["(app)", "elsewhere", "[id]"],
      ["(onboarding)", "guide", "more"],
    ]) {
      expect(isCelebrationRoute(route), route.join("/")).toBe(false);
    }
  });

  it("waits under a sheet or modal route", () => {
    for (const route of [
      ["settings"],
      ["settings", "accounts"],
      ["sylo"],
      ["sylo", "name"],
      ["call"],
      ["browser"],
      ["document"],
      ["history"],
      ["report-reply"],
      ["mac-setup"],
      ["(onboarding)", "guide-connect"],
      ["(onboarding)", "guide-import"],
      ["(onboarding)", "name"],
      ["(app)"],
      [],
    ]) {
      expect(isCelebrationRoute(route)).toBe(false);
      expect(celebrationGate({ ...OPEN, route })).toBe("route");
    }
  });

  it("waits while the keyboard is up", () => {
    expect(celebrationGate({ ...OPEN, keyboard: true })).toBe("keyboard");
  });

  it("waits through a call", () => {
    expect(celebrationGate({ ...OPEN, call: true })).toBe("call");
  });

  it("waits while a screen holds it (a slide under a finger, the globe being born)", () => {
    expect(celebrationGate({ ...OPEN, holds: ["slide"] })).toBe("hold");
    expect(celebrationGate({ ...OPEN, route: ["(onboarding)", "guide"], holds: ["globe-birth"] })).toBe("hold");
  });

  it("says the first reason, in order", () => {
    expect(celebrationGate({ foreground: false, route: ["settings"], keyboard: true, call: true, holds: ["slide"] })).toBe("background");
    expect(celebrationGate({ ...OPEN, route: ["settings"], keyboard: true, call: true })).toBe("route");
    expect(celebrationGate({ ...OPEN, keyboard: true, call: true, holds: ["slide"] })).toBe("keyboard");
  });
});

describe("typing, on the web (where no keyboard event says so)", () => {
  const touch = { touch: true };
  const mouse = { touch: false };

  it("on a touch screen, a focused text field, text area or editable is the keyboard up (the browser shows its own)", () => {
    expect(takesTyping({ tagName: "TEXTAREA", value: "" }, touch)).toBe(true);
    expect(takesTyping({ tagName: "INPUT", type: "text", value: "" }, touch)).toBe(true);
    expect(takesTyping({ tagName: "INPUT", type: "search" }, touch)).toBe(true);
    expect(takesTyping({ tagName: "INPUT" }, touch)).toBe(true);
    expect(takesTyping({ tagName: "DIV", isContentEditable: true }, touch)).toBe(true);
  });

  it("with a mouse, only a sentence half written: an empty field kept focused for the next message doesn't hold it", () => {
    expect(takesTyping({ tagName: "TEXTAREA", value: "" }, mouse)).toBe(false);
    expect(takesTyping({ tagName: "TEXTAREA", value: "Book a ta" }, mouse)).toBe(true);
    expect(takesTyping({ tagName: "INPUT", type: "text", value: "x" }, mouse)).toBe(true);
    expect(takesTyping({ tagName: "DIV", isContentEditable: true, textContent: "" }, mouse)).toBe(false);
    expect(takesTyping({ tagName: "DIV", isContentEditable: true, textContent: "Dear" }, mouse)).toBe(true);
  });

  it("not a button, a checkbox, a slider or nothing focused", () => {
    expect(takesTyping(null, touch)).toBe(false);
    expect(takesTyping({ tagName: "BODY" }, touch)).toBe(false);
    expect(takesTyping({ tagName: "BUTTON" }, touch)).toBe(false);
    for (const type of ["checkbox", "radio", "range", "button", "submit", "color", "file"]) {
      expect(takesTyping({ tagName: "INPUT", type, value: "on" }, touch), type).toBe(false);
    }
  });

  it("not a field that can't be typed in", () => {
    expect(takesTyping({ tagName: "INPUT", type: "text", readOnly: true, value: "x" }, touch)).toBe(false);
    expect(takesTyping({ tagName: "TEXTAREA", disabled: true, value: "x" }, touch)).toBe(false);
  });
});

describe("a card on show and a question waiting on the person", () => {
  it("steps aside for a card that waits on the person, and for no other hold", () => {
    expect(coversAsk([])).toBe(false);
    expect(coversAsk(["slide", "menu", "undo", "side-chats"])).toBe(false);
    expect(coversAsk(["card"])).toBe(true);
    expect(coversAsk(["menu", "card"])).toBe(true);
  });

  it("is the hold a waiting card sets, which also closes the gate for the next card", () => {
    expect(ASK_HOLD).toBe("card");
    expect(celebrationGate({ ...OPEN, holds: [ASK_HOLD] })).toBe("hold");
  });
});
