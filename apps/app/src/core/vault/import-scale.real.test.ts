// An import of a thousand rows against the real crypto core: every row of the file is counted once, the saves go a few changesets at a time
// (never a request a record), the screen is told how far it is, a stop leaves every record whole, and a failure says what it cost: a refusal
// about one record costs that record, an outage or a refusal every changeset shares costs a request a changeset, a conflict is never split, and
// a login is never lost while its authenticator code is stored.
import { type DevDevice, SyloCrypto } from "@sylo/crypto";
import { loadModule } from "@sylo/crypto/node";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { describe, expect, it } from "vitest";
import { AppDevice } from "../device/app-device.ts";
import type { FetchFn } from "../device/enroll.ts";
import { fakeBackend } from "../device/test-backend.ts";
import { fakeKeys } from "../device/test-keys.ts";
import { type DeviceStore, memoryStore } from "../platform/device-store.ts";
import type { BackendTarget } from "../recovery/backend.ts";
import { type ImportPlatform, importPicked } from "./import-file.ts";
import type { VaultKeys } from "./keys.ts";
import { vaultRecords } from "./records.ts";
import { password, roboformExport } from "./test-export.ts";
import { fakeAccount, fakeVaultBackend } from "./test-vault.ts";
import { type ImportProgress, type ImportReport, VaultCore } from "./vault-core.ts";

const NOW = Date.UTC(2026, 9, 21, 12, 0, 0);
const cachedModule = await loadModule();
const crypto = async () => SyloCrypto.instantiate(cachedModule, { environment: "staging" });
const checker = SyloCrypto.instantiate(cachedModule, { environment: "staging" });

/** The nine counts that say what became of a row of the file, and the rows a record that wasn't stored cost: they add up to the file's rows. */
function accounted({ counts, unsaved }: ImportReport): number {
  const { logins, restored, duplicate, repeated, merged, other, notWebsite, unreadable, neverFill } = counts;
  return logins + restored + duplicate + repeated + merged + other + notWebsite + unreadable + neverFill + unsaved;
}

const bytes = (text: string) => new TextEncoder().encode(text);

/** A synthetic RoboForm export of `rows` logins, each with an authenticator key of its own in a form field (base32 text that is nobody's). */
function keyedExport(rows: number): string {
  const key = (i: number) =>
    `${i
      .toString(6)
      .padStart(4, "0")
      .replace(/[0-5]/g, (digit) => "ABCDEF"[Number(digit)] ?? "A")}JBSWY3DPEHPK3PXPJBSWY3DPEHPK`;
  const head = "Name,Url,MatchUrl,Login,Pwd,Note,Folder,RfFieldsV2";
  const lines = Array.from(
    { length: rows },
    (_, i) => `Site ${i},https://site${i}.example.test/signin,,u${i}@example.test,${password(`k${i}`)},,Work,"TOTP Key$,,,txt,${key(i)}"`,
  );
  return `${[head, ...lines].join("\n")}\n`;
}

/** A changeset request, as a test decides what becomes of it: its number from 1, its id, and the kind and id of each change. */
interface Sent {
  readonly count: number;
  readonly id: string;
  readonly changes: readonly { readonly kind: string; readonly id: string }[];
}
/** What a request meets: no answer, the backend's write made and its answer lost, or a refusal with a status and a JSON body (none when `json` is absent). */
type Failure = "network" | "lost" | { readonly status: number; readonly json?: unknown };

