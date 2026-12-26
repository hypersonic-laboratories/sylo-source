// One place deletes a new root key or a rotation's note: `dropRotation` in ./rotation-keep.ts, which checks its reason itself (the new key
// copied over the vault and read back, another head at the rotation head's place in the verified chain, the account deleted, or its server
// left anyway after the person confirmed that this phone's keys for it go). A key
// erased while its head may be stored leaves an account whose root key nobody holds, so this reads the source and fails a change that
// deletes either anywhere else, or that names their keys outside that module.
import { describe, expect, test } from "vitest";
import { filePathOf } from "../../../test-support/file-path.ts";

// the app's sources are checked without Node's types: its built-ins are taken as the tests of this folder take them
const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const { readdirSync, readFileSync } = node.getBuiltinModule("node:fs") as {
  readdirSync(path: string, options: { withFileTypes: true }): { name: string; isDirectory(): boolean }[];
  readFileSync(path: string, encoding: "utf8"): string;
};
const join = (dir: string, name: string): string => `${dir.replace(/\/$/, "")}/${name}`;
const relative = (from: string, to: string): string => to.slice(from.replace(/\/$/, "").length + 1);

const SRC = filePathOf(new URL("../../", import.meta.url));
const KEEP = "core/device/rotation-keep.ts";

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      return entry.name === "locales" ? [] : sources(path);
    }
    return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

const files = sources(SRC).map((path) => ({ name: relative(SRC, path), text: readFileSync(path, "utf8") }));
const keep = files.find((file) => file.name === KEEP)?.text ?? "";

/** The body of the function `name` in the keep module: from its declaration to the next one at the top level. */
function bodyOf(name: string): string {
  const start = keep.search(new RegExp(`^(export )?(async )?function ${name}\\(`, "m"));
  const rest = keep.slice(start + 1);
  const end = rest.search(/^(export )?(async )?function |^\/\*\*/m);
  return start < 0 ? "" : rest.slice(0, end < 0 ? undefined : end);
}

