// The registry of capabilities (caps.ts): what keeps it sorted, one entry to a line, seeded with every gate the minors took before they closed, and
// documented. tools/src/ci/ledger.ts keeps an entry that landed from changing; minors.test.ts holds the numeric line closed.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ADVERTISED_CAPS, CAP_NAME, CAP_NAMES, CAPS, CAPS_MINOR, type Cap, INSTALL_CAPS, MAX_HELLO_CAPS, settleCaps, speaks } from "./caps.ts";
import { CAP_CLIENT_CHECKS, encodeServerFrame, FrameError } from "./codec.ts";
import { CAP_LOWERINGS, forCaps, type ServerFrame } from "./frames.ts";

const root = new URL("../../../../", import.meta.url);
const source = readFileSync(new URL("caps.ts", import.meta.url), "utf8");
const TOP_CONSTANTS = new Set(["PROTOCOL_MINOR", "SESSION_MINOR", "CODEC_MINOR"]);

// The registry's lines in the source: from `export const CAPS = {` to `} as const;`.
const body = source.slice(source.indexOf("export const CAPS = {\n") + "export const CAPS = {\n".length, source.indexOf("\n} as const;"));
const lines = body.split("\n");

/** Every export of this folder's modules named `*_MINOR` that holds a number, by name (a re-export is the same constant): what the server and the clients gate on. */
async function gates(): Promise<ReadonlyMap<string, number>> {
  const folder = new URL("./", import.meta.url);
  const found = new Map<string, number>();
  for (const file of readdirSync(folder).filter((name) => name.endsWith(".ts") && !name.endsWith(".test.ts"))) {
    const module = (await import(new URL(file, folder).href)) as Record<string, unknown>;
    for (const [name, value] of Object.entries(module)) {
      if (name.endsWith("_MINOR") && typeof value === "number") {
        expect(found.get(name) ?? value, `${name} holds two values`).toBe(value);
        found.set(name, value);
      }
    }
  }
  return found;
}

