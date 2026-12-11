// biome-ignore-all lint: a test rig file, not product code
// biome-ignore-all format: a test rig file, laid out as written
// The scripted phone of the Locked browser run (locked-stack.mjs): a full device on the app's own code, NOT a dev device (a dev device's key asks nobody, so it signs no
// Locked statement). Its keys are Node's P-256 stand-in for the Secure Enclave (`fakeKeys`), its custody for the lock's secret is in memory, and Locked is the app's own
// `RealLockedWorld` over a real `ChatStore`. Run it under `node --conditions=@sylo/source --import apps/extension/test/real-edge/hooks.mjs`.
import { SyloCrypto } from "@sylo/crypto";
import { loadModule } from "@sylo/crypto/node";
import { DevSession } from "../../../tools/chat/src/sign-in.ts";
import { ChatStore } from "../../app/src/core/chat/store.ts";
import { AppDevice } from "../../app/src/core/device/app-device.ts";
import { enrollDevice } from "../../app/src/core/device/enroll.ts";
import { fakeKeys } from "../../app/src/core/device/test-keys.ts";
import { devicesRoutes } from "../../app/src/core/devices/backend.ts";
import { fileBytes, fileTree, fileUpload, folderMake } from "../../app/src/core/files/files.ts";
import { ApproveCore } from "../../app/src/core/pairing/approver.ts";
import { approverBackend } from "../../app/src/core/pairing/backend.ts";
import { memoryStore } from "../../app/src/core/platform/device-store.ts";
import { newId, randomFraction } from "../../app/src/core/platform/random.ts";
import { depositRecipient, lockRecipient } from "../../app/src/core/routines/key-set.ts";
import { vaultRecords } from "../../app/src/core/vault/records.ts";
import type { LockCustody } from "../../app/src/features/library/locked/lock-custody.ts";
import { lockVault } from "../../app/src/features/library/locked/lock-vault.ts";
import { nativeLockHost } from "../../app/src/features/library/locked/native-lock-host.ts";
import { RealLockedWorld } from "../../app/src/features/library/locked/real-world.ts";

const until = async <T>(what: string, probe: () => T | undefined | Promise<T | undefined>, ms = 60_000, every = 100): Promise<T> => {
  const end = Date.now() + ms;
  for (;;) {
    const got = await probe();
    if (got !== undefined) return got;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, every));
  }
};

/** The custody: one copy of the lock's secret kept in memory; every `open` hands a fresh copy (the world wipes what it is given). */
function memoryCustody(): LockCustody {
  let kept: Uint8Array | undefined;
  return {
    available: () => true,
    name: () => "this phone",
    keep: async (bytes) => {
      kept = Uint8Array.from(bytes);
      return true;
    },
    open: async () => (kept === undefined ? { ok: false, reason: "none" } : { ok: true, bytes: Uint8Array.from(kept) }),
    forget: async () => {
      kept = undefined;
    },
  };
}

export interface LockedPhone {
  approvePairing(code: string): Promise<void>;
  /** Puts the scope wraps owed to a joined web device (what the Devices screen's next look does on a phone); false while the device is not registered yet. */
  setUpLocked(): Promise<void>;
  upload(name: string, bytes: Uint8Array): Promise<string>;
  setPassword(text: string): Promise<void>;
  lockedNames(): Promise<string[]>;
  readLocked(name: string): Promise<Uint8Array>;
  driveNames(folder?: string): Promise<string[]>;
  driveBytes(name: string): Promise<Uint8Array>;
  folders(): Promise<string[]>;
  plainFile(name: string, bytes: Uint8Array): Promise<string>;
  stop(): void;
}

