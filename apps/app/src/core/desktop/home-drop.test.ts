// On a desktop the head that drops the home comes from the app's own native code (`home_leave`), never the page: what the page hands it, and
// how its answers read.
import { describe, expect, it } from "vitest";
import { type Home, homeOver, readLeaveAnswer } from "./home-commands.ts";
import { desktopDrop } from "./home-drop.ts";

describe("home_leave's answers", () => {
  it("read strictly: a head with ok from another Mac, a head to post from the Mac that hosts, a refusal with the Mac's reason", () => {
    expect(readLeaveAnswer({ ok: true })).toEqual({ ok: true });
    expect(readLeaveAnswer({ ok: true, head: "AQID" })).toEqual({ ok: true, head: new Uint8Array([1, 2, 3]) });
    expect(readLeaveAnswer({ ok: false, code: "commit", head: "AQID" })).toEqual({ ok: false, code: "commit", head: new Uint8Array([1, 2, 3]) });
    expect(readLeaveAnswer({ ok: false, code: "commit" })).toEqual({ ok: false, code: "failed" });
    expect(readLeaveAnswer({ ok: false, code: "refused", reason: "too_big" })).toEqual({ ok: false, code: "refused", reason: "too_big" });
    expect(readLeaveAnswer({ ok: false, code: "elsewhere", reason: "Not A Reason" })).toEqual({ ok: false, code: "failed" });
    expect(readLeaveAnswer("nothing")).toEqual({ ok: false, code: "failed" });
  });

  it("go to the host with the device's key set, its public chain and the words asked, and to none where there is no host", async () => {
    const sent: { command: string; args: Readonly<Record<string, unknown>> }[] = [];
    const home = homeOver(async (command, args) => {
      sent.push({ command, args });
      return { ok: true, head: "AQID" };
    });
    await home.leave({ tag: "tag-1", heads: [new Uint8Array([9])], remove: true });
    expect(sent).toEqual([{ command: "home_leave", args: { tag: "tag-1", heads: ["CQ"], remove: true } }]);
    expect(await homeOver(undefined).leave({ tag: "tag-1", heads: [] })).toEqual({ ok: false, code: "unsupported" });
  });
});

describe("desktopDrop", () => {
  const home = (answer: Awaited<ReturnType<Home["leave"]>>): Home => ({ ...homeOver(undefined), leave: async () => answer });

  it("gives the head the Mac signed, or why not", async () => {
    const who = async () => ({ tag: "tag-1", heads: [new Uint8Array([1])] });
    expect(await desktopDrop(who, home({ ok: true, head: new Uint8Array([7]) }))(true)).toEqual({ ok: true, head: new Uint8Array([7]) });
    expect(await desktopDrop(who, home({ ok: false, code: "declined" }))(false)).toEqual({ ok: false, code: "declined" });
    expect(await desktopDrop(who, home({ ok: false, code: "refused", reason: "this_device" }))(false)).toEqual({ ok: false, code: "this_device" });
    expect(await desktopDrop(async () => undefined, home({ ok: true }))(false)).toEqual({ ok: false, code: "unavailable_here" });
  });
});
