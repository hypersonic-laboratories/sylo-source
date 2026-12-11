// The Hub read through the person's Sylo (./live.ts): what a device believes of a head, an index and files it was handed, over a fake Sylo that serves publications signed by a
// test key. The real index is edited and signed again, as signed.test.ts does; the transport is a stand-in for the chat's `hub_get`, `hub_blob` and their answers.
import { SyloCrypto } from "@sylo/crypto";
import { loadModule } from "@sylo/crypto/node";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { beforeEach, describe, expect, test, vi } from "vitest";

import type { HubLiveEvent } from "@/core/chat/store";
import type { HeadFloor } from "@/features/apps-host/bundle";
import { decodeBase64 } from "./base64";
import type { SeedBundle } from "./catalogue";
import { forgetLiveFiles, type HubLiveTransport, higher, readLive } from "./live";
import type { PinnedKey } from "./pinned-keys";
import { seedFile as readSeedFile } from "./seed.testing";
import { at, hex, testSigner } from "./sign.testing";

const pin = vi.hoisted(() => ({ staging: [] as readonly PinnedKey[], production: [] as readonly PinnedKey[] }));
vi.mock("./pinned-keys", () => ({ PINNED_KEYS: pin }));

const real = readSeedFile("staging") as unknown as SeedBundle;
const crypto = await SyloCrypto.instantiate(await loadModule(), { environment: "staging" });
const index = JSON.parse(real.index.text) as { entries: Record<string, unknown>[]; withdrawn: unknown[] };
const signer = testSigner(crypto);
const other = testSigner(crypto, "another key");
const NOW = Date.UTC(2026, 10, 21);
const DAY_MS = 86_400_000;
const REPORT = "https://github.com/hypersonic-laboratories/sylo-hub-source/blob/main/community/skills/friend-skill/v1/report.md";

/** The first skill of the real index, as a community entry: a new id, and the members of hub 1.10. */
function communityOf(extra: Record<string, unknown> = {}): Record<string, unknown> {
  const skill = structuredClone(index.entries.find((each) => each.kind === "skill") as Record<string, unknown>);
  return { ...skill, id: "friend-skill", author: "octocat", review: "checked", report: REPORT, ...extra };
}