/** A desktop's dev device of an account made before the vault, a phone that joined it, their backend and their vaults. */
async function account(fail: (sent: Sent) => Failure | undefined = () => undefined, seenStore: DeviceStore = memoryStore()) {
  const clock = { now: NOW };
  const store = memoryStore();
  const dev: DevDevice = (await crypto()).createDevDevice();
  const at = NOW - 86_400_000;
  const made = dev.genesis({ at, epochs: ["connectors", "conversation", "core", "profile"].map((scope) => ({ scope, epoch: 1, from: at })) });
  if (!made.ok) {
    throw new Error(made.code);
  }
  await store.set("sylo.device", JSON.stringify({ file: encodeBase64url(dev.export()), heads: [encodeBase64url(made.head)] }));
  const desktop = await AppDevice.open(store, "staging", { now: () => clock.now, crypto, keys: null });
  const server = fakeBackend(checker, made.head);
  const words = desktop.recoveryWords();
  if (words === undefined) {
    throw new Error("no words");
  }
  const keys = fakeKeys();
  const joined = await AppDevice.join(
    memoryStore(),
    "staging",
    { heads: [...server.heads], words: words.words, wrap: words.wrap },
    { now: () => clock.now, crypto, keys },
  );
  if (!joined.ok) {
    throw new Error(joined.code);
  }
  server.heads.push(joined.joining.head);
  const phone = await joined.joining.keep();
  await desktop.adoptChain([...server.heads]);
  const records = fakeVaultBackend(fakeAccount(1));
  const bodies: string[] = [];
  const calls: string[] = [];
  const changesets: number[] = [];
  const sent: Sent[] = [];
  const forward = (url: string, init: Parameters<FetchFn>[1]) =>
    new URL(url).pathname.startsWith("/v1/bundle") ? server.fetch(url, init) : (records.target.fetch as FetchFn)(url, init);
  /** A changeset request as the test's `fail` decides: forwarded, never answered, answered after its write, or refused. */
  const changeset = async (url: string, init: Parameters<FetchFn>[1]): Promise<Response> => {
    changesets.push(String(init.body ?? "").length);
    const body = JSON.parse(String(init.body ?? "")) as { id: string; changes: { kind: string; id: string }[] };
    const request: Sent = { count: changesets.length, id: body.id, changes: body.changes.map(({ kind, id }) => ({ kind, id })) };
    sent.push(request);
    const failure = fail(request);
    if (failure === undefined) {
      bodies.push(String(init.body ?? ""));
      return forward(url, init);
    }
    if (failure === "lost") {
      await forward(url, init);
    }
    if (typeof failure === "string") {
      throw new TypeError("no answer");
    }
    return new Response(failure.json === undefined ? "gateway trouble" : JSON.stringify(failure.json), { status: failure.status });
  };
  const fetch: FetchFn = async (url, init) => {
    calls.push(`${init.method ?? "GET"} ${new URL(url).pathname}`);
    if (new URL(url).pathname === "/v1/changesets") {
      return changeset(url, init);
    }
    bodies.push(String(init.body ?? ""));
    return forward(url, init);
  };
  const target: BackendTarget = { origin: "https://api.example.com", backendToken: async () => "token", fetch };
  const vaultOf = (device: AppDevice, wrap: (held: VaultKeys) => VaultKeys = (held) => held) =>
    new VaultCore({
      keys: async () => wrap(device.vaultKeys()),
      records: vaultRecords(target),
      target,
      store: seenStore,
      now: () => clock.now,
    });
  return { clock, desktop, phone, keys, records, bodies, calls, changesets, sent, vaultOf };
}

