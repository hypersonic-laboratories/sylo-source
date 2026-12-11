// The one place a sign-in line is written: the run's tag on every line, and no value but a fixed word, a whole number or a flag.
import { describe, expect, it } from "vitest";
import { logSignin, sha256, signinFields, signinRunTag, signinThreadTag } from "./signin-record.ts";

const hex = (bytes: Uint8Array): string => [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
const text = (value: string): Uint8Array => new TextEncoder().encode(value);

async function webTag(runId: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", text(runId)));
  return btoa(String.fromCharCode(...digest))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "")
    .slice(0, 8);
}

describe("the run's tag", () => {
  it("is the first 8 characters of the base64url SHA-256 of the run's id, the same one the platform's digest gives", async () => {
    // biome-ignore lint/security/noSecrets: the standard's published SHA-256 test vector for "abc"
    expect(hex(sha256(text("abc")))).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    // biome-ignore lint/security/noSecrets: the standard's published SHA-256 test vector for the empty message
    expect(hex(sha256(text("")))).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
    for (const runId of ["run-1", "r_8f2a91c4-3d7e-4b1a-9c55-2e0f7a6b1d34", "x".repeat(200)]) {
      expect(signinRunTag(runId)).toBe(await webTag(runId));
      expect(signinRunTag(runId)).toHaveLength(8);
    }
  });

  it("is `none` where no run is known, and names a different run differently", () => {
    expect(signinRunTag(undefined)).toBe("none");
    expect(signinRunTag("")).toBe("none");
    expect(signinRunTag("run-1")).not.toBe(signinRunTag("run-2"));
  });
});

