import { describe, expect, it } from "vitest";
import { COPY_ECHO_MS, COPY_MAX_CHARS, COPY_PER_TOUCH, COPY_WINDOW_MS, CopyGate } from "./copy-gate.ts";

describe("the copy gate", () => {
  it("admits what the page copies only in the window after the person's tap or key", () => {
    let now = 1000;
    const gate = new CopyGate(() => now);
    expect(gate.admits("sk-fixture")).toBe("no");
    gate.touch();
    now += COPY_WINDOW_MS;
    expect(gate.admits("sk-fixture")).toBe("pass");
    expect(gate.admits("sk-fixture-2")).toBe("pass");
    now += 1;
    expect(gate.admits("sk-fixture")).toBe("no");
    gate.touch();
    expect(gate.admits("sk-fixture")).toBe("pass");
  });

  it("lets a later tap carry the window on, and never admits an empty text", () => {
    let now = 0;
    const gate = new CopyGate(() => now);
    gate.touch();
    now += COPY_WINDOW_MS - 1;
    gate.touch();
    now += COPY_WINDOW_MS - 1;
    expect(gate.admits("a")).toBe("pass");
    expect(gate.admits("")).toBe("no");
  });

  it("takes the box telling of the text the device just put there for a paste as its echo, and only for a moment", () => {
    let now = 0;
    const gate = new CopyGate(() => now);
    gate.touch();
    gate.pasted("from the phone");
    expect(gate.admits("from the phone")).toBe("no");
    expect(gate.admits("from the page")).toBe("pass");
    now += COPY_ECHO_MS + 1;
    gate.touch();
    expect(gate.admits("from the phone")).toBe("pass");
  });

  it("says a text past the cap is too long, only inside the window", () => {
    let now = 0;
    const gate = new CopyGate(() => now);
    const big = "x".repeat(COPY_MAX_CHARS + 1);
    expect(gate.admits(big)).toBe("no");
    gate.touch();
    expect(gate.admits("x".repeat(COPY_MAX_CHARS))).toBe("pass");
    expect(gate.admits(big)).toBe("long");
    now += COPY_WINDOW_MS + 1;
    expect(gate.admits(big)).toBe("no");
  });
});

describe("the copy gate against a page that copies again and again", () => {
  it("lets a few different texts through for one tap and no more, and a new tap lets a few more", () => {
    const gate = new CopyGate(() => 0);
    gate.touch();
    const verdicts = Array.from({ length: COPY_PER_TOUCH + 2 }, (_, at) => gate.admits(`text-${at}`));
    expect(verdicts.filter((verdict) => verdict === "pass")).toHaveLength(COPY_PER_TOUCH);
    gate.touch();
    expect(gate.admits("text-again")).toBe("pass");
  });

  it("takes the same text told twice for one copy", () => {
    const gate = new CopyGate(() => 0);
    gate.touch();
    expect(gate.admits("sk-fixture")).toBe("pass");
    expect(gate.admits("sk-fixture")).toBe("no");
  });

  it("keeps no text of a paste, only a fingerprint of it", () => {
    const gate = new CopyGate(() => 0);
    gate.pasted("correct horse battery staple");
    expect(JSON.stringify(Object.fromEntries(Object.getOwnPropertyNames(gate).map((name) => [name, Reflect.get(gate, name)])))).not.toContain("battery");
  });
});