export async function makePhone(input: { readonly home: string; readonly api: string; readonly edgeUrl: string; readonly user: string }): Promise<LockedPhone> {
  const module = await loadModule();
  const crypto = async (): Promise<SyloCrypto> => SyloCrypto.instantiate(module, { environment: "staging" });
  const keptStore = memoryStore();
  const device = await AppDevice.open(keptStore, "staging", { keys: fakeKeys(), crypto });
  const session = new DevSession({ home: input.home, env: "staging", user: input.user, api: input.api, identity: async () => device.identity });
  const first = await session.token();
  const enrolled = await enrollDevice({ origin: input.api, backendToken: first.backendToken, device, platform: "ios" });
  if (!enrolled.ok) throw new Error(`enrolling the phone's device: ${JSON.stringify(enrolled)}`);
  await session.renewed();
  const chat = new ChatStore({
    url: input.edgeUrl,
    token: async () => (await session.token()).edgeToken,
    signer: async () => device.signer(),
    newId,
    random: randomFraction,
  });
  chat.start();
  await until("the chat's sync", () => (chat.getSnapshot().isSynced ? true : undefined));
  // a refused statement says why on stderr (the world turns every refusal into the same words)
  const signLock = device.signLock.bind(device);
  device.signLock = async (ask, prompt) => {
    const signed = await signLock(ask, prompt);
    if (!signed.ok) console.error(`phone: signLock ${ask.kind} refused: ${JSON.stringify(signed)} ask=${JSON.stringify({ ...ask, lock: ask.lock?.length, kid: ask.kid?.length, request: (ask as { request?: Uint8Array }).request?.length, activation: (ask as { activation?: Uint8Array }).activation?.length })}`);
    return signed;
  };
  // the person already did the walk on the phone: a browser that logs in finds the Sylo's profile held and goes straight to the app
  chat.setProfile({ name: "Sylo", character: "hedgehog", personName: "E2E" });
  await until("the profile", () => (chat.getSnapshot().profile !== undefined ? true : undefined));
  const workerPk = lockRecipient("staging", undefined);
  if (workerPk === undefined) throw new Error("the build's key set has no lock member: the run's overlay is not in place");
  // the app's own wiring (SessionBridge): the lock's item is kept in the vault, which is how a browser's key page finds it
  const records = vaultRecords({ origin: input.api, backendToken: async () => (await session.token()).backendToken });
  const vault = lockVault({ device, records, now: () => Date.now() });
  const host = nativeLockHost({ device, platform: "phone", custody: memoryCustody(), activationKey: () => chat.activationKey, workerPk, vault });
  const world = new RealLockedWorld(chat, host);
  await until("Locked on the connection", () => (chat.takesLocked ? true : undefined));
  const must = (answer: { ok: boolean; words?: string }, what: string) => {
    if (!answer.ok) throw new Error(`${what}: ${answer.words}`);
  };
  const open = async () => {
    const passed = await world.check("Open Locked (e2e phone)");
    if (passed !== "passed") throw new Error(`the phone's check came to ${passed}`);
  };
  const treeNames = async (folder?: string) => {
    const tree = await fileTree(chat);
    if (tree === undefined) throw new Error("the Drive could not be read");
    const folderId = folder === undefined ? undefined : tree.folders.find((one) => one.name === folder)?.id;
    return { tree, folderId };
  };
  return {
    async approvePairing(code) {
      const approve = new ApproveCore({
        device: async () => device.approver({ recipient: depositRecipient("staging", undefined), log: async () => undefined }),
        backend: approverBackend({ apiOrigin: input.api, backendToken: async () => (await session.token()).backendToken }),
      });
      approve.type();
      approve.setTyped(code);
      approve.submit();
      const asking = await until("the approval screen", () => (["asking", "ended"].includes(approve.getSnapshot().step) ? approve.getSnapshot() : undefined), 60_000);
      if (asking.step !== "asking") throw new Error(`pairing did not ask: ${JSON.stringify({ step: asking.step, ended: asking.ended })}`);
      approve.approve();
      const done = await until("the approval to finish", () => (["added", "ended"].includes(approve.getSnapshot().step) ? approve.getSnapshot() : undefined), 60_000);
      if (done.step !== "added") throw new Error(`pairing was not added: ${done.step} ${JSON.stringify(done.ended)}`);
    },
    async setUpLocked() {
      await world.refresh();
      must(await world.setUp(), "set-up");
      await open();
    },
    async upload(name, bytes) {
      if ((await world.check("Put files in Locked (e2e phone)")) !== "passed") throw new Error("check");
      const answer = await world.addFiles([{ name, size: bytes.length, read: async () => Uint8Array.from(bytes) }], null);
      must(answer, `upload ${name}`);
      return answer.ok && answer.id !== undefined ? answer.id : "";
    },
    async setPassword(text) {
      await open();
      must(await world.setPassword(text), "set password");
    },
    async lockedNames() {
      await world.refresh();
      if ((await world.check("Read Locked (e2e phone)")) !== "passed") throw new Error("check");
      return (await world.entries()).map((entry) => entry.name);
    },
    async readLocked(name) {
      await world.refresh();
      if ((await world.check("Read a file of Locked (e2e phone)")) !== "passed") throw new Error("check");
      const entry = (await world.entries()).find((one) => one.name === name);
      if (entry === undefined) throw new Error(`no ${name} in Locked`);
      const opened = await world.openFile(entry.id);
      if (opened === undefined) throw new Error(`${name} did not open`);
      return opened.bytes;
    },
    async driveNames(folder) {
      const { tree, folderId } = await treeNames(folder);
      return tree.files.filter((file) => (folder === undefined ? (file.folder ?? null) === null : file.folder === folderId)).map((file) => file.name);
    },
    async driveBytes(name) {
      const { tree } = await treeNames();
      const file = tree.files.find((one) => one.name === name);
      if (file === undefined) throw new Error(`no ${name} in the Drive`);
      const got = await fileBytes(chat, file.id);
      if (got.kind !== "bytes") throw new Error(`${name}: ${got.code}`);
      return got.bytes;
    },
    async folders() {
      return (await treeNames()).tree.folders.map((one) => one.name);
    },
    async plainFile(name, bytes) {
      let folder: string | null = null;
      let leaf = name;
      if (name.includes("/")) {
        const [dir, rest] = name.split("/") as [string, string];
        const known = (await treeNames()).tree.folders.find((one) => one.name === dir);
        if (known !== undefined) folder = known.id;
        else {
          const made = await folderMake(chat, dir, null);
          if (!made.ok) throw new Error(`folder ${dir}: ${made.code}`);
          folder = made.id ?? null;
        }
        leaf = rest;
      }
      const answer = await fileUpload(chat, { name: leaf, size: bytes.length, read: async () => Uint8Array.from(bytes) }, { folder });
      if (!answer.ok) throw new Error(`plain ${name}: ${answer.code}`);
      return answer.id ?? "";
    },
    stop() {
      world.dispose();
      chat.stop();
    },
  };
}
