// An invite link on this device (the people spec, rules 21 to 23): the one the system opens the app with reaches the router as a bare route,
// with only what it read as kept for the screen, and a pasted one reads the same way. The link's form itself is the shared reader's, run
// against the spec's vectors in packages/vectors/src/invite-link.test.ts.
import { STAGING_LINK_HOST } from "@sylo/protocol/deployments";
import { writeInviteLink } from "@sylo/protocol/invite-link";
import { getUrlWithReactNavigationConcessions, parseQueryParams } from "expo-router/build/fork/getStateFromPath-forks";
import ts from "typescript";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { filePathOf } from "../../../test-support/file-path";
import { takeInviteFragment } from "../../boot/invite-fragment.ts";
import { setPinned } from "../../core/server/pinned";
import {
  absorbEntryInvite,
  handOpenedInvite,
  INVITE_ROUTES,
  type InviteReading,
  onOpenedInvite,
  readInviteHere,
  redirectInvitePath,
  routeOpenedInvite,
  takeOpenedInvite,
} from "./invite-link.ts";

const STAGING = STAGING_LINK_HOST;

/** A link from fixed bytes: no real invite. */
function link(host = STAGING): string {
  const written = writeInviteLink(host, new Uint8Array(16).fill(7), new Uint8Array(32).fill(8), new Uint8Array(32).fill(9), new Uint8Array(32).fill(6));
  if (!written.ok) throw new Error(written.code);
  return written.url;
}

function opened(url: string, environment = "staging"): { readonly route: string | undefined; readonly handed: (InviteReading | undefined)[] } {
  const handed: (InviteReading | undefined)[] = [];
  const route = routeOpenedInvite(url, environment, (to, reading) => {
    expect(to).toBe(new URL(url).pathname);
    handed.push(reading);
  });
  return { route, handed };
}

beforeEach(() => {
  takeOpenedInvite("/i");
});

afterEach(() => {
  vi.unstubAllEnvs();
  setPinned("no");
});

describe("why an invite link is read before the router sees it", () => {
  it("the router would keep its fragment, the secret and the inviter, in the route's params", () => {
    const { hash } = getUrlWithReactNavigationConcessions(link());
    expect(parseQueryParams(link(), { name: "i" }, undefined, hash)).toEqual({ "#": link().split("#")[1] });
  });
});

describe("an invite link the app is opened with", () => {
  it("opens /i with nothing after it, and hands on only that it reads as an invite", () => {
    const { route, handed } = opened(link());
    expect(route).toBe("/i");
    expect(handed).toEqual(["invite"]);
    expect(INVITE_ROUTES).toEqual({ person: "/i", group: "/g" });
  });

  it("opens /g for a group's link, which reads as groups not yet, whatever its fragment holds", () => {
    expect(opened(`https://${STAGING}/g#anything`)).toEqual({ route: "/g", handed: ["groups_not_yet"] });
  });

  it("opens its route with nothing to say when it carried no fragment, which replaces an earlier link's line", () => {
    expect(opened(`https://${STAGING}/i`)).toEqual({ route: "/i", handed: [undefined] });
    expect(opened(`https://${STAGING}/g`)).toEqual({ route: "/g", handed: [undefined] });
  });

  it("hands on why a link of this host doesn't read: a later form, or a part missing or changed", () => {
    const fragment = link().split("#")[1] ?? "";
    expect(opened(`https://${STAGING}/i#3.${fragment.slice(2)}`).handed).toEqual(["unknown_invite_version"]);
    expect(opened(`https://${STAGING}/i#1.${fragment.slice(2)}`).handed).toEqual(["invite_too_old"]);
    expect(opened(`https://${STAGING}/i#${fragment.slice(0, -1)}`).handed).toEqual(["malformed_invite"]);
  });

  it("leaves every other link to the pairing link's reader: another environment's host, another path, a query, the pairing link", () => {
    for (const url of [
      link("link.sylo.im"),
      `https://${STAGING}/i/#x`,
      `https://${STAGING}/i?x=1#x`,
      `https://${STAGING}/invite#x`,
      `https://${STAGING}/p#K7MPQ9WX4J`,
    ]) {
      expect(opened(url), url).toEqual({ route: undefined, handed: [] });
    }
  });

  it("is no link at all in a local build, which has no link host", () => {
    expect(opened(link(), "local")).toEqual({ route: undefined, handed: [] });
  });

  it("is kept for the screen once, in memory alone: a person's invite whole (to look at and join), anything else only as what it read as", () => {
    routeOpenedInvite(link(), "staging");
    expect(takeOpenedInvite("/i")).toEqual({ reading: "invite", link: link() });
    expect(takeOpenedInvite("/i")).toBeUndefined();
    const fragment = link().split("#")[1] ?? "";
    routeOpenedInvite(`https://${STAGING}/i#${fragment.slice(0, -1)}`, "staging");
    expect(takeOpenedInvite("/i")).toEqual({ reading: "malformed_invite" });
  });

  it("is kept for its own route's screen: a group's link says nothing on the person's invite screen", () => {
    routeOpenedInvite(`https://${STAGING}/g#x`, "staging");
    expect(takeOpenedInvite("/i")).toBeUndefined();
    routeOpenedInvite(`https://${STAGING}/g#x`, "staging");
    expect(takeOpenedInvite("/g")).toEqual({ reading: "groups_not_yet" });
  });

  it("reaches a screen already on top, and leaves nothing behind for the next bare /i", () => {
    const heard: (InviteReading | undefined)[] = [];
    const stop = onOpenedInvite("/i", (taken) => heard.push(taken?.reading));
    routeOpenedInvite(link(), "staging");
    routeOpenedInvite(`https://${STAGING}/g#x`, "staging");
    expect(heard).toEqual(["invite"]);
    expect(takeOpenedInvite("/g")).toEqual({ reading: "groups_not_yet" });
    routeOpenedInvite(`https://${STAGING}/i#${link().split("#")[1]?.slice(0, -1)}`, "staging");
    expect(heard).toEqual(["invite", "malformed_invite"]);
    expect(takeOpenedInvite("/i")).toBeUndefined();
    stop();
    handOpenedInvite("/i", "invite");
    expect(heard).toEqual(["invite", "malformed_invite"]);
    expect(takeOpenedInvite("/i")).toEqual({ reading: "invite" });
  });
});

