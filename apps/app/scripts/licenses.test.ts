// About's open-source list, held to what the app ships: the npm libraries as installed, the crates at the versions crypto/Cargo.lock has, and the MPL-2.0 libraries unchanged, at the
// versions the build takes, each with the address of its source (MPL-2.0, section 3.2).
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import crates from "../src/features/settings/crate-licenses.json";
import packages from "../src/features/settings/licenses.json";
// @ts-expect-error: a plain ES module, run by node as it is, with no declaration file.
import { cratesNotListed, notListedNow, npmLicences } from "./licenses.mjs";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const read = (path: string) => readFileSync(`${ROOT}${path}`, "utf8");
const OPEN_SOURCE = [...packages, ...crates];
const BINDGEN = "https://github.com/jhugman/uniffi-bindgen-react-native/tree";

describe("the open-source list", () => {
  it("names each npm library the app depends on, as installed: run apps/app/scripts/licenses.mjs npm after a dependency changes", () => {
    expect(packages).toEqual(npmLicences());
  });

  it("names each crate at a version crypto/Cargo.lock has: run apps/app/scripts/licenses.mjs crates after a change there", () => {
    const locked = new Set(
      [...read("crypto/Cargo.lock").matchAll(/^name = "([^"]+)"\nversion = "([^"]+)"/gm)].map(([, name, version]) => `${name} ${version}`),
    );
    expect(locked.size).toBeGreaterThan(crates.length);
    expect(crates.filter((crate) => !locked.has(`${crate.name} ${crate.version}`))).toEqual([]);
    // the core's own signing, sealing and hashing, and the phones' HTTPS client
    expect(crates.map((crate) => crate.name)).toEqual(expect.arrayContaining(["ed25519-dalek", "hpke", "p256", "sha2", "rustls", "webpki-roots"]));
  });

  it("accounts for every crate crypto/Cargo.lock names, listed or known not to ship: run apps/app/scripts/licenses.mjs crates when one is new", () => {
    expect(notListedNow(crates)).toEqual(JSON.parse(read("apps/app/scripts/crates-not-shipped.json")));
  });

  it("sees a crate new to the build, a second version of a listed one, and a tool the build starts to link", () => {
    const lock = read("crypto/Cargo.lock");
    const manifestOf = (folder: string) => read(`crypto/${folder}/Cargo.toml`);
    const added = (name: string, version: string) => `${lock}\n[[package]]\nname = "${name}"\nversion = "${version}"\nsource = "registry"\n`;
    const known = notListedNow(crates);
    const core = 'name = "sylo-crypto-core"\nversion = "0.0.0"\ndependencies = [\n';
    expect(lock).toContain(core);
    const asking = added("new-crate", "1.0.0").replace(core, `${core} "new-crate",\n`);
    const linking = (folder: string) => manifestOf(folder).replace("[dependencies]\n", "[dependencies]\nnew-crate.workspace = true\n");
    expect(cratesNotListed(asking, crates, linking)).toEqual({ ...known, "new-crate": "sylo-crypto-core" });
    // Asked for by a crate's tests, then moved to what it links: seen then too.
    expect(cratesNotListed(asking, crates, manifestOf)).toEqual({ ...known, "new-crate": "sylo-crypto-core (tests)" });
    expect(cratesNotListed(added("sha2", "99.0.0"), crates, manifestOf)).toHaveProperty("sha2");
    const withTool = lock.replace(core, `${core} "semver",\n`);
    expect(cratesNotListed(withTool, crates, manifestOf).semver).not.toEqual(known.semver);
  });

  it("reads a manifest's whole list of what it links, past a feature list", () => {
    const listed = crates.filter((crate) => crate.name !== "webpki-roots");
    expect(notListedNow(listed)).toHaveProperty("webpki-roots", "sylo-crypto-native");
  });

  it("says a licence and a source for every library, and lists none twice", () => {
    expect(OPEN_SOURCE.filter((entry) => entry.license === "" || !entry.url.startsWith("https://"))).toEqual([]);
    expect(new Set(OPEN_SOURCE.map((entry) => `${entry.name} ${entry.version}`)).size).toBe(OPEN_SOURCE.length);
  });

  it("gives the source of each MPL-2.0 library at the version the app is built with", () => {
    const catalog = (name: string) => read("pnpm-workspace.yaml").match(new RegExp(`^  "?${name}"?: (.+)$`, "m"))?.[1];
    const uniffi = read("crypto/Cargo.toml").match(/^uniffi = \{ version = "=([^"]+)"/m)?.[1];
    const bindgen = catalog("uniffi-bindgen-react-native");
    const source = `https://github.com/mozilla/uniffi-rs/tree/v${uniffi}`;
    const mpl = OPEN_SOURCE.filter((entry) => entry.license.includes("MPL")).map(({ name, version, url }) => [name, version, url]);
    expect(mpl).toEqual([
      ["@ubjs/core", catalog("@ubjs/core"), `${BINDGEN}/${bindgen}/typescript`],
      ["uniffi-bindgen-react-native", bindgen, `${BINDGEN}/${bindgen}`],
      ["uniffi", uniffi, source],
      ["uniffi_core", uniffi, source],
      ["uniffi_pipeline", uniffi, source],
    ]);
  });

  it("ships them unchanged: no patch of ours touches one, and the crates come from crates.io", () => {
    expect(readdirSync(`${ROOT}patches`).filter((name) => /ubjs|uniffi/.test(name))).toEqual([]);
    expect(read("crypto/Cargo.toml")).not.toMatch(/^\[patch/m);
  });
});