describe("the registry of capabilities", () => {
  it("is one entry to a line, sorted by key, each key once and named as a capability is", () => {
    const entry = /^ {2}[a-z][a-z0-9_]*: \{ (?:minor: [A-Z_]+|minor: \d+|what: "[^"\n]+") \},$/u;
    expect(
      lines.filter((line) => !entry.test(line)),
      'each entry is one source line: `  name: { minor: N },` or `  name: { what: "..." },`',
    ).toEqual([]);
    expect(lines.length, "every entry is one source line").toBe(Object.keys(CAPS).length);
    const names = lines.map((line) => line.slice(2, line.indexOf(":")));
    expect(names, "sorted by key").toEqual([...names].sort());
    expect(new Set(names).size, "each key once").toBe(names.length);
    for (const name of names) {
      expect(name, `${name} is not a capability name`).toMatch(CAP_NAME);
    }
  });

  it("is seeded with every gate the minors took: each non-top *_MINOR export has an entry of its value, and each seeded entry is an export", async () => {
    const found = await gates();
    for (const [name, minor] of found) {
      if (TOP_CONSTANTS.has(name)) {
        continue;
      }
      const key = name.slice(0, -"_MINOR".length).toLowerCase();
      expect(CAPS[key as Cap], `${name} (${minor}) has no entry \`${key}: { minor: ${minor} }\` in CAPS`).toEqual({ minor });
    }
    const entries: [string, object][] = Object.entries(CAPS);
    for (const [key, entry] of entries) {
      if ("minor" in entry) {
        expect(found.get(`${key.toUpperCase()}_MINOR`), `\`${key}\` has a minor but no ${key.toUpperCase()}_MINOR export holds it`).toBe(entry.minor);
      }
    }
    expect(CAPS.caps).toEqual({ minor: CAPS_MINOR });
  });

  it("documents each named capability in docs/specs/client-protocol/changes/<name>.md", () => {
    expect(ADVERTISED_CAPS.length, "a hello names at most MAX_HELLO_CAPS capabilities").toBeLessThanOrEqual(MAX_HELLO_CAPS);
    // a capability an install says, not its build, is documented as any other
    for (const name of [...ADVERTISED_CAPS, ...INSTALL_CAPS]) {
      const path = new URL(`docs/specs/client-protocol/changes/${name}.md`, root);
      expect(existsSync(path), `capability \`${name}\` has no docs/specs/client-protocol/changes/${name}.md`).toBe(true);
      const text = readFileSync(path, "utf8");
      expect(text, `changes/${name}.md starts with its title`).toMatch(/^# \S/u);
      expect(text, `changes/${name}.md names its PR`).toMatch(/^- \*\*PR:\*\* #\d+$/mu);
    }
  });

  it("lists remote_follow as a named capability, with its words and no minor", () => {
    const entry: { readonly what?: string; readonly minor?: number } = CAPS.remote_follow;
    expect(entry.minor).toBeUndefined();
    expect(entry.what).toMatch(/remote_moved/u);
    expect(ADVERTISED_CAPS).toContain("remote_follow");
  });

  it("lists remote_by_sylo as a named capability, with its words and no minor", () => {
    const entry: { readonly what?: string; readonly minor?: number } = CAPS.remote_by_sylo;
    expect(entry.minor).toBeUndefined();
    expect(entry.what).toMatch(/your Sylo sent/u);
    expect(ADVERTISED_CAPS).toContain("remote_by_sylo");
  });

  it("lists remote_line_times as a named capability, with its words and no minor", () => {
    const entry: { readonly what?: string; readonly minor?: number } = CAPS.remote_line_times;
    expect(entry.minor).toBeUndefined();
    expect(entry.what).toMatch(/when each line was said/u);
    expect(ADVERTISED_CAPS).toContain("remote_line_times");
  });

  it("lists remote_list_away as a named capability, with its words and no minor", () => {
    const entry: { readonly what?: string; readonly minor?: number } = CAPS.remote_list_away;
    expect(entry.minor).toBeUndefined();
    expect(entry.what).toMatch(/not in it/u);
    expect(ADVERTISED_CAPS).toContain("remote_list_away");
  });

  it("lists remote_fork_live as a named capability that changes no frame: no minor, no lowering and no client check", () => {
    const entry: { readonly what?: string; readonly minor?: number } = CAPS.remote_fork_live;
    expect(entry.minor).toBeUndefined();
    expect(entry.what).toMatch(/carries it on as a new session/u);
    expect(ADVERTISED_CAPS).toContain("remote_fork_live");
    expect(CAP_LOWERINGS.map(([cap]) => cap)).not.toContain("remote_fork_live");
    expect(CAPS_MINOR).toBe(273);
  });

  it("lists run_end_limit as a named capability: an end's limit goes to a connection that said it, and is taken off for one that did not", () => {
    const entry: { readonly what?: string; readonly minor?: number } = CAPS.run_end_limit;
    expect(entry.minor).toBeUndefined();
    expect(ADVERTISED_CAPS).toContain("run_end_limit");
    const at = Date.UTC(2026, 11, 5);
    for (const reason of ["sparks_out", "day_limit"] as const) {
      const ended: ServerFrame = { type: "run_end", runId: "run-1", outcome: "failed", at, reason };
      expect(forCaps(ended, new Set(["run_end_limit"]))).toEqual(ended);
      expect(forCaps(ended, new Set())).toEqual({ type: "run_end", runId: "run-1", outcome: "failed", at });
    }
    const unused: ServerFrame = { type: "run_end", runId: "run-1", outcome: "done", at, reason: "unused" };
    expect(forCaps(unused, new Set())).toEqual(unused);
  });

  it("lists hub_says as a named capability, with its words and no minor, lowered for a connection without it", () => {
    const entry: { readonly what?: string; readonly minor?: number } = CAPS.hub_says;
    expect(entry.minor).toBeUndefined();
    expect(entry.what).toMatch(/paused/u);
    expect(ADVERTISED_CAPS).toContain("hub_says");
    expect(CAP_LOWERINGS.map(([cap]) => cap)).toContain("hub_says");
  });

  it("lists delta_replace as a named capability, with its words and no minor, lowered by refusing the frame for a connection without it", () => {
    const entry: { readonly what?: string; readonly minor?: number } = CAPS.delta_replace;
    expect(entry.minor).toBeUndefined();
    expect(entry.what).toMatch(/taken back/u);
    expect(ADVERTISED_CAPS).toContain("delta_replace");
    expect(CAP_LOWERINGS.map(([cap]) => cap)).toContain("delta_replace");
    const append: ServerFrame = { type: "delta", messageId: "m-1", text: "On it" };
    const replace: ServerFrame = { type: "delta", messageId: "m-1", text: "", replace: true };
    expect(forCaps(append, new Set())).toBe(append);
    expect(() => forCaps(replace, new Set())).toThrow(FrameError);
    expect(() => encodeServerFrame(replace, CAPS_MINOR)).toThrow(FrameError);
    expect(forCaps(replace, new Set(["delta_replace"]))).toBe(replace);
  });

  it("lists send_not_kept as a named capability, lowered by refusing an error of not_kept for a connection without it, every other error as it was", () => {
    const entry: { readonly what?: string; readonly minor?: number } = CAPS.send_not_kept;
    expect(entry.minor).toBeUndefined();
    expect(entry.what).toMatch(/not_kept/u);
    expect(ADVERTISED_CAPS).toContain("send_not_kept");
    const notKept: ServerFrame = { type: "error", code: "not_kept", version: "1.273", clientMessageId: "msg-1" };
    const refused: ServerFrame = { type: "error", code: "invalid_frame", version: "1.273", clientMessageId: "msg-1" };
    expect(() => forCaps(notKept, new Set())).toThrow(FrameError);
    expect(() => encodeServerFrame(notKept, CAPS_MINOR)).toThrow(FrameError);
    expect(forCaps(notKept, new Set(["send_not_kept"]))).toBe(notKept);
    expect(forCaps(refused, new Set())).toBe(refused);
  });

  it("lists feed_end as a named capability, with its words and no minor, lowered for a connection without it", () => {
    const entry: { readonly what?: string; readonly minor?: number } = CAPS.feed_end;
    expect(entry.minor).toBeUndefined();
    expect(entry.what).toMatch(/nothing new/u);
    expect(ADVERTISED_CAPS).toContain("feed_end");
    expect(CAP_LOWERINGS.map(([cap]) => cap)).toContain("feed_end");
  });

  it("lists remote_marks as a named capability, with its words and no minor", () => {
    const entry: { readonly what?: string; readonly minor?: number } = CAPS.remote_marks;
    expect(entry.minor).toBeUndefined();
    expect(entry.what).toMatch(/remote_marks/u);
    expect(ADVERTISED_CAPS).toContain("remote_marks");
  });

  it("lists remote_companion_files as a named capability, with its words and no minor, advertised, changing no frame", () => {
    const entry: { readonly what?: string; readonly minor?: number } = CAPS.remote_companion_files;
    expect(entry.minor).toBeUndefined();
    expect(entry.what).toMatch(/companion/u);
    expect(ADVERTISED_CAPS).toContain("remote_companion_files");
    expect(CAP_CLIENT_CHECKS.map(([cap]) => cap)).not.toContain("remote_companion_files");
    expect(CAP_LOWERINGS.map(([cap]) => cap)).not.toContain("remote_companion_files");
  });

  it("lists remote_attach_alone as a named capability, with its words and no minor", () => {
    const entry: { readonly what?: string; readonly minor?: number } = CAPS.remote_attach_alone;
    expect(entry.minor).toBeUndefined();
    expect(entry.what).toMatch(/no words/u);
    expect(ADVERTISED_CAPS).toContain("remote_attach_alone");
    expect(CAP_CLIENT_CHECKS.map(([cap]) => cap)).toContain("remote_attach_alone");
  });

  it("lists remote_session_attach as a named capability, with its words and no minor", () => {
    const entry: { readonly what?: string; readonly minor?: number } = CAPS.remote_session_attach;
    expect(entry.minor).toBeUndefined();
    expect(entry.what).toMatch(/session of the person's own/u);
    expect(ADVERTISED_CAPS).toContain("remote_session_attach");
  });

  it("lists routine_ran_now as a named capability, with its words and no minor", () => {
    const entry: { readonly what?: string; readonly minor?: number } = CAPS.routine_ran_now;
    expect(entry.minor).toBeUndefined();
    expect(entry.what).toMatch(/ranNow/u);
    expect(ADVERTISED_CAPS).toContain("routine_ran_now");
  });

  it("lists routine_run_end as a named capability, with its words and no minor", () => {
    const entry: { readonly what?: string; readonly minor?: number } = CAPS.routine_run_end;
    expect(entry.minor).toBeUndefined();
    expect(entry.what).toMatch(/content-free/u);
    expect(ADVERTISED_CAPS).toContain("routine_run_end");
  });

  it("lists pod_bundles as a named capability, with its words and no minor", () => {
    const entry: { readonly what?: string; readonly minor?: number } = CAPS.pod_bundles;
    expect(entry.minor).toBeUndefined();
    expect(entry.what).toMatch(/bundle_data/u);
    expect(ADVERTISED_CAPS).toContain("pod_bundles");
  });

  it("lists requests as a named capability with no minor, whose cards reach no connection that says it without contacts", () => {
    expect(CAPS.requests).not.toHaveProperty("minor");
    expect(ADVERTISED_CAPS).toContain("requests");
    expect(settleCaps(["contacts", "requests"])).toEqual(["contacts", "requests"]);
    const card: ServerFrame = { type: "request_gone", ids: ["D".repeat(22)] };
    expect(forCaps(card, new Set(ADVERTISED_CAPS))).toEqual(card);
    for (const said of ["contacts", "requests"]) {
      expect(() => forCaps(card, new Set(ADVERTISED_CAPS.filter((cap) => cap !== said)))).toThrow("unknown_frame");
    }
  });

  it("lists contacts as a named capability with no minor: a hello that says it settles it, and its frames reach no connection that didn't", () => {
    const entry: { readonly what?: string; readonly minor?: number } = CAPS.contacts;
    expect(entry.minor).toBeUndefined();
    expect(ADVERTISED_CAPS).toContain("contacts");
    expect(settleCaps(["contacts", "no_such_cap"])).toEqual(["contacts"]);
    // No minor is enough: only the name in the hello.
    expect(speaks({ minor: CAPS_MINOR, caps: new Set() }, "contacts")).toBe(false);
    expect(speaks({ minor: CAPS_MINOR, caps: new Set(["contacts"]) }, "contacts")).toBe(true);
    const lists: ServerFrame = { type: "contacts", blocked: 0, muted: 0, contacts: 0, waiting: [], openable: 0, notOpened: 0 };
    expect(forCaps(lists, new Set(["contacts"]))).toEqual(lists);
    expect(() => forCaps(lists, new Set())).toThrow(FrameError);
  });

  it("lists vault_pod as a named capability, with its words and no minor", () => {
    const entry: { readonly what?: string; readonly minor?: number } = CAPS.vault_pod;
    expect(entry.minor).toBeUndefined();
    expect(entry.what).toMatch(/pod_logins/u);
    expect(ADVERTISED_CAPS).toContain("vault_pod");
  });

  it("lists pod_made as a named capability, with its words and no minor", () => {
    const entry: { readonly what?: string; readonly minor?: number } = CAPS.pod_made;
    expect(entry.minor).toBeUndefined();
    expect(entry.what).toMatch(/pod_login_get/u);
    expect(ADVERTISED_CAPS).toContain("pod_made");
  });

  it("lists the names sorted, and advertises exactly the ones without a minor, but those an install says", () => {
    expect(CAP_NAMES).toEqual([...CAP_NAMES].sort());
    expect(new Set(CAP_NAMES).size).toBe(Object.keys(CAPS).length);
    expect(ADVERTISED_CAPS).toEqual(CAP_NAMES.filter((name) => !("minor" in CAPS[name]) && !INSTALL_CAPS.includes(name)));
    for (const name of INSTALL_CAPS) {
      expect(CAPS[name], name).not.toHaveProperty("minor");
    }
  });
});

describe("speaks", () => {
  it("is true from the minor a gate took, with or without the name", () => {
    expect(speaks(254, "tapped")).toBe(true);
    expect(speaks(300, "tapped")).toBe(true);
    expect(speaks(253, "tapped")).toBe(false);
    expect(speaks({ minor: 254, caps: new Set() }, "tapped")).toBe(true);
    expect(speaks({ minor: 253, caps: new Set() }, "tapped")).toBe(false);
  });

  it("is true for a named capability exactly when the connection's caps hold it; a bare number has none", () => {
    const registry = { new_thing: { what: "a change (#1)" }, old_gate: { minor: 5 } };
    const asked = "new_thing" as Cap;
    expect(speaks({ minor: 999, caps: new Set(["new_thing"]) }, asked, registry)).toBe(true);
    expect(speaks({ minor: 999, caps: new Set() }, asked, registry)).toBe(false);
    expect(speaks(999, asked, registry)).toBe(false);
    expect(speaks({ minor: 0, caps: new Set() }, "old_gate" as Cap, registry)).toBe(false);
    expect(speaks({ minor: 5, caps: new Set() }, "old_gate" as Cap, registry)).toBe(true);
    expect(speaks({ minor: 0, caps: new Set(["unknown"]) }, "unknown" as Cap, registry)).toBe(true);
  });
});

describe("settleCaps", () => {
  it("keeps the names this build knows, sorted and once, and ignores the others", () => {
    expect(settleCaps(["tapped", "no_such_cap", "activity", "tapped"])).toEqual(["activity", "tapped"]);
    expect(settleCaps(["no_such_cap"])).toEqual([]);
    expect(settleCaps([])).toEqual([]);
    expect(settleCaps(undefined)).toEqual([]);
  });
});

describe("forCaps and the encoder's fail-safe", () => {
  const pong: ServerFrame = { type: "pong" };
  const other = { type: "typing" } as unknown as ServerFrame;
  const lowering = (cap: Cap): readonly [Cap, (frame: ServerFrame) => ServerFrame] => [cap, () => other];
  // A capability that adds a whole frame lowers it to a refusal, as a type a minor does not define is refused.
  const refusing = (cap: Cap): readonly [Cap, (frame: ServerFrame) => ServerFrame] => [
    cap,
    () => {
      throw new FrameError("unknown_frame");
    },
  ];

  it("lowers for a speech without the capability and keeps the frame for one with it", () => {
    const lowerings = [lowering("tapped")];
    expect(forCaps(pong, new Set(), lowerings)).toBe(other);
    expect(forCaps(pong, new Set(["activity"]), lowerings)).toBe(other);
    expect(forCaps(pong, new Set(["tapped"]), lowerings)).toBe(pong);
  });

  it("holds a lowering for each named capability, and none for a gate that took a minor", () => {
    expect(CAP_LOWERINGS.map(([cap]) => cap)).toEqual([...CAP_LOWERINGS.map(([cap]) => cap)].sort());
    for (const [cap] of CAP_LOWERINGS) {
      expect(CAPS[cap], `${cap} is lowered by capability, so it takes no minor`).not.toHaveProperty("minor");
    }
  });

  it("writes a frame for a bare minor as for a speech of that minor and no capabilities", () => {
    const frames: ServerFrame[] = [pong, { type: "welcome", minor: 100, latestSeq: 0, serverMinor: 100 }];
    for (const frame of frames) {
      for (const minor of [100, 256, CAPS_MINOR]) {
        expect(encodeServerFrame(frame, minor)).toBe(encodeServerFrame(frame, { minor, caps: new Set() }));
      }
    }
  });

  it("is the one boundary: a capability's frame is lowered for a bare minor and for a speech without it, kept for one with it", () => {
    const lowerings = [refusing("tapped")];
    expect(() => encodeServerFrame(pong, 999, lowerings)).toThrow(FrameError);
    expect(() => encodeServerFrame(pong, { minor: 999, caps: new Set() }, lowerings)).toThrow(FrameError);
    expect(() => encodeServerFrame(pong, { minor: 999, caps: new Set(["activity"]) }, lowerings)).toThrow(FrameError);
    expect(encodeServerFrame(pong, { minor: 999, caps: new Set(["tapped"]) }, lowerings)).toBe(encodeServerFrame(pong));
  });
});

describe("no_gates", () => {
  it("is still settled for a device that names it, though nothing reads it", () => {
    expect(settleCaps(["no_gates", "attach_eight"])).toEqual(["attach_eight", "no_gates"]);
  });
});
