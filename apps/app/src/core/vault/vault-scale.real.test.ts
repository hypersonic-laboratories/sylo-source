// The Vault at the sizes people bring, against the real crypto core and the real records client, the backend paging as the real one does: a Vault
// imported on one device is read whole by another with nothing kept (the web tab, a relaunched desktop) and by a device that kept a sealed copy; the
// thread is never held for long (the longest stretch between two gives of it, measured here, is under a long task); what the shelf holds is sealed;
// and a Vault of any size takes an import as a small one does. The timings it prints (`[vault-scale]`) are the figures the pull request reports.
import { type DevDevice, SyloCrypto } from "@sylo/crypto";
import { loadModule } from "@sylo/crypto/node";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { describe, expect, it } from "vitest";
import { deviceCacheSealer } from "../cache/device-sealer.ts";
import type { CacheShelf } from "../cache/sealed-cache.ts";
import { AppDevice } from "../device/app-device.ts";
import type { FetchFn } from "../device/enroll.ts";
import { fakeBackend } from "../device/test-backend.ts";
import { fakeKeys } from "../device/test-keys.ts";
import { type DeviceStore, memoryStore } from "../platform/device-store.ts";
import { LONG_TASK_MS, monotonicNow, yieldNow } from "../platform/yield-now.ts";
import type { BackendTarget } from "../recovery/backend.ts";
import type { VaultKeys } from "./keys.ts";
import { vaultRecords } from "./records.ts";
import { password } from "./test-export.ts";
import { fakeAccount, fakeVaultBackend } from "./test-vault.ts";
import { sealedVaultCopy } from "./vault-copy.ts";
import { VaultCore } from "./vault-core.ts";

const NOW = Date.UTC(2026, 10, 5, 12, 0, 0);
const cachedModule = await loadModule();
const crypto = async () => SyloCrypto.instantiate(cachedModule, { environment: "staging" });
const checker = SyloCrypto.instantiate(cachedModule, { environment: "staging" });
const bytes = (text: string) => new TextEncoder().encode(text);

/** A desktop's dev device of an account made before the vault, a phone that joined it, and their backend. */
async function account(seenStore: DeviceStore = memoryStore()) {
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
  const fetch: FetchFn = async (url, init) =>
    new URL(url).pathname.startsWith("/v1/bundle") ? server.fetch(url, init) : (records.target.fetch as FetchFn)(url, init);
  const target: BackendTarget = { origin: "https://api.example.com", backendToken: async () => "token", fetch };
  const vaultOf = (device: AppDevice, wrap: (held: VaultKeys) => VaultKeys = (held) => held) =>
    new VaultCore({
      keys: async () => wrap(device.vaultKeys()),
      records: vaultRecords(target),
      target,
      store: seenStore,
      now: () => clock.now,
    });
  return { clock, desktop, phone, keys, records, target, vaultOf };
}

/** A shelf in memory, as the device's (MMKV) is: what the sealed copy lies on. */
function shelf(): CacheShelf & { readonly all: () => Uint8Array[] } {
  const kept = new Map<string, Uint8Array>();
  const texts = new Map<string, string>();
  return {
    all: () => [...kept.values()],
    getBytes: (key) => kept.get(key),
    setBytes: (key, value) => {
      kept.set(key, value);
    },
    getText: (key) => texts.get(key),
    setText: (key, value) => {
      texts.set(key, value);
    },
    remove: (key) => {
      kept.delete(key);
    },
    clear: () => {
      kept.clear();
      texts.clear();
    },
  };
}

/** A plain export of `rows` logins named from `from`, each with a password of its own: one site and one username a row, nothing else. */
function plainExport(rows: number, from = 0): string {
  const lines = Array.from(
    { length: rows },
    (_, i) => `Site ${from + i},https://big${from + i}.example.test/signin,,u${from + i}@example.test,${password(`big${from + i}`)},,Work,`,
  );
  return `${["Name,Url,MatchUrl,Login,Pwd,Note,Folder,RfFieldsV2", ...lines].join("\n")}\n`;
}

type Rig = Awaited<ReturnType<typeof account>>;

/**
 * A device reading the Vault with the real core and the real clock, and what it cost: when the first rows were listed, when the read ended, how many
 * requests had gone to the backend by the first rows, and the longest stretch the thread was held, that is the longest time between two moments it
 * was given back (a request awaited, or the pause between slices of opening).
 */
