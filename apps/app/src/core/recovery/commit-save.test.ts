// Saving recovery words where the account can put them on record (crypto objects spec, rule 330; backend API spec, rule 196): on a phone
// whose own key the account trusts, the words' key is committed in a head posted with their wrap in the one request, and no wrap is ever
// stored on its own; anywhere else the wrap is stored as before. The device stands in: the head is the crypto core's, on a native instance.
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { describe, expect, test } from "vitest";
import type { DevicePlatform } from "../device/enroll.ts";
import type { RotatingDevice } from "../rotation/device.ts";
import type { SavedKit } from "./kit-store.ts";
import { createRecovery, type WordsDevice } from "./recovery.ts";

const ORIGIN = "https://api.example.com";
const WORDS = Array.from({ length: 24 }, () => "abandon").join(" ");
const WRAP = Uint8Array.of(7, 7);
const HEAD = Uint8Array.of(9, 9, 9);
const GENESIS = Uint8Array.of(1);

const ID = encodeBase64url(new Uint8Array(32));

/** The backend's answer to one request: the chain it holds, the wrap it serves, a head taken (or `post`, its refusal), a wrap stored. */
function answer(request: string, body: unknown, served: string[], post: Response | undefined): Response {
  if (request.startsWith("GET /v1/bundle")) {
    return Response.json({ heads: served });
  }
  if (request === "GET /v1/ark-wrap") {
    return Response.json({ wrap: encodeBase64url(WRAP), id: ID, at: 1 });
  }
  if (request === "PUT /v1/ark-wrap") {
    return Response.json({ id: ID, at: 1 });
  }
  if (request !== "POST /v1/bundle") {
    return Response.json({ error: "not_found" }, { status: 404 });
  }
  if (post === undefined && typeof body === "object" && body !== null) {
    served.push(String(Reflect.get(body, "head")));
  }
  return post ?? Response.json({ seq: 1, id: ID });
}

function made(
  options: {
    platform?: DevicePlatform;
    trusted?: boolean;
    committed?: boolean;
    post?: Response;
    check?: string;
    kitWords?: string;
    opens?: boolean;
    off?: boolean;
  } = {},
) {
  const requests: { method: string; path: string; body: unknown }[] = [];
  const reported: string[] = [];
  const log: string[] = [];
  /** What each join was asked of the words' trust statement. */
  const joins: (boolean | undefined)[] = [];
  const served: string[] = [encodeBase64url(GENESIS)];
  const fetchFn = async (url: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const path = String(url).slice(ORIGIN.length);
    const method = init?.method ?? "GET";
    const body: unknown = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    requests.push({ method, path, body });
    return answer(`${method} ${path}`, body, served, options.post);
  };
  const device: WordsDevice = {
    account: () => new Uint8Array(32),
    recoveryWords: () => ({ words: WORDS, wrap: WRAP }),
    requestProof: () => Uint8Array.of(5),
    commitsRecovery: () => options.committed === true,
    rotating: () => ({ signers: () => ({ committed: false, biometric: options.trusted !== false, homeElsewhere: false, wrapNamed: false }) }) as RotatingDevice,
    signRecoveryCommit: async (input) => {
      log.push(`sign:${input.words === WORDS}:${input.wrap.join()}`);
      return options.check === undefined ? { ok: true, head: HEAD, keep: async () => void log.push("keep") } : { ok: false, code: options.check };
    },
    opensWrap: () => options.opens !== false,
    adoptChain: async () => true,
  };
  const kit = options.kitWords === undefined ? undefined : ({ find: async () => options.kitWords } as unknown as SavedKit);
  const recovery = createRecovery({
    target: { origin: ORIGIN, backendToken: async () => "token", fetch: fetchFn },
    devices: {
      current: async () => device,
      join: async (asked) => {
        joins.push(asked.trust);
        return { ok: false, code: "unused" };
      },
      joined: async () => undefined,
    },
    platform: options.platform ?? "ios",
    reportSave: (code) => reported.push(code),
    // the build offers it (RELEASE.lockOut), but where a test says it doesn't
    ...(options.off === true ? {} : { commits: true }),
    ...(kit === undefined ? {} : { kit }),
  });
  const writes = () => requests.filter((request) => request.method !== "GET").map((request) => `${request.method} ${request.path}`);
  return { recovery, requests, reported, log, writes, joins };
}

