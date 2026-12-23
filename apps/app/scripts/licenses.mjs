// Writes the two lists of About's open-source licences: src/features/settings/licenses.json, every npm library the app and the workspace packages in it
// depend on, and crate-licenses.json, every crates.io crate linked into the phones' crypto library (crypto/mobile, whose crates hold the web's and the
// desktop's core too). Each entry says its version, its licence and where its source is. Run it after a dependency changes: `node scripts/licenses.mjs`,
// or with `npm` or `crates` for one of the two. The crates need cargo and what crypto/Cargo.lock names fetched; nothing is built. With the crates it writes
// crates-not-shipped.json beside this: every other crate the lock names and what asks for it, so that a crate new to the build is seen without cargo.
import { execFileSync } from "node:child_process";
import { readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const APP = fileURLToPath(new URL("..", import.meta.url));
const CRYPTO = join(APP, "../../crypto");
const SETTINGS = join(APP, "src/features/settings");
const TARGETS = ["aarch64-apple-ios", "aarch64-linux-android", "x86_64-linux-android"];
/** The commit of the OpenIAP Swift package the iPhone build takes (tools/src/expo-iap-fence.test.ts holds it to the pinned one). */
// biome-ignore lint/security/noSecrets: a public commit id
const OPENIAP_COMMIT = "efa43cad20ee7534d21d28cc453a35effe1274c5";
const UBRN = "https://github.com/jhugman/uniffi-bindgen-react-native/tree";

/** Where the source of the version shipped is, for the libraries whose licence (MPL-2.0) asks that a person be told. */
const SOURCES = {
  "@ubjs/core": (version) => `${UBRN}/${version}/typescript`,
  "uniffi-bindgen-react-native": (version) => `${UBRN}/${version}`,
};

const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));
const repositoryOf = ({ repository }) => (typeof repository === "string" ? repository : (repository?.url ?? "")).replace(/^git\+/, "").replace(/\.git$/, "");
const byName = (entries) => [...entries.keys()].sort().map((key) => entries.get(key));

/** The npm libraries, by the app's own dependencies and those of the workspace packages it takes in, each at the version installed. */
export function npmLicences() {
  const found = new Map();
  const walked = new Set();
  const walk = (folder) => {
    walked.add(folder);
    for (const [name, range] of Object.entries(readJson(join(folder, "package.json")).dependencies ?? {})) {
      const installed = realpathSync(join(folder, "node_modules", name));
      if (!range.startsWith("workspace:")) {
        const library = readJson(join(installed, "package.json"));
        const url = SOURCES[name]?.(library.version) ?? library.homepage ?? repositoryOf(library);
        found.set(`${name} ${library.version}`, { name, version: library.version, license: library.license, url });
      } else if (!walked.has(installed)) {
        walk(installed);
      }
    }
  };
  walk(APP);
  // the Swift package expo-iap carries, which no package.json names: its licence is linked at the commit the build takes
  const openIap = readJson(join(APP, "node_modules/expo-iap/openiap-versions.json")).apple;
  found.set("OpenIAP", { name: "OpenIAP", version: openIap, license: "MIT", url: `https://github.com/hyodotdev/openiap/blob/${OPENIAP_COMMIT}/LICENSE` });
  return byName(found);
}

function crateLicences() {
  const found = new Map();
  for (const target of TARGETS) {
    const args = ["tree", "--locked", "-p", "sylo-crypto-mobile", "-e", "normal,no-proc-macro", "--target", target, "--prefix", "none", "--no-dedupe"];
    for (const line of execFileSync("cargo", [...args, "-f", "{p}|{l}|{r}"], { cwd: CRYPTO, encoding: "utf8" }).split("\n")) {
      const [crate = "", license = "", repository = ""] = line.split("|");
      // our own crates come with a path and no licence
      const [name, tag, path] = crate.split(" ");
      if (tag !== undefined && path === undefined) {
        const url = name.startsWith("uniffi") ? `${repository}/tree/${tag}` : repository;
        found.set(`${name} ${tag}`, { name, version: tag.slice(1), license: license.replaceAll("/", " OR "), url });
      }
    }
  }
  return byName(found);
}

/**
 * The crates.io crates `lock` (crypto/Cargo.lock) names that `listed` doesn't hold, each with the crates that ask for it: build and test tools, macros, and what
 * other platforms link. One of our own crates that asks only in its tests is marked so, by its manifest (`manifestOf`, by the crate's folder in crypto/).
 */
export function cratesNotListed(lock, listed, manifestOf) {
  const shipped = new Set(listed.map(({ name, version }) => `${name} ${version}`));
  const packages = lock
    .split("[[package]]")
    .slice(1)
    .map((block) => ({
      name: block.match(/^name = "(.+)"$/m)?.[1],
      version: block.match(/^version = "(.+)"$/m)?.[1],
      isOurs: !/^source = /m.test(block),
      dependencies: [...(block.match(/^dependencies = \[([^\]]*)\]/m)?.[1] ?? "").matchAll(/"([^"]+)"/g)].map(([, dependency]) => dependency),
    }));
  const isTestOnly = (ours, dependency) => {
    const sections = manifestOf(ours.name.replace(/^sylo-(crypto-)?/, "")).split(/^\[/m);
    const linked = sections.filter((section) => /^(target\..+\.)?dependencies\]/.test(section)).join("\n");
    return !new RegExp(`^${dependency}[ .=]`, "m").test(linked);
  };
  const left = packages.filter((each) => !(each.isOurs || shipped.has(`${each.name} ${each.version}`)));
  const askingFor = (name) => {
    const named = [name, ...left.filter((each) => each.name === name).map((each) => `${name} ${each.version}`)];
    const asking = packages.filter((each) => each.dependencies.some((dependency) => named.includes(dependency)));
    return asking.map((each) => (each.isOurs && isTestOnly(each, name) ? `${each.name} (tests)` : each.name)).sort();
  };
  return Object.fromEntries([...new Set(left.map((each) => each.name))].sort().map((name) => [name, [...new Set(askingFor(name))].join(", ")]));
}

export const notListedNow = (listed) =>
  cratesNotListed(readFileSync(join(CRYPTO, "Cargo.lock"), "utf8"), listed, (folder) => readFileSync(join(CRYPTO, folder, "Cargo.toml"), "utf8"));

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const only = process.argv[2];
  const write = (file, entries, folder = SETTINGS) => writeFileSync(join(folder, file), `${JSON.stringify(entries, null, 2)}\n`);
  if (only !== "crates") {
    write("licenses.json", npmLicences());
  }
  if (only !== "npm") {
    const crates = crateLicences();
    write("crate-licenses.json", crates);
    write("crates-not-shipped.json", notListedNow(crates), join(APP, "scripts"));
  }
}
