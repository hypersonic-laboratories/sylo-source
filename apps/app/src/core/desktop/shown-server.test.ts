// What the desktop window tells its native side of the server it is on (./shown-server.ts): the first pin known, each change, and none only after a
// server was; never twice what the native side answered for, one word at a time, a word that didn't arrive sent again with the next pin, and
// nothing the native side answers reaches the page.
import { describe, expect, it } from "vitest";
import type { Pin } from "../server/pin.ts";
import { SAMPLE_PIN } from "../server/test-rig.ts";
import type { DeviceInvoke } from "./native-door.ts";
import { serverTeller, toldServerOf } from "./shown-server.ts";

const PINNED: Pin = { ...SAMPLE_PIN, env: "staging" };
const NEWER: Pin = { ...PINNED, release: "2027.1.1", apiVersion: "1.71" };
const MOVED: Pin = { ...PINNED, origin: "https://moved.example.com", connect: "wss://moved.example.com/connect", api: "https://moved.example.com:8443" };
const TOLD = { server: { origin: "https://sylo.example.com", group: "K7MPQ" } };

/** A native side that logs each command it is sent, and answers as `answer` says. */
function nativeSide(answer: () => Promise<unknown> = () => Promise.resolve({ ok: true })) {
  const sent: { readonly command: string; readonly args: Readonly<Record<string, unknown>> }[] = [];
  const invoke: DeviceInvoke = (command, args) => {
    sent.push({ command, args });
    return answer();
  };
  return { invoke, sent, args: () => sent.map((one) => one.args) };
}

/** Lets every answer already given reach the teller. */
const settled = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("the server the window tells its native side", () => {
  it("is the origin the person confirmed and the first group of its code, as the sign-in screen shows them", () => {
    expect(toldServerOf(PINNED)).toEqual({ origin: "https://sylo.example.com", group: "K7MPQ" });
    expect(toldServerOf(undefined)).toBeUndefined();
  });

  it("is told once its pin is known and at each change, and none only after a server was", async () => {
    const side = nativeSide();
    const tell = serverTeller(() => side.invoke);
    tell(undefined);
    expect(side.sent).toEqual([]);
    for (const pin of [PINNED, NEWER, MOVED, undefined, undefined]) {
      tell(pin);
      await settled();
    }
    expect(side.sent).toEqual([
      { command: "window_server", args: TOLD },
      { command: "window_server", args: { server: { origin: "https://moved.example.com", group: "K7MPQ" } } },
      { command: "window_server", args: { server: null } },
    ]);
  });

  it("is told again for another server at the same address", async () => {
    const side = nativeSide();
    const tell = serverTeller(() => side.invoke);
    tell(PINNED);
    await settled();
    tell({ ...PINNED, fingerprint: "ZB8EN-K7MPQ-9WX4J-3HDRT" });
    expect(side.args()).toEqual([TOLD, { server: { origin: "https://sylo.example.com", group: "ZB8EN" } }]);
  });

  it("goes again with the next pin the page is handed when no native side answered it, and never by itself", async () => {
    const native = { present: false as boolean };
    const side = nativeSide();
    const tell = serverTeller(() => (native.present ? side.invoke : undefined));
    tell(PINNED);
    native.present = true;
    await settled();
    expect(side.sent, "nothing goes by itself").toEqual([]);
    tell(NEWER);
    expect(side.args(), "the same server, which the native side never heard").toEqual([TOLD]);
  });

  it("goes again with the next pin the page is handed when the native side refused it or threw, and never by itself", async () => {
    let refuse = true;
    const side = nativeSide(() => {
      if (refuse) {
        refuse = false;
        return Promise.reject(new Error("not ready"));
      }
      return Promise.resolve({ ok: true });
    });
    const tell = serverTeller(() => side.invoke);
    tell(PINNED);
    await settled();
    await settled();
    expect(side.sent).toHaveLength(1);
    tell(NEWER);
    await settled();
    tell(NEWER);
    expect(side.args(), "sent again once, and not again once it was answered").toEqual([TOLD, TOLD]);
    const window = { throwing: true as boolean };
    const thrown = nativeSide();
    const again = serverTeller(() => (command, args) => {
      if (window.throwing) {
        throw new Error("no window");
      }
      return thrown.invoke(command, args);
    });
    expect(() => again(PINNED)).not.toThrow();
    window.throwing = false;
    again(NEWER);
    expect(thrown.args()).toEqual([TOLD]);
  });

  it("sends one word at a time, in order: what the page held meanwhile goes once the native side answers", async () => {
    const answers: (() => void)[] = [];
    const side = nativeSide(() => new Promise((resolve) => answers.push(() => resolve({ ok: true }))));
    const tell = serverTeller(() => side.invoke);
    tell(PINNED);
    tell(MOVED);
    tell(undefined);
    expect(side.args()).toEqual([TOLD]);
    answers.shift()?.();
    await settled();
    expect(side.args(), "the newest, not each one between").toEqual([TOLD, { server: null }]);
    answers.shift()?.();
    await settled();
    tell(undefined);
    expect(side.sent).toHaveLength(2);
  });

  it("sends nothing where there is no native side, and a refusal or a throw there changes nothing for the page", async () => {
    expect(() => serverTeller(() => undefined)(PINNED)).not.toThrow();
    const refusing = nativeSide(() => Promise.reject(new Error("not granted")));
    serverTeller(() => refusing.invoke)(PINNED);
    expect(refusing.sent).toHaveLength(1);
    const throwing: DeviceInvoke = () => {
      throw new Error("no window");
    };
    expect(() => serverTeller(() => throwing)(PINNED)).not.toThrow();
    // a rejection is caught: the run would fail on an unhandled one
    await settled();
  });
});