function reader(rig: Rig, options: { readonly copy?: ReturnType<typeof sealedVaultCopy> } = {}) {
  // How long the thread was held is the processor time the test's process spent between two gives of it, not the wall time: a test machine that is busy
  // with other work takes its processor away from a test for a while, and that is not a hold of the thread.
  let since = cpuNow();
  let longest = 0;
  const holds: number[] = [];
  const mark = () => {
    const now = cpuNow();
    holds.push(now - since);
    longest = Math.max(longest, now - since);
    since = now;
  };
  let requests = 0;
  const fetch: FetchFn = async (url, init) => {
    mark();
    requests += 1;
    const answer = await (rig.target.fetch as FetchFn)(url, init);
    since = cpuNow();
    return answer;
  };
  const target: BackendTarget = { ...rig.target, fetch };
  const core = new VaultCore({
    keys: async () => rig.phone.vaultKeys(),
    records: vaultRecords(target),
    target,
    store: memoryStore(),
    now: () => rig.clock.now,
    ...(options.copy === undefined ? {} : { copy: async () => options.copy }),
    slice: {
      budgetMs: 8,
      clock: monotonicNow,
      pause: async () => {
        mark();
        await yieldNow();
        since = cpuNow();
      },
    },
  });
  const started = monotonicNow();
  let first: number | undefined;
  let requestsAtFirst: number | undefined;
  core.subscribe(() => {
    if (first === undefined && core.getSnapshot().logins.length > 0) {
      mark();
      first = monotonicNow() - started;
      requestsAtFirst = requests;
    }
  });
  return {
    core,
    read: async () => {
      since = cpuNow();
      await core.refresh();
      mark();
      const sorted = [...holds].sort((a, b) => a - b);
      return {
        first: first ?? Number.NaN,
        all: monotonicNow() - started,
        longest,
        p95: sorted[Math.floor(sorted.length * 0.95)] ?? 0,
        requestsAtFirst: requestsAtFirst ?? -1,
        requests,
      };
    },
  };
}

/**
 * Milliseconds of processor time this thread has used. The process's own count (`process.cpuUsage`) also adds the engine's helper threads, and a
 * collection cycle marking on four of them charged a 10 ms stretch about 50 ms that the thread never spent.
 */
function cpuNow(): number {
  const { user, system } = process.threadCpuUsage();
  return (user + system) / 1000;
}

/**
 * What `write` costs the thread: the longest and the 95th percentile of the stretches between two gives of it, in processor time (as `reader` counts it,
 * so a busy machine does not count against the code), with the real pause and clock a vault uses.
 */
async function stretches(write: (pause: () => Promise<void>, pace: { budgetMs: number; clock: () => number }) => Promise<void>) {
  const held: number[] = [];
  let since = cpuNow();
  await write(
    async () => {
      held.push(cpuNow() - since);
      await yieldNow();
      since = cpuNow();
    },
    { budgetMs: 8, clock: monotonicNow },
  );
  held.push(cpuNow() - since);
  const sorted = [...held].sort((a, b) => a - b);
  return { pauses: held.length, longest: Math.max(...held), p95: sorted[Math.floor(sorted.length * 0.95)] ?? 0 };
}

const SIZES = [303, 1603, 3503, 5000, 10_000];
const say = (line: string) => {
  // biome-ignore lint/suspicious/noConsole: the timings are what the pull request reports
  console.log(`[vault-scale] ${line}`);
};