describe("an import of a thousand rows", { timeout: 60_000 }, () => {
  it("counts every row once, saves it in a few changesets, and tells the screen how far it is", async () => {
    const { phone, changesets, vaultOf } = await account();
    const vault = vaultOf(phone);
    await vault.refresh();
    const { csv, rows } = roboformExport(1000);
    const told: ImportProgress[] = [];
    const imported = await vault.importFile({ bytes: bytes(csv) }, { onProgress: (progress) => told.push(progress) });
    expect(imported.ok).toBe(true);
    if (!imported.ok) {
      return;
    }
    const { report } = imported;
    expect(report.counts.rows).toBe(rows);
    expect(accounted(report)).toBe(rows);
    // The file has rows that repeat a login with a note added after the plain one: those used to be counted nowhere.
    expect(report.counts.merged).toBeGreaterThan(0);
    expect(report.counts).toMatchObject({ other: 40, unreadable: 1, secondPassword: 40, noPassword: 40 });
    // Into an empty Vault nothing was "already in" it: a row that repeats an earlier row of the file is the file's own repeat, said as one.
    expect(report.counts.duplicate).toBe(0);
    expect(report.counts.repeated).toBeGreaterThan(0);
    expect(report.unsaved).toBe(0);
    expect(vault.getSnapshot().logins).toHaveLength(report.counts.logins);
    // Ten changesets of a hundred, not a request for each of the logins.
    expect(changesets.length).toBeLessThanOrEqual(Math.ceil(report.records / 100) + 1);
    expect(told[0]).toEqual({ stage: "reading" });
    const saving = told.filter((progress): progress is Extract<ImportProgress, { stage: "saving" }> => progress.stage === "saving");
    expect(saving[0]).toEqual({ stage: "saving", saved: 0, total: report.records });
    expect(saving.at(-1)).toEqual({ stage: "saving", saved: report.records, total: report.records });
    expect(saving.map((progress) => progress.saved)).toEqual([...saving.map((progress) => progress.saved)].sort((a, b) => a - b));
  });

  it("imported again adds nothing: every login is the Vault's already, by value", async () => {
    const { phone, vaultOf } = await account();
    const vault = vaultOf(phone);
    await vault.refresh();
    const { csv, rows } = roboformExport(400);
    const first = await vault.importFile({ bytes: bytes(csv) });
    const second = await vault.importFile({ bytes: bytes(csv) });
    expect(first.ok && second.ok).toBe(true);
    if (!first.ok || !second.ok) {
      return;
    }
    expect(second.report.counts).toMatchObject({ logins: 0, rows });
    expect(accounted(second.report)).toBe(rows);
    expect(vault.getSnapshot().logins).toHaveLength(first.report.counts.logins);
  });

  it("stopped between two changesets leaves every saved record whole, and the same file again adds the rest and no more", async () => {
    const { phone, records, vaultOf } = await account();
    const vault = vaultOf(phone);
    await vault.refresh();
    const { csv, rows } = roboformExport(1000);
    const stop = new AbortController();
    const stopped = await vault.importFile(
      { bytes: bytes(csv) },
      { signal: stop.signal, onProgress: (progress) => progress.stage === "saving" && progress.saved >= 100 && stop.abort() },
    );
    expect(stopped.ok).toBe(true);
    if (!stopped.ok) {
      return;
    }
    const { report } = stopped;
    expect(report.stopped).toBe(true);
    expect(report.unsaved).toBeGreaterThan(0);
    expect(accounted(report)).toBe(rows);
    // What the backend holds is exactly what the report says was saved, each record whole at version 1, and the screen lists the same.
    expect(records.records.size).toBe(report.records - report.unsaved - report.unsavedCodes);
    expect([...records.records.values()].every((stored) => stored.version === 1 && stored.envelope !== undefined)).toBe(true);
    expect(vault.getSnapshot().logins).toHaveLength(report.counts.logins);
    const rest = await vault.importFile({ bytes: bytes(csv) });
    const whole = await account();
    const all = whole.vaultOf(whole.phone);
    await all.refresh();
    await all.importFile({ bytes: bytes(csv) });
    expect(rest.ok).toBe(true);
    // Stopped then finished holds what one whole import holds.
    expect(vault.getSnapshot().logins.length).toBe(all.getSnapshot().logins.length);
    expect(rest.ok && rest.report.unsaved).toBe(0);
  });

  it("that loses its connection after some changesets says how many logins it could not save, and every row is still counted", async () => {
    const { phone, records, vaultOf } = await account(({ count }) => (count >= 4 ? "network" : undefined));
    const vault = vaultOf(phone);
    await vault.refresh();
    const { csv, rows } = roboformExport(1000);
    const imported = await vault.importFile({ bytes: bytes(csv) });
    expect(imported.ok).toBe(true);
    if (!imported.ok) {
      return;
    }
    const { report } = imported;
    expect(report.unsaved).toBeGreaterThan(0);
    expect(report.stopped).toBeUndefined();
    expect(accounted(report)).toBe(rows);
    expect(records.records.size).toBe(report.records - report.unsaved - report.unsavedCodes);
    expect(vault.getSnapshot().logins).toHaveLength(report.counts.logins);
  });
});