describe("an invite the web build's entry took out of its address", () => {
  it("is handed on to the invite screen as an opened link: a person's whole, once; a group's as groups not yet", () => {
    const holder = {};
    const fragment = `#${link().split("#")[1] ?? ""}`;
    const replaced: string[] = [];
    const win = {
      location: { pathname: "/i", search: "", hash: fragment },
      history: { state: { id: "r1" }, replaceState: (_data: unknown, _unused: string, url: string) => void replaced.push(url) },
    };
    takeInviteFragment(win, holder, () => undefined);
    absorbEntryInvite("staging", holder);
    expect(takeOpenedInvite("/i")).toEqual({ reading: "invite", link: link() });
    absorbEntryInvite("staging", holder);
    expect(takeOpenedInvite("/i")).toBeUndefined();
    takeInviteFragment({ ...win, location: { pathname: "/g", search: "", hash: "#anything" } }, holder, () => undefined);
    absorbEntryInvite("staging", holder);
    expect(takeOpenedInvite("/g")).toEqual({ reading: "groups_not_yet" });
  });

  it("goes if its screen didn't take it soon, so taken once holds", () => {
    const timers: (() => void)[] = [];
    handOpenedInvite("/i", "invite", link(), (run) => void timers.push(run));
    for (const run of timers) run();
    expect(takeOpenedInvite("/i")).toBeUndefined();
  });
});

describe("a pasted invite link", () => {
  it("reads as an invite around the spaces and line breaks a paste brings", () => {
    expect(readInviteHere(link(), "staging")).toBe("invite");
    expect(readInviteHere(`  ${link()}\n`, "staging")).toBe("invite");
  });

  it("is refused in the spec's order: a group's, not an invite link, the old form, a later form, a part missing or changed", () => {
    expect(readInviteHere(`https://${STAGING}/g#1.x`, "staging")).toBe("groups_not_yet");
    expect(readInviteHere("hello", "staging")).toBe("not_an_invite_link");
    expect(readInviteHere(link("link.sylo.im"), "staging")).toBe("not_an_invite_link");
    expect(readInviteHere(link().replace("#2.", "#1."), "staging")).toBe("invite_too_old");
    expect(readInviteHere(link().replace("#2.", "#3."), "staging")).toBe("unknown_invite_version");
    expect(readInviteHere(`${link()}A`, "staging")).toBe("malformed_invite");
  });

  it("is no invite link in a local build", () => {
    expect(readInviteHere(link(), "local")).toBe("not_an_invite_link");
  });

  it("is no invite link on an install pinned to a person's server, or one whose pin isn't read yet", () => {
    for (const state of ["yes", "unknown"] as const) {
      setPinned(state, "https://sylo.example.com");
      expect(readInviteHere(link(), "staging")).toBe("not_an_invite_link");
    }
    setPinned("no");
    expect(readInviteHere(link(), "staging")).toBe("invite");
  });
});

describe("the router's hook", () => {
  it("reads the build's own environment", () => {
    vi.stubEnv("EXPO_PUBLIC_SYLO_ENV", "staging");
    expect(redirectInvitePath(link())).toBe("/i");
    expect(takeOpenedInvite("/i")).toEqual({ reading: "invite", link: link() });
    vi.stubEnv("EXPO_PUBLIC_SYLO_ENV", "local");
    expect(redirectInvitePath(link())).toBeUndefined();
  });

  it("asks it after a notification's tap and before the pairing link's reader, which would only drop the fragment", () => {
    // TypeScript's own reader: the app's tests have no Node types (as drive-route.test.ts reads the same file)
    const path = filePathOf(new URL("../../app/+native-intent.ts", import.meta.url));
    const hook = ts.sys.readFile(path) ?? "";
    expect(hook).toMatch(/routeNotice\([^\n]*\?\? redirectInvitePath\(link\.path\) \?\? routePairing\(link\)/);
  });
});