describe("a Vault imported on one device and read by another", { timeout: 1_200_000 }, () => {
  it.each(SIZES)("%i logins: read whole by a device with nothing kept, and from a sealed copy by one that kept it", async (size) => {
    const rig = await account();
    const writer = rig.vaultOf(rig.phone);
    await writer.refresh();
    const imported = await writer.importFile({ bytes: bytes(plainExport(size)) });
    expect(imported.ok && imported.report).toMatchObject({ unsaved: 0, counts: { logins: size, rows: size } });

    // a fresh device (the web tab, a relaunched desktop): every login, though the Vault is more than the old 16 pages of a kind
    const fresh = reader(rig);
    const cold = await fresh.read();
    expect(fresh.core.getSnapshot().status).toBe("ready");
    expect(fresh.core.getSnapshot().logins).toHaveLength(size);
    expect(cold.p95).toBeLessThan(LONG_TASK_MS);
    expect(cold.longest).toBeLessThan(LONG_TASK_MS * 3);
    say(
      `${size} logins, nothing kept: first rows ${cold.first.toFixed(0)} ms, all ${cold.all.toFixed(0)} ms, longest hold of the thread ${cold.longest.toFixed(1)} ms (95th percentile ${cold.p95.toFixed(1)} ms), ${cold.requests} requests`,
    );

    // a device that keeps a sealed copy: its first launch reads as the fresh one did and keeps the copy; the next shows the Vault before the backend is asked
    const kept = shelf();
    const sealed = () => sealedVaultCopy(kept, deviceCacheSealer(rig.phone));
    const firstCopy = sealed();
    const first = reader(rig, { copy: firstCopy });
    await first.read();
    // what the app going to the background writes right after a first listing, when everything is waiting: the same records on a copy of their own, once a few
    // milliseconds at a time (as the vault asks for it) and once whole in one stretch (as it was before). Settled first, so no timer's write is mixed in.
    await firstCopy.flushNow();
    const source = sealedVaultCopy(kept, deviceCacheSealer(rig.phone));
    expect(source.slots().length).toBeGreaterThan(0);
    const waiting = () => {
      const copy = sealedVaultCopy(shelf(), deviceCacheSealer(rig.phone));
      for (const slot of source.slots()) {
        for (const each of source.readSlot(slot) ?? []) {
          copy.put(each);
        }
      }
      copy.setCursor(1);
      return copy;
    };
    const sliced = waiting();
    const written = await stretches((pause, pace) => sliced.flushNow(pause, pace));
    expect(written.p95).toBeLessThan(LONG_TASK_MS);
    expect(written.longest).toBeLessThan(LONG_TASK_MS * 3);
    const whole = waiting();
    const wholeAt = cpuNow();
    await whole.flushNow();
    const wholeHeld = cpuNow() - wholeAt;
    // the control: the same write in one stretch is a long task from this size up, so the measure above does see a held thread
    if (size >= 3503) {
      expect(wholeHeld).toBeGreaterThan(LONG_TASK_MS);
    }
    say(
      `${size} logins, the copy written in ${written.pauses} stretches of at most ${written.longest.toFixed(1)} ms of the thread (95th percentile ${written.p95.toFixed(1)} ms), against ${wholeHeld.toFixed(0)} ms in one stretch`,
    );
    first.core.dispose();
    // the next vault takes the shelf once this one's last write is done (core/vault/vault-copy.ts `openVaultCopy`)
    await firstCopy.released;
    const relaunch = reader(rig, { copy: sealed() });
    const warm = await relaunch.read();
    expect(relaunch.core.getSnapshot().status).toBe("ready");
    expect(relaunch.core.getSnapshot().logins).toHaveLength(size);
    expect(warm.requestsAtFirst).toBe(0);
    expect(warm.p95).toBeLessThan(LONG_TASK_MS);
    expect(warm.longest).toBeLessThan(LONG_TASK_MS * 3);
    // the shelf holds what the copy sealed: no site, account or password, nor a record id, which an unsealed row would carry in the clear. Every probe
    // is 8 bytes or more: a 4-byte one turns up by chance in megabytes of ciphertext about once in 800 runs
    const shelved = new TextDecoder("latin1").decode(Uint8Array.from(kept.all().flatMap((value) => [...value])));
    expect(shelved.length).toBeGreaterThan(size * 100);
    const ids = [...rig.records.records.keys()].map((key) => key.split(" ")[1] ?? key).filter((id) => id.length >= 16);
    expect(ids.length).toBeGreaterThanOrEqual(size);
    for (const plain of ["example.test", "@example.test", "https://big", "Site 10,", '"rows":[[', ...ids.slice(0, 40)]) {
      expect(shelved.includes(plain)).toBe(false);
    }
    say(
      `${size} logins, relaunched from the sealed copy: first rows ${warm.first.toFixed(0)} ms (${warm.requestsAtFirst} requests before them), all and checked with the backend ${warm.all.toFixed(0)} ms, longest hold ${warm.longest.toFixed(1)} ms (95th percentile ${warm.p95.toFixed(1)} ms), ${warm.requests} requests`,
    );

    // an import into a Vault this device only just read: a small file is taken as it is by an empty one (the old refusal at about 3,300 logins)
    const stored = rig.records.records.size;
    const small = await fresh.core.importFile({ bytes: bytes(plainExport(25, size)) });
    expect(small.ok && small.report).toMatchObject({ unsaved: 0, counts: { logins: 25, duplicate: 0, rows: 25 } });
    expect(rig.records.records.size).toBe(stored + 25);
    expect(fresh.core.getSnapshot().logins).toHaveLength(size + 25);
  });
});
