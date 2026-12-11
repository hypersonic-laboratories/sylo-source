/**
 * The sample-data build's Locked: in memory, with the real limits' shape (5 wrong tries then a minute, 10 then an hour, 20 and the password is off) so every state
 * of the screens can be seen. Nothing here is a key; the check passes unless the dev switch says otherwise. Never used with a signed-in account.
 */
import type { PasswordTry } from "./lock-rules";
import { LOCK_IDLE_MS, passwordProblem } from "./lock-rules";
import type { CheckResult, LockedEntry } from "./lock-session";
import type { Answer, LockedWorld, Platform } from "./locked-world";

export type SampleOptions = { platform?: Platform; check?: boolean; password?: string; setUp?: boolean; now?: () => number };

const SEED: readonly LockedEntry[] = [
  { id: "fsample-passport", kind: "file", name: "Passport scan.pdf", size: 1_240_000, media: "application/pdf", at: 1 },
  { id: "dsample-taxes", kind: "folder", name: "Taxes 2025", size: 0, at: 2 },
  { id: "fsample-t4", kind: "file", name: "T4.pdf", size: 310_000, media: "application/pdf", parent: "dsample-taxes", at: 3 },
  { id: "fsample-will", kind: "file", name: "Will draft.docx", size: 88_000, parent: "dsample-taxes", at: 4 },
];

export function sampleWorld(options: SampleOptions = {}): LockedWorld & { readonly idleMs: number } {
  const now = options.now ?? Date.now;
  const platform = options.platform ?? "phone";
  const hasCheck = options.check ?? platform !== "web";
  let setUp = options.setUp ?? true;
  let password = options.password;
  let held = false;
  let entries: LockedEntry[] = SEED.map((entry) => ({ ...entry }));
  let wrong = 0;
  let waitUntil = 0;
  let off = false;
  let made = 0;
  const done = (): Answer => ({ ok: true });
  const gate = async (): Promise<Answer | undefined> =>
    held || (await world.check("Confirm")) === "passed" ? undefined : { ok: false, words: "Locked stayed closed." };

  const world: LockedWorld & { idleMs: number } = {
    idleMs: LOCK_IDLE_MS,
    available: () => true,
    loaded: () => true,
    isSetUp: () => setUp,
    platform: () => platform,
    checkName: () => (platform === "phone" ? "Face ID" : platform === "desktop" ? "Touch ID" : "your passkey"),
    hasCheck: () => hasCheck && setUp,
    hasPassword: () => password !== undefined && !off,
    check: async (): Promise<CheckResult> => {
      if (!hasCheck) return "none";
      held = true;
      return "passed";
    },
    tryPassword: async (text): Promise<PasswordTry> => {
      if (off) return { kind: "off" };
      if (password === undefined) return { kind: "not_set" };
      if (now() < waitUntil) return { kind: "wait", seconds: Math.ceil((waitUntil - now()) / 1000) };
      if (text === password) {
        wrong = 0;
        held = true;
        return { kind: "ok" };
      }
      wrong += 1;
      if (wrong >= 20) {
        off = true;
        return { kind: "off" };
      }
      if (wrong % 5 === 0) {
        const seconds = wrong >= 10 ? 3600 : 60;
        waitUntil = now() + seconds * 1000;
        return { kind: "wait", seconds };
      }
      return { kind: "wrong", left: 20 - wrong };
    },
    entries: async () => entries.map((entry) => ({ ...entry })),
    drop: () => {
      held = false;
    },
    setUp: async () => {
      if ((await world.check("Set up Locked")) !== "passed") return { ok: false, words: "Locked stayed closed." };
      setUp = true;
      entries = [];
      return done();
    },
    deleteAll: async () => {
      const refused = await gate();
      if (refused) return refused;
      entries = [];
      setUp = false;
      password = undefined;
      return done();
    },
    addFiles: async (files, parent) => {
      const refused = await gate();
      if (refused) return refused;
      for (const file of files)
        entries.push({ id: `fsample-new-${(made += 1)}`, kind: "file", name: file.name, size: file.size, ...(parent ? { parent } : {}), at: now() });
      return done();
    },
    answerOpen: async () => ((await world.check("Confirm")) === "passed" ? done() : { ok: false, words: "Locked stayed closed." }),
    declineOpen: () => undefined,
    answerPut: async () => ((await world.check("Confirm")) === "passed" ? done() : { ok: false, words: "Locked stayed closed." }),
    moveIn: async (ids, parent) => {
      const refused = await gate();
      if (refused) return refused;
      for (const id of ids) entries.push({ id, kind: "file", name: `Item ${(made += 1)}`, size: 0, ...(parent ? { parent } : {}), at: now() });
      return done();
    },
    moveOut: async (ids) => {
      const refused = await gate();
      if (refused) return refused;
      const gone = new Set(ids);
      entries = entries.filter((entry) => !gone.has(entry.id) && !(entry.parent && gone.has(entry.parent)));
      return done();
    },
    rename: async (id, name) => {
      entries = entries.map((entry) => (entry.id === id ? { ...entry, name } : entry));
      return done();
    },
    moveInside: async (id, parent) => {
      entries = entries.map((entry) => {
        if (entry.id !== id) return entry;
        const { parent: _was, ...rest } = entry;
        return parent === null ? rest : { ...rest, parent };
      });
      return done();
    },
    makeFolder: async (name, parent) => {
      const id = `dsample-new-${(made += 1)}`;
      entries.push({ id, kind: "folder", name, size: 0, ...(parent ? { parent } : {}), at: now() });
      return { ok: true, id };
    },
    remove: async (ids) => {
      const at = now();
      entries = entries.map((entry) => (ids.includes(entry.id) ? { ...entry, trashed: at } : entry));
      return done();
    },
    restore: async (ids) => {
      entries = entries.map(({ trashed: _trashed, ...rest }, at) => (ids.includes(rest.id) ? rest : entries[at]));
      return done();
    },
    deleteForever: async (ids) => {
      const gone = new Set(ids);
      entries = entries.filter((entry) => !gone.has(entry.id) && !(entry.parent && gone.has(entry.parent)));
      return done();
    },
    emptyTrash: async () => {
      const roots = new Set(entries.filter((entry) => entry.trashed !== undefined).map((entry) => entry.id));
      entries = entries.filter((entry) => !roots.has(entry.id) && !(entry.parent && roots.has(entry.parent)));
      return done();
    },
    // a browser writes only with its passkey and never sets up or deletes (spec 2.3.8); the sample mirrors it so the renders show each state
    canWrite: () => platform !== "web" || (hasCheck && setUp),
    canSetUp: () => platform !== "web",
    canDelete: () => platform !== "web",
    canChangePassword: () => platform !== "web",
    setPassword: async (text) => {
      const problem = passwordProblem(text);
      if (problem) return { ok: false, words: problem };
      const refused = await gate();
      if (refused) return refused;
      password = text;
      off = false;
      wrong = 0;
      return done();
    },
    removePassword: async () => {
      const refused = await gate();
      if (refused) return refused;
      password = undefined;
      return done();
    },
  };
  return world;
}
