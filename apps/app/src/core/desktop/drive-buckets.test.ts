// The page's bridge to the desktop app's bucket commands: exactly the ones capabilities/drive-buckets.json grants, nothing sent outside the desktop app's
// window or from a phone, the typed fields going to `drive_bucket_add` and nowhere else, and the answers read strictly (guard N12 of the Places spec: no key
// is read back, logged or kept by the page).

import ts from "typescript";
import { afterEach, describe, expect, it, vi } from "vitest";
import { filePathOf } from "../../../test-support/file-path.ts";
import { windowDriveBuckets as phoneBridge } from "./drive-buckets.ts";
import { windowDriveBuckets } from "./drive-buckets.web.ts";
import { DRIVE_BUCKET_COMMANDS, type DriveBucketInvoke, driveBucketsOver, readAdd, readList, readRemove } from "./drive-buckets-commands.ts";

function pathOf(relative: string): string {
  return filePathOf(new URL(relative, import.meta.url));
}

function read(path: string): string {
  const text = ts.sys.readFile(path);
  if (text === undefined) {
    throw new Error(`can't read ${path}`);
  }
  return text;
}

const DESKTOP = pathOf("../../../../desktop/src-tauri/");

afterEach(() => {
  vi.unstubAllGlobals();
});

const fields = {
  name: "Wasabi",
  endpoint: "https://s3.us-west-1.wasabisys.com",
  bucket: "my-sylo",
  region: "us-west-1",
  keyId: "AKIAEXAMPLE",
  secret: "not-a-real-secret-key",
  capacity: 100_000_000_000,
  pathStyle: false,
};

function host(answers: Partial<Record<string, unknown>>) {
  const sent: { command: string; args: Readonly<Record<string, unknown>> }[] = [];
  const invoke: DriveBucketInvoke = async (command, args) => {
    sent.push({ command, args });
    return answers[command];
  };
  return { invoke, sent };
}