describe("a changeset the backend does not apply", { timeout: 60_000 }, () => {
  const refusal = (error: string, status = 400): Failure => ({ status, json: { error } });
  /** An import of the thousand-row file through `fail`: the report, what the backend holds, and how many changesets went out. */
  async function importing(fail: (sent: Sent) => Failure | undefined, options: Parameters<VaultCore["importFile"]>[1] = {}) {
    const rig = await account(fail);
    const vault = rig.vaultOf(rig.phone);
    await vault.refresh();
    const { csv, rows } = roboformExport(1000);
    const before = rig.calls.length;
    const imported = await vault.importFile({ bytes: bytes(csv) }, options);
    if (!imported.ok) {
      throw new Error(imported.code);
    }
    return { ...rig, vault, rows, report: imported.report, before, batches: Math.ceil(imported.report.records / 100) };
  }

  it("that is refused for one record costs that record, found by halving, and no neighbour", async () => {
    let bad: string | undefined;
    const { report, records, rows, changesets, batches } = await importing(({ changes }) => {
      bad ??= changes[6]?.id;
      return changes.some((change) => change.id === bad) ? refusal("invalid_envelope") : undefined;
    });
    expect(report.unsaved).toBe(1);
    expect(report.stopped).toBeUndefined();
    expect(accounted(report)).toBe(rows);
    expect(records.records.size).toBe(report.records - 1);
    // One extra request a halving of a hundred, at most twice over (about log2 of the batch), never a request a record.
    expect(changesets.length).toBeLessThanOrEqual(batches + 2 * 7);
  });

  it("that is refused as too large for one record costs that record alone, found by halving, and no neighbour", async () => {
    let bad: string | undefined;
    const { report, records, rows } = await importing(({ changes }) => {
      bad ??= changes[3]?.id;
      return changes.some((change) => change.id === bad) ? refusal("too_large", 413) : undefined;
    });
    expect(report.unsaved).toBe(1);
    expect(report.stopped).toBeUndefined();
    expect(accounted(report)).toBe(rows);
    expect(records.records.size).toBe(report.records - 1);
  });

  it.each([
    ["a bare 5xx", { status: 503 } satisfies Failure, 8],
    ["an expired token", refusal("unauthenticated", 401), 4],
    ["a clock the backend says is off", refusal("stale_request", 401), 4],
    ["a proof the backend refuses", refusal("proof_refused", 401), 4],
    ["an epoch that turned", refusal("wrong_epoch"), 4],
    ["a replayed request", refusal("replayed_request", 401), 4],
  ])("that meets %s on every changeset is sent about once each, not halved down to records", async (_name, failure, most) => {
    const { report, records, rows, changesets, batches } = await importing(() => failure);
    // Four in flight when the first answer says every changeset shares it (a bare 5xx once more each, under its own id): far under the batches' halves.
    expect(changesets.length).toBeLessThanOrEqual(most);
    expect(changesets.length).toBeLessThan(batches * 2);
    expect(report.unsaved + report.unsavedCodes).toBe(report.records);
    expect(accounted(report)).toBe(rows);
    expect(records.records.size).toBe(0);
  });

  it.each([
    ["a lost answer", "lost" as Failure],
    ["a bare 5xx", { status: 502 } as Failure],
    ["the backend's own catch-all", refusal("internal", 500)],
    ["the backend saying it is unavailable", refusal("unavailable", 503)],
  ])("whose first send meets %s is sent again under the same id and reported saved", async (_name, failure) => {
    const { report, records, rows, changesets, sent, batches, vault } = await importing(({ count }) => (count === 1 ? failure : undefined));
    expect(report.unsaved).toBe(0);
    expect(accounted(report)).toBe(rows);
    expect(records.records.size).toBe(report.records);
    expect(vault.getSnapshot().logins).toHaveLength(report.counts.logins);
    expect(changesets.length).toBe(batches + 1);
    const again = sent.filter((request) => request.id === sent[0]?.id);
    expect(again).toHaveLength(2);
    expect(new Set(sent.map((request) => request.id)).size).toBe(batches);
  });

  it("that conflicts in every record is lost whole and never halved", async () => {
    const { report, records, rows, changesets, batches } = await importing(({ count, changes }) =>
      count === 1 ? { status: 409, json: { error: "version_conflict", conflicts: changes.map((_, index) => ({ index, version: 3 })) } } : undefined,
    );
    expect(changesets.length).toBe(batches);
    expect(report.unsaved).toBe(100);
    expect(accounted(report)).toBe(rows);
    expect(records.records.size).toBe(report.records - 100);
  });

  it("that conflicts in some records leaves those out and sends the rest again, the vault read once after, never in the middle", async () => {
    const { report, records, rows, changesets, batches, calls, before, vault } = await importing(({ count }) =>
      count === 1
        ? {
            status: 409,
            json: {
              error: "version_conflict",
              conflicts: [
                { index: 0, version: 2 },
                { index: 5, version: 1 },
              ],
            },
          }
        : undefined,
    );
    expect(changesets.length).toBe(batches + 1);
    expect(report.unsaved).toBe(2);
    expect(accounted(report)).toBe(rows);
    expect(records.records.size).toBe(report.records - 2);
    await vault.refresh();
    const during = calls.slice(before);
    const lastWrite = during.lastIndexOf("POST /v1/changesets");
    // a read of the vault is its records or, for a device that holds them, the change feed since its cursor
    const firstRead = during.findIndex((call) => call.startsWith("GET /v1/records") || call.startsWith("GET /v1/changes"));
    expect(firstRead).toBeGreaterThan(lastWrite);
  });

  it("that names a record outside the changeset is not sent again", async () => {
    const { report, rows, changesets } = await importing(() => ({
      status: 409,
      json: {
        error: "version_conflict",
        conflicts: [
          { index: 9999, version: 1 },
          { index: -1, version: 1 },
          { index: 1.5, version: 1 },
        ],
      },
    }));
    expect(changesets.length).toBeLessThanOrEqual(4);
    expect(report.unsaved).toBe(report.records);
    expect(accounted(report)).toBe(rows);
  });

  it("that is being halved when the person stops is not sent further", async () => {
    const stop = new AbortController();
    const { report, records, rows, changesets } = await importing(
      ({ count }) => {
        if (count === 1) {
          return refusal("invalid_request");
        }
        stop.abort();
        return undefined;
      },
      { signal: stop.signal },
    );
    expect(report.stopped).toBe(true);
    expect(changesets.length).toBe(4);
    expect(accounted(report)).toBe(rows);
    expect(records.records.size).toBe(report.records - report.unsaved - report.unsavedCodes);
  });

  it("that is clean reads nothing again, and saves each login with its authenticator code", async () => {
    const rig = await account();
    const vault = rig.vaultOf(rig.phone);
    await vault.refresh();
    const before = rig.calls.length;
    const imported = await vault.importFile({ bytes: bytes(keyedExport(250)) });
    expect(imported.ok && imported.report).toMatchObject({ unsaved: 0, unsavedCodes: 0, counts: { logins: 250, codes: 250 } });
    expect(rig.calls.slice(before).some((call) => call.startsWith("GET /v1/records"))).toBe(false);
    // Each changeset holds whole units: a code is always in the changeset of its login.
    for (const { changes } of rig.sent) {
      const kinds = changes.map((change) => change.kind);
      expect(kinds.filter((kind) => kind === "login").length).toBe(kinds.filter((kind) => kind === "otp").length);
    }
    expect(vault.getSnapshot().seeds).toHaveLength(250);
  });

  it("that refuses a login refuses its code with it, and no code is stored without its login", async () => {
    let bad: string | undefined;
    const rig = await account(({ changes }) => {
      bad ??= changes[0]?.id;
      return changes.some((change) => change.id === bad) ? refusal("invalid_envelope") : undefined;
    });
    const vault = rig.vaultOf(rig.phone);
    await vault.refresh();
    const imported = await vault.importFile({ bytes: bytes(keyedExport(250)) });
    expect(imported.ok && imported.report).toMatchObject({ unsaved: 1, unsavedCodes: 1 });
    const snapshot = vault.getSnapshot();
    expect(snapshot.logins).toHaveLength(249);
    expect(snapshot.seeds).toHaveLength(249);
    const ids = new Set(snapshot.logins.map((login) => login.id));
    expect(snapshot.seeds.every((seed) => seed.login !== undefined && ids.has(seed.login))).toBe(true);
    expect(rig.records.records.size).toBe(498);
  });

  it("keeps every version met in the saved copy, whichever save the store finishes last", async () => {
    // Each save of the map takes less time than the one before it, by more than a changeset takes, so saves made without waiting for one another end with the oldest.
    const inner = memoryStore();
    let saves = 0;
    const store: DeviceStore = {
      ...inner,
      set: async (key, value) => {
        if (key.startsWith("sylo.vault.seen")) {
          saves += 1;
          await new Promise((resolve) => setTimeout(resolve, Math.max(0, 440 - saves * 40)));
        }
        await inner.set(key, value);
      },
    };
    const rig = await account(() => undefined, store);
    const vault = rig.vaultOf(rig.phone);
    await vault.refresh();
    const imported = await vault.importFile({ bytes: bytes(roboformExport(1000).csv) });
    expect(imported.ok).toBe(true);
    const saved = await inner.get(`sylo.vault.seen.${encodeBase64url(rig.phone.vaultKeys().account())}`);
    const met = JSON.parse(saved ?? "{}") as Record<string, number>;
    expect(Object.keys(met)).toHaveLength(rig.records.records.size);
  });
});

