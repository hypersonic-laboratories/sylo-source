import { describe, expect, test } from "vitest";
import { isStopRequest } from "./stop-request.ts";

describe("asking to stop", () => {
  test("a stop phrase alone, or with filler after it, asks to stop", () => {
    for (const text of ["stop", "Stop!", "STOP please", "never mind", "nvm", "Hold on.", "wait", "cancel that", "forget it, thanks", "scratch that"]) {
      expect(isStopRequest(text), text).toBe(true);
    }
  });

  test("a message that says more is a message", () => {
    for (const text of ["stop the timer at 5", "wait, make it 8pm", "don't stop", "can you cancel my gym membership", "hold on to the receipt", ""]) {
      expect(isStopRequest(text), text).toBe(false);
    }
  });

  test("words in any script are words: a stop phrase followed by them is a message, not a stop", () => {
    for (const text of [
      "cancel 내일 미팅",
      "stop 타이머 멈추지 마",
      "wait 이거 왜 이래?",
      // biome-ignore lint/security/noSecrets: words in Chinese, not a secret.
      "cancel 我的健身房会员",
      "stop タイマーを止めて",
      "wait, 8시로 바꿔줘",
      "cancel الاجتماع",
      "hold on, रुको",
      "stop ٥",
    ]) {
      expect(isStopRequest(text), text).toBe(false);
    }
  });

  test("accented Latin, apostrophes and symbols read as before", () => {
    for (const text of ["Cancel mi suscripción del gimnasio", "wait — ¿qué?", "stop, s'il vous plaît", "don't stop", "wait, café?"]) {
      expect(isStopRequest(text), text).toBe(false);
    }
    for (const text of ["stop 🙏", "Stop… please", "wait! thank you", "Never mind.", "hold on, sorry"]) {
      expect(isStopRequest(text), text).toBe(true);
    }
  });

  test("an emoji after a stop phrase is no word, with its variation selector, keycap or joiner: it still stops", () => {
    // biome-ignore lint/security/noSecrets: emoji, not a secret.
    for (const text of ["nvm 🤷‍♀️", "never mind 🤦‍♂️", "stop ❤️", "stop ⏹️", "hold on ☝️", "wait ✋️", "Stop ‼️"]) {
      expect(isStopRequest(text), text).toBe(true);
    }
  });

  test("more than five words is never a stop", () => {
    expect(isStopRequest("stop please now ok thanks")).toBe(true);
    expect(isStopRequest("stop please now ok thanks sorry")).toBe(false);
  });
});
