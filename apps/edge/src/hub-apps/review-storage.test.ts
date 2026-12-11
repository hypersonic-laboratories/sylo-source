// `review.storage-errors-handled`: an app is run against each storage refusal an app can be told, injected through the staging seam (`faults.ts`, the same wrappers the apps desk puts in
// front of `sylo.kv` and `sylo.files`), in a real Dynamic Worker, and must answer: not throw out of the call, not hang past its time limit. The Hub's review stage will call the same
// seam; this holds the first-party app and a probe that saves to it to that bar now.
import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import meetingNotes from "../../../hub/content/apps/meeting-notes/app.js?raw";
import { refusalOf, type StorageRefusal } from "../files/storage-refusal.ts";
import { AppFaults, faultedFiles, faultedKv } from "./faults.ts";
import { type AppApi, type AppCode, type AppSandbox, type FilesApi, type KvApi, workerLoaderSandbox } from "./sandbox.ts";

const sandbox: AppSandbox = workerLoaderSandbox((env as unknown as { LOADER: WorkerLoader }).LOADER, "person-review", 5_000);
const signal = new AbortController().signal;

/** Every refusal an app can be told by `kv` and `files`, with the extra member each takes. */
const REFUSALS: Readonly<Record<string, StorageRefusal>> = {
  "drive_full (the Drive)": refusalOf("full"),
  "drive_full (the app)": refusalOf("app_room"),
  too_large: refusalOf("too_large", { limit: 10_485_760 }),
  not_found: refusalOf("not_found"),
  rate_limited: refusalOf("rate_limited", { retryAfter: 30 }),
  "unavailable (away)": refusalOf("away"),
  "unavailable (unreachable)": refusalOf("unavailable"),
};

const kv: KvApi = { get: async () => undefined, set: async () => undefined, delete: async () => undefined, list: async () => [] };
const files: FilesApi = {
  put: async () => "f".repeat(22),
  read: async () => ({ id: "f".repeat(22), name: "n.txt", type: "text/plain", size: 1, at: 1, bytes: new Uint8Array(1) }),
  list: async () => [],
  remove: async () => undefined,
  given: async () => [],
};

/** A probe that keeps its notes in saved items and in a file, and says in its own words what it could not keep. It is what an app saving a summary looks like. */
const SAVING: AppCode = {
  id: "saving-probe",
  hash: "5".repeat(64),
  code: `import { WorkerEntrypoint } from "cloudflare:workers";
export default class extends WorkerEntrypoint {
  async run(tool, args, sylo) {
    const said = [];
    for (const [name, call] of [["saved", () => sylo.kv.set("last", "notes")], ["filed", () => sylo.files.put(new TextEncoder().encode("notes"), { name: "notes.txt" })]]) {
      try { await call(); said.push(name); } catch (e) { said.push(e.name === "SyloError" ? name + " not kept (" + e.message + (e.where ? ", " + e.where : "") + ")" : "failed"); }
    }
    return said.join("; ");
  }
}`,
};

function apiWith(faults: AppFaults, app: string): AppApi {
  return { ai: async () => "{}", kv: faultedKv(kv, faults, app), files: faultedFiles(files, faults, app) };
}

describe("an app run against each storage refusal", () => {
  for (const [label, refusal] of Object.entries(REFUSALS)) {
    it(`review.storage-errors-handled: the saving probe answers in its own words under ${label}`, async () => {
      const faults = new AppFaults();
      faults.arm("saving-probe", refusal, 2);
      const { text } = await sandbox.run(SAVING, "t", {}, apiWith(faults, "saving-probe"), signal);
      expect(text).toMatch(/^saved not kept \([a-z_ =0-9,]+\); filed not kept \([a-z_ =0-9,]+\)$/u);
      expect(text).not.toContain("failed");
      expect(faults.pending("saving-probe")).toBe(0);
    });
  }

  it("review.storage-errors-handled: the first-party meeting-notes answers under each refusal, and holds no storage call for one to fail", async () => {
    const code: AppCode = { id: "meeting-notes", hash: "a".repeat(64), code: meetingNotes };
    const normal = (
      await sandbox.run(
        code,
        "summarize",
        { notes: "we said friday." },
        { ai: async () => '{"decisions":["Ship on Friday"],"steps":[],"questions":[]}' },
        signal,
      )
    ).text;
    expect(normal).toContain("Ship on Friday");
    for (const [label, refusal] of Object.entries(REFUSALS)) {
      const faults = new AppFaults();
      faults.arm("meeting-notes", refusal, 3);
      const api: AppApi = { ...apiWith(faults, "meeting-notes"), ai: async () => '{"decisions":["Ship on Friday"],"steps":[],"questions":[]}' };
      const answered = await sandbox.run(code, "summarize", { notes: "we said friday." }, api, signal);
      expect(answered.text, label).toBe(normal);
      // It never saves or files, so the queue is untouched: the day it does, this test is what holds it to answering.
      expect(faults.pending("meeting-notes"), label).toBe(3);
    }
  });
});