describe("the offer to delete the export file", () => {
  /** The import of a file as the app runs it (the chooser, then the core reading the pick), the core given the file's bytes in place of a path. */
  async function picked(csv: string, fail?: (sent: Sent) => Failure | undefined, wrap?: (held: VaultKeys) => VaultKeys) {
    const { phone, vaultOf } = await account(fail);
    const vault = vaultOf(phone, wrap);
    await vault.refresh();
    const reader = {
      importFile: (_file: unknown, options: Parameters<typeof vault.importFile>[1]) => vault.importFile({ bytes: bytes(csv) }, options),
    } as unknown as VaultCore;
    const platform: ImportPlatform = { pick: async () => ({ uri: "pick:1", handle: "1" }), discard: async () => undefined, erase: async () => true };
    return importPicked(reader, platform);
  }
  const clean = `name,url,login,pwd,note,folder,rffieldsv2\n${Array.from({ length: 25 }, (_, i) => `Site ${i},https://site${i}.example.test/,u${i},pw${i},note ${i},Synthetic,`).join("\n")}\n`;

  it("is made when every row of a clean file is in the Vault", async () => {
    const done = await picked(clean);
    expect(done.ok && done.report.counts).toMatchObject({ logins: 25, rows: 25, fields: 0 });
    expect(done.ok && done.erase).toBeTypeOf("function");
    expect(done.ok && done.keepFile).toBeUndefined();
  });

  it("is made for the same file again, whose rows are all the Vault's already", async () => {
    const { phone, vaultOf } = await account();
    const vault = vaultOf(phone);
    await vault.refresh();
    await vault.importFile({ bytes: bytes(clean) });
    const reader = {
      importFile: (_file: unknown, options: Parameters<typeof vault.importFile>[1]) => vault.importFile({ bytes: bytes(clean) }, options),
    } as unknown as VaultCore;
    const done = await importPicked(reader, { pick: async () => ({ uri: "pick:2", handle: "2" }), discard: async () => undefined, erase: async () => true });
    expect(done.ok && done.report.counts).toMatchObject({ logins: 0, duplicate: 25, rows: 25 });
    expect(done.ok && done.erase).toBeTypeOf("function");
  });

  it("is withheld when a code's changeset is refused, and what is saved is a login with its code or neither", async () => {
    let bad: string | undefined;
    const done = await picked(keyedExport(60), ({ changes }) => {
      bad ??= changes[0]?.id;
      return changes.some((change) => change.id === bad) ? { status: 400, json: { error: "invalid_envelope" } } : undefined;
    });
    expect(done.ok && done.report).toMatchObject({ unsaved: 1, unsavedCodes: 1 });
    expect(done.ok && done.erase).toBeUndefined();
    expect(done.ok && done.keepFile).toBe(true);
  });

  it("is withheld when only a code was not saved, every login being stored", async () => {
    // The core can't say which login a code goes with, so each code is a changeset record of its own; every one is refused.
    const lonely = (held: VaultKeys): VaultKeys => ({ ...held, openSeedLabels: () => ({ ok: false, code: "open_failed" }) });
    const done = await picked(
      keyedExport(60),
      ({ changes }) => (changes.some((change) => change.kind === "otp") ? { status: 400, json: { error: "invalid_envelope" } } : undefined),
      lonely,
    );
    expect(done.ok && done.report).toMatchObject({ unsaved: 0, unsavedCodes: 60 });
    expect(done.ok && done.report.counts.codes).toBe(0);
    expect(done.ok && done.erase).toBeUndefined();
    expect(done.ok && done.keepFile).toBe(true);
  });

  it("is withheld when the connection is lost before the rows are saved", async () => {
    const done = await picked(clean, () => "network");
    expect(done.ok && done.report).toMatchObject({ unsaved: 25, unsavedCodes: 0 });
    expect(done.ok && done.erase).toBeUndefined();
    expect(done.ok && done.keepFile).toBe(true);
  });

  it("is withheld when the person stopped the import", async () => {
    const stop = new AbortController();
    const { phone, vaultOf } = await account(() => undefined);
    const vault = vaultOf(phone);
    await vault.refresh();
    const reader = {
      importFile: (_file: unknown, options: Parameters<typeof vault.importFile>[1]) => vault.importFile({ bytes: bytes(roboformExport(300).csv) }, options),
    } as unknown as VaultCore;
    const platform: ImportPlatform = { pick: async () => ({ uri: "pick:3", handle: "3" }), discard: async () => undefined, erase: async () => true };
    const done = await importPicked(reader, platform, {
      signal: stop.signal,
      onProgress: (progress) => progress.stage === "saving" && progress.saved >= 100 && stop.abort(),
    });
    expect(done.ok && done.report.stopped).toBe(true);
    expect(done.ok && done.erase).toBeUndefined();
    expect(done.ok && done.keepFile).toBe(true);
  });

  it("is withheld when a row is left out, a note that is no login here", async () => {
    const done = await picked(`${clean}Secure note,,,,only a note,Notes,\n`);
    expect(done.ok && done.erase).toBeUndefined();
    expect(done.ok && done.keepFile).toBe(true);
  });
});