/** A fake Sylo: answers `hub_get` with a head and its index hash, and `hub_blob` with the file in one part, as the edge does. */
function sylo(bundle: SeedBundle, options: { speaks?: boolean; tamper?: (hash: string) => Uint8Array | undefined; same?: boolean } = {}) {
  const heard: HubLiveEvent[] = [];
  const sent: string[] = [];
  const listeners = new Set<(event: HubLiveEvent) => void>();
  const files = new Map<string, Uint8Array>();
  files.set(bundle.index.hash, new TextEncoder().encode(bundle.index.text));
  for (const [hash, text] of Object.entries(bundle.blobs)) files.set(hash, decodeBase64(text) as Uint8Array);
  const say = (event: HubLiveEvent) => queueMicrotask(() => [...listeners].forEach((listener) => listener(event)));
  const chat: HubLiveTransport = {
    takesHubLive: options.speaks !== false,
    hubGet(seq) {
      sent.push(`get:${seq ?? ""}`);
      if (options.same === true) say({ kind: "state", state: { type: "hub_state", unchanged: true } });
      else say({ kind: "state", state: { type: "hub_state", head: toUrl(bundle.head), index: bundle.index.hash } });
      return true;
    },
    hubBlob(hash) {
      sent.push(`blob:${hash}`);
      const bytes = options.tamper?.(hash) ?? files.get(hash);
      if (bytes === undefined) say({ kind: "data", data: { type: "hub_data", hash, missing: true } });
      else say({ kind: "data", data: { type: "hub_data", hash, part: 1, parts: 1, last: true, data: encodeBase64url(bytes) } });
      return true;
    },
    onHubLive(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  return { chat, sent, heard };
}

const toUrl = (standard: string): string => encodeBase64url(decodeBase64(standard) as Uint8Array);
const signed = (entries: Record<string, unknown>[], withdrawn: unknown[] = []) =>
  signer.seed({ ...index, entries, withdrawn }, real.blobs, { issued: NOW, expires: NOW + DAY_MS });
const live = (chat: HubLiveTransport, floor: HeadFloor = { generation: 0, seq: 0 }, held?: number) =>
  at(NOW + 1000, () => readLive(chat, "staging", floor, {}, held, 500));

beforeEach(() => {
  pin.staging = [{ generation: 1, publicKey: hex(signer.publicKey) }];
  forgetLiveFiles();
});

describe("the live Hub read through the Sylo", () => {
  test("a head the build's keys verify gives the catalogue, with a community entry's author, review and report", async () => {
    const { chat } = sylo(signed([...index.entries, communityOf()]));
    const got = await live(chat);
    expect(got.status).toBe("read");
    if (got.status !== "read") return;
    const entry = got.catalogue.skills.find((each) => each.id === "friend-skill");
    expect(entry).toMatchObject({ author: "octocat", review: "checked", report: REPORT });
    // Sylo's own entries carry none of the three
    expect(got.catalogue.skills.find((each) => each.id !== "friend-skill")?.author).toBeUndefined();
  });

  test("a head signed by a key the build does not pin is refused and the device keeps what it holds", async () => {
    pin.staging = [{ generation: 1, publicKey: hex(other.publicKey) }];
    const { chat } = sylo(signed(index.entries));
    expect(await live(chat)).toMatchObject({ status: "kept", why: "refused" });
  });

  test("a head at or below the device's floor is refused, and one above it is read", async () => {
    const { chat } = sylo(signed(index.entries));
    expect(await live(chat, { generation: 1, seq: 2 })).toMatchObject({ status: "kept", why: "refused", code: "rolled_back" });
    expect(await live(chat, { generation: 2, seq: 0 })).toMatchObject({ status: "kept", why: "refused", code: "rolled_back" });
    expect((await live(chat, { generation: 1, seq: 0 })).status).toBe("read");
    expect(higher({ generation: 1, seq: 9 }, { generation: 2, seq: 1 })).toEqual({ generation: 2, seq: 1 });
  });

  test("a head equal to the floor is read again when it is the very head the device holds, and refused when it is another or none is held", async () => {
    const { chat } = sylo(signed(index.entries));
    const first = await live(chat);
    if (first.status !== "read") throw new Error("expected a read");
    const { generation, seq } = first.catalogue.head;
    expect((await live(chat, { generation, seq, held: first.head })).status).toBe("read");
    expect(await live(chat, { generation, seq })).toMatchObject({ status: "kept", why: "refused", code: "rolled_back" });
    const other = sylo(signed([...index.entries, communityOf()]));
    expect(await live(other.chat, { generation, seq, held: first.head })).toMatchObject({ status: "kept", why: "refused", code: "rolled_back" });
    expect(higher({ generation, seq }, { generation, seq, held: first.head }).held).toBe(first.head);
  });

  test("an index that is not the one the head names is dropped", async () => {
    const bundle = signed(index.entries);
    const { chat } = sylo(bundle, { tamper: (hash) => (hash === bundle.index.hash ? new TextEncoder().encode(`${bundle.index.text} `) : undefined) });
    expect(await live(chat)).toMatchObject({ status: "kept", why: "failed" });
  });

  test("a file whose bytes are not the hash it was asked for leaves its entry out and no bytes of it are read", async () => {
    const bundle = signed([...index.entries, communityOf()]);
    const skill = communityOf();
    const body = skill.body as string;
    const { chat } = sylo(bundle, { tamper: (hash) => (hash === body ? new TextEncoder().encode("not the body") : undefined) });
    const got = await live(chat);
    expect(got.status).toBe("read");
    if (got.status !== "read") return;
    expect(got.catalogue.skills.some((each) => each.id === "friend-skill")).toBe(false);
    expect(got.catalogue.skipped.some((each) => each.id === "friend-skill" && each.code === "hash_mismatch")).toBe(true);
  });

  test("a report outside the public repository, a review of another word and an author that is no login are not drawn", async () => {
    const { chat } = sylo(signed([...index.entries, communityOf({ report: "https://example.com/report.md", review: "great", author: "not a login!" })]));
    const got = await live(chat);
    if (got.status !== "read") throw new Error("not read");
    const entry = got.catalogue.skills.find((each) => each.id === "friend-skill");
    expect(entry).toBeDefined();
    expect(entry?.report).toBeUndefined();
    expect(entry?.review).toBeUndefined();
    expect(entry?.author).toBeUndefined();
  });

  test("an entry whose file the head withdrew is named as withdrawn, with its kind", async () => {
    const entry = communityOf();
    const { chat } = sylo(signed([...index.entries, entry], [{ hash: entry.body, entry: "friend-skill", why: "security" }]));
    const got = await live(chat);
    if (got.status !== "read") throw new Error("not read");
    expect(got.catalogue.withdrawn).toContainEqual(expect.objectContaining({ id: "friend-skill", kind: "skill", author: "octocat" }));
    expect(got.catalogue.skills.some((each) => each.id === "friend-skill")).toBe(false);
  });

  test("a connection that does not speak hub_live sends nothing and keeps the seed", async () => {
    const { chat, sent } = sylo(signed(index.entries), { speaks: false });
    expect(await live(chat)).toEqual({ status: "kept", why: "no_live" });
    expect(sent).toEqual([]);
  });

  test("the Sylo saying it is unchanged keeps what is held, and the held seq is what was sent", async () => {
    const { chat, sent } = sylo(signed(index.entries), { same: true });
    expect(await live(chat, { generation: 1, seq: 1 }, 7)).toEqual({ status: "kept", why: "unchanged" });
    expect(sent).toEqual(["get:7"]);
  });

  test("files the build carries are not asked for again", async () => {
    const bundle = signed(index.entries);
    const { chat, sent } = sylo(bundle);
    const got = await at(NOW + 1000, () => readLive(chat, "staging", { generation: 0, seq: 0 }, real.blobs, undefined, 500));
    expect(got.status).toBe("read");
    expect(sent.filter((each) => each.startsWith("blob:")).map((each) => each.slice(5))).toEqual([bundle.index.hash]);
  });
});