describe("a new root key and a rotation's note", () => {
  test("are named in the keep module alone", () => {
    const named = files.filter((file) => file.name !== KEEP && /nextVaultName|recordKey\(|\.rotation`|\.next`|"\.rotation"|"\.next"/.test(file.text));
    expect(named.map((file) => file.name)).toEqual([]);
    expect(keep).toMatch(/function nextVaultName\(/);
    expect(keep).toMatch(/function recordKey\(/);
    // neither name leaves the module: nothing outside can build the key to delete
    expect(keep).not.toMatch(/export function (nextVaultName|recordKey)/);
  });

  test("are deleted by dropRotation alone, which checks each reason itself", () => {
    const deletes = /\.(erase|delete|remove)\(\s*(nextVaultName|recordKey)\(/g;
    expect(keep.match(deletes) ?? []).toHaveLength(2);
    const drop = bodyOf("dropRotation");
    expect(drop.match(deletes) ?? []).toHaveLength(2);
    // the checks stand before the deletes, and throw
    expect(drop.indexOf("RotationKept")).toBeGreaterThan(-1);
    expect(drop.lastIndexOf("RotationKept")).toBeLessThan(drop.search(deletes));
    for (const reason of ["completed", "superseded"]) {
      expect(drop).toContain(`reason.why === "${reason}"`);
    }
  });

  test("the key names are built at a fixed number of places: one more is a change this test has to be told of", () => {
    // a name held in a local variable would slip past the patterns above; the count of where a name is built can't
    expect(keep.match(/nextVaultName\(/g) ?? []).toHaveLength(5);
    expect(keep.match(/recordKey\(/g) ?? []).toHaveLength(7);
  });

  test("only a deleted account's erase and a server left anyway ask for the reasons that check nothing", () => {
    const device = files.find((file) => file.name === "core/device/app-device.ts")?.text ?? "";
    const callers = files.filter((file) => file.name !== KEEP && file.text.includes("dropForDeletedAccount("));
    expect(callers.map((file) => file.name)).toEqual(["core/device/app-device.ts"]);
    expect(device.match(/dropForDeletedAccount\(/g) ?? []).toHaveLength(1);
    // leaving a server anyway: a device that opens (forget) and one that doesn't (forgetUnopened), nowhere else
    const leaving = files.filter((file) => file.name !== KEEP && file.text.includes("dropForLeftServer("));
    expect(leaving.map((file) => file.name)).toEqual(["core/device/app-device.ts"]);
    expect(device.match(/dropForLeftServer\(/g) ?? []).toHaveLength(2);
    // and one place gives that reason: the leave anyway of every device a server's namespace keeps
    const left = files.filter((file) => /\{ rotation: "left_server" \}/.test(file.text));
    expect(left.map((file) => file.name)).toEqual(["core/device/this-device.ts"]);
    expect(left[0]?.text.match(/\{ rotation: "left_server" \}/g) ?? []).toHaveLength(1);
    expect(left[0]?.text).toContain('const left = { rotation: "left_server" } as const;');
    // and one place says so: the erase of an account that is deleted (its Kit goes with it)
    const asked = files.filter((file) => /\{ rotation: "abandon" \}/.test(file.text));
    expect(asked.map((file) => file.name)).toEqual(["core/device/this-device.ts"]);
    expect(asked[0]?.text.match(/\{ rotation: "abandon" \}/g) ?? []).toHaveLength(1);
    expect(asked[0]?.text).toContain('const how = kit ? ({ rotation: "abandon" } as const) : {};');
  });

  test("a tag's vault and keys are never taken away while it keeps a new key", () => {
    const device = files.find((file) => file.name === "core/device/app-device.ts")?.text ?? "";
    // one place erases a vault and one removes a tag's keys, and each refuses first
    expect(device.match(/\.erase\(vaultName\(/g) ?? []).toHaveLength(1);
    // and the copy beside a vault goes before it: one left alone by a stop would bring the device back
    expect(device).toMatch(
      /function eraseVault\([^)]*\): void \{\n {2}refuseWhileKept\(keys, tag\);\n( {2}\/\/.*\n)* {2}keys\.erase\(againName\(tag\)\);\n {2}keys\.erase\(vaultName\(tag\)\);\n\}/,
    );
    expect(device).toMatch(/function removeKeys\([^)]*\): void \{\n {2}refuseWhileKept\(keys, tag\);/);
    expect(device.match(/keys\.remove\(keyAlias\(/g) ?? []).toHaveLength(1);
    expect(device).toMatch(/function refuseWhileKept\([^)]*\): void \{\n {2}if \(keepsNext\(keys, tag\)\) \{\n {4}throw/);
  });

  test("the copy beside a vault is written by rewriteVault alone, which one place calls, once a copy already there is seen to", () => {
    const device = files.find((file) => file.name === "core/device/app-device.ts")?.text ?? "";
    expect(keep.match(/store(Whole)?\((keys, )?againName\(/g) ?? []).toHaveLength(1);
    expect(bodyOf("rewriteVault")).toMatch(/storeWhole\(keys, againName\(tag\), vault\);\n {2}storeWhole\(keys, vaultName\(tag\), vault\);\n {2}dropCopy\(/);
    const callers = files.filter((file) => file.name !== KEEP && /againName\(|rewriteVault\(/.test(file.text));
    expect(callers.map((file) => file.name)).toEqual(["core/device/app-device.ts"]);
    expect(device).not.toMatch(/store\(againName\(/);
    expect(device.match(/rewriteVault\(/g) ?? []).toHaveLength(1);
    expect(device).toMatch(/await settleCopy\([^;]*;\n[\s\S]{0,700}\n {4}rewriteVault\(keys, tag, sealed\.vault\);\n {2}\}/);
  });

  test("no new key is taken on anything but the note a verified chain wrote, and an erase is refused whole", () => {
    const device = files.find((file) => file.name === "core/device/app-device.ts")?.text ?? "";
    // settling has one gate and no way round it: no caller can say the head was seen
    expect(keep).not.toContain("just_seen");
    expect(bodyOf("settleStored")).toMatch(/if \(!\(await seenStored\(at\.store, at\.slot, next\.head\)\)\) \{\n {4}return heads;/);
    expect(device.match(/settleStored\(/g) ?? []).toHaveLength(2);
    expect(device).not.toMatch(/settleStored\([^;]*,\s*"/);
    // the swap's note is written, and must be, before the swap
    const complete = device.slice(device.indexOf("      complete: () =>"), device.indexOf("      abandon: () =>"));
    const held = complete.indexOf("this.#heads.some(");
    const noted = complete.indexOf("await markStored(at(), pending.head)");
    const swapped = complete.indexOf("await settleStored(");
    // on this device's own chain holding the head; then the note, which must go down; then the swap
    expect(held).toBeGreaterThan(-1);
    expect(noted).toBeGreaterThan(held);
    expect(swapped).toBeGreaterThan(noted);
    expect(complete).toMatch(/if \(!isNoted\) \{\n\s+return false;/);
    // a swap that throws part way marks the instance, so it erases nothing afterwards
    expect(complete.slice(swapped)).toMatch(/\.catch\(\s*\(error: unknown\) => \{\n\s+this\.#superseded = true;\n\s+throw error;/);
    // forget asks every tag it would erase before it closes or erases anything
    const forget = device.slice(device.indexOf("  async forget(options"));
    const asked = forget.indexOf("tags.some((tag) => keepsNext(keys, tag))");
    expect(forget).toContain("const tags = [this.#kept.tag, ...(this.#retire === undefined ? [] : [this.#retire.fromTag])];");
    expect(asked).toBeGreaterThan(-1);
    expect(asked).toBeLessThan(forget.indexOf("this.close();", forget.indexOf("const tags")));
    expect(asked).toBeLessThan(forget.indexOf("eraseVault("));
    // and a move, which ends by erasing the keys it leaves, starts by asking
    expect(device).toMatch(
      /async #moveToHardware\([^)]*\): Promise<Moved> \{\n(\s+\/\/.*\n)*\s+if \(this\.#kept\.kind === "platform" && keepsNext\(this\.#kept\.keys, this\.#kept\.tag\)\) \{\n\s+return \{ ok: false, failure: "rotation_kept" \};/,
    );
  });

  test("dropRotation is private, and is called only with one of its four reasons", () => {
    expect(keep).not.toMatch(/export (async )?function dropRotation/);
    const calls = [...keep.matchAll(/dropRotation\([^;]*?\{ why: "(\w+)"/g)].map((call) => call[1]);
    expect(calls.sort()).toEqual(["account_deleted", "completed", "left_server", "superseded"]);
    expect(files.filter((file) => file.name !== KEEP && file.text.includes("dropRotation(")).map((file) => file.name)).toEqual([]);
  });

  test("a new key is never written over: keeping one refuses where one is kept", () => {
    const stores = keep.match(/\.store\(nextVaultName\(/g) ?? [];
    expect(stores).toHaveLength(1);
    expect(bodyOf("keepMade")).toMatch(/keepsNext\([\s\S]*throw new RotationKept[\s\S]*\.store\(nextVaultName\(/);
  });
});