describe("an import of odd files", () => {
  const head = "name,url,username,password,note,rffieldsv2\n";
  const odd: [string, string][] = [
    ["a login twice and again with a note", "A,https://a.example.com,ana,pw,,\nA,https://a.example.com,ana,pw,,\nA,https://a.example.com,ana,pw,added,\n"],
    ["two passwords for one account", "A,https://a.example.com,ana,one,,\nA,https://a.example.com,ana,two,,\n"],
    ["a note and a card with no site", "N,,,,only a note,\nC,,,,card 4111,\nA,https://a.example.com,ana,pw,,\n"],
    ["a row with a control character", "A,https://a.example.com,ana,p\u0000w,,\nB,https://b.example.com,bob,pw,,\n"],
    ["extra form fields", 'A,https://a.example.com,ana,pw,,"Hotspot$,Hotspot,,txt,seedlookingtext"\n'],
    ["logins with no password", "A,https://a.example.com,ana,,,\nB,https://b.example.com,bob,,,\n"],
    ["a login with no password and the same one with a password", "A,https://a.example.com,ana,,,\nA,https://a.example.com,ana,pw,,\n"],
    ["a bank's site", "A,https://m.bank.example,ana,pw,,\nB,https://b.example.com,bob,pw,,\n"],
    ["blank lines", "A,https://a.example.com,ana,pw,,\n\n\nB,https://b.example.com,bob,pw,,\n"],
    ["no rows at all", ""],
  ];
  it.each(odd)("counts every row of %s once", async (_name, rows) => {
    const { phone, vaultOf } = await account();
    const vault = vaultOf(phone);
    await vault.refresh();
    const csv = `${head}${rows}`;
    const lines = rows.split("\n").filter((line) => line !== "").length;
    const imported = await vault.importFile({ bytes: bytes(csv) });
    expect(imported.ok).toBe(true);
    if (imported.ok) {
      expect(imported.report.counts.rows).toBe(lines);
      expect(accounted(imported.report)).toBe(lines);
    }
  });
});