describe("the bucket commands", () => {
  it("are the ones capabilities/drive-buckets.json grants, and the app's own list", () => {
    const capability: unknown = JSON.parse(read(`${DESKTOP}capabilities/drive-buckets.json`));
    const permissions: unknown = typeof capability === "object" && capability !== null ? Reflect.get(capability, "permissions") : undefined;
    const granted = Array.isArray(permissions)
      ? permissions.map((name) =>
          String(name)
            .replace(/^allow-/, "")
            .replaceAll("-", "_"),
        )
      : [];
    expect(granted).toEqual([...DRIVE_BUCKET_COMMANDS]);
    const native = read(`${DESKTOP}src/home/bucket/commands.rs`);
    const listed = native.split(/pub const COMMANDS: \[&str; \d+\] = \[/)[1]?.split("];")[0] ?? "";
    expect([...listed.matchAll(/"([a-z_]+)"/g)].map((match) => match[1])).toEqual([...DRIVE_BUCKET_COMMANDS]);
  });

  it("send the typed fields to the add and only an id to the remove", async () => {
    const { invoke, sent } = host({
      drive_bucket_add: { ok: true, id: "bkt_1" },
      drive_bucket_list: { ok: true, free: 5, places: [] },
      drive_bucket_remove: { ok: true },
    });
    const bridge = driveBucketsOver(invoke);
    expect(await bridge.add(fields)).toEqual({ ok: true, id: "bkt_1" });
    expect(await bridge.list()).toEqual({ ok: true, free: 5, places: [] });
    expect(await bridge.remove("bkt_1")).toEqual({ ok: true });
    expect(sent).toEqual([
      { command: "drive_bucket_add", args: { fields } },
      { command: "drive_bucket_list", args: {} },
      { command: "drive_bucket_remove", args: { id: "bkt_1" } },
    ]);
  });

  it("send nothing, and answer none, where the window has no host", async () => {
    const bridge = driveBucketsOver(undefined);
    expect(bridge.available).toBe(false);
    expect(await bridge.add(fields)).toEqual({ ok: false, code: "unavailable" });
    expect(await bridge.list()).toEqual({ ok: false });
    expect(await bridge.remove("x")).toEqual({ ok: false, code: "unavailable" });
    // a phone never has one, even given a stand-in's absence; the web outside the desktop app's window sends nothing either
    expect(phoneBridge(true).available).toBe(false);
    // the web outside the desktop app's window sends nothing even where Tauri's door is there; inside it, the commands go through that door
    const sent: string[] = [];
    vi.stubGlobal("__TAURI_INTERNALS__", { invoke: async (command: string) => void sent.push(command) });
    expect(windowDriveBuckets(false).available).toBe(false);
    expect(await windowDriveBuckets(false).list()).toEqual({ ok: false });
    expect(sent).toEqual([]);
    expect(windowDriveBuckets(true).available).toBe(true);
    await windowDriveBuckets(true).list();
    expect(sent).toEqual(["drive_bucket_list"]);
  });

  it("take a host that throws as no answer, and never read what it threw", async () => {
    const bridge = driveBucketsOver(async () => {
      throw new Error("the secret key was refused");
    });
    expect(await bridge.add(fields)).toEqual({ ok: false, code: "unavailable" });
    expect(await bridge.list()).toEqual({ ok: false });
  });

  it("keep no log, so no key can end up in one, and ask nothing but these commands", () => {
    for (const file of ["drive-buckets-commands.ts", "drive-buckets.ts", "drive-buckets.web.ts"]) {
      expect(read(pathOf(`./${file}`)), file).not.toMatch(/console\.|fetch\(|localStorage|AsyncStorage|SecureStore/);
    }
  });
});

describe("reading an add", () => {
  it("keeps what is whole", () => {
    expect(readAdd({ ok: true, id: "bkt_1" })).toEqual({ ok: true, id: "bkt_1" });
    expect(readAdd({ ok: false, step: "fields", code: "endpoint" })).toEqual({ ok: false, step: "fields", code: "endpoint" });
    expect(readAdd({ ok: false, step: "put", code: "denied" })).toEqual({ ok: false, step: "put", code: "denied" });
    expect(readAdd({ ok: false, step: "get", code: "failed", status: 503 })).toEqual({ ok: false, step: "get", code: "failed", status: 503 });
    expect(readAdd({ ok: false, step: "keep", code: "failed" })).toEqual({ ok: false, step: "keep", code: "failed" });
  });

  it("names every step and reason the desktop app can give", () => {
    const check = read(`${DESKTOP}src/home/bucket/check.rs`);
    const codes = ["unreachable", "denied", "no_bucket", "wrong_region", "mismatch", "range_ignored", "timeout", "failed"];
    for (const code of codes) {
      expect(check, code).toContain(`"${code}"`);
      expect(readAdd({ ok: false, step: "put", code }), code).toEqual({ ok: false, step: "put", code });
    }
    for (const step of ["put", "get", "range", "delete"]) {
      expect(check, step).toContain(`"${step}"`);
      expect(readAdd({ ok: false, step, code: "failed" })).toEqual({ ok: false, step, code: "failed" });
    }
    const commands = read(`${DESKTOP}src/home/bucket/commands.rs`);
    for (const code of ["fields", "endpoint", "name", "bucket", "region", "keys", "capacity", "full"]) {
      expect(commands, code).toContain(`refused("${code}")`);
      expect(readAdd({ ok: false, step: "fields", code }), code).toEqual({ ok: false, step: "fields", code });
    }
  });

  it("takes anything it doesn't recognise as no answer", () => {
    for (const bad of [
      undefined,
      null,
      "ok",
      [],
      {},
      { ok: true },
      { ok: true, id: "" },
      { ok: true, id: 4 },
      { ok: false },
      { ok: false, step: "fields", code: "elsewhere" },
      { ok: false, step: "put", code: "elsewhere" },
      { ok: false, step: "upload", code: "denied" },
      { ok: false, code: "unavailable", step: "get" },
    ]) {
      expect(readAdd(bad), JSON.stringify(bad)).toEqual({ ok: false, code: "unavailable" });
    }
  });

  it("drops a status that is not a count, and carries nothing else of the answer", () => {
    expect(readAdd({ ok: false, step: "put", code: "failed", status: -1, secret: "x", body: "<html>" })).toEqual({ ok: false, step: "put", code: "failed" });
  });
});

describe("reading the list", () => {
  const bucket = { id: "bkt_1", name: "Wasabi", capacity: 100_000_000_000, leaving: false };

  it("keeps the buckets and the free bytes, and nothing more of each", () => {
    expect(readList({ ok: true, free: 7, places: [{ ...bucket, endpoint: "https://x", secret: "s" }] })).toEqual({ ok: true, free: 7, places: [bucket] });
    expect(readList({ ok: true, free: 0, places: [] })).toEqual({ ok: true, free: 0, places: [] });
  });

  it("takes one bucket that doesn't read, or a repeat, as no answer", () => {
    for (const bad of [
      undefined,
      "ok",
      { ok: false },
      { ok: true, free: 1 },
      { ok: true, free: -1, places: [] },
      { ok: true, free: 1.5, places: [] },
      { ok: true, free: 1, places: [{ ...bucket, leaving: "no" }] },
      { ok: true, free: 1, places: [{ ...bucket, name: "" }] },
      { ok: true, free: 1, places: [bucket, bucket] },
    ]) {
      expect(readList(bad), JSON.stringify(bad)).toEqual({ ok: false });
    }
  });
});

describe("reading a remove", () => {
  it("knows its refusals, and takes the rest as no answer", () => {
    expect(readRemove({ ok: true })).toEqual({ ok: true });
    expect(readRemove({ ok: false, code: "no_place" })).toEqual({ ok: false, code: "no_place" });
    for (const bad of [undefined, "ok", { ok: false }, { ok: false, code: "wat" }, { ok: false, code: "unavailable" }]) {
      expect(readRemove(bad), JSON.stringify(bad)).toEqual({ ok: false, code: "unavailable" });
    }
  });
});