describe("what a line holds", () => {
  it("puts the step first and the run's tag next, and keeps the rest in the order given", () => {
    expect(Object.keys(signinFields("run-1", { step: "holder", why: "level", n: 3 }))).toEqual(["step", "run", "why", "n"]);
    expect(signinFields("run-1", { step: "holder", state: "answering" }).run).toBe(signinRunTag("run-1"));
    expect(signinFields(undefined, { step: "orphaned" }).run).toBe("none");
  });

  it("writes any text that is not a fixed word as `other`, so an address, a host, a link or a sentence never reaches the record", () => {
    const written = signinFields("run-1", {
      step: "named",
      email: "ana@example.com",
      host: "accounts.google.com",
      link: "https://example.com/a?b=1",
      said: "Sign me in to Perplexity",
      code: "123456",
    });
    expect(written).toMatchObject({ email: "other", host: "other", link: "other", said: "other", code: "other" });
    expect(JSON.stringify(written)).not.toMatch(/@|:\/\/|example|Perplexity/u);
  });

  it("keeps a whole number and a flag, drops an undefined, writes a fraction as 0, and lets a field named `run` only be the tag", () => {
    const written = signinFields("run-1", { step: "look_none", ms: 60_000, ok: true, none: undefined, fraction: 1.5, run: "someone" });
    expect(written).toEqual({ step: "look_none", run: signinRunTag("run-1"), ms: 60_000, ok: true, fraction: 0 });
  });

  it("keeps a stop's reason and why as one word (a colon between them), and nothing with a slash", () => {
    expect(signinFields("run-1", { step: "stopped", why: "timed_out:error" }).why).toBe("timed_out:error");
    expect(signinFields("run-1", { step: "stopped", why: "https://example.com" }).why).toBe("other");
  });

  it("lets the box's own word for where a fill stopped hold a dot, and no other field", () => {
    expect(signinFields("run-1", { step: "failed", at: "focus_ready.closed_shadow" }).at).toBe("focus_ready.closed_shadow");
    expect(signinFields("run-1", { step: "failed", at: "accounts.google.com" }).at).toBe("other");
    expect(signinFields("run-1", { step: "failed", why: "focus_ready.closed_shadow" }).why).toBe("other");
  });

  it("writes a value outside the closed set of an errand, page, way, move, verify or mail line as `other`, and a member as itself (G0a)", () => {
    expect(signinFields("run-1", { step: "errand", where: "chrome", via: "google", site_bound: "brand", stage: "provider" })).toMatchObject({
      where: "chrome",
      via: "google",
      site_bound: "brand",
      stage: "provider",
    });
    for (const word of ["typed", "brand", "hint", "none", "no"]) {
      expect(signinFields("run-1", { step: "errand", site_bound: word }).site_bound).toBe(word);
    }
    for (const word of ["words", "default", "no_box", "move"]) {
      expect(signinFields("run-1", { step: "errand", where_from: word }).where_from).toBe(word);
    }
    for (const word of ["yes", "no"]) {
      expect(signinFields("run-1", { step: "errand", own_brief: word }).own_brief).toBe(word);
    }
    expect(signinFields("run-1", { step: "page", kind: "chooser" }).kind).toBe("chooser");
    expect(signinFields("run-1", { step: "way", pick: "own_email" }).pick).toBe("own_email");
    expect(signinFields("run-1", { step: "way", pick: "own_email", after: "vault_not_offered" }).after).toBe("vault_not_offered");
    expect(signinFields("run-1", { step: "way", pick: "own_email", after: "perplexity.ai" }).after).toBe("other");
    expect(signinFields("run-1", { step: "move", why: "no_provider_session", went: "yes" })).toMatchObject({ why: "no_provider_session", went: "yes" });
    expect(signinFields("run-1", { step: "verify", at: "end", result: "signed_in", reads: 2 })).toMatchObject({ at: "end", result: "signed_in", reads: 2 });
    // (G-B3) the evidence of a verify line: its basis and the kind of way in that made it signed out are fixed words
    expect(signinFields("run-1", { step: "verify", at: "end", result: "signed_in", reads: 2, basis: "absence", out_cue: "none" })).toMatchObject({
      basis: "absence",
      out_cue: "none",
    });
    expect(signinFields("run-1", { step: "verify", at: "end", result: "signed_out", reads: 5, basis: "none", out_cue: "link_sent" })).toMatchObject({
      basis: "none",
      out_cue: "link_sent",
    });
    expect(signinFields("run-1", { step: "mail_links", links: 3, off_site: 1, refused_word: 0, callback: 0, over_cap: 0, html_only: 1 })).toMatchObject({
      links: 3,
      over_cap: 0,
      html_only: 1,
    });
    // a fixed word that is not in the set, an address, a host and a number outside the set are all `other`
    const bad = signinFields("run-1", { step: "errand", where: "mars", via: "accounts.google.com", site_bound: "ana@example.com", stage: "provider_x" });
    expect(bad).toMatchObject({ where: "other", via: "other", site_bound: "other", stage: "other" });
    // the words of the rounds before R5 (a refusal, a question), a refusal word of R5's own draft and a site are no member (`no` is the default mode's own line)
    for (const word of ["refused", "asked", "mismatch", "perplexity.ai"]) {
      expect(signinFields("run-1", { step: "errand", site_bound: word }).site_bound).toBe("other");
    }
    expect(signinFields("run-1", { step: "errand", where_from: "perplexity.ai", own_brief: "maybe" })).toMatchObject({
      where_from: "other",
      own_brief: "other",
    });
    expect(signinFields("run-1", { step: "page", kind: "https://example.com" }).kind).toBe("other");
    expect(signinFields("run-1", { step: "verify", at: "end", basis: "jack@example.com", out_cue: "accounts.example.com" })).toMatchObject({
      basis: "other",
      out_cue: "other",
    });
    expect(signinFields("run-1", { step: "verify", at: "end", basis: "cue absence", out_cue: "field " }).basis).toBe("other");
    expect(signinFields("run-1", { step: "verify", at: "end", result: "signed_in yes" }).result).toBe("other");
    expect(signinFields("run-1", { step: "mail_links", over_cap: 2, html_only: 5 })).toMatchObject({ over_cap: "other", html_only: "other" });
    // the closed sets are for those lines only: another step keeps its fields as before
    expect(signinFields("run-1", { step: "holder", why: "mars", kind: "mars" })).toMatchObject({ why: "mars", kind: "mars" });
  });

  it("names why a move did not go, and a page its fields could not be filled on, in fixed words; the box's code, the offers and the hold's thread are the shapes they are", () => {
    for (const whyNo of ["outside", "no_chrome", "chrome_refused"]) {
      expect(signinFields("run-1", { step: "move", why: "no_provider_session", went: "no", why_no: whyNo }).why_no).toBe(whyNo);
    }
    expect(signinFields("run-1", { step: "move", why: "no_provider_session", went: "no", why_no: "elsewhere" }).why_no).toBe("other");
    expect(signinFields("run-1", { step: "page", kind: "site_fields", usable: "no" })).toMatchObject({ kind: "site_fields", usable: "no" });
    expect(signinFields("run-1", { step: "page", kind: "site_fields", usable: "jack@example.com" }).usable).toBe("other");
    // (the box's own code is a fixed word, and any other text is `other`; a count of offers is a whole number)
    expect(signinFields("run-1", { step: "stopped", why: "no_way_in:pick", code: "not_found" })).toMatchObject({ code: "not_found" });
    expect(signinFields("run-1", { step: "stopped", why: "no_way_in:pick", code: "Not Found: jack@example.com" }).code).toBe("other");
    expect(signinFields("run-1", { step: "way", pick: "named", offers: 2 }).offers).toBe(2);
    expect(signinFields("run-1", { step: "hold_run", state: "working", thread: "666a06" }).thread).toBe("666a06");
    expect(signinFields("run-1", { step: "hold_run", state: "working", thread: "thread-1" }).thread).toBe("other");
  });

  it("names the door of an errand and a retry that waited on the mail in fixed words, and any other word as `other`", () => {
    for (const door of ["signin_site", "signin_bare", "fill", "fill_link", "typed"]) {
      expect(signinFields("run-1", { step: "errand", door }).door).toBe(door);
    }
    expect(signinFields("run-1", { step: "errand", door: "elsewhere" }).door).toBe("other");
    expect(signinFields("run-1", { step: "link_sent", again: "no" }).again).toBe("no");
    expect(signinFields("run-1", { step: "link_sent", again: "yes" }).again).toBe("other");
  });

  it("tags a chat thread with 6 hex characters of a salted hash, never its id, and writes no other text in the field", () => {
    // (the same vector is the lab record's test: `lab record --thread <id>` reads back what this writes)
    expect(signinThreadTag("thread-1")).toBe("666a06");
    expect(signinThreadTag("thread-1")).not.toBe(signinThreadTag("thread-2"));
    expect(signinThreadTag(undefined)).toBeUndefined();
    expect(signinThreadTag("")).toBeUndefined();
    const tag = signinThreadTag("thread-1") as string;
    expect(signinFields("run-1", { step: "hold_run", state: "working", thread: tag }).thread).toBe(tag);
    // a tag that begins with a digit is still a tag, and a thread id or any other text is `other`
    expect(signinFields("run-1", { step: "hold_run", thread: "0abcde" }).thread).toBe("0abcde");
    expect(signinFields("run-1", { step: "hold_run", thread: "thread-1" }).thread).toBe("other");
    expect(JSON.stringify(signinFields("run-1", { step: "hold_run", thread: tag }))).not.toContain("thread-1");
  });

  it("writes the line through the log it is given, as `box.signin`", () => {
    const lines: [string, unknown][] = [];
    logSignin((event, fields) => lines.push([event, fields]), "run-1", { step: "holders", full: 1, vault: 0, marked: 1 });
    expect(lines).toEqual([["box.signin", { step: "holders", run: signinRunTag("run-1"), full: 1, vault: 0, marked: 1 }]]);
  });
});