/** A plain export of `rows` logins named from `from`, each with a password of its own: one site and one username a row, nothing else. */
function plainExport(rows: number, from = 0): string {
  const lines = Array.from(
    { length: rows },
    (_, i) => `Site ${from + i},https://big${from + i}.example.test/signin,,u${from + i}@example.test,${password(`big${from + i}`)},,Work,`,
  );
  return `${["Name,Url,MatchUrl,Login,Pwd,Note,Folder,RfFieldsV2", ...lines].join("\n")}\n`;
}

describe("an import into a Vault of many logins", { timeout: 600_000 }, () => {
  /** A Vault that already holds `size` logins (put in by an import of its own, which is how a person's got there), and the rig around it. */
  async function filled(size: number) {
    const rig = await account();
    const vault = rig.vaultOf(rig.phone);
    await vault.refresh();
    const first = await vault.importFile({ bytes: bytes(plainExport(size)) });
    expect(first.ok && first.report).toMatchObject({ unsaved: 0, counts: { logins: size, rows: size } });
    return { ...rig, vault };
  }

  it.each([3500, 10_000])("takes a small file the same as an empty Vault does, at %i logins", async (size) => {
    const { vault, records } = await filled(size);
    expect(vault.getSnapshot().logins).toHaveLength(size);
    const stored = records.records.size;
    const small = await vault.importFile({ bytes: bytes(plainExport(25, size)) });
    expect(small.ok).toBe(true);
    if (!small.ok) {
      return;
    }
    expect(small.report).toMatchObject({ unsaved: 0, counts: { logins: 25, duplicate: 0, rows: 25 } });
    expect(records.records.size).toBe(stored + 25);
    // The same small file again: every row is the Vault's already, by value, whatever else the Vault holds.
    const again = await vault.importFile({ bytes: bytes(plainExport(25, size)) });
    expect(again.ok && again.report).toMatchObject({ unsaved: 0, counts: { logins: 0, duplicate: 25, repeated: 0, rows: 25 } });
    expect(records.records.size).toBe(stored + 25);
    // The whole file that filled the Vault, again: every one of its rows is the Vault's own, compared by value with every login it holds.
    const whole = await vault.importFile({ bytes: bytes(plainExport(size)) });
    expect(whole.ok && whole.report).toMatchObject({ unsaved: 0, counts: { logins: 0, duplicate: size, repeated: 0, rows: size } });
    expect(records.records.size).toBe(stored + 25);
  });
});
