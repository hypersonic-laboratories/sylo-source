import { STAGING_KEY_PAGE } from "@sylo/protocol/deployments";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { KeyPageController } from "./controller.ts";
import { FakeKeyPage } from "./fake-key-page.ts";
import { containerStyle, frameAttributes, panelStyle } from "./frame-layout.ts";
import { KeyFrameClient } from "./key-frame.ts";
import { listSources, readSource } from "./source-files.ts";
import { WEB_KEY_WORDS, webJoinRefusal, webUnlockRefusal } from "./words.ts";

const read = (name: string) => readSource(name, import.meta.url);
const sources = listSources(".", import.meta.url).filter((name) => /\.tsx?$/.test(name) && !name.endsWith(".test.ts"));

describe("the web app's key page feature", () => {
  // key_frame_is_the_only_poster
  it("posts to the frame from key-frame.ts alone", () => {
    const posting = sources.filter((name) => /postMessage/.test(read(name)));
    // fake-key-page.ts is the stand-in for the window it posts to: it implements the receiving end
    expect(posting.filter((name) => name !== "fake-key-page.ts")).toEqual(["key-frame.ts"]);
    expect(
      sources
        .filter((name) => /contentWindow|window\.parent|addEventListener\(\s*"message"/.test(read(name)))
        .filter((name) => name !== "KeyFrameHost.web.tsx"),
    ).toEqual(["key-frame.ts"]);
  });

  // frame_never_reparented
  it("keeps one iframe for the page's life: its attributes are a function of the origin alone, and showing it changes `display` on the container and nothing else", () => {
    const origin = STAGING_KEY_PAGE;
    expect(frameAttributes(origin, "Sylo keys")).toEqual(frameAttributes(origin, "Sylo keys"));
    expect(Object.keys(frameAttributes(origin, "Sylo keys"))).not.toContain("key");
    const [shown, hidden] = [containerStyle(true), containerStyle(false)];
    expect(Object.keys(shown)).toEqual(Object.keys(hidden));
    expect(Object.keys(shown).filter((name) => shown[name] !== hidden[name])).toEqual(["display"]);
    const host = read("KeyFrameHost.web.tsx");
    expect(host.match(/createElement\(\s*"iframe"/g)).toHaveLength(1);
    // the iframe is never given a key, and the container tree around it is the same whatever the panel
    expect(host).not.toMatch(/\bkey:/);
  });

  it("puts nothing on or above the frame that could make the key page see it obscured", () => {
    const forbidden = /transform|opacity|filter|animation|transition|mixBlendMode|mask|clip|perspective|willChange|contain|isolation|zoom/i;
    for (const style of [containerStyle(true), panelStyle("#fff", 24), frameAttributes("https://keys.sylo.im", "t").style as Record<string, unknown>]) {
      expect(Object.keys(style).filter((name) => forbidden.test(name))).toEqual([]);
    }
    const host = read("KeyFrameHost.web.tsx");
    const code = host.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
    expect(code).not.toMatch(/\b(transform|opacity|filter|animation|transition|mixBlendMode|mask|clipPath|perspective|willChange|zoom)\s*:/);
    expect(code).not.toMatch(/Animated|Reanimated|FadeIn|FadeOut/);
    expect(frameAttributes("https://keys.sylo.im", "t").allow).toBe(
      "publickey-credentials-get https://keys.sylo.im; publickey-credentials-create https://keys.sylo.im",
    );
  });

  // sign_out_sends_retire
  it("retires the key page before the companion signs out, and never holds sign-out for more than 3 s", async () => {
    // the one boundary every sign-out path goes through (Log out, an erased or deleted device, an expired login) retires first, before the session ends
    const end = read("../../auth/endSession.ts");
    const retire = end.indexOf("await retireKeyPage()");
    expect(retire).toBeGreaterThan(0);
    expect(retire).toBeLessThan(end.indexOf("useSession.getState().signOut()"));
    // and Log out reaches it with endSession, which it awaits, rather than a second call of its own
    expect(read("../settings/LogOutScreen.tsx")).toMatch(/await endSession\(/);
    vi.useFakeTimers();
    try {
      const sent = new FakeKeyPage({ origin: STAGING_KEY_PAGE, state: "locked", script: { retire: { state: "empty" } } });
      const client = new KeyFrameClient({ origin: STAGING_KEY_PAGE, hub: sent.hub });
      client.attach(sent.window);
      const controller = new KeyPageController({ client, platform: async () => ({ platformAuthenticator: true, prf: true }), label: () => "x" });
      await controller.start();
      await controller.retire();
      expect(sent.received.map((request) => request.op)).toEqual(["status", "retire"]);
      expect(client.state).toBe("empty");
      const silent = new FakeKeyPage({ origin: STAGING_KEY_PAGE, state: "locked", script: { retire: "hold" } });
      const slow = new KeyFrameClient({ origin: STAGING_KEY_PAGE, hub: silent.hub });
      slow.attach(silent.window);
      let done = false;
      const held = new KeyPageController({ client: slow, platform: async () => ({ platformAuthenticator: true, prf: true }), label: () => "x" });
      await held.start();
      const retired = held.retire().then(() => {
        done = true;
      });
      await vi.advanceTimersByTimeAsync(2_999);
      expect(done).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      await retired;
      expect(done).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  // retire_waits_only_for_a_known_device: no frame (the desktop app) or a frame that never answered holds sign-out for nothing
  it("does not wait on a key page that never told of a device", async () => {
    const nobody = new KeyFrameClient({ origin: STAGING_KEY_PAGE, hub: { listen: () => () => undefined } });
    let done = false;
    const retired = new KeyPageController({ client: nobody, platform: async () => ({ platformAuthenticator: true, prf: true }), label: () => "x" })
      .retire()
      .then(() => {
        done = true;
      });
    await Promise.resolve();
    await Promise.resolve();
    expect(done).toBe(true);
    await retired;
    nobody.close();
  });

  // frame_outlives_the_login: the frame is not dropped when the login ends, so the retire endSession sends then still reaches the key page
  it("keeps the frame once made, whatever the login does after", () => {
    const code = read("KeyFrameHost.web.tsx")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/\/\/.*$/gm, "");
    expect(code).toMatch(/if \(page !== undefined && exp !== undefined\) framed\.current = true;/);
    expect(code).toMatch(/const mounted = page !== undefined && framed\.current;/);
  });

  // key_page_copy_is_plain, for the app's side
  it("words everything plainly: no agent, assistant or bot, no em dash", () => {
    const words = [
      ...Object.values(WEB_KEY_WORDS),
      ...["no_prf", "declined", "expired", "refused", "unsigned", "offline", "damaged"].flatMap((code) => [webJoinRefusal(code), webUnlockRefusal(code)]),
    ];
    for (const line of words) {
      if (line === undefined) continue;
      expect(line, line).not.toMatch(/\b(agent|assistant|bot)s?\b/i);
      expect(line, line).not.toMatch(/[—–]/);
    }
    // and in what the screens write
    for (const name of ["KeyFrameHost.web.tsx"]) {
      expect(read(name).replace(/\/\*[\s\S]*?\*\//g, "")).not.toMatch(/\b(agent|assistant|bot)\b/i);
    }
  });
});

describe("timers", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());
  it("leave no request waiting after the client is closed", async () => {
    const page = new FakeKeyPage({ origin: STAGING_KEY_PAGE, state: "locked", script: { unlock: "hold" } });
    const client = new KeyFrameClient({ origin: STAGING_KEY_PAGE, hub: page.hub });
    client.attach(page.window);
    const waiting = client.unlock();
    client.close();
    expect(await waiting).toEqual({ ok: false, code: "unreachable" });
  });
});

// no_handoff_words: the web chat asks here and sends the person to no other device (the level alone decides)
describe("the chat's words for a Vault step", () => {
  const files = (dir: string): string[] =>
    listSources(dir, import.meta.url).flatMap((name) => {
      if (/\.test\.tsx?$/.test(name) || name.endsWith(".fixtures.ts")) return [];
      if (/\.tsx?$/.test(name)) return [`${dir}/${name}`];
      return /^[A-Za-z0-9_-]+$/.test(name) && !/\./.test(name) ? files(`${dir}/${name}`) : [];
    });
  const chat = files("../chat");

  it("hold none of the old hand-off lines, in any file of the chat", () => {
    expect(chat.length).toBeGreaterThan(50);
    for (const name of chat) {
      const code = read(name);
      expect(code, name).not.toMatch(/NO_HOLDER_TEXT|NO_HOLDER_WAITING|Finish it in Sylo on|Sylo keeps waiting\./);
    }
  });

  it("have no line in the Vault step that names a phone or a Mac for a sign-in, which the one payment line alone does", () => {
    const code = read("../chat/cards/browser/vault-step.ts")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/\/\/.*$/gm, "");
    const lines = (code.match(/"[^"\\\n]*"|`[^`\\\n]*`/g) ?? []).filter((line) => line.includes(" ") && /\b(phone|Mac)\b/i.test(line));
    // the other is the texted code's line: it says where the code went, and names no phone to sign in on
    expect(lines).toEqual(["`Approve it in Sylo on your phone.`", "`" + "$" + "{where} texted a code to your phone.`"]);
  });
});
