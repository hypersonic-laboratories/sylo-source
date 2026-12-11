// biome-ignore-all lint/security/noSecrets: a made-up link token, to check it is never read into an answer.
// The argument `apex` of `open_signin_link` (change `site-of-a-shared-host`): taken from minor 41, only as `true`; and the answer's `landed`, a fixed word and never an address.
import { describe, expect, it } from "vitest";
import { BOX_MINOR } from "./frames.ts";
import { checkBoxArgs, LINK_APEX_MINOR, readBoxLanded, readBoxOpened } from "./ops.ts";

const link = { run: "run-1", url: "https://substack.com/account/login/Zx81QkLm20abCdEf" };

describe("the argument apex of open_signin_link", () => {
  it("is minor 41, and the box speaks it", () => {
    expect(LINK_APEX_MINOR).toBe(41);
    expect(BOX_MINOR).toBeGreaterThanOrEqual(LINK_APEX_MINOR);
  });

  it("is taken from minor 41 only, and only as true", () => {
    expect(checkBoxArgs("open_signin_link", { ...link, apex: true }, LINK_APEX_MINOR - 1)).toEqual({ ok: false, code: "invalid_args" });
    expect(checkBoxArgs("open_signin_link", { ...link, apex: true }, LINK_APEX_MINOR)).toEqual({ ok: true });
    expect(checkBoxArgs("open_signin_link", { ...link, apex: false }, LINK_APEX_MINOR)).toEqual({ ok: false, code: "invalid_args" });
    expect(checkBoxArgs("open_signin_link", { ...link, apex: "true" }, LINK_APEX_MINOR)).toEqual({ ok: false, code: "invalid_args" });
    expect(checkBoxArgs("open_signin_link", link, LINK_APEX_MINOR - 1)).toEqual({ ok: true });
  });

  it("is taken by no other op", () => {
    expect(checkBoxArgs("open", { url: "https://example.com", apex: true }, LINK_APEX_MINOR)).toEqual({ ok: false, code: "invalid_args" });
  });
});

describe("the answer of open_signin_link", () => {
  const origin = "https://substack.com";
  it("reads as it did with two members, and with a third that is landed", () => {
    expect(readBoxOpened(JSON.stringify({ opened: true, url: origin }))).toBe(true);
    expect(readBoxOpened(JSON.stringify({ opened: true, url: origin, landed: "site" }))).toBe(true);
    expect(readBoxOpened(JSON.stringify({ opened: true, url: origin, landed: "other" }))).toBe(true);
  });

  it("reads no other third member, and no landed that is not a fixed word", () => {
    expect(readBoxOpened(JSON.stringify({ opened: true, url: origin, landed: "https://evil.example.net/x" }))).toBe(false);
    expect(readBoxOpened(JSON.stringify({ opened: true, url: origin, extra: "site" }))).toBe(false);
    expect(readBoxOpened(JSON.stringify({ opened: true, url: `${origin}/path?token=1`, landed: "site" }))).toBe(false);
  });

  it("says where it landed in a fixed word, or nothing", () => {
    expect(readBoxLanded(JSON.stringify({ opened: true, url: origin, landed: "site" }))).toBe("site");
    expect(readBoxLanded(JSON.stringify({ opened: true, url: origin, landed: "other" }))).toBe("other");
    expect(readBoxLanded(JSON.stringify({ opened: true, url: origin }))).toBeUndefined();
    expect(readBoxLanded(JSON.stringify({ opened: true, url: origin, landed: "https://x.example" }))).toBeUndefined();
    expect(readBoxLanded("not json")).toBeUndefined();
  });
});
