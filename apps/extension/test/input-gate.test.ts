import { describe, expect, it } from "vitest";
import { kindOf, PictureGate } from "../src/input-gate.ts";

const tick = (ms = 5): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const PRESS = { type: "mousePressed" };
const RELEASE = { type: "mouseReleased" };
const MOVE = { type: "mouseMoved" };

describe("a picture of a tab and a press in it", () => {
  it("are told apart by command", () => {
    expect(kindOf("Page.captureScreenshot", {})).toBe("picture");
    expect(kindOf("Input.dispatchMouseEvent", PRESS)).toBe("down");
    expect(kindOf("Input.dispatchMouseEvent", RELEASE)).toBe("up");
    expect(kindOf("Input.dispatchMouseEvent", MOVE)).toBe("point");
    expect(kindOf("Input.dispatchMouseEvent", { type: "mouseWheel" })).toBe("point");
    expect(kindOf("Input.dispatchKeyEvent", { type: "keyDown" })).toBeUndefined();
    expect(kindOf("Runtime.evaluate", {})).toBeUndefined();
  });

  it("never overlap: a press waits for the picture being taken, a picture for the button to come up", async () => {
    const gate = new PictureGate();
    const order: string[] = [];
    const shot = await gate.before(1, "Page.captureScreenshot", {});
    const pressed = gate.before(1, "Input.dispatchMouseEvent", PRESS).then((done) => {
      order.push("press");
      return done;
    });
    await tick();
    expect(order).toEqual([]);
    order.push("picture done");
    shot(true);
    (await pressed)(true);
    const next = gate.before(1, "Page.captureScreenshot", {}).then((done) => {
      order.push("picture");
      return done;
    });
    await tick();
    expect(order).toEqual(["picture done", "press"]);
    const released = await gate.before(1, "Input.dispatchMouseEvent", RELEASE);
    order.push("release");
    released(true);
    (await next)(true);
    expect(order).toEqual(["picture done", "press", "release", "picture"]);
  });

  it("starts no picture while a pointer event waits or is being answered (a move included)", async () => {
    const gate = new PictureGate();
    const shot = await gate.before(1, "Page.captureScreenshot", {});
    const moving = gate.before(1, "Input.dispatchMouseEvent", MOVE);
    let second = false;
    const next = gate.before(1, "Page.captureScreenshot", {}).then((done) => {
      second = true;
      return done;
    });
    shot(true);
    const moved = await moving;
    await tick();
    expect(second).toBe(false);
    moved(true);
    (await next)(true);
    expect(second).toBe(true);
  });

  it("is not starved by two picture takers on one tab", async () => {
    const gate = new PictureGate();
    // the takers go on until the press has been answered: a press that waits for them to stop is starved, and then it gives up at its time
    let answered = false;
    const taker = async (offset: number): Promise<void> => {
      await tick(offset);
      while (!answered) {
        const done = await gate.before(1, "Page.captureScreenshot", {});
        await tick(20);
        done(true);
      }
    };
    const taking = [taker(0), taker(10)];
    try {
      await tick(30);
      const pressed = await gate.before(1, "Input.dispatchMouseEvent", PRESS, { timeoutMs: 10_000 });
      pressed(true);
      (await gate.before(1, "Input.dispatchMouseEvent", RELEASE))(true);
    } finally {
      answered = true;
    }
    await Promise.all(taking);
  }, 30_000);

  it("gives up a pointer event that waited its time for a picture, sending nothing and holding nothing back", async () => {
    const gate = new PictureGate();
    const shot = await gate.before(1, "Page.captureScreenshot", {});
    await expect(gate.before(1, "Input.dispatchMouseEvent", PRESS, { timeoutMs: 30 })).rejects.toThrow("did not finish");
    shot(true);
    let next = false;
    void gate.before(1, "Page.captureScreenshot", {}).then((done) => {
      next = true;
      done(true);
    });
    await tick();
    expect(next).toBe(true);
  });

  it("keeps each tab to itself, and lets a key through at once", async () => {
    const gate = new PictureGate();
    await gate.before(1, "Page.captureScreenshot", {});
    let other = false;
    let key = false;
    void gate.before(2, "Input.dispatchMouseEvent", PRESS).then(() => {
      other = true;
    });
    void gate.before(1, "Input.dispatchKeyEvent", { type: "keyDown" }).then(() => {
      key = true;
    });
    await tick();
    expect(other).toBe(true);
    expect(key).toBe(true);
  });

  it("frees the pictures when a press failed, when its release never comes (sooner for Sylo's than the person's), and when the tab is forgotten", async () => {
    const gate = new PictureGate({ sylo: 30, person: 120 });
    (await gate.before(1, "Input.dispatchMouseEvent", PRESS))(false);
    let first = false;
    void gate.before(1, "Page.captureScreenshot", {}).then((done) => {
      first = true;
      done(true);
    });
    await tick();
    expect(first).toBe(true);

    for (const person of [false, true]) {
      (await gate.before(1, "Input.dispatchMouseEvent", PRESS, { person }))(true);
      let late = false;
      void gate.before(1, "Page.captureScreenshot", {}).then((done) => {
        late = true;
        done(true);
      });
      await tick(60);
      expect(late).toBe(!person);
      await tick(100);
      expect(late).toBe(true);
    }

    await gate.before(3, "Page.captureScreenshot", {});
    let moved: string | undefined;
    void gate.before(3, "Input.dispatchMouseEvent", MOVE).then(
      () => {
        moved = "sent";
      },
      (error: Error) => {
        moved = error.message;
      },
    );
    await tick();
    expect(moved).toBeUndefined();
    gate.forget(3);
    await tick();
    // (it waited on a tab that is no longer there: it is not sent)
    expect(moved).toContain("let go of");
    let fresh = false;
    void gate.before(3, "Page.captureScreenshot", {}).then(() => {
      fresh = true;
    });
    await tick();
    expect(fresh).toBe(true);
  });
});
