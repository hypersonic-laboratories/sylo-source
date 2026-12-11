// The package's hooks on your Sylo's object, end to end in workerd: a cloud Sylo holding a device's session exports its storage as a move's
// package signed by its own activation, takes a package in place of its storage, closes its connections and drops its keys, and starts again
// on what it took once `restartAfterImport` comes, one import at a time. A dev user's plaintext Sylo has nothing to seal to.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { decodeBase64url } from "@sylo/protocol/base64url";
import { closeCodes, type ServerFrame } from "@sylo/protocol/client/frames";
import { afterEach, describe, expect, it, vi } from "vitest";
import { moveStatus, syloStub } from "./sylo.ts";
import { TEST_BACKEND_URL, TestBackend, TestPerson } from "./test-backend.ts";
import { connect } from "./test-device.ts";
import { Blobs, restart } from "./test-package.ts";

const woken = new Set<string>();

afterEach(async () => {
  for (const name of woken) {
    await restart(syloStub(env, name));
  }
  woken.clear();
  vi.restoreAllMocks();
});

function serve(backend: TestBackend): void {
  const real = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
    const request = new Request(input, init);
    return request.url.startsWith(`${TEST_BACKEND_URL}/`) ? backend.handle(request) : real(input, init);
  });
}

function activationKeyOf(frames: readonly ServerFrame[]): string {
  const found = frames.find((frame) => frame.type === "welcome" || frame.type === "rekey");
  const key = found?.type === "welcome" || found?.type === "rekey" ? found.activationKey : undefined;
  if (key === undefined) {
    throw new Error("no activation key");
  }
  return key;
}

describe("your Sylo's package hooks", () => {
  it("export a move's package its activation signs, take one in place of the storage, and start again on it", async () => {
    const person = new TestPerson();
    serve(new TestBackend(person));
    woken.add(person.name);
    const device = await connect(person.name);
    const activationKey = activationKeyOf(await device.open(0, 3));
    const { id: _, ...session } = person.session(activationKey);
    device.send(session);
    await device.drain();
    const move = crypto.getRandomValues(new Uint8Array(32));
    const blobs = new Blobs();
    await runInDurableObject(syloStub(env, person.name), async (instance, state) => {
      state.storage.kv.put("fixture.before", "kept by the package");
      const exported = await instance.exportPackage({ purpose: "move", move, sink: blobs });
      if (!exported.ok) {
        throw new Error(`the export was refused: ${exported.code}`);
      }
      expect(blobs.held.size).toBe(exported.parts + 1);
      // No activation signs a backup, so a backup needs the home's signer.
      expect(await instance.exportPackage({ purpose: "backup", sink: new Blobs() })).toEqual({ ok: false, code: "invalid_object" });
      state.storage.kv.put("fixture.after", "written after the export");
      const signer = decodeBase64url(activationKey) as Uint8Array;
      // One import at a time: a second, while the first waits for its parts, is busy and changes nothing.
      let release: () => void = () => undefined;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const slow = {
        get: async (id: string) => {
          await gate;
          return blobs.get(id);
        },
      };
      const first = instance.importPackage({ manifest: exported.manifest, expected: { purpose: "move", move, signer }, source: slow });
      const second = await instance.importPackage({ manifest: exported.manifest, expected: { purpose: "move", move, signer }, source: blobs });
      expect(second).toEqual({ ok: false, code: "busy" });
      expect(state.storage.kv.get("fixture.after")).toBe("written after the export");
      release();
      const imported = await first;
      expect(imported).toMatchObject({ ok: true, package: exported.package });
      expect(state.storage.kv.get("fixture.before")).toBe("kept by the package");
      expect(state.storage.kv.get("fixture.after")).toBeUndefined();
    });
    expect((await device.closed).code).toBe(closeCodes.restarting);
    // The restart is one the object makes on purpose, and its reason says so (the platform logs it as the error of what was still running).
    await expect(runInDurableObject(syloStub(env, person.name), (instance) => instance.restartAfterImport())).rejects.toThrow("restart: imported");
    // A new instance on the storage it took: a device connects and is welcomed.
    const again = await connect(person.name);
    expect((await again.open(0, 3)).some((frame) => frame.type === "welcome")).toBe(true);
    await runInDurableObject(syloStub(env, person.name), (_instance, state) => {
      expect(state.storage.kv.get("fixture.before")).toBe("kept by the package");
    });
  });

  it("read nothing of the storage it replaced between the import and its restart", async () => {
    const person = new TestPerson();
    serve(new TestBackend(person));
    woken.add(person.name);
    const device = await connect(person.name);
    const activationKey = activationKeyOf(await device.open(0, 3));
    const { id: _, ...session } = person.session(activationKey);
    device.send(session);
    await device.drain();
    const move = crypto.getRandomValues(new Uint8Array(32));
    const blobs = new Blobs();
    await runInDurableObject(syloStub(env, person.name), async (instance, state) => {
      // A package from before the calls desk: the instance's desks are of the storage it replaces, and the one it takes lacks their table.
      state.storage.sql.exec("DROP TABLE calls");
      const exported = await instance.exportPackage({ purpose: "move", move, sink: blobs });
      if (!exported.ok) {
        throw new Error(`the export was refused: ${exported.code}`);
      }
      const signer = decodeBase64url(activationKey) as Uint8Array;
      const imported = await instance.importPackage({ manifest: exported.manifest, expected: { purpose: "move", move, signer }, source: blobs });
      expect(imported).toMatchObject({ ok: true });
      // The awake timer's look at the keys, and the probe tests use, before the restart comes.
      expect(instance.isWorking()).toBe(false);
      expect(await instance.settleKeys(Date.now())).toBe(false);
    });
    await expect(runInDurableObject(syloStub(env, person.name), (instance) => instance.restartAfterImport())).rejects.toThrow("restart: imported");
  });

  it("refuse a dev user's plaintext Sylo, which has no keys to seal to", async () => {
    woken.add("package-dev-user");
    await runInDurableObject(syloStub(env, "package-dev-user"), async (instance) => {
      expect(await instance.exportPackage({ purpose: "move", move: new Uint8Array(32), sink: new Blobs() })).toEqual({ ok: false, code: "no_keys" });
      const expected = { purpose: "backup" } as const;
      expect(await instance.importPackage({ manifest: new Uint8Array(1), expected, source: new Blobs() })).toEqual({ ok: false, code: "no_keys" });
    });
  });
});

describe("a move's import or sweep refused at home", () => {
  it("answers a full disk 507, as every write past it is (the home spec, rule 36), one to ask again 503, and the rest 409", () => {
    expect(moveStatus("disk_full")).toBe(507);
    expect(moveStatus("unavailable")).toBe(503);
    for (const code of ["storage_failed", "invalid_object", "wrong_package", "refused", "busy"]) {
      expect(moveStatus(code), code).toBe(409);
    }
  });
});