describe("saving new words on a phone the account trusts", () => {
  test("commits them in a head posted with their wrap, in one request, and stores no wrap on its own", async () => {
    const m = made();
    const shown = await m.recovery.show();
    expect(await shown?.save()).toEqual({ ok: true });
    expect(m.writes()).toEqual(["POST /v1/bundle"]);
    const posted = m.requests.find((request) => request.method === "POST")?.body as { head: string; wrap: string };
    expect(decodeBase64url(posted.head)).toEqual(HEAD);
    expect(decodeBase64url(posted.wrap)).toEqual(WRAP);
    expect(m.log).toEqual([`sign:true:${WRAP.join()}`, "keep"]);
    // a second press sends nothing more: the account took them
    expect(await shown?.save()).toEqual({ ok: true });
    expect(m.writes()).toEqual(["POST /v1/bundle"]);
  });

  test.each([
    ["wrap_mismatch", undefined],
    ["bundle_refused", "statement_missing"],
    ["chain_held", undefined],
  ])("a head the backend refuses (%s) is words not saved, told with its code and nothing else", async (error, detail) => {
    const m = made({ post: Response.json({ error, ...(detail === undefined ? {} : { detail }) }, { status: 409 }) });
    expect(await (await m.recovery.show())?.save()).toEqual({ ok: false, problem: "refused" });
    expect(m.reported).toEqual([`commit_words:${detail ?? error}`]);
    expect(m.log).not.toContain("keep");
  });

  test("a dismissed check saves nothing and sends nothing", async () => {
    const m = made({ check: "cancelled" });
    expect(await (await m.recovery.show())?.save()).toEqual({ ok: false, problem: "refused" });
    expect(m.writes()).toEqual([]);
  });
});

describe("saving new words anywhere else", () => {
  test.each([
    ["a browser", { platform: "web" as const }],
    ["the desktop app", { platform: "macos" as const }],
    ["a phone whose key the account doesn't trust", { trusted: false }],
  ])("%s stores the wrap as before, with no head", async (_name, options) => {
    const m = made(options);
    expect(await (await m.recovery.show())?.save()).toEqual({ ok: true });
    expect(m.writes()).toEqual(["PUT /v1/ark-wrap"]);
    expect(m.log).toEqual([]);
  });
});

describe("a build that doesn't offer it (RELEASE.lockOut off)", () => {
  test("saves words as it always did: the wrap alone, no head, no recovery key on record, on the very phone that could", async () => {
    const m = made({ off: true });
    expect(await (await m.recovery.show())?.save()).toEqual({ ok: true });
    expect(m.writes()).toEqual(["PUT /v1/ark-wrap"]);
    expect(m.requests.some((request) => request.method === "POST")).toBe(false);
    expect(m.log).toEqual([]);
  });

  test("never asks for words to be put on record, and commits none from the Kit", async () => {
    const m = made({ off: true, kitWords: WORDS });
    expect(await m.recovery.commitment?.()).toBe("unable");
    expect(await m.recovery.commitSaved?.()).toMatchObject({ ok: false });
    expect(m.writes()).toEqual([]);
    expect(m.log).toEqual([]);
  });
});

describe("a join with the recovery words", () => {
  test("asks for the words' trust statement only in a build that offers a lock-out", async () => {
    const on = made();
    await on.recovery.join(WORDS);
    expect(on.joins).toEqual([true]);
    const off = made({ off: true });
    await off.recovery.join(WORDS);
    expect(off.joins).toEqual([undefined]);
  });
});

describe("replacing words that are on record, where nothing here may sign for it", () => {
  test.each([
    ["a browser", { platform: "web" as const }],
    ["the desktop app", { platform: "macos" as const }],
    ["a phone whose key the account doesn't trust", { trusted: false }],
  ])("%s shows no words and says they are replaced elsewhere, with nothing sent", async (_name, options) => {
    const m = made({ ...options, committed: true });
    expect(await m.recovery.wordsBlock?.()).toBe("elsewhere");
    expect(await m.recovery.show()).toBeUndefined();
    expect(m.writes()).toEqual([]);
  });

  test("a phone the account trusts still makes and commits new ones; an account with none on record is blocked nowhere", async () => {
    const trusted = made({ committed: true });
    expect(await trusted.recovery.wordsBlock?.()).toBeUndefined();
    expect(await (await trusted.recovery.show())?.save()).toEqual({ ok: true });
    expect(trusted.writes()).toEqual(["POST /v1/bundle"]);
    expect(await made({ platform: "web" }).recovery.wordsBlock?.()).toBeUndefined();
  });
});

describe("where the account's words stand, and the Kit's one-check commitment", () => {
  test("on record, due on a phone that can, and not for this device to do anywhere else", async () => {
    expect(await made({ committed: true }).recovery.commitment?.()).toBe("committed");
    expect(await made().recovery.commitment?.()).toBe("due");
    expect(await made({ platform: "web" }).recovery.commitment?.()).toBe("unable");
    expect(await made({ trusted: false }).recovery.commitment?.()).toBe("unable");
  });

  test("the words saved in the phone's Kit are committed with the wrap the backend serves, once they open it", async () => {
    const m = made({ kitWords: WORDS });
    expect(await m.recovery.commitSaved?.()).toEqual({ ok: true });
    expect(m.writes()).toEqual(["POST /v1/bundle"]);
    expect(m.log).toEqual([`sign:true:${WRAP.join()}`, "keep"]);
  });

  test("Kit words the account no longer takes commit nothing, and a phone with no Kit says so", async () => {
    const stale = made({ kitWords: WORDS, opens: false });
    expect(await stale.recovery.commitSaved?.()).toEqual({ ok: false, code: "words_mismatch" });
    expect(stale.writes()).toEqual([]);
    expect(await made().recovery.commitSaved?.()).toEqual({ ok: false, code: "no_kit" });
  });
});
