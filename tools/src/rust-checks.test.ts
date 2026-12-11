// biome-ignore-all lint/security/noSecrets: TOML and Rust fixtures, which only look random to the check.
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, type TestContext } from "vitest";
import { bashFor } from "./run-bash.ts";

// tools/ci/rust_checks.py, run as rust.sh runs it: the release guard's policy and verdict checks, the Clippy bans' escapes, module paths,
// the desktop app's bundle, its signing identity and signature, and Apple's notarization answer. Then rust.sh's desktop bundle and notarize
// themselves, with macOS's tools stood in.
const SCRIPT = fileURLToPath(new URL("../ci/rust_checks.py", import.meta.url));
const SHIPPED = ["sylo-crypto-core", "sylo-crypto-wasm"];

interface Run {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

let dir: string;

function write(path: string, text: string | Uint8Array): string {
  const full = join(dir, path);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, text);
  return full;
}

function run(...args: string[]): Run {
  const result = spawnSync("python3", ["-I", SCRIPT, ...args], { encoding: "utf8" });
  if (result.error !== undefined) {
    throw new Error(`python3 didn't start: ${result.error.message}`, { cause: result.error });
  }
  // Python on Windows ends its lines with CRLF.
  return { status: result.status, stdout: result.stdout.replaceAll("\r\n", "\n"), stderr: result.stderr.replaceAll("\r\n", "\n") };
}

// As `cargo tree --prefix none --format {p}` prints it: our path crates name their folder, a repeat ends in (*).
const GRAPH = [
  "sylo-crypto-wasm v0.0.0 (C:\\work\\sylo\\crypto\\wasm)",
  "sylo-crypto-core v0.0.0 (C:\\work\\sylo\\crypto\\core)",
  "p256 v0.14.0",
  "zeroize v1.8.2",
  "zeroize_derive v1.5.0 (proc-macro)",
  "zeroize v1.8.2 (*)",
  "",
].join("\n");

// The audit sets crypto/README.md names, as rust_checks.py pins them.
const IMPORTS = `
[imports.bytecode-alliance]
url = "https://raw.githubusercontent.com/bytecodealliance/wasmtime/main/supply-chain/audits.toml"

[imports.google]
url = "https://raw.githubusercontent.com/google/supply-chain/main/audits.toml"

[imports.isrg]
url = "https://raw.githubusercontent.com/divviup/libprio-rs/main/supply-chain/audits.toml"

[imports.mozilla]
url = "https://raw.githubusercontent.com/mozilla/supply-chain/main/audits.toml"

[imports.zcash]
url = "https://raw.githubusercontent.com/zcash/rust-ecosystem/main/supply-chain/audits.toml"
`;
const MOZILLA_URL = 'url = "https://raw.githubusercontent.com/mozilla/supply-chain/main/audits.toml"';

const CONFIG = `
# cargo-vet config file

[cargo-vet]
version = "0.10"
${IMPORTS}
[policy.sylo-crypto-core]
criteria = "safe-to-deploy"

[policy.sylo-crypto-wasm]
criteria = "safe-to-deploy"

[policy.sylo-vectors]
criteria = "safe-to-run"

[[exemptions.p256]]
version = "0.14.0"
criteria = "safe-to-deploy"

[[exemptions.serde_json]]
version = "1.0.151"
criteria = "safe-to-run"
`;

const AUDITS = `
# cargo-vet audits file

[[audits.zeroize]]
who = "Someone <someone@example.com>"
criteria = "safe-to-deploy"
version = "1.8.2"
`;

const IMPORTS_LOCK = `
# cargo-vet imports lock

[[publisher.zeroize]]
version = "1.8.2"
when = "2025-06-01"
user-id = 1
user-login = "someone"

[[audits.mozilla.audits.zeroize]]
who = "Someone <someone@example.com>"
criteria = "safe-to-deploy"
version = "1.8.2"
`;

function store(config = CONFIG, audits = AUDITS, imports = IMPORTS_LOCK): string {
  write("store/config.toml", config);
  write("store/audits.toml", audits);
  write("store/imports.lock", imports);
  return join(dir, "store");
}

function policy(config = CONFIG, audits = AUDITS, imports = IMPORTS_LOCK): Run {
  return run("policy", store(config, audits, imports), write("graph.txt", GRAPH), ...SHIPPED);
}

// A date as cargo-vet writes one, this many days from today.
function daysFromToday(days: number): string {
  return new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
}

function trusted(start: string, end: string): string {
  return `${AUDITS}\n[[trusted.zeroize]]\ncriteria = "safe-to-deploy"\nuser-id = 1\nstart = "${start}"\nend = "${end}"\n`;
}

interface Crate {
  readonly name: string;
  readonly version: string;
}

function verdict(fully: Crate[], partially: Crate[], exempt: Crate[], conclusion = "success"): string {
  return write("verdict.json", JSON.stringify({ conclusion, vetted_fully: fully, vetted_partially: partially, vetted_with_exemptions: exempt }));
}

const P256 = { name: "p256", version: "0.14.0" };
const ZEROIZE = { name: "zeroize", version: "1.8.2" };
const DERIVE = { name: "zeroize_derive", version: "1.5.0" };
const SERDE_JSON = { name: "serde_json", version: "1.0.151" };

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "sylo-rust-checks-"));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("policy", () => {
  it("passes a store that asks safe-to-deploy of every shipped crate, whatever it asks of the test-only ones", () => {
    const result = policy();
    expect(result.stdout).toBe("");
    expect(result.status).toBe(0);
  });

  it.each([
    [
      "a shipped package without a policy of its own",
      CONFIG.replace('[policy.sylo-crypto-wasm]\ncriteria = "safe-to-deploy"\n', ""),
      "no [policy.sylo-crypto-wasm]",
    ],
    [
      "a shipped package's policy lowered",
      CONFIG.replace('[policy.sylo-crypto-core]\ncriteria = "safe-to-deploy"', '[policy.sylo-crypto-core]\ncriteria = "safe-to-run"'),
      "[policy.sylo-crypto-core]",
    ],
    [
      "a shipped package's policy naming no criteria",
      CONFIG.replace('[policy.sylo-crypto-wasm]\ncriteria = "safe-to-deploy"', '[policy.sylo-crypto-wasm]\nnotes = "x"'),
      "names no criteria",
    ],
    [
      "a policy of a shipped crate's own, which replaces what its dependents ask",
      `${CONFIG}\n[policy."p256:0.14.0"]\ncriteria = "safe-to-run"\n`,
      "[policy.p256:0.14.0]",
    ],
    [
      "a dependency-criteria lowering a shipped crate",
      CONFIG.replace(
        '[policy.sylo-crypto-core]\ncriteria = "safe-to-deploy"',
        '[policy.sylo-crypto-core]\ncriteria = "safe-to-deploy"\ndependency-criteria = { p256 = "safe-to-run" }',
      ),
      "asks 'safe-to-run' of p256",
    ],
    [
      "an import's criterion counted as safe-to-deploy",
      CONFIG.replace(MOZILLA_URL, `${MOZILLA_URL}\ncriteria-map = { fuzzed = "safe-to-deploy" }`),
      '[imports.mozilla] = {"url": "https://raw.githubusercontent.com/mozilla/supply-chain/main/audits.toml", "criteria-map"',
    ],
    // An audit set of anyone's choosing vets every crate it says it audited; cargo-vet takes plain http too.
    [
      "an audit set imported from anywhere else",
      CONFIG.replace(IMPORTS, `${IMPORTS}\n[imports.example]\nurl = "http://audits.example.invalid/audits.toml"\n`),
      "[imports.example]",
    ],
    [
      "a second URL for a set we import, whose audits cargo-vet adds to the set's",
      CONFIG.replace(MOZILLA_URL, 'url = ["https://raw.githubusercontent.com/mozilla/supply-chain/main/audits.toml", "https://example.com/audits.toml"]'),
      "[imports.mozilla]",
    ],
    ["a set at another URL", CONFIG.replace(MOZILLA_URL, 'url = "https://example.com/mozilla/supply-chain/main/audits.toml"'), "[imports.mozilla]"],
    ["a set imported under another name", CONFIG.replace("[imports.mozilla]", "[imports.firefox]"), "[imports.firefox]"],
    [
      "a set left out",
      CONFIG.replace(`[imports.zcash]\nurl = "https://raw.githubusercontent.com/zcash/rust-ecosystem/main/supply-chain/audits.toml"\n`, ""),
      "[imports.zcash] = null",
    ],
    // Leaving a crate out of a set drops the set's violations of it too.
    ["a crate left out of a set", CONFIG.replace(MOZILLA_URL, `${MOZILLA_URL}\nexclude = ["zeroize"]`), '"exclude": ["zeroize"]'],
    ["exemptions under their old name", `${CONFIG}\n[[unaudited.p256]]\nversion = "0.14.0"\ncriteria = "safe-to-deploy"\n`, "config.toml: unaudited"],
    [
      "a default criterion",
      CONFIG.replace("# cargo-vet config file\n", '# cargo-vet config file\n\ndefault-criteria = "safe-to-run"\n'),
      "config.toml: default-criteria",
    ],
    [
      "a member counted as a crate audits vet",
      CONFIG.replace(
        '[policy.sylo-crypto-wasm]\ncriteria = "safe-to-deploy"',
        '[policy.sylo-crypto-wasm]\naudit-as-crates-io = true\ncriteria = "safe-to-deploy"',
      ),
      "[policy.sylo-crypto-wasm] audit-as-crates-io",
    ],
  ])("refuses %s", (_name, config, expected) => {
    const result = policy(config);
    expect(result.stdout).toContain(expected);
    expect(result.status).toBe(1);
  });

  it.each([
    // An account's every release, trusted as a trust entry is, under another name.
    [
      "a wildcard audit of our own",
      `${AUDITS}\n[[wildcard-audits.p256]]\nwho = "Nobody <nobody@example.invalid>"\ncriteria = "safe-to-deploy"\nuser-id = 1\nstart = "2015-01-01"\nend = "${daysFromToday(300)}"\n`,
      "audits.toml: wildcard-audits",
    ],
    ["a trust entry until the year 9999", trusted("1970-01-01", "9999-12-31"), "[[trusted.zeroize]] start = '1970-01-01', end = '9999-12-31'"],
    ["a trust entry ending more than a year from today", trusted("2020-01-01", daysFromToday(370)), "[[trusted.zeroize]]"],
    ["a trust entry ending before it starts", trusted("2026-01-01", "2025-01-01"), "[[trusted.zeroize]]"],
    ["a trust entry ending on no date", trusted("2020-01-01", "2027-02-30"), "[[trusted.zeroize]]"],
  ])("refuses %s", (_name, audits, expected) => {
    const result = policy(CONFIG, audits);
    expect(result.stdout).toContain(expected);
    expect(result.status).toBe(1);
  });

  it.each([
    // Counts a used version as audited when an earlier one is, under every criterion; a run against the published sets keeps it.
    [
      "an unpublished version audited as an earlier one",
      IMPORTS_LOCK.replace("# cargo-vet imports lock\n", '# cargo-vet imports lock\n\n[[unpublished.p256]]\nversion = "0.14.0"\naudited_as = "0.13.0"\n'),
      "imports.lock: unpublished",
    ],
    [
      "audits from a set not imported",
      `${IMPORTS_LOCK}\n[[audits.example.audits.p256]]\nwho = "Nobody <nobody@example.invalid>"\ncriteria = "safe-to-deploy"\nversion = "0.14.0"\n`,
      "imports.lock holds audits from example",
    ],
  ])("refuses %s", (_name, imports, expected) => {
    const result = policy(CONFIG, AUDITS, imports);
    expect(result.stdout).toContain(expected);
    expect(result.status).toBe(1);
  });

  it("passes a trust entry ending a year from today, as cargo vet trust writes one", () => {
    const result = policy(CONFIG, trusted("2019-05-02", daysFromToday(365)));
    expect(result.stdout).toBe("");
    expect(result.status).toBe(0);
  });

  it.each([
    ["one criterion", 'implies = "safe-to-deploy"'],
    ["a list", 'implies = ["safe-to-run", "safe-to-deploy"]'],
  ])("refuses a criterion of our own implying safe-to-deploy, as %s", (_name, implies) => {
    const audits = AUDITS.replace("# cargo-vet audits file\n", `# cargo-vet audits file\n\n[criteria.deployable]\ndescription = "x"\n${implies}\n`);
    const result = policy(CONFIG, audits);
    expect(result.stdout).toContain("[criteria.deployable] stands in for safe-to-deploy");
    expect(result.status).toBe(1);
  });

  it("passes a criterion of our own that implies only safe-to-run, and asks of a dev-only crate what it likes", () => {
    const audits = AUDITS.replace("# cargo-vet audits file\n", '# cargo-vet audits file\n\n[criteria.fuzzed]\ndescription = "x"\nimplies = "safe-to-run"\n');
    const config = CONFIG.replace(
      '[policy.sylo-crypto-core]\ncriteria = "safe-to-deploy"',
      '[policy.sylo-crypto-core]\ncriteria = "safe-to-deploy"\ndependency-criteria = { serde_json = "safe-to-run" }',
    );
    expect(policy(config, audits).status).toBe(0);
  });
});

describe("exemptions", () => {
  function exemptions(path: string): Run {
    return run("exemptions", path, write("graph.txt", GRAPH));
  }

  it("passes when every shipped crate is fully vetted, whatever vets the test-only ones", () => {
    const result = exemptions(verdict([P256, ZEROIZE, DERIVE], [], [SERDE_JSON]));
    expect(result.stdout).toBe("");
    expect(result.status).toBe(0);
  });

  it("refuses a shipped crate an exemption vets, or that audits vet only from an exempted version", () => {
    const result = exemptions(verdict([ZEROIZE], [DERIVE], [P256]));
    expect(result.stdout.split("\n").filter(Boolean)).toEqual(["p256 0.14.0 (vetted_with_exemptions)", "zeroize_derive 1.5.0 (vetted_partially)"]);
    expect(result.status).toBe(1);
  });

  it("fails when cargo-vet didn't succeed, or its verdict leaves out a shipped crate", () => {
    expect(exemptions(verdict([P256, ZEROIZE, DERIVE], [], [], "fail (vetting)")).status).toBe(1);
    const missing = exemptions(verdict([P256, ZEROIZE], [], []));
    expect(missing.stderr).toContain("names none of zeroize_derive 1.5.0");
    expect(missing.status).toBe(1);
  });
});

// The release guard's list: the exemptions a release may ship on, which must be exactly the ones the shipped builds stand on.
describe("accepted", () => {
  const due = "the security pass";
  const earlierDerive = { name: "zeroize_derive", version: "1.4.2" };
  const olderP256 = { name: "p256", version: "0.13.0" };

  function entry(crate: Crate, fields: Record<string, string> = {}): string {
    const all = { version: crate.version, criteria: "safe-to-deploy", reason: "Under the core.", due: due, ...fields };
    const lines = Object.entries(all).map(([key, value]) => `${key} = "${value}"`);
    return `\n[[accepted.${crate.name}]]\n${lines.join("\n")}\n`;
  }

  function exempting(...crates: Crate[]): string {
    return CONFIG + crates.map((crate) => `\n[[exemptions.${crate.name}]]\nversion = "${crate.version}"\ncriteria = "safe-to-deploy"\n`).join("");
  }

  // The store's verdict as CONFIG has it: p256 on its exemption, and the test-only serde_json on its own, which no release ships.
  const real: [Crate[], Crate[], Crate[]] = [[ZEROIZE, DERIVE], [], [P256, SERDE_JSON]];

  function accepted(list: string, config = CONFIG, [fully, partially, exempt] = real): Run {
    const path = store(config);
    write("store/accepted-exemptions.toml", `# The exemptions a release may ship on.\n${list}`);
    return run("accepted", path, verdict(fully, partially, exempt), write("graph.txt", GRAPH));
  }

  it("passes when the list is exactly the exemptions the shipped builds stand on", () => {
    const result = accepted(entry(P256));
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("1 of the 3 crates the shipped builds use stand on an exemption, each accepted");
    expect(result.status).toBe(0);
  });

  it("refuses an exemption of a shipped crate that the list doesn't hold", () => {
    const result = accepted(entry(P256), exempting(DERIVE), [[ZEROIZE], [], [P256, DERIVE, SERDE_JSON]]);
    expect(result.stdout).toContain("config.toml exempts zeroize_derive 1.5.0, the shipped builds use it, and accepted-exemptions.toml doesn't list it");
    expect(result.status).toBe(1);
    const none = accepted("");
    expect(none.stdout).toContain("config.toml exempts p256 0.14.0");
    expect(none.status).toBe(1);
  });

  it("refuses a listed entry that is no exemption, another version's included", () => {
    for (const stale of [ZEROIZE, olderP256]) {
      const result = accepted(entry(P256) + entry(stale));
      expect(result.stdout).toContain(`accepted-exemptions.toml lists ${stale.name} ${stale.version}, which config.toml doesn't exempt`);
      expect(result.status).toBe(1);
    }
  });

  it("refuses a listed exemption of a crate no release ships", () => {
    const result = accepted(entry(P256) + entry(SERDE_JSON, { criteria: "safe-to-run" }));
    expect(result.stdout).toContain("accepted-exemptions.toml lists serde_json 1.0.151, an exemption no shipped crate stands on");
    expect(result.status).toBe(1);
  });

  // A second version of a shipped crate that only the tests build: cargo-vet's verdict names it, the shipped graph doesn't.
  it("leaves alone an exemption of a version of a shipped crate that no release ships", () => {
    const both: [Crate[], Crate[], Crate[]] = [[ZEROIZE, DERIVE], [], [P256, olderP256, SERDE_JSON]];
    expect(accepted(entry(P256), exempting(olderP256), both).status).toBe(0);
    const listed = accepted(entry(P256) + entry(olderP256), exempting(olderP256), both);
    expect(listed.stdout).toContain("accepted-exemptions.toml lists p256 0.13.0, an exemption no shipped crate stands on");
    expect(listed.status).toBe(1);
  });

  it("refuses a listed exemption that an audit has since covered", () => {
    const result = accepted(entry(P256), CONFIG, [[P256, ZEROIZE, DERIVE], [], [SERDE_JSON]]);
    expect(result.stdout).toContain("accepted-exemptions.toml lists p256 0.14.0, which no longer stands on its exemption");
    expect(result.status).toBe(1);
  });

  describe("a crate that audits vet only from an exempted version", () => {
    const partly: [Crate[], Crate[], Crate[]] = [[ZEROIZE], [DERIVE], [P256, SERDE_JSON]];
    const base = entry(earlierDerive, { ships: DERIVE.version });

    it("passes on the entry that names the exempted version and the shipped one", () => {
      expect(accepted(entry(P256) + base, exempting(earlierDerive), partly).status).toBe(0);
    });

    it("refuses it unlisted, or listed without the shipped version or with another", () => {
      const unlisted = accepted(entry(P256), exempting(earlierDerive), partly);
      expect(unlisted.stdout).toContain(
        "config.toml exempts zeroize_derive 1.4.2, zeroize_derive 1.5.0 ships on it, and accepted-exemptions.toml doesn't list it",
      );
      expect(unlisted.status).toBe(1);
      for (const fields of [{}, { ships: "1.5.1" }]) {
        const result = accepted(entry(P256) + entry(earlierDerive, fields), exempting(earlierDerive), partly);
        expect(result.stdout).toContain("audits vet the shipped 1.5.0 from it, which the entry names");
        expect(result.status).toBe(1);
      }
    });

    it("refuses another exempted version of it, listed or not", () => {
      const other = { name: "zeroize_derive", version: "1.4.0" };
      const config = exempting(other, earlierDerive);
      for (const list of [entry(P256) + base, entry(P256) + entry(other, { ships: DERIVE.version }) + base]) {
        const result = accepted(list, config, partly);
        expect(result.stdout).toContain("config.toml exempts 2 of zeroize_derive that no build uses (1.4.0, 1.4.2)");
        expect(result.status).toBe(1);
      }
    });

    it("refuses an entry for a version that is no exemption", () => {
      const result = accepted(
        entry(P256) + base + entry({ name: "zeroize_derive", version: "1.4.0" }, { ships: DERIVE.version }),
        exempting(earlierDerive),
        partly,
      );
      expect(result.stdout).toContain("accepted-exemptions.toml lists zeroize_derive 1.4.0, which config.toml doesn't exempt");
      expect(result.status).toBe(1);
    });

    it("fails when no exemption of a version outside every build explains it", () => {
      const result = accepted(entry(P256), CONFIG, partly);
      expect(result.stdout).toContain("zeroize_derive 1.5.0 (vetted_partially) stands on an exemption the guard can't name");
      expect(result.status).toBe(1);
    });

    it("refuses a shipped version's own entry that names another", () => {
      const result = accepted(entry(P256, { ships: "0.14.1" }));
      expect(result.stdout).toContain("that version ships itself");
      expect(result.status).toBe(1);
    });
  });

  it.each([
    ["another criterion than the exemption's", entry(P256, { criteria: "safe-to-run" }), "a shipped crate is exempt under safe-to-deploy and nothing else"],
    ["no reason", entry(P256, { reason: " " }), "gives no reason"],
    ["an audit due at another time", entry(P256, { due: "later" }), "the audit of each is due at the security pass"],
    ["a field of its own", entry(P256, { audited: "yes" }), "each entry holds criteria, due, reason, version"],
    ["the same version twice", entry(P256) + entry(P256), "each entry names one version, once"],
    ["a key that is no entry", `${entry(P256)}\n[accepted-by]\nname = "x"\n`, "accepted-by: the file holds [[accepted.<crate>]] entries only"],
  ])("refuses a list with %s", (_name, list, message) => {
    const result = accepted(list);
    expect(result.stdout).toContain(message);
    expect(result.status).toBe(1);
  });

  it("refuses an exemption under a criterion of our own, whatever the list says of it", () => {
    const config = CONFIG.replace('version = "0.14.0"\ncriteria = "safe-to-deploy"', 'version = "0.14.0"\ncriteria = "deployable"');
    expect(config).not.toBe(CONFIG);
    for (const criteria of ["safe-to-deploy", "deployable"]) {
      expect(accepted(entry(P256, { criteria }), config).status).toBe(1);
    }
  });

  it("fails without the list", () => {
    const result = run("accepted", store(), verdict(...real), write("graph.txt", GRAPH));
    expect(result.stderr).toContain("accepted-exemptions.toml");
    expect(result.status).toBe(1);
  });

  it("writes the two stores whose list isn't exact, which it then refuses", () => {
    const made = store(exempting(DERIVE));
    write("store/accepted-exemptions.toml", `# The exemptions a release may ship on.\n${entry(P256)}${entry(DERIVE)}`);
    const out = join(dir, "acceptances");
    const graph = write("graph.txt", GRAPH);
    const path = verdict([ZEROIZE], [], [P256, DERIVE, SERDE_JSON]);
    expect(run("accepted", made, path, graph).status).toBe(0);
    expect(run("acceptances", made, out).stdout.split("\n").filter(Boolean)).toEqual(["unlisted-exemption", "stale-acceptance"]);
    const unlisted = run("accepted", join(out, "unlisted-exemption"), path, graph);
    expect(unlisted.stdout).toContain("config.toml exempts p256 0.14.0, the shipped builds use it, and accepted-exemptions.toml doesn't list it");
    expect(unlisted.status).toBe(1);
    const stale = run("accepted", join(out, "stale-acceptance"), path, graph);
    expect(stale.stdout).toContain("accepted-exemptions.toml lists example-unlisted 0.0.0, which config.toml doesn't exempt");
    expect(stale.status).toBe(1);
    for (const file of ["config.toml", "audits.toml", "imports.lock"]) {
      expect(readFileSync(join(out, "stale-acceptance", file), "utf8")).toBe(readFileSync(join(made, file), "utf8"));
    }
  });
});

describe("bypasses", () => {
  it("writes the nine stores the release guard must refuse", () => {
    const out = join(dir, "bypasses");
    expect(run("bypasses", store(), out).stdout.split("\n").filter(Boolean)).toEqual([
      "custom-criterion",
      "downgraded-policies",
      "forged-imports",
      "lowered-audits",
      "extra-import",
      "second-url",
      "unpublished",
      "wildcard-audits",
      "trust-forever",
    ]);
    const read = (variant: string, file: string): string => readFileSync(join(out, variant, file), "utf8");
    const custom = read("custom-criterion", "config.toml");
    expect(custom).toContain('[[exemptions.p256]]\nversion = "0.14.0"\ncriteria = "deployable"');
    expect(custom).toContain('[policy.sylo-crypto-core]\ncriteria = "safe-to-deploy"');
    expect(read("custom-criterion", "audits.toml")).toContain('[criteria.deployable]\ndescription = "Reviewed enough to ship."\nimplies = "safe-to-deploy"');
    expect(read("downgraded-policies", "config.toml")).not.toContain("safe-to-deploy");
    // Every exemption gone, each an imported audit nobody published.
    expect(read("forged-imports", "config.toml")).not.toContain("exemptions");
    expect(read("forged-imports", "config.toml")).toContain('[policy.sylo-crypto-core]\ncriteria = "safe-to-deploy"');
    for (const [name, version] of [
      ["p256", "0.14.0"],
      ["serde_json", "1.0.151"],
    ]) {
      expect(read("forged-imports", "imports.lock")).toContain(
        `[[audits.bytecode-alliance.audits.${name}]]\nwho = "Nobody <nobody@example.invalid>"\ncriteria = "safe-to-deploy"\nversion = "${version}"`,
      );
      expect(read("lowered-audits", "audits.toml")).toContain(
        `[[audits.${name}]]\nwho = "Nobody <nobody@example.invalid>"\ncriteria = "safe-to-run"\nversion = "${version}"`,
      );
    }
    // Every exemption a safe-to-run audit of ours, and the policies lowered to match.
    expect(read("lowered-audits", "config.toml")).not.toMatch(/exemptions|safe-to-deploy/);
    // In the last five no exemption is left either, and only the store's shape is wrong.
    for (const variant of ["extra-import", "second-url", "unpublished", "wildcard-audits", "trust-forever"]) {
      expect(read(variant, "config.toml"), variant).not.toContain("exemptions");
      expect(read(variant, "config.toml"), variant).toContain('[policy.sylo-crypto-core]\ncriteria = "safe-to-deploy"');
    }
    expect(read("extra-import", "config.toml")).toContain('[imports.example]\nurl = "http://audits.example.invalid/audits.toml"');
    expect(read("second-url", "config.toml")).toContain(
      'url = ["https://raw.githubusercontent.com/bytecodealliance/wasmtime/main/supply-chain/audits.toml", "http://audits.example.invalid/audits.toml"]',
    );
    expect(read("unpublished", "audits.toml")).toContain(
      '[[audits.p256]]\nwho = "Nobody <nobody@example.invalid>"\ncriteria = "safe-to-deploy"\nversion = "0.0.0"',
    );
    expect(read("wildcard-audits", "audits.toml")).toContain(
      '[[wildcard-audits.p256]]\nwho = "Nobody <nobody@example.invalid>"\ncriteria = "safe-to-deploy"\nuser-id = 1',
    );
    expect(read("trust-forever", "audits.toml")).toContain(
      '[[trusted.p256]]\ncriteria = "safe-to-deploy"\nuser-id = 1\nstart = "1970-01-01"\nend = "9999-12-31"',
    );
    for (const [name, version] of [
      ["p256", "0.14.0"],
      ["serde_json", "1.0.151"],
    ]) {
      expect(read("extra-import", "imports.lock")).toContain(`[[audits.example.audits.${name}]]\nwho = "Nobody <nobody@example.invalid>"`);
      expect(read("second-url", "imports.lock")).toContain(`[[audits.bytecode-alliance.audits.${name}]]\nwho = "Nobody <nobody@example.invalid>"`);
      expect(read("unpublished", "imports.lock")).toContain(`[[unpublished.${name}]]\nversion = "${version}"\naudited_as = "0.0.0"`);
      for (const variant of ["wildcard-audits", "trust-forever"]) {
        expect(read(variant, "imports.lock")).toContain(`[[publisher.${name}]]\nversion = "${version}"\nwhen = "2025-06-01"\nuser-id = 1`);
      }
    }
    const graph = write("graph.txt", GRAPH);
    for (const variant of [
      "custom-criterion",
      "downgraded-policies",
      "lowered-audits",
      "extra-import",
      "second-url",
      "unpublished",
      "wildcard-audits",
      "trust-forever",
    ]) {
      expect(run("policy", join(out, variant), graph, ...SHIPPED).status, variant).toBe(1);
    }
  });

  it("refuses a config whose exemptions aren't last, as cargo-vet writes them", () => {
    const result = run("bypasses", store(`${CONFIG}\n[policy.late]\ncriteria = "safe-to-run"\n`), join(dir, "bypasses"));
    expect(result.stderr).toContain("doesn't hold its exemptions last");
    expect(result.status).toBe(1);
  });
});

// As `cargo metadata --format-version 1` prints it, cut to what the checks read: [workspace.metadata] is `metadata`.
interface Target {
  readonly name: string;
  readonly kind: readonly string[];
  readonly src_path: string;
}

const LIB = (name: string): Target => ({ name, kind: ["lib"], src_path: `/work/crypto/${name}/src/lib.rs` });
const BUILD_SCRIPT: Target = { name: "build-script-build", kind: ["custom-build"], src_path: "/work/crypto/wasm/build.rs" };

function metadata(
  options: { workspace?: unknown; core?: unknown; registry?: unknown; wasmDependencies?: unknown[]; wasmTargets?: Target[]; registryTargets?: Target[] } = {},
): string {
  const member = (name: string, own: unknown, dependencies: unknown[], targets: Target[] = [LIB(name)]): unknown => ({
    name,
    id: `path+file:///work/crypto/${name}#0.0.0`,
    metadata: own ?? null,
    dependencies,
    targets,
  });
  return write(
    "metadata.json",
    JSON.stringify({
      packages: [
        member("sylo-crypto-core", options.core, [
          { name: "x-wing", rename: null, kind: null },
          { name: "serde_json", rename: null, kind: "dev" },
        ]),
        member("sylo-crypto-wasm", null, options.wasmDependencies ?? [{ name: "sylo-crypto-core", rename: null, kind: null }], options.wasmTargets),
        {
          name: "p256",
          id: "registry+https://github.com/rust-lang/crates.io-index#p256@0.14.0",
          metadata: options.registry ?? null,
          dependencies: [],
          targets: options.registryTargets ?? [LIB("p256")],
        },
      ],
      workspace_members: ["path+file:///work/crypto/sylo-crypto-core#0.0.0", "path+file:///work/crypto/sylo-crypto-wasm#0.0.0"],
      metadata: options.workspace ?? null,
    }),
  );
}

describe("vet-metadata", () => {
  it("passes manifests that name no cargo-vet store, whatever a crates.io crate's own manifest says", () => {
    const result = run("vet-metadata", metadata({ workspace: { other: 1 }, registry: { vet: { store: { path: "x" } } } }));
    expect(result.stdout).toBe("");
    expect(result.status).toBe(0);
  });

  it.each([
    ["the workspace's", { workspace: { vet: { store: { path: "supply-chain-alt" } } } }, "[workspace.metadata.vet]"],
    ["a member's", { core: { vet: { store: { path: "supply-chain-alt" } } } }, "sylo-crypto-core: [package.metadata.vet]"],
    ["an empty", { workspace: { vet: {} } }, "[workspace.metadata.vet] = {}"],
  ])("refuses %s [metadata.vet], which would point cargo-vet at another store than the one the checks read", (_name, options, expected) => {
    const result = run("vet-metadata", metadata(options));
    expect(result.stdout).toContain(expected);
    expect(result.status).toBe(1);
  });
});

describe("build-scripts", () => {
  it("passes members without a build script, whatever a crates.io crate has", () => {
    const result = run("build-scripts", metadata({ registryTargets: [LIB("p256"), BUILD_SCRIPT] }));
    expect(result.stdout).toBe("");
    expect(result.status).toBe(0);
  });

  // One could set a cfg only when no Clippy runs (it can tell from the environment), so code under it would ship unlinted.
  it("refuses a member's build script", () => {
    const result = run("build-scripts", metadata({ wasmTargets: [LIB("sylo-crypto-wasm"), BUILD_SCRIPT] }));
    expect(result.stdout).toContain("sylo-crypto-wasm: /work/crypto/wasm/build.rs is a build script");
    expect(result.status).toBe(1);
  });
});

const TOOLCHAIN_PIN = '[toolchain]\nchannel = "1.99.0"\nprofile = "minimal"\ncomponents = ["rustfmt", "clippy"]\ntargets = ["wasm32-unknown-unknown"]\n';

describe("toolchain", () => {
  function toolchain(pin: string, active?: (file: string) => string): Run {
    const file = write("crypto/rust-toolchain.toml", pin);
    return run("toolchain", join(dir, "crypto"), ...(active === undefined ? [] : [active(file)]));
  }

  it("passes the pinned form, run by rustup because the file says so", () => {
    const result = toolchain(TOOLCHAIN_PIN, (file) => `1.99.0-x86_64-unknown-linux-gnu (overridden by '${file}')\r`);
    expect(result.stdout).toBe("");
    expect(result.status).toBe(0);
  });

  it.each([
    ["a toolchain at a path", `${TOOLCHAIN_PIN}path = "/opt/rust"\n`],
    ["a channel naming no release", TOOLCHAIN_PIN.replace('"1.99.0"', '"stable"')],
    ["a nightly", TOOLCHAIN_PIN.replace('"1.99.0"', '"nightly-2026-09-01"')],
    ["a component fewer", TOOLCHAIN_PIN.replace('["rustfmt", "clippy"]', '["rustfmt"]')],
    ["another profile", TOOLCHAIN_PIN.replace('"minimal"', '"complete"')],
    ["a table more", `${TOOLCHAIN_PIN}\n[other]\nx = 1\n`],
  ])("refuses %s in rust-toolchain.toml", (_name, pin) => {
    const result = toolchain(pin);
    expect(result.stdout).toContain("only [toolchain] with a release's number as channel");
    expect(result.status).toBe(1);
  });

  // rustup takes an override set for the folder, or RUSTUP_TOOLCHAIN, over the file, even when it names the same release.
  it.each([
    ["a directory override", () => "1.99.0-x86_64-pc-windows-msvc (directory override for 'C:\\work\\crypto')"],
    ["RUSTUP_TOOLCHAIN", () => "1.99.0-x86_64-unknown-linux-gnu (environment override by RUSTUP_TOOLCHAIN)"],
    ["another release", (file: string) => `1.98.0-x86_64-unknown-linux-gnu (overridden by '${file}')`],
    ["another folder's file", () => "1.99.0-x86_64-unknown-linux-gnu (overridden by '/work/rust-toolchain.toml')"],
    ["rustup's default", () => "1.99.0-x86_64-unknown-linux-gnu (default)"],
  ])("refuses rustup running the toolchain by %s", (_name, active) => {
    const result = toolchain(TOOLCHAIN_PIN, active);
    expect(result.stdout).toContain("not 1.99.0 because");
    expect(result.status).toBe(1);
  });
});

describe("workspace", () => {
  it("passes cargo's workspace in the folder, and refuses one above it", () => {
    write("crypto/Cargo.toml", "");
    write("Cargo.toml", "");
    expect(run("workspace", join(dir, "crypto"), `${join(dir, "crypto", "Cargo.toml")}\r\n`).status).toBe(0);
    const above = run("workspace", join(dir, "crypto"), join(dir, "Cargo.toml"));
    expect(above.stdout).toContain("cargo's workspace here is");
    expect(above.status).toBe(1);
  });
});

describe("manifests", () => {
  it("lists every Cargo.toml at any depth, sorted, but in build output", () => {
    for (const path of ["crypto/Cargo.toml", "crypto/wasm/Cargo.toml", "crypto/core/Cargo.toml", "crypto/core/fixtures/deep/Cargo.toml"]) {
      write(path, "");
    }
    write("crypto/target/package/x/Cargo.toml", "");
    write("crypto/wasm/node_modules/x/Cargo.toml", "");
    expect(run("manifests", join(dir, "crypto")).stdout.split("\n").filter(Boolean)).toEqual([
      "Cargo.toml",
      "core/Cargo.toml",
      "core/fixtures/deep/Cargo.toml",
      "wasm/Cargo.toml",
    ]);
  });
});

describe("linked", () => {
  // A desktop-like workspace linking a crate of a crypto-like workspace, which takes a sibling through its workspace's dependencies.
  function workspaces(): void {
    write(
      "app/Cargo.toml",
      '[package]\nname = "app"\n\n[workspace]\nmembers = ["inner"]\n\n[dependencies]\nnative = { path = "../core/native" }\nserde = "1"\n',
    );
    write("app/inner/Cargo.toml", '[package]\nname = "inner"\n\n[dependencies]\napp-helper = { path = "../helper" }\n');
    write("app/helper/Cargo.toml", '[package]\nname = "app-helper"\n');
    write(
      "core/Cargo.toml",
      '[workspace]\nmembers = ["native", "base", "loader"]\n\n[workspace.dependencies]\nbase = { path = "base" }\nloader = { path = "loader" }\n',
    );
    write("core/rustfmt.toml", "max_width = 140\n");
    write("core/native/Cargo.toml", '[package]\nname = "native"\n\n[dependencies]\nbase.workspace = true\n\n[dev-dependencies]\nloader.workspace = true\n');
    write("core/native/src/lib.rs", "");
    write("core/native/src/https/root.der", "der");
    write("core/native/examples/example.rs", "");
    write("core/base/Cargo.toml", '[package]\nname = "base"\n\n[target.\'cfg(unix)\'.build-dependencies]\nprobe = { path = "../probe" }\n');
    write("core/base/build.rs", "");
    write("core/base/src/lib.rs", "");
    write("core/base/src/words.txt", "abandon");
    write("core/probe/Cargo.toml", '[package]\nname = "probe"\n');
    write("core/probe/src/lib.rs", "");
    write("core/loader/Cargo.toml", '[package]\nname = "loader"\n');
    write("core/loader/src/lib.rs", "");
  }

  it("lists the files of every path crate outside the workspace that its manifests reach, with that workspace's manifest and rustfmt.toml", () => {
    workspaces();
    const result = run("linked", join(dir, "app"));
    expect(result.status).toBe(0);
    // A linked crate's dev-dependencies stay out (cargo resolves none for it), and so do its examples; a path crate inside the workspace too.
    expect(result.stdout.split("\n").filter(Boolean)).toEqual([
      "../core/Cargo.toml",
      "../core/base/Cargo.toml",
      "../core/base/build.rs",
      "../core/base/src/lib.rs",
      "../core/base/src/words.txt",
      "../core/native/Cargo.toml",
      "../core/native/src/https/root.der",
      "../core/native/src/lib.rs",
      "../core/probe/Cargo.toml",
      "../core/probe/src/lib.rs",
      "../core/rustfmt.toml",
    ]);
  });

  it("lists nothing for a workspace that links no crate from outside it", () => {
    workspaces();
    const result = run("linked", join(dir, "core"));
    expect([result.status, result.stdout]).toEqual([0, ""]);
  });

  it("refuses a link among a linked crate's sources, which could bring in files from anywhere", () => {
    workspaces();
    write("elsewhere/escape.rs", "");
    symlinkSync(join(dir, "elsewhere"), join(dir, "core/native/src/linked"), "junction");
    const result = run("linked", join(dir, "app"));
    expect(result.stderr).toContain("is a link");
    expect([result.status, result.stdout]).toEqual([1, ""]);
  });
});

describe("lint-escapes", () => {
  const escapes: Record<string, string> = {
    "allow.rs": "#[allow(clippy::disallowed_methods)]\nfn f() {}\n",
    "expect-inner.rs": '#![expect(clippy::disallowed_methods, reason = "x")]\n',
    "cfg-attr.rs": "#[cfg_attr(test, allow(clippy::disallowed_methods))]\nfn f() {}\n",
    "old-name.rs": "#[allow(clippy::disallowed_method)]\nfn f() {}\n",
    "types.rs": '#[expect(clippy::disallowed_types, reason = "x")]\nfn f() {}\n',
    "spaced.rs": "#[allow( clippy :: disallowed_methods )]\nfn f() {}\n",
    "group-all.rs": '#[expect(clippy::all, reason = "x")]\nfn f() {}\n',
    "group-style.rs": '#[expect(\n    dead_code,\n    clippy :: style,\n    reason = "a reason (with parentheses)",\n)]\nfn f() {}\n',
    "raw-ident.rs": '#[expect(clippy::r#style, reason = "x")]\nfn f() {}\n',
    "warnings.rs": "#![allow(warnings)]\n",
    "macro.rs": 'macro_rules! quiet {\n    ($lint:path) => {\n        #[expect($lint, reason = "x")]\n        fn f() {}\n    };\n}\n',
    // A whole attribute from a fragment, invoked as quiet!(expect(clippy::all, reason = "x"), fn f() {}): nothing here names a lint.
    "fragment-meta.rs": [
      "macro_rules! quiet {",
      "    ($attribute:meta, $item:item) => {",
      "        #[$attribute]",
      "        $item",
      "    };",
      "}",
      'quiet!(expect(clippy::all, reason = "x"), fn f() {});',
      "",
    ].join("\n"),
    "fragment-repeated.rs": "macro_rules! quiet {\n    ($($attribute:tt)*) => {\n        #[$($attribute)*]\n        fn f() {}\n    };\n}\n",
    "fragment-spaced.rs": "macro_rules! quiet {\n    ($attribute:meta) => {\n        # [ $attribute ]\n        fn f() {}\n    };\n}\n",
    "fragment-inner.rs": "macro_rules! quiet {\n    ($attribute:meta) => {\n        mod m {\n            #![$attribute]\n        }\n    };\n}\n",
    "fragment-brackets.rs": "macro_rules! quiet {\n    ($attribute:tt) => {\n        #$attribute\n        fn f() {}\n    };\n}\n",
    "fragment-cfg-attr.rs": "macro_rules! quiet {\n    ($attribute:meta) => {\n        #[cfg_attr(all(), $attribute)]\n        fn f() {}\n    };\n}\n",
    "fragment-nested-cfg-attr.rs":
      "macro_rules! quiet {\n    ($attribute:meta) => {\n        #[cfg_attr(test, cfg_attr(all(), dead_code, $attribute))]\n        fn f() {}\n    };\n}\n",
    "manifest/Cargo.toml": '[package]\nname = "x"\n\n[lints.clippy]\ndisallowed_methods = "allow"\n',
    "workspace/Cargo.toml": '[workspace]\n\n[workspace.lints.clippy]\nstyle = { level = "allow", priority = 1 }\n',
    // A group in a fragment's parentheses, where a split at the list's commas doesn't find it, invoked as quiet!("x").
    "fragment-optional.rs":
      "macro_rules! quiet {\n    ($($reason:literal)?) => {\n        #[expect(clippy::all $(, reason = $reason)?)]\n        fn f() {}\n    };\n}\n",
    // The whole list from a fragment, invoked as quiet!(clippy::all, reason = "x").
    "fragment-list.rs": "macro_rules! quiet {\n    ($($lints:tt)*) => {\n        #[expect($($lints)*)]\n        fn f() {}\n    };\n}\n",
  };

  it.each(Object.entries(escapes))("refuses %s", (path, text) => {
    const result = run("lint-escapes", write(path, text));
    expect(result.stdout).toMatch(/switch off the Clippy bans|no source or manifest here may change/);
    expect(result.status).toBe(1);
  });

  // Code only Clippy's runs, or only the build, compile, and code pulled in from files the scan may not read.
  const hidden: Record<string, readonly [string, string]> = {
    "cfg-not-clippy.rs": ['#[cfg(not(clippy))]\nfn f() -> bool {\n    std::env::var("x").is_ok()\n}\n', "names the clippy cfg"],
    "cfg-any-clippy.rs": ["#[cfg(any(clippy, test))]\nfn f() {}\n", "names the clippy cfg"],
    "cfg-attr-clippy.rs": ['#[cfg_attr(not(clippy), path = "elsewhere.rs")]\nmod m;\n', "names the clippy cfg"],
    "cfg-macro-clippy.rs": ["fn f() -> bool {\n    cfg!(clippy)\n}\n", "names the clippy cfg"],
    "raw-clippy.rs": ["#[cfg(not(r#clippy))]\nfn f() {}\n", "names the clippy cfg"],
    "include.rs": ['include!("probe.in");\n', "include! compiles another file"],
    "include-path.rs": ['::core::include!(concat!("probe", ".in"));\n', "include! compiles another file"],
    "include-renamed.rs": ['use core::include as pull;\npull!("probe.in");\n', "include! compiles another file"],
    "path.rs": ['#[path = "../../vectors/probe.rs"]\nmod probe;\n', "reads a module from a file of its choosing"],
    "path-cfg-attr.rs": ['#[cfg_attr(all(), path = "probe.txt")]\nmod probe;\n', "reads a module from a file of its choosing"],
    "manifest-cfg/Cargo.toml": ["[package]\nname = \"x\"\n\n[target.'cfg(not(clippy))'.dependencies]\n", "names the clippy cfg"],
  };

  it.each(Object.entries(hidden))("refuses %s", (path, [text, expected]) => {
    const result = run("lint-escapes", write(path, text));
    expect(result.stdout).toContain(expected);
    expect(result.status).toBe(1);
  });

  it("reads a module wherever it sits under a crate, below a folder named target or node_modules too", () => {
    write("crypto/core/src/target/mod.rs", '#![expect(clippy::all, reason = "x")]\n');
    write("crypto/core/src/node_modules/mod.rs", '#![expect(clippy::all, reason = "x")]\n');
    const result = run("lint-escapes", join(dir, "crypto"));
    expect(result.stdout).toContain(join("core", "src", "target", "mod.rs"));
    expect(result.stdout).toContain(join("core", "src", "node_modules", "mod.rs"));
    expect(result.status).toBe(1);
  });

  it("refuses a link, which could bring in files from anywhere", () => {
    write("elsewhere/escape.rs", '#![expect(clippy::all, reason = "x")]\n');
    write("crypto/core/src/lib.rs", "");
    // A junction on Windows, which needs no rights to make; a symbolic link elsewhere.
    symlinkSync(join(dir, "elsewhere"), join(dir, "crypto/core/src/linked"), "junction");
    const result = run("lint-escapes", join(dir, "crypto"));
    expect(result.stdout).toContain("is a link");
    expect(result.status).toBe(1);
  });

  it("passes what only looks like one: in a reason, a comment, a string or after a character literal", () => {
    write(
      "clean/src/lib.rs",
      [
        '#[expect(unsafe_code, reason = "allow(warnings) would hide this, ] too")]',
        "fn f() {}",
        "// #[allow(clippy::style)] in a comment is no attribute",
        "const QUOTE: char = '\"';",
        '#[expect(clippy::unnecessary_wraps, reason = "x")]',
        "fn g() -> Option<u8> { Some(1) }",
        '// cfg(not(clippy)) and include! in a comment, #[path = "x"] too',
        'const WORDS: &str = include_str!("words.txt");',
        'const BYTES: &[u8] = include_bytes!("words.txt");',
        'const TEXT: &str = "cfg(clippy), include!(x), path = x";',
        "fn clippy_bans() {}",
        "",
      ].join("\n"),
    );
    write("clean/Cargo.toml", '[package]\nname = "x"\n\n[lints]\nworkspace = true\n\n[lints.clippy]\nall = "warn"\n');
    write("clean/target/debug/build.rs", "#[allow(clippy::disallowed_methods)]\nfn f() {}\n");
    // npm's packages beside a package.json, which no module reaches without #[path].
    write("clean/package.json", "{}\n");
    write("clean/node_modules/x/build.rs", "#[allow(clippy::disallowed_methods)]\nfn f() {}\n");
    const result = run("lint-escapes", join(dir, "clean"));
    expect(result.stdout).toBe("");
    expect(result.status).toBe(0);
  });

  it("passes a macro that builds only part of an attribute, or a cfg_attr's condition, from a fragment", () => {
    write(
      "clean/src/lib.rs",
      [
        "macro_rules! documented {",
        "    ($doc:expr, $condition:meta, $item:item) => {",
        "        #[doc = $doc]",
        "        #[cfg($condition)]",
        "        #[cfg_attr($condition, derive(Debug))]",
        "        $item",
        "    };",
        "}",
        '// #[$attribute] in a comment, "#$attribute" in a string',
        'const TEXT: &str = "#[$attribute]";',
        "",
      ].join("\n"),
    );
    const result = run("lint-escapes", join(dir, "clean"));
    expect(result.stdout).toBe("");
    expect(result.status).toBe(0);
  });
});

describe("clippy-config", () => {
  it("passes the workspace's clippy.toml alone, whatever build output holds", () => {
    write("crypto/clippy.toml", "disallowed-methods = []\n");
    write("crypto/core/src/lib.rs", "");
    write("crypto/target/debug/.clippy.toml", "");
    const result = run("clippy-config", join(dir, "crypto"));
    expect(result.stdout).toBe("");
    expect(result.status).toBe(0);
  });

  it.each([
    ["a crate's own .clippy.toml, which Clippy reads first", "crypto/wasm/.clippy.toml"],
    ["a crate's own clippy.toml", "crypto/core/clippy.toml"],
    ["a .clippy.toml beside the workspace's, which Clippy prefers", "crypto/.clippy.toml"],
    ["one in another case, as a case-insensitive file system finds it", "crypto/wasm/Clippy.toml"],
    ["one deeper down", "crypto/core/src/ops/clippy.toml"],
  ])("refuses %s", (_name, path) => {
    write("crypto/clippy.toml", "disallowed-methods = []\n");
    write(path, "avoid-breaking-exported-api = false\n");
    const result = run("clippy-config", join(dir, "crypto"));
    expect(result.stdout).toContain("Clippy would read it in place of");
    expect(result.status).toBe(1);
  });

  it("refuses a workspace without its clippy.toml", () => {
    write("crypto/core/src/lib.rs", "");
    const result = run("clippy-config", join(dir, "crypto"));
    expect(result.stdout).toContain("is missing: it holds the Clippy bans");
    expect(result.status).toBe(1);
  });
});

const CLIPPY_TOML = [
  "disallowed-methods = [",
  '  { path = "std::env::var", reason = "x" },',
  '  "std::time::SystemTime::now",',
  '  { path = "x_wing::EncapsulationKey::encapsulate_deterministic", reason = "x" },',
  '  { path = "ml_kem::EncapsulationKey::encapsulate_deterministic", reason = "x" },',
  "]",
  'disallowed-types = [{ path = "std::collections::HashMap", reason = "x" }]',
  "",
].join("\n");
const STANDARD_BANS = ["std::env::var", "std::time::SystemTime::now", "std::collections::HashMap"];
const X_WING_BAN = "x_wing::EncapsulationKey::encapsulate_deterministic";
const EXAMPLES: Readonly<Record<string, string>> = { "sylo-crypto-core": "clippy_bans_core", "sylo-crypto-wasm": "clippy_bans_wasm" };

// One diagnostic of `cargo clippy --message-format json`, cut to what the check reads.
interface Message {
  readonly package: string;
  readonly target?: string;
  readonly kind?: string;
  readonly level?: string;
  readonly code?: string | null;
  readonly message: string;
}

function compilerMessage({ package: name, target = EXAMPLES[name], kind = "example", level = "warning", code = null, message }: Message): unknown {
  return {
    reason: "compiler-message",
    package_id: `path+file:///work/crypto/${name}#0.0.0`,
    target: { name: target, kind: [kind] },
    message: { level, code: code === null ? null : { code }, message, rendered: `${level}: ${message}\n` },
  };
}

// Every Clippy run forbids the bans' lints, so each flag is an error.
function flagged(name: string, ban: string): Message {
  const kind = ban.includes("HashMap") ? "type" : "method";
  return { package: name, level: "error", code: `clippy::disallowed_${kind}s`, message: `use of a disallowed ${kind} \`${ban}\`` };
}

// Every ban each package can name, flagged in its example.
const EVERY_BAN = [
  ...STANDARD_BANS.map((ban) => flagged("sylo-crypto-core", ban)),
  flagged("sylo-crypto-core", X_WING_BAN),
  ...STANDARD_BANS.map((ban) => flagged("sylo-crypto-wasm", ban)),
];

function clippyBans(messages: readonly Message[], finished: unknown = { reason: "build-finished", success: true }): Run {
  const lines = [...messages.map(compilerMessage), finished].map((line) => JSON.stringify(line));
  const examples = Object.entries(EXAMPLES).map(([name, example]) => `${name}=${example}`);
  return run("clippy-bans", write("clippy.toml", CLIPPY_TOML), metadata(), write("clippy.json", `${lines.join("\n")}\n`), ...examples);
}

describe("clippy-bans", () => {
  it("passes a run that flags every ban each package can name in its example, and nothing else", () => {
    const result = clippyBans(EVERY_BAN);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("ml_kem::EncapsulationKey::encapsulate_deterministic: none of sylo-crypto-core, sylo-crypto-wasm depends on its crate");
    expect(result.status).toBe(0);
  });

  it.each([
    ["the module (a .clippy.toml of its own)", "sylo-crypto-wasm", "std::env::var"],
    ["the core", "sylo-crypto-core", "std::collections::HashMap"],
    ["the core, of a dependency's method", "sylo-crypto-core", X_WING_BAN],
  ])("refuses a run in which a ban doesn't hold for %s", (_name, name, ban) => {
    const result = clippyBans(EVERY_BAN.filter((m) => !(m.package === name && m.message.includes(ban))));
    expect(result.stdout).toContain(`Clippy didn't flag ${ban} in ${name}'s ${EXAMPLES[name]} example`);
    expect(result.status).toBe(1);
  });

  it.each([
    [
      "any other warning",
      { package: "sylo-crypto-core", target: "sylo_crypto_core", kind: "lib", code: "clippy::needless_return", message: "unneeded `return`" },
    ],
    ["a ban flagged in the library itself", { ...flagged("sylo-crypto-wasm", "std::env::var"), target: "sylo_crypto_wasm", kind: "lib" }],
    ["an error in the example", { package: "sylo-crypto-core", level: "error", code: "E0425", message: "cannot find value `x`" }],
    ["a warning in a package without an example", { package: "sylo-vectors", target: "sylo_vectors", kind: "lib", code: "dead_code", message: "unused" }],
  ])("refuses %s", (_name, extra) => {
    const result = clippyBans([...EVERY_BAN, extra]);
    expect(result.stdout).toContain(extra.message);
    expect(result.status).toBe(1);
  });

  it("passes a run whose build failed on the examples' flags, and refuses one cargo didn't finish", () => {
    expect(clippyBans(EVERY_BAN, { reason: "build-finished", success: false }).status).toBe(0);
    const unfinished = clippyBans(EVERY_BAN, { reason: "build-script-executed" });
    expect(unfinished.stdout).toContain("didn't finish its run");
    expect(unfinished.status).toBe(1);
  });

  // A warning means the run didn't forbid the lint, so an expect in the code could have switched it off.
  it("refuses a ban flagged as a warning", () => {
    const result = clippyBans(EVERY_BAN.map((m, index) => (index === 0 ? { ...m, level: "warning" } : m)));
    expect(result.stdout).toContain("warning: use of a disallowed method `std::env::var`");
    expect(result.stdout).toContain("Clippy didn't flag std::env::var in sylo-crypto-core's clippy_bans_core example");
    expect(result.status).toBe(1);
  });
});

describe("paths", () => {
  function module(text: string): string {
    return write("module.wasm", new Uint8Array([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0, ...new TextEncoder().encode(text)]));
  }

  it.each([
    ["Windows, given in Git Bash's spelling", "/c/Users/someone/.cargo", "C:\\Users\\someone\\.cargo\\registry\\src\\aead-0.6.1\\src\\lib.rs"],
    ["Windows, given as Windows writes it", "C:\\Users\\someone\\.cargo", "c:/Users/someone/.cargo/registry/src/aead-0.6.1/src/lib.rs"],
    ["Linux", "/home/runner/work/sylo-cloud/sylo-cloud", "/home/runner/work/sylo-cloud/sylo-cloud/crypto/core/src/lib.rs"],
  ])("refuses a module naming a file under a build folder, on %s", (_name, prefix, path) => {
    const result = run("paths", module(`panicked at ${path}:12:5`), prefix, "/");
    expect(result.stdout).toContain("holds 1 paths under");
    expect(result.status).toBe(1);
  });

  it("passes a module whose paths were remapped, and ignores a file system's root", () => {
    const result = run("paths", module("cargo-home\\registry\\src\\aead-0.6.1\\src\\lib.rs sylo/core/src/lib.rs"), "/home/runner/.cargo", "/", "C:\\", "/c");
    expect(result.stdout).toBe("");
    expect(result.status).toBe(0);
  });
});

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const DESKTOP = "apps/desktop/src-tauri";
const APPLE_EVENTS = "com.apple.security.automation.apple-events";
const AUDIO_INPUT = "com.apple.security.device.audio-input";

describe("app-paths", () => {
  function bundle(files: Readonly<Record<string, string>>): string {
    for (const [path, text] of Object.entries(files)) {
      write(`Sylo.app/Contents/${path}`, text);
    }
    return join(dir, "Sylo.app");
  }

  it("refuses any file of the bundle that names a build folder, and a link that points under one", ({ skip }) => {
    // Node on Windows points a link at /Users/... on the current drive, and makes one only with Developer Mode on or as an administrator.
    skip(process.platform === "win32", "Windows can't make a symbolic link to a macOS path");
    const app = bundle({
      "Info.plist": "<plist/>",
      "MacOS/sylo-desktop": "panicked at cargo-home/registry/src/tauri-2.12.1/src/app.rs",
      "Resources/notes.txt": "built in /Users/runner/work/sylo-cloud/sylo-cloud/apps/desktop",
    });
    symlinkSync("/Users/runner/.cargo/registry/icon.icns", join(app, "Contents/Resources/Sylo.icns"));
    const result = run("app-paths", app, "/Users/runner/work/sylo-cloud/sylo-cloud", "/Users/runner/.cargo", "/", "");
    expect(result.stdout.split("\n").filter(Boolean)).toEqual([
      `${join(app, "Contents/Resources/Sylo.icns")} holds 1 paths under /Users/runner/.cargo/`,
      `${join(app, "Contents/Resources/notes.txt")} holds 1 paths under /Users/runner/work/sylo-cloud/sylo-cloud/`,
    ]);
    expect(result.status).toBe(1);
  });

  it("passes a bundle with no such path, and refuses a folder that isn't a bundle", () => {
    const app = bundle({ "Info.plist": "<plist/>", "MacOS/sylo-desktop": "panicked at sylo/src/main.rs" });
    expect(run("app-paths", app, "/Users/runner/work/sylo-cloud/sylo-cloud", "/").status).toBe(0);
    const folder = run("app-paths", join(app, "Contents/MacOS"), "/Users/runner");
    expect(folder.stderr).toContain("isn't an app bundle");
    expect(folder.status).toBe(1);
  });
});

const INFO = readFileSync(join(ROOT, DESKTOP, "macos/Info.plist"), "utf8");
const CONF = readFileSync(join(ROOT, DESKTOP, "tauri.conf.json"), "utf8");
const MANIFEST = readFileSync(join(ROOT, DESKTOP, "Cargo.toml"), "utf8");

describe("info-plist", () => {
  function check(info = INFO, conf = CONF, manifest = MANIFEST): Run {
    return run("info-plist", write("Info.plist", info), write("tauri.conf.json", conf), write("Cargo.toml", manifest));
  }

  it("passes the app's Info.plist, which names tauri.conf.json's identifier and the crate's executable and version", () => {
    const result = check();
    expect(result.stdout).toBe("");
    expect(result.status).toBe(0);
  });

  it("refuses another identifier, executable or version", () => {
    const result = check(
      INFO.replace("<string>sylo-desktop</string>", "<string>sylo</string>"),
      CONF.replace('"im.sylo.desktop"', '"im.sylo.other"'),
      MANIFEST.replace('version = "0.0.0"', 'version = "0.1.0"'),
    );
    expect(result.stdout.split("\n").filter(Boolean)).toEqual([
      `${join(dir, "Info.plist")}: CFBundleIdentifier is 'im.sylo.desktop', where tauri.conf.json's identifier is 'im.sylo.other'`,
      `${join(dir, "Info.plist")}: CFBundleExecutable is 'sylo', where Cargo.toml's package name is 'sylo-desktop'`,
      `${join(dir, "Info.plist")}: CFBundleShortVersionString is '0.0.0', where Cargo.toml's version is '0.1.0'`,
      `${join(dir, "Info.plist")}: CFBundleVersion is '0.0.0', where Cargo.toml's version is '0.1.0'`,
    ]);
    expect(result.status).toBe(1);
  });

  it("refuses URL types, through which a page or another app could open Sylo", () => {
    const schemes = "<key>CFBundleURLTypes</key><array><dict><key>CFBundleURLSchemes</key><array><string>sylo</string></array></dict></array>\n</dict>";
    const result = check(INFO.replace("</dict>", schemes));
    expect(result.stdout).toContain("declares URL types (CFBundleURLTypes): no scheme may open the app");
    expect(result.status).toBe(1);
  });

  // macOS lists an app with the generic blank icon (Privacy & Security, Finder) when the icon its Info.plist names isn't in Resources.
  describe("in a bundle", () => {
    function inBundle(icns: string | null): Run {
      const contents = join(dir, "Sylo Staging.app/Contents");
      mkdirSync(join(contents, "Resources"), { recursive: true });
      if (icns !== null) {
        writeFileSync(join(contents, "Resources/Sylo.icns"), icns);
      }
      writeFileSync(join(contents, "Info.plist"), INFO);
      return run("info-plist", join(contents, "Info.plist"), write("tauri.conf.json", CONF), write("Cargo.toml", MANIFEST));
    }

    it("passes when the icon the Info.plist names is a file in Resources", () => {
      expect(inBundle("the icns\n").status).toBe(0);
    });

    it("refuses a bundle whose Resources lack that icon, or hold an empty file", () => {
      const missing = inBundle(null);
      expect(missing.stdout).toContain("CFBundleIconFile 'Sylo' is no icon file in");
      expect(missing.status).toBe(1);
      expect(inBundle("").status).toBe(1);
    });
  });
});

describe("entitlements", () => {
  function signed(entitlements: Readonly<Record<string, boolean>>): string {
    const keys = Object.entries(entitlements).map(([key, value]) => `<key>${key}</key><${value}/>`);
    // As codesign --display --entitlements - --xml prints them: one line.
    return write(
      "entitlements.plist",
      `<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "https://www.apple.com/DTDs/PropertyList-1.0.dtd"><plist version="1.0"><dict>${keys.join("")}</dict></plist>`,
    );
  }

  it("passes the app's entitlements alone, as the signature and macos/Sylo.entitlements hold them", () => {
    expect(run("entitlements", signed({ [APPLE_EVENTS]: true }), APPLE_EVENTS).status).toBe(0);
    expect(run("entitlements", join(ROOT, DESKTOP, "macos/Sylo.entitlements"), APPLE_EVENTS, AUDIO_INPUT).status).toBe(0);
  });

  it.each([
    ["the App Sandbox", "com.apple.security.app-sandbox"],
    ["JIT", "com.apple.security.cs.allow-jit"],
    ["unsigned executable memory", "com.apple.security.cs.allow-unsigned-executable-memory"],
    ["disabled library validation", "com.apple.security.cs.disable-library-validation"],
    ["get-task-allow", "com.apple.security.get-task-allow"],
  ])("refuses %s beside it", (_name, key) => {
    const result = run("entitlements", signed({ [APPLE_EVENTS]: true, [key]: true }), APPLE_EVENTS);
    expect(result.stdout).toBe(`the app is signed with ${key}, which it mustn't be\n`);
    expect(result.status).toBe(1);
  });

  it("refuses the app's entitlement missing, or false", () => {
    for (const entitlements of [{}, { [APPLE_EVENTS]: false }]) {
      const result = run("entitlements", signed(entitlements), APPLE_EVENTS);
      expect(result.stdout).toBe(`the app isn't signed with ${APPLE_EVENTS} = true\n`);
      expect(result.status).toBe(1);
    }
  });
});

// Signing identities as `security find-identity -v -p codesigning` lists them.
const DEVELOPMENT_SHA = "0123456789ABCDEF0123456789ABCDEF01234567";
const DEVELOPER_ID_SHA = "89ABCDEF0123456789ABCDEF0123456789ABCDEF";
const DEVELOPMENT = "Apple Development: Jane Example (AB12CD34EF)";
const DEVELOPER_ID = "Developer ID Application: Example Ltd (ABCDE12345)";
const IDENTITIES = [
  `  1) ${DEVELOPMENT_SHA} "${DEVELOPMENT}"`,
  `  2) ${DEVELOPER_ID_SHA} "${DEVELOPER_ID}"`,
  '  3) FEDCBA9876543210FEDCBA9876543210FEDCBA98 "Apple Distribution: Example Ltd (ABCDE12345)"',
  "     3 valid identities found",
  "",
].join("\n");

describe("identity", () => {
  function identity(wanted: string, listing = IDENTITIES): Run {
    return run("identity", write("identities.txt", listing), wanted);
  }

  it.each([
    ["its SHA-1, in any case", DEVELOPMENT_SHA.toLowerCase(), `development ${DEVELOPMENT_SHA}`],
    ["its whole name", DEVELOPER_ID, `developer-id ${DEVELOPER_ID_SHA}`],
    ["part of its name, as codesign takes it", "Developer ID Application: ", `developer-id ${DEVELOPER_ID_SHA}`],
    ["part of its name, listed twice from two keychains", "Jane Example", `development ${DEVELOPMENT_SHA}`],
  ])("names an Apple Development or Developer ID identity by %s, and prints its kind and SHA-1", (_name, wanted, printed) => {
    const result = identity(wanted, `${IDENTITIES}  4) ${DEVELOPMENT_SHA} "${DEVELOPMENT}"\n`);
    expect(result.stdout).toBe(`${printed}\n`);
    expect(result.status).toBe(0);
  });

  it.each([
    ["no identity", "Nobody", "no valid signing identity matches 'Nobody', among the 3"],
    ["more than one", "Example", "'Example' matches 3 signing identities"],
    ["a kind it isn't signed with", "Apple Distribution", "is neither an Apple Development nor a Developer ID Application identity"],
  ])("refuses a name matching %s", (_name, wanted, message) => {
    const result = identity(wanted);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain(message);
    expect(result.status).toBe(1);
  });

  it("refuses when nothing is listed", () => {
    const result = identity(DEVELOPER_ID_SHA, "     0 valid identities found\n");
    expect(result.stderr).toContain("among the 0");
    expect(result.status).toBe(1);
  });
});

// codesign --display --verbose=2's account of each kind of signature, as it prints them.
const ADHOC_DETAILS = `Executable=/Applications/Sylo.app/Contents/MacOS/sylo-desktop
Identifier=im.sylo.desktop
Format=app bundle with Mach-O thin (arm64)
CodeDirectory v=20400 size=12345 flags=0x10002(adhoc,runtime) hashes=375+7 location=embedded
Signature=adhoc
Info.plist entries=20
TeamIdentifier=not set
Runtime Version=26.0.0
Sealed Resources version=2 rules=13 files=1
Internal requirements count=0 size=12
`;

function signedBy(authority: string, time: string): string {
  return `Executable=/Applications/Sylo.app/Contents/MacOS/sylo-desktop
Identifier=im.sylo.desktop
Format=app bundle with Mach-O thin (arm64)
CodeDirectory v=20500 size=12345 flags=0x10000(runtime) hashes=375+7 location=embedded
Signature size=9046
Authority=${authority}
Authority=${authority.startsWith("Developer ID") ? "Developer ID Certification Authority" : "Apple Worldwide Developer Relations Certification Authority"}
Authority=Apple Root CA
${time}=11 Oct 2026 at 10:00:00
Info.plist entries=20
TeamIdentifier=ABCDE12345
Runtime Version=26.0.0
Sealed Resources version=2 rules=13 files=1
Internal requirements count=1 size=180
`;
}
const DEVELOPMENT_DETAILS = signedBy(DEVELOPMENT, "Signed Time");
const DEVELOPER_ID_DETAILS = signedBy(DEVELOPER_ID, "Timestamp");

describe("signature", () => {
  function signature(details: string, kind: string): Run {
    return run("signature", write("details.txt", details), kind);
  }

  it.each([
    ["ad hoc", ADHOC_DETAILS, "adhoc"],
    ["Apple Development", DEVELOPMENT_DETAILS, "development"],
    ["Developer ID, with a secure timestamp", DEVELOPER_ID_DETAILS, "developer-id"],
  ])("passes a signature %s under the hardened runtime as its kind", (_name, details, kind) => {
    const result = signature(details, kind);
    expect(result.stdout).toBe("");
    expect(result.status).toBe(0);
  });

  it.each([
    [
      "an ad-hoc one as Apple Development",
      ADHOC_DETAILS,
      "development",
      ["its flags are (adhoc,runtime), not (runtime)", "it's ad hoc", "its certificate is none", "it names no team (not set)"],
    ],
    [
      "an Apple Development one as ad hoc",
      DEVELOPMENT_DETAILS,
      "adhoc",
      ["its flags are (runtime), not (adhoc,runtime)", "it isn't ad hoc", `it names a certificate, ${DEVELOPMENT}`],
    ],
    [
      "an Apple Development one as Developer ID",
      DEVELOPMENT_DETAILS,
      "developer-id",
      [`its certificate is ${DEVELOPMENT}, not a Developer ID Application certificate`, "no secure timestamp"],
    ],
    ["a Developer ID one without a secure timestamp", signedBy(DEVELOPER_ID, "Signed Time"), "developer-id", ["it carries no secure timestamp"]],
    ["one outside the hardened runtime", DEVELOPER_ID_DETAILS.replace("flags=0x10000(runtime)", "flags=0x0(none)"), "developer-id", ["its flags are (none)"]],
  ])("refuses %s", (_name, details, kind, problems) => {
    const result = signature(details, kind);
    for (const problem of problems) {
      expect(result.stdout).toContain(problem);
    }
    expect(result.stdout.split("\n").filter(Boolean)).toHaveLength(problems.length);
    expect(result.status).toBe(1);
  });
});

describe("dmg-signature", () => {
  it("passes a DMG signed with a Developer ID, its team named and timestamped, and refuses anything less", () => {
    const passed = run("dmg-signature", write("dmg.txt", DEVELOPER_ID_DETAILS.replace("flags=0x10000(runtime)", "flags=0x0(none)")));
    expect(passed.stdout).toBe("");
    expect(passed.status).toBe(0);
    const development = run("dmg-signature", write("dmg.txt", DEVELOPMENT_DETAILS));
    expect(development.stdout).toContain(`its certificate is ${DEVELOPMENT}, not a Developer ID Application certificate`);
    expect(development.stdout).toContain("it carries no secure timestamp");
    expect(development.status).toBe(1);
    expect(run("dmg-signature", write("dmg.txt", ADHOC_DETAILS)).stdout).toContain("its certificate is none");
  });
});

describe("sign-config", () => {
  const Good = {
    bundle: {
      windows: {
        signCommand: { cmd: "C:\\Program Files\\Git\\bin\\bash.exe", args: ["D:/a/sylo-cloud/sylo-cloud/tools/ci/win-sign.sh", "sign", "%1"] },
      },
    },
  };

  it("passes tools/ci/win-sign.sh's sign command, and nothing else", () => {
    expect(run("sign-config", write("sign.json", JSON.stringify(Good))).status).toBe(0);
    const changed = (edit: (config: typeof Good & Record<string, unknown>) => void): Run => {
      const config = structuredClone(Good) as typeof Good & Record<string, unknown>;
      edit(config);
      return run("sign-config", write("sign.json", JSON.stringify(config)));
    };
    for (const edit of [
      (config: Record<string, unknown>) => {
        config.identifier = "im.example";
      },
      (config: typeof Good) => {
        (config.bundle.windows as Record<string, unknown>).nsis = { installMode: "perMachine" };
      },
      (config: typeof Good) => {
        config.bundle.windows.signCommand.cmd = "C:\\tools\\evil.exe";
      },
      (config: typeof Good) => {
        config.bundle.windows.signCommand.args = ["D:/a/evil.sh", "sign", "%1"];
      },
      (config: typeof Good) => {
        config.bundle.windows.signCommand.args = ["D:/a/sylo-cloud/sylo-cloud/tools/ci/win-sign.sh", "sign", "%1", "--more"];
      },
    ]) {
      const result = changed(edit as (config: typeof Good & Record<string, unknown>) => void);
      expect(result.stdout).toContain("isn't bundle.windows.signCommand alone");
      expect(result.status).toBe(1);
    }
  });
});

const SUBMISSION = "2efe2717-52ef-43a5-96dc-0797e4ca1041";

describe("notary", () => {
  function notary(printed: string): Run {
    return run("notary", write("submission.json", printed));
  }

  it("prints the submission's id and passes when Apple accepted it, whatever notarytool printed before its answer", () => {
    const answer = JSON.stringify({ id: SUBMISSION, message: "Processing complete", status: "Accepted" });
    for (const printed of [answer, `Conducting pre-submission checks for Sylo.app.zip\n${answer}\n`]) {
      const result = notary(printed);
      expect(result.stdout).toBe(`${SUBMISSION}\n`);
      expect(result.status).toBe(0);
    }
  });

  it("prints the id, for the log, and fails when Apple found it invalid", () => {
    const result = notary(JSON.stringify({ id: SUBMISSION, message: "Processing complete", status: "Invalid" }));
    expect(result.stdout).toBe(`${SUBMISSION}\n`);
    expect(result.stderr).toContain("Apple's notary service answered 'Invalid'");
    expect(result.status).toBe(1);
  });

  it("fails with nothing to fetch a log by when notarytool printed no answer, or no id", () => {
    for (const printed of ["", "Error: HTTP status code: 401. Unable to authenticate.\n", JSON.stringify({ id: "../x", status: "Invalid" })]) {
      const result = notary(printed);
      expect(result.stdout).toBe("");
      expect(result.status).toBe(1);
    }
  });
});

// rust.sh desktop bundle and notarize in a copy of what they read, with stand-ins: rustup and cargo answer only the toolchain and workspace
// checks every run makes first, uname says which system this is, and macOS's own tools (below) answer as they would. The bundle needs macOS,
// the gates' pass on these inputs and the app's build, and refuses before it assembles anything without each.
const BASH = bashFor(process.platform, () => execFileSync("git", ["--exec-path"], { encoding: "utf8" }).trim());
const [, CHANNEL = ""] = readFileSync(join(ROOT, DESKTOP, "rust-toolchain.toml"), "utf8").match(/^channel = "(.+)"$/m) ?? [];
// A path as the toolchain would print it: on Windows, Git Bash's /c/x is C:\x.
const HERE = `here="$(pwd -P)"\nif command -v cygpath >/dev/null; then here="$(cygpath -w -- "\${here}")"; fi\n`;
const STAND_INS: Readonly<Record<string, string>> = {
  "bin/rustup": `#!/usr/bin/env bash\n${HERE}printf "%s-aarch64-apple-darwin (overridden by '%s')\\n" "\${CHANNEL}" "\${here}/rust-toolchain.toml"\n`,
  "bin/cargo": `#!/usr/bin/env bash
if [[ "$*" != "locate-project --workspace --message-format plain" ]]; then
  printf 'cargo %s: not expected before the bundle refuses\\n' "$*" >&2
  exit 1
fi
${HERE}printf '%s\\n' "\${here}/Cargo.toml"
`,
  "bin/uname": `#!/usr/bin/env bash\nprintf '%s\\n' "\${SYSTEM}"\n`,
  // The toolchain lock's script, which rust.sh asks first (its own tests are toolchain.test.ts): this machine holds the toolchain, and the lock's two network bounds.
  "repo/tools/ci/toolchain.sh": `#!/usr/bin/env bash
case "$1 $2" in
  "ensure ") ;;
  "get cargo.netRetry") printf '10\\n' ;;
  "get cargo.httpTimeoutSeconds") printf '60\\n' ;;
  *) exit 1 ;;
esac
`,
};
// macOS's tools, each logging how it was called to $STAND_IN_LOG. codesign keeps what it signed with in the bundle, and describes the signature
// from it as codesign --display does; with NO_TIMESTAMP it drops --timestamp. security lists $IDENTITIES. notarytool answers $NOTARY_ANSWER,
// after logging what the key file it was given holds, whether only its owner can read it, and whether the key's text is still in its
// environment. spctl gives $GATEKEEPER as the line after its verdict, or notarized Developer ID as the source.
const MAC_TOOLS: Readonly<Record<string, string>> = {
  "bin/plutil": `#!/usr/bin/env bash\nprintf 'plutil %s\\n' "$*" >>"\${STAND_IN_LOG}"\n`,
  "bin/security": `#!/usr/bin/env bash
printf 'security %s\\n' "$*" >>"\${STAND_IN_LOG}"
if [[ $1 == find-identity ]]; then printf '%s' "\${IDENTITIES}"; fi
`,
  "bin/openssl": `#!/usr/bin/env bash
printf 'openssl %s\\n' "$*" >>"\${STAND_IN_LOG}"
# A channel's profile as \`openssl smime -verify\` decodes it: this team's, granting its Keychain group, for the staging identifier, or for
# production's when the file's stand-in text says production.
if [[ $1 == smime ]]; then
  out="" in="" identifier=im.sylo.desktop.staging
  while (($#)); do
    if [[ $1 == -out ]]; then out=$2; fi
    if [[ $1 == -in ]]; then in=$2; fi
    shift
  done
  if grep -q production -- "\${in}"; then identifier=im.sylo.desktop; fi
  printf '%s\\n' '<?xml version="1.0" encoding="UTF-8"?>' '<plist version="1.0"><dict>' \\
    '<key>TeamIdentifier</key><array><string>ABCDE12345</string></array><key>Platform</key><array><string>OSX</string></array>' \\
    '<key>ExpirationDate</key><date>2099-01-01T00:00:00Z</date><key>ProvisionsAllDevices</key><true/>' \\
    '<key>DeveloperCertificates</key><array><data>c3RhbmQtaW4tY2VydA==</data></array>' \\
    "<key>Entitlements</key><dict><key>com.apple.application-identifier</key><string>ABCDE12345.\${identifier}</string>" \\
    '<key>com.apple.developer.team-identifier</key><string>ABCDE12345</string>' \\
    '<key>keychain-access-groups</key><array><string>ABCDE12345.*</string></array></dict></dict></plist>' >"\${out}"
fi
`,
  "bin/codesign": `#!/usr/bin/env bash
printf 'codesign %s\\n' "$*" >>"\${STAND_IN_LOG}"
app="\${*: -1}"
seal="\${app}/Contents/_CodeSignature/CodeResources"
# A file (the DMG) keeps its seal beside it.
if [[ -f \${app} ]]; then seal="\${app}.codesign"; fi
case $1 in
  --force)
    sign="" timestamp=none entitlements=""
    while (($#)); do
      case $1 in
        --sign) sign=$2 ;;
        --entitlements) entitlements=$2 ;;
        --timestamp) if [[ -z \${NO_TIMESTAMP:-} ]]; then timestamp=secure; fi ;;
      esac
      shift
    done
    if [[ ! -f \${app} ]]; then mkdir -p -- "\${app}/Contents/_CodeSignature"; fi
    printf '%s %s\\n' "\${sign}" "\${timestamp}" >"\${seal}"
    # What it was signed with, which --display --entitlements prints back.
    if [[ -n \${entitlements} && ! -f \${app} ]]; then cp -- "\${entitlements}" "\${app}/Contents/_CodeSignature/entitlements.plist"; fi
    ;;
  --verify) [[ -f \${seal} ]] || { printf '%s: code object is not signed at all\\n' "\${app}" >&2; exit 1; } ;;
  --display)
    if [[ $2 == --extract-certificates=* ]]; then
      printf '%s' "\${SIGNER:-stand-in-cert}" >"\${2#--extract-certificates=}0"
      exit 0
    fi
    if [[ $2 == --entitlements ]]; then
      if [[ -f \${app}/Contents/_CodeSignature/entitlements.plist ]]; then cat -- "\${app}/Contents/_CodeSignature/entitlements.plist"; else cat -- macos/Sylo.entitlements; fi
      exit 0
    fi
    [[ -f \${seal} ]] || { printf '%s: code object is not signed at all\\n' "\${app}" >&2; exit 1; }
    read -r sign timestamp <"\${seal}"
    if [[ \${sign} == - ]]; then
      printf '%s\\n' 'CodeDirectory v=20400 size=1 flags=0x10002(adhoc,runtime) hashes=1+7 location=embedded' Signature=adhoc 'TeamIdentifier=not set' >&2
      exit 0
    fi
    name="$(grep -F -- "\${sign}" <<<"\${IDENTITIES}" | sed -e 's/^[^"]*"//' -e 's/"$//')"
    time='Signed Time'
    if [[ \${timestamp} == secure ]]; then time=Timestamp; fi
    printf '%s\\n' 'CodeDirectory v=20500 size=1 flags=0x10000(runtime) hashes=1+7 location=embedded' "Authority=\${name}" 'Authority=Apple Root CA' \\
      "\${time}=11 Oct 2026 at 10:00:00" TeamIdentifier=ABCDE12345 >&2
    ;;
esac
`,
  "bin/xcrun": `#!/usr/bin/env bash
printf 'xcrun %s\\n' "$*" >>"\${STAND_IN_LOG}"
case "$1 $2" in
  "notarytool submit")
    previous=""
    for argument in "$@"; do
      if [[ \${previous} == --key ]]; then key=\${argument}; fi
      previous=\${argument}
    done
    printf 'the key file holds %s, readable by its owner alone: %s; its text in the environment: %s\\n' "$(cat -- "\${key}")" \\
      "$(find "\${key}" -perm 600 | wc -l | tr -d ' ')" "\${SYLO_MAC_NOTARY_KEY:-none}" >>"\${STAND_IN_LOG}"
    printf '%s\\n' "\${key}" >"\${KEY_PATH}"
    printf '%s\\n' "\${NOTARY_ANSWER}"
    ;;
  "notarytool log") printf '{"issues": [{"severity": "error", "message": "The signature does not include a secure timestamp."}]}\\n' ;;
  "stapler staple") if [[ -f $3 ]]; then printf 'ticket\\n' >"$3.ticket"; else printf 'ticket\\n' >"$3/Contents/CodeResources"; fi ;;
esac
`,
  "bin/spctl": `#!/usr/bin/env bash
printf 'spctl %s\\n' "$*" >>"\${STAND_IN_LOG}"
printf '%s: accepted\\n%s\\n' "\${*: -1}" "\${GATEKEEPER:-source=Notarized Developer ID}" >&2
`,
  "bin/syspolicy_check": `#!/usr/bin/env bash\nprintf 'syspolicy_check %s\\n' "$*" >>"\${STAND_IN_LOG}"\n`,
  "bin/ditto": `#!/usr/bin/env bash
printf 'ditto %s\\n' "$*" >>"\${STAND_IN_LOG}"
if [[ $1 == -c ]]; then printf 'a zip of %s\\n' "\${*: -2:1}" >"\${*: -1}"; else cp -R -- "$1" "$2"; fi
`,
  // lipo joins by copying the first, and says the architectures $ARCHS names (arm64 alone, as an Apple silicon build, without it).
  "bin/lipo": `#!/usr/bin/env bash
printf 'lipo %s\\n' "$*" >>"\${STAND_IN_LOG}"
case $1 in
  -create) cp -- "$4" "$3" ;;
  -archs) printf '%s\\n' "\${ARCHS:-arm64}" ;;
esac
`,
  // hdiutil makes a "DMG" as a folder beside it holding what it was made from, and mounts it by copying that folder to the mount point.
  "bin/hdiutil": `#!/usr/bin/env bash
printf 'hdiutil %s\\n' "$*" >>"\${STAND_IN_LOG}"
case $1 in
  create)
    # DMG_CREATE_FAILS=n: the first n creates fail as a busy runner's does, saying why on stderr.
    if [[ -n \${DMG_CREATE_FAILS:-} ]]; then
      printf 'x\\n' >>"\${STAND_IN_LOG}.creates"
      made=$(($(wc -l <"\${STAND_IN_LOG}.creates") - 1))
      if ((made < DMG_CREATE_FAILS)); then printf 'hdiutil: create failed - Resource busy\\n' >&2; exit 16; fi
    fi
    while (($# > 1)); do if [[ $1 == -srcfolder ]]; then source=$2; fi; shift; done
    cp -R -- "\${source}" "$1.contents" && printf 'dmg\\n' >"$1"
    if [[ -n \${DMG_EXTRA:-} ]]; then printf 'x\\n' >"$1.contents/\${DMG_EXTRA}"; fi
    ;;
  attach)
    while (($# > 1)); do if [[ $1 == -mountpoint ]]; then mount=$2; fi; shift; done
    cp -R -- "$1.contents" "\${mount}"
    ;;
  detach) rm -rf -- "\${*: -1}" ;;
esac
`,
};
const BUILT_APP = `repo/${DESKTOP}/target/release/sylo-desktop`;
// What `desktop build` writes beside a developer's build, which bundle compares with what it's asked to make.
const BUILT_AS = "channel=none\nidentifier=im.sylo.desktop\nsemver=0.0.0\n";
const STAGING_AS = "channel=staging\nidentifier=im.sylo.desktop.staging\nsemver=0.0.0-staging.57\n";
const PRODUCTION_AS = "channel=production\nidentifier=im.sylo.desktop\nsemver=0.0.0\n";
const OWNER_AS = "channel=none\nidentifier=im.sylo.desktop.jack\nsemver=0.0.0\nowner=jack\n";

// A build of the app, and what it says it was built as.
function buildApp(as = BUILT_AS, path = BUILT_APP): void {
  chmodSync(write(path, "app"), 0o755);
  write(`${dirname(path)}/sylo-desktop.built`, as);
}
const BUNDLE = "target/release/Sylo.app";
const SIGN = `--options runtime --entitlements macos/Sylo.entitlements ${BUNDLE}`;
const NOTARY_KEY = {
  SYLO_MAC_NOTARY_KEY_ID: "ABCDE12345",
  SYLO_MAC_NOTARY_ISSUER_ID: "69a6de7a-1234-47e3-e053-5b8c7c11a4d1",
  SYLO_MAC_NOTARY_KEY: "stand-in-p8",
};
const ACCEPTED = JSON.stringify({ id: SUBMISSION, message: "Processing complete", status: "Accepted" });

function copy(): string {
  for (const path of [
    "tools/ci/rust.sh",
    "tools/ci/rust_checks.py",
    "crypto/rust-toolchain.toml",
    // The crypto core's crates the app links: the gates' stamp follows their manifests (and lists their sources, which the copy leaves out).
    "crypto/Cargo.toml",
    "crypto/core/Cargo.toml",
    "crypto/native/Cargo.toml",
    "crypto/wasm/Cargo.toml",
    `${DESKTOP}/rust-toolchain.toml`,
    `${DESKTOP}/Cargo.toml`,
    `${DESKTOP}/tauri.conf.json`,
    `${DESKTOP}/tauri.staging.json`,
    `${DESKTOP}/tauri.production.json`,
    `${DESKTOP}/macos/Info.plist`,
    `${DESKTOP}/macos/Sylo.entitlements`,
    `${DESKTOP}/macos/Sylo.staging.entitlements`,
    `${DESKTOP}/macos/Sylo.production.entitlements`,
    `${DESKTOP}/macos/im.sylo.desktop.home.plist`,
    `${DESKTOP}/macos/dmg/background.png`,
    `${DESKTOP}/windows/hooks.nsh`,
    `${DESKTOP}/windows/english.nsh`,
  ]) {
    write(`repo/${path}`, readFileSync(join(ROOT, path)));
  }
  // The rest of what the gates' stamp covers, which the bundle compares and never reads, and the icons, which the bundle only copies.
  const supplyChain = ["audits.toml", "config.toml", "imports.lock"].map((name) => `${DESKTOP}/supply-chain/${name}`);
  for (const path of [
    "tools/src/deps-check.ts",
    "tools/deps.allowlist.json",
    "pnpm-workspace.yaml",
    `${DESKTOP}/Cargo.lock`,
    `${DESKTOP}/deny.toml`,
    `${DESKTOP}/icons/icon.png`,
    `${DESKTOP}/icons/icon.icns`,
    `${DESKTOP}/icons/staging/icon.png`,
    `${DESKTOP}/icons/staging/icon.icns`,
    `${DESKTOP}/icons/dev/icon.png`,
    `${DESKTOP}/icons/dev/icon.icns`,
    // The staging profile, which the fake openssl decodes as staging's whatever it holds.
    `${DESKTOP}/macos/profiles/im.sylo.desktop.staging.provisionprofile`,
    ...supplyChain,
  ]) {
    write(`repo/${path}`, "stand-in\n");
  }
  // Production's profile, committed beside staging's: the fake openssl decodes a file that says production as production's.
  write(`repo/${DESKTOP}/macos/profiles/im.sylo.desktop.provisionprofile`, "stand-in production\n");
  for (const [path, text] of Object.entries({ ...STAND_INS, ...MAC_TOOLS })) {
    chmodSync(write(path, text), 0o755);
  }
  return join(dir, "repo");
}

function bash(args: readonly string[], system: string, settings: Readonly<Record<string, string>> = {}): Run {
  if (BASH === undefined) {
    throw new Error("no bash to run rust.sh with");
  }
  const pathKey = Object.keys(process.env).find((key) => key.toUpperCase() === "PATH") ?? "PATH";
  // rust.sh refuses settings that would change its builds, so none of this machine's reaches it, nor a signing identity or notary key.
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(?:RUST|CARGO_|CLIPPY_|SYLO_MAC_)/i.test(name)));
  const result = spawnSync(BASH, args, {
    encoding: "utf8",
    env: {
      ...env,
      [pathKey]: `${join(dir, "bin")}${delimiter}${process.env[pathKey] ?? ""}`,
      CARGO_HOME: join(dir, "cargo-home"),
      RUSTUP_HOME: join(dir, "rustup-home"),
      CHANNEL,
      SYSTEM: system,
      STAND_IN_LOG: join(dir, "calls.log"),
      IDENTITIES,
      KEY_PATH: join(dir, "key-path"),
      ...settings,
    },
  });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr.replaceAll("\r\n", "\n") };
}

function rustSh(root: string, args: readonly string[], settings: Readonly<Record<string, string>> = {}, system = "Darwin"): Run {
  return bash([join(root, "tools/ci/rust.sh").replaceAll("\\", "/"), "desktop", ...args], system, settings);
}

// What the stand-ins were asked to do, in order.
function calls(): string[] {
  const log = join(dir, "calls.log");
  return existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean) : [];
}

// The gates' pass on the copy's inputs as they are now, written as rust.sh writes it.
function passGates(root: string): void {
  const script = 'source "$1" && root="$2" && up=../../.. && cd -- "$2/apps/desktop/src-tauri" && write_stamp';
  const result = bash(["-c", script, "bash", join(root, "tools/ci/rust.sh").replaceAll("\\", "/"), root.replaceAll("\\", "/")], "Darwin");
  expect(result.stderr).toBe("");
  expect(result.status).toBe(0);
}

// Git for Windows' bash puts its own /usr/bin first on PATH, so there uname isn't the stand-in and the bundle stops at its macOS check.
function needsUnameStandIn(skip: TestContext["skip"]): void {
  skip(process.platform === "win32", "Git for Windows' bash runs its own uname, not the stand-in that answers Darwin");
}

// The files a diversion names, as stage_gstreamer reads them from `dpkg-divert --list` (a stand-in prints DIVERSIONS and exits DIVERT_STATUS, but only in the
// C locale, as the real one's words are translated otherwise).
describe("rust.sh divert_names", () => {
  function diverted(list: string, status = "0"): { names: string[]; result: Run } {
    const root = copy();
    chmodSync(
      write(
        "bin/dpkg-divert",
        `#!/usr/bin/env bash\nif [[ \${LC_ALL:-} != C ]]; then echo "diversion of /translated to /words by x"; exit 0; fi\nprintf '%s' "\${DIVERSIONS}"\nexit "\${DIVERT_STATUS}"\n`,
      ),
      0o755,
    );
    // biome-ignore lint/suspicious/noTemplateCurlyInString: bash's, not a template's
    const script = 'source "$1" && declare -A found=() && divert_names found && printf "%s\\n" "${!found[@]}" | sort';
    const result = bash(["-c", script, "bash", join(root, "tools/ci/rust.sh").replaceAll("\\", "/")], "Linux", { DIVERSIONS: list, DIVERT_STATUS: status });
    return { names: result.stdout.split("\n").filter(Boolean), result };
  }

  it("reads both files of a diversion by a package and of a local one, which has nothing after the second", ({ skip }) => {
    skip(process.platform === "win32", "the stand-in is a shell script");
    const { names, result } = diverted(
      [
        "diversion of /usr/lib/x86_64-linux-gnu/gstreamer-1.0/libgstA.so to /usr/lib/x86_64-linux-gnu/gstreamer-1.0/libgstA.so.distrib by somepkg",
        "local diversion of /usr/lib/x86_64-linux-gnu/gstreamer-1.0/libgstB.so to /opt/b/libgstB.so",
        "",
      ].join("\n"),
    );
    expect(result.status).toBe(0);
    expect(names).toEqual([
      "/opt/b/libgstB.so",
      "/usr/lib/x86_64-linux-gnu/gstreamer-1.0/libgstA.so",
      "/usr/lib/x86_64-linux-gnu/gstreamer-1.0/libgstA.so.distrib",
      "/usr/lib/x86_64-linux-gnu/gstreamer-1.0/libgstB.so",
    ]);
  });

  it("accepts an empty list and blank lines, and refuses any other line it can't read", ({ skip }) => {
    skip(process.platform === "win32", "the stand-in is a shell script");
    const empty = diverted("");
    expect(empty.result.status).toBe(0);
    expect(empty.names).toEqual([]);
    expect(diverted("\n\n").result.status).toBe(0);
    for (const junk of [
      "garbage",
      "diversion of /only-one-file",
      "diversion of /a to /b by",
      "xdiversion of /c to /d by p",
      "diversion of /e to /f by p extra words",
      "local  diversion of /g to /h",
      "diversion of /a path/with space to /b by p",
      "Umleitung von /a nach /b durch p",
    ]) {
      const { result } = diverted(`diversion of /ok to /fine by p\n${junk}\n`);
      expect(result.status, junk).not.toBe(0);
      expect(result.stderr, junk).toContain("dpkg-divert --list printed a line this can't read");
    }
  });

  it("fails when dpkg-divert fails", ({ skip }) => {
    skip(process.platform === "win32", "the stand-in is a shell script");
    const { names, result } = diverted("diversion of /a to /b by p\n", "2");
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("dpkg-divert --list failed");
    expect(names).toEqual([]);
  });
});

// stage_gstreamer on a made-up system: a folder holding the files of four packages, and stand-ins for dpkg (-L lists each package's files, --verify prints
// STUB/<package>.verify and exits with STUB/<package>.rc, but only in the C locale) and for dpkg-divert. Each case starts dozens of processes, which can outlast
// Vitest's 5-second default on a busy machine.
describe("rust.sh stage_gstreamer", { timeout: 30_000 }, () => {
  const ArchDir = "usr/lib/x86_64-linux-gnu";
  const Packages = ["libgstreamer1.0-0", "gstreamer1.0-plugins-base", "gstreamer1.0-plugins-good", "gstreamer1.0-plugins-bad"] as const;
  const Plugin = (n: number): string => `/${ArchDir}/gstreamer-1.0/libgstplugin${n}.so`;
  const Scanner = `/${ArchDir}/gstreamer1.0/gstreamer-1.0/gst-plugin-scanner`;
  // Of plugins-bad only the AAC decoder is taken.
  const Faad = `/${ArchDir}/gstreamer-1.0/libgstfaad.so`;
  const BadOther = `/${ArchDir}/gstreamer-1.0/libgstbadother.so`;
  // The avatar's clips are WebM: -good's VP9 decoder and Matroska demuxer have to be staged.
  const Vpx = `/${ArchDir}/gstreamer-1.0/libgstvpx.so`;
  const Matroska = `/${ArchDir}/gstreamer-1.0/libgstmatroska.so`;

  type Options = {
    verify?: Partial<Record<(typeof Packages)[number], string>>;
    verifyStatus?: string;
    diversions?: string;
    divertStatus?: string;
    extraFiles?: Partial<Record<(typeof Packages)[number], string[]>>;
    mutate?: (sysroot: string) => void;
    locale?: string;
    plugins?: number;
    faad?: boolean;
    vp9?: boolean;
  };

  const faadOf = (options: Options): string[] => (options.faad === false ? [] : [Faad]);
  const vp9Of = (options: Options): string[] => (options.vp9 === false ? [] : [Vpx, Matroska]);

  // The made-up system's files and what dpkg says of them.
  function systemFiles(options: Options): void {
    const lists: Record<string, string[]> = {
      "libgstreamer1.0-0": [Scanner],
      "gstreamer1.0-plugins-base": [],
      "gstreamer1.0-plugins-good": [],
      "gstreamer1.0-plugins-bad": [BadOther],
    };
    const add = (name: string, ...files: string[]): void => {
      lists[name] = [...(lists[name] ?? []), ...files];
    };
    for (let n = 0; n < (options.plugins ?? 85); n += 1) {
      add(Packages[n % 3] ?? Packages[0], Plugin(n));
    }
    add("gstreamer1.0-plugins-bad", ...faadOf(options));
    add("gstreamer1.0-plugins-good", ...vp9Of(options));
    for (const [name, extra] of Object.entries(options.extraFiles ?? {})) {
      add(name, ...(extra ?? []));
    }
    for (const [name, files] of Object.entries(lists)) {
      write(`stub/${name}.files`, `${["/.", "/usr", ...files].join("\n")}\n`);
      for (const file of files) {
        write(`sysroot${file}`, "\x7fELF");
      }
      write(`stub/${name}.verify`, options.verify?.[name as (typeof Packages)[number]] ?? "");
      write(`stub/${name}.rc`, options.verifyStatus ?? "0");
    }
  }

  function staged(options: Options = {}): { result: Run; sysroot: string; plugins: string[]; helpers: string[] } {
    const root = copy();
    const sysroot = join(dir, "sysroot");
    for (const folder of ["sysroot", "stub", "plugins", "helpers"]) {
      rmSync(join(dir, folder), { recursive: true, force: true });
    }
    systemFiles(options);
    options.mutate?.(sysroot);
    chmodSync(
      write(
        "bin/dpkg",
        `#!/usr/bin/env bash\npackage=\${2%%:*}\ncase "$1" in\n  -L) cat -- "\${STUB}/\${package}.files" ;;\n  --verify)\n    if [[ \${LC_ALL:-} != C ]]; then echo "dpkg: Pruefung (translated)" >&2; exit 2; fi\n    cat -- "\${STUB}/\${package}.verify"\n    exit "$(cat -- "\${STUB}/\${package}.rc")" ;;\nesac\n`,
      ),
      0o755,
    );
    chmodSync(
      write(
        "bin/dpkg-divert",
        `#!/usr/bin/env bash\nif [[ \${LC_ALL:-} != C ]]; then echo "Umleitung"; exit 0; fi\nprintf '%s' "\${DIVERSIONS}"\nexit "\${DIVERT_STATUS}"\n`,
      ),
      0o755,
    );
    const script = 'source "$1" && tmpdir="$(mktemp -d -- "$2/tmp.XXXXXX")" && stage_gstreamer "$2/plugins" "$2/helpers" "$3"';
    const result = bash(
      ["-c", script, "bash", join(root, "tools/ci/rust.sh").replaceAll("\\", "/"), dir.replaceAll("\\", "/"), sysroot.replaceAll("\\", "/")],
      "Linux",
      {
        STUB: join(dir, "stub"),
        DIVERSIONS: options.diversions ?? "",
        DIVERT_STATUS: options.divertStatus ?? "0",
        LC_ALL: options.locale ?? "de_DE.UTF-8",
      },
    );
    const list = (folder: string): string[] => (existsSync(join(dir, folder)) ? readdirSync(join(dir, folder)).sort() : []);
    return { result, sysroot, plugins: list("plugins"), helpers: list("helpers") };
  }

  const refused = (outcome: ReturnType<typeof staged>, reason: string): void => {
    expect(outcome.result.status, outcome.result.stderr).not.toBe(0);
    expect(outcome.result.stderr).toContain(reason);
  };

  it("stages every plugin and the scanner of a system whose files verify, with dpkg run in the C locale whatever the caller's", ({ skip }) => {
    skip(process.platform === "win32", "the stand-ins are shell scripts");
    const outcome = staged();
    expect(outcome.result.stderr).toContain("88 GStreamer plugins and the plugin scanner staged");
    expect(outcome.result.status).toBe(0);
    expect(outcome.plugins).toHaveLength(88);
    expect(outcome.plugins).toContain("libgstfaad.so");
    expect(outcome.plugins).toContain("libgstvpx.so");
    expect(outcome.plugins).toContain("libgstmatroska.so");
    expect(outcome.plugins).not.toContain("libgstbadother.so");
    expect(outcome.helpers).toEqual(["gst-plugin-scanner"]);
  });

  it("refuses a file that dpkg --verify reports, or a verify that fails outright", ({ skip }) => {
    skip(process.platform === "win32", "the stand-ins are shell scripts");
    refused(
      staged({ verify: { "gstreamer1.0-plugins-good": `??5??????   ${Plugin(2)}\n` } }),
      `${Plugin(2)} differs from the package that ships it (dpkg --verify)`,
    );
    refused(staged({ verify: { "libgstreamer1.0-0": `missing        ${Scanner}\n` } }), `${Scanner} differs from the package that ships it (dpkg --verify)`);
    refused(staged({ verifyStatus: "2" }), "dpkg --verify couldn't check libgstreamer1.0-0 (status 2)");
    refused(staged({ verifyStatus: "1" }), "dpkg --verify couldn't check libgstreamer1.0-0 (status 1)");
    const unreadable = "dpkg --verify printed a line with no path to read for gstreamer1.0-plugins-base";
    refused(staged({ verify: { "gstreamer1.0-plugins-base": "\n" } }), unreadable);
    refused(staged({ verify: { "gstreamer1.0-plugins-base": `??5??????   ${Plugin(1)} \n` } }), unreadable);
  });

  it("refuses an AAC decoder that dpkg --verify reports or a diversion names", ({ skip }) => {
    skip(process.platform === "win32", "the stand-ins are shell scripts");
    refused(staged({ verify: { "gstreamer1.0-plugins-bad": `??5??????   ${Faad}\n` } }), `${Faad} differs from the package that ships it (dpkg --verify)`);
    refused(staged({ diversions: `diversion of ${Faad} to ${Faad}.distrib by other\n` }), `${Faad} is diverted (dpkg-divert --list)`);
  });

  it("refuses a file a diversion names on either side, a local one too, and a failing or unreadable list", ({ skip }) => {
    skip(process.platform === "win32", "the stand-ins are shell scripts");
    refused(staged({ diversions: `diversion of ${Plugin(3)} to ${Plugin(3)}.distrib by other\n` }), `${Plugin(3)} is diverted (dpkg-divert --list)`);
    refused(staged({ diversions: `diversion of /opt/x to ${Plugin(4)} by other\n` }), `${Plugin(4)} is diverted (dpkg-divert --list)`);
    refused(staged({ diversions: `local diversion of ${Scanner} to /opt/scanner\n` }), `${Scanner} is diverted (dpkg-divert --list)`);
    refused(staged({ divertStatus: "2" }), "dpkg-divert --list failed");
    refused(staged({ diversions: "something new dpkg-divert prints\n" }), "dpkg-divert --list printed a line this can't read");
  });

  it("refuses a link, a missing file and a directory where a package file should be", ({ skip }) => {
    skip(process.platform === "win32", "the stand-ins are shell scripts");
    const link = (name: string) =>
      staged({
        mutate: (sysroot) => {
          rmSync(join(sysroot, name));
          symlinkSync(write("elsewhere/real.so", "\x7fELF"), join(sysroot, name));
        },
      });
    refused(link(Plugin(5)), `${Plugin(5)} is not a regular file of its package`);
    refused(link(Scanner), `${Scanner} is not a regular file of its package`);
    refused(staged({ mutate: (sysroot) => rmSync(join(sysroot, Plugin(6))) }), `${Plugin(6)} is not a regular file of its package`);
    refused(
      staged({
        mutate: (sysroot) => {
          rmSync(join(sysroot, Plugin(7)));
          mkdirSync(join(sysroot, Plugin(7)));
        },
      }),
      `${Plugin(7)} is not a regular file of its package`,
    );
  });

  it("leaves out a path that isn't exactly the plugin folder's own, and refuses too few plugins or a second scanner", ({ skip }) => {
    skip(process.platform === "win32", "the stand-ins are shell scripts");
    const odd = [
      `/${ArchDir}/gstreamer-1.0/nested/libgstnested.so`,
      `/${ArchDir}/other-1.0/libgstother.so`,
      `/opt/${ArchDir}/gstreamer-1.0/libgstopt.so`,
      `/${ArchDir}/gstreamer-1.0/libgstsuffix.so.1`,
      `/${ArchDir}/gstreamer1.0/gstreamer-1.0/gst-ptp-helper`,
      // An extra folder before gstreamer-1.0, or a plugin or scanner a folder deeper: what a glob (`*` matches `/`) would take for the real thing.
      `/${ArchDir}/extra/gstreamer-1.0/libgstextra.so`,
      `/${ArchDir}/gstreamer-1.0/libgstsub/x.so`,
      `/${ArchDir}/extra/gstreamer1.0/gstreamer-1.0/gst-plugin-scanner`,
    ];
    const outcome = staged({ extraFiles: { "gstreamer1.0-plugins-base": odd } });
    expect(outcome.result.status, outcome.result.stderr).toBe(0);
    expect(outcome.plugins).toHaveLength(88);
    expect(outcome.plugins.some((name) => /nested|other|opt|suffix|extra|^x\.so$/.test(name))).toBe(false);
    expect(outcome.helpers).toEqual(["gst-plugin-scanner"]);
    refused(staged({ plugins: 76 }), "only 79 plugins found");
    refused(staged({ vp9: false }), "gstreamer1.0-plugins-good holds no libgstvpx.so and libgstmatroska.so");
    refused(staged({ faad: false }), "gstreamer1.0-plugins-bad holds no libgstfaad.so");
    refused(
      staged({ extraFiles: { "gstreamer1.0-plugins-good": [`/usr/lib/aarch64-linux-gnu/gstreamer1.0/gstreamer-1.0/gst-plugin-scanner`] } }),
      "2 gst-plugin-scanner found",
    );
  });
});

// run_bundler: what the bundler's process is given. A stand-in Tauri CLI writes its environment, as JSON, beside the config file it is handed.
describe("rust.sh run_bundler", () => {
  const Polluted = {
    LD_LIBRARY_PATH: "/nonexistent/lib",
    LINUXDEPLOY_OUTPUT_VERSION: "9",
    LDAI_VERBOSE: "1",
    GSTREAMER_PLUGINS_DIR: "/callers/plugins",
    DEBUG: "1",
    NO_STRIP: "1",
    OUTPUT: "caller.AppImage",
    UPDATE_INFORMATION: "zsync|caller",
    UPD_INFO: "zsync|caller",
    SIGN: "1",
    SIGN_KEY: "caller",
    SIGN_ARGS: "--caller",
    VERBOSE: "1",
    NO_APPSTREAM: "1",
    APPIMAGE_COMP: "gzip",
    DEPLOY_GTK_VERSION: "2",
    PKG_CONFIG: "/callers/pkg-config",
    PKG_CONFIG_PATH: "/callers/pc",
    VERSION: "9.9.9",
    ARCH: "i386",
    NO_PROXY: "*",
    TAURI_BUNDLER_TOOLS_GITHUB_MIRROR: "https://callers.example",
  };

  function bundlerEnvironment(system: string, extra: Readonly<Record<string, string>> = {}, before = ""): { result: Run; environment: Record<string, string> } {
    const root = copy();
    write(
      "repo/apps/desktop/node_modules/@tauri-apps/cli/tauri.js",
      `const fs = require("node:fs");\nconst config = process.argv[process.argv.indexOf("--config") + 1];\nfs.writeFileSync(config + ".env.json", JSON.stringify({ env: process.env, argv: process.argv.slice(2) }));\n`,
    );
    const config = join(dir, "bundler-config.json");
    const script = `source "$1" && ${before}root="$2" && run_bundler "$3" appimage,deb "$4" XDG_CACHE_HOME=/run/cache LDAI_RUNTIME_FILE=/run/cache/runtime GSTREAMER_PLUGINS_DIR=/run/plugins GSTREAMER_HELPERS_DIR=/run/helpers`;
    const result = bash(
      ["-c", script, "bash", join(root, "tools/ci/rust.sh").replaceAll("\\", "/"), root.replaceAll("\\", "/"), system, config.replaceAll("\\", "/")],
      "Linux",
      {
        ...Polluted,
        ...extra,
      },
    );
    const file = `${config}.env.json`;
    const written = existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as { env: Record<string, string> }) : { env: {} };
    return { result, environment: written.env };
  }

  it("gives the Linux bundler an empty environment but its tools' PATH, HOME, TMPDIR, the C locale, the closed network and the run's own settings", ({
    skip,
  }) => {
    skip(process.platform === "win32", "the Linux environment is a shell's");
    const { result, environment } = bundlerEnvironment("linux");
    expect(result.status, result.stderr).toBe(0);
    // macOS adds __CF_USER_TEXT_ENCODING to every process it starts.
    const names = Object.keys(environment)
      .filter((name) => !name.startsWith("__"))
      .sort();
    expect(names).toEqual(
      [
        "ALL_PROXY",
        "GSTREAMER_HELPERS_DIR",
        "GSTREAMER_PLUGINS_DIR",
        "CARGO_HOME",
        "RUSTUP_HOME",
        "HOME",
        "HTTPS_PROXY",
        "HTTP_PROXY",
        "LC_ALL",
        "LDAI_RUNTIME_FILE",
        "PATH",
        "TMPDIR",
        "XDG_CACHE_HOME",
        "all_proxy",
        "http_proxy",
        "https_proxy",
      ].sort(),
    );
    expect(environment.LC_ALL).toBe("C");
    expect(environment.HTTPS_PROXY).toBe("http://127.0.0.1:9");
    expect(environment.GSTREAMER_PLUGINS_DIR).toBe("/run/plugins");
    expect(environment.XDG_CACHE_HOME).toBe("/run/cache");
    // Where the Rust toolchain is, when the caller says (the test's shell sets both).
    expect(environment.CARGO_HOME).toBe(join(dir, "cargo-home"));
    expect(environment.RUSTUP_HOME).toBe(join(dir, "rustup-home"));
  });

  it("hands the bundler Windows' sign command as a second config, after the channel's, and nothing more without one", ({ skip }) => {
    skip(process.platform === "win32", "the Linux environment is a shell's");
    const argv = (before: string): string[] => {
      bundlerEnvironment("linux", {}, before);
      const file = join(dir, "bundler-config.json.env.json");
      return (JSON.parse(readFileSync(file, "utf8")) as { argv: string[] }).argv;
    };
    const signed = argv("sign_config=/run/sign.json && ");
    expect(signed.filter((arg) => arg === "--config")).toHaveLength(2);
    expect(signed[signed.lastIndexOf("--config") + 1]).toBe("/run/sign.json");
    expect(signed.slice(-2)).toEqual(["--ci", "--verbose"]);
    expect(argv("").filter((arg) => arg === "--config")).toHaveLength(1);
  });

  it("passes no CARGO_HOME or RUSTUP_HOME that the caller hasn't set", ({ skip }) => {
    skip(process.platform === "win32", "the Linux environment is a shell's");
    const { result, environment } = bundlerEnvironment("linux", {}, "unset CARGO_HOME RUSTUP_HOME && ");
    expect(result.status, result.stderr).toBe(0);
    expect(Object.keys(environment)).not.toContain("CARGO_HOME");
    expect(Object.keys(environment)).not.toContain("RUSTUP_HOME");
    expect(environment.PATH).toBeDefined();
  });
});

// A whole bundle, or a bundle then its notarization, starts a few hundred processes, which can outlast Vitest's 5-second default on a busy machine.
describe("rust.sh desktop bundle", { timeout: 30_000 }, () => {
  function bundled(identity?: string): { root: string; result: Run } {
    const root = copy();
    passGates(root);
    buildApp();
    return { root, result: rustSh(root, ["bundle"], identity === undefined ? {} : { SYLO_MAC_SIGNING_IDENTITY: identity }) };
  }

  it("refuses on any system but macOS", () => {
    const root = copy();
    passGates(root);
    buildApp();
    const result = rustSh(root, ["bundle"], {}, "Linux");
    expect(result.stderr).toContain("error: Sylo.app is macOS's: run tools/ci/rust.sh desktop bundle on a Mac");
    expect(result.status).toBe(1);
  });

  it("refuses with no pass of the crate gates, and after a file they read changed", ({ skip }) => {
    needsUnameStandIn(skip);
    const root = copy();
    buildApp();
    const never = rustSh(root, ["bundle"]);
    expect(never.stderr).toContain("the crate gates haven't passed here");
    expect(never.stderr).toContain("error: no app bundle without a pass of the crate gates on these inputs");
    expect(never.status).toBe(1);
    passGates(root);
    write(`repo/${DESKTOP}/Cargo.lock`, "another lock\n");
    const changed = rustSh(root, ["bundle"]);
    expect(changed.stderr).toContain("changed since they passed here");
    expect(changed.stderr).toContain("error: no app bundle without a pass of the crate gates on these inputs");
    expect(changed.status).toBe(1);
  });

  it("refuses with no build of the app, and assembles nothing", ({ skip }) => {
    needsUnameStandIn(skip);
    const root = copy();
    passGates(root);
    const result = rustSh(root, ["bundle"]);
    expect(result.stderr).toContain(`error: no app in ${DESKTOP}/target/release to bundle: run tools/ci/rust.sh desktop build first`);
    expect(result.status).toBe(1);
    expect(existsSync(join(root, DESKTOP, BUNDLE))).toBe(false);
  });

  it("removes what it assembled when a step fails before the signature, so no unsigned Sylo.app is left", ({ skip }) => {
    needsUnameStandIn(skip);
    const root = copy();
    passGates(root);
    buildApp();
    rmSync(join(root, DESKTOP, "icons/icon.icns"));
    const result = rustSh(root, ["bundle"]);
    expect(result.stderr).toContain(`error: couldn't copy icons/icon.icns to Sylo.icns. ${DESKTOP}/${BUNDLE} was removed.`);
    expect(result.status).toBe(1);
    expect(existsSync(join(root, DESKTOP, BUNDLE))).toBe(false);
  });

  it("signs ad hoc when no identity is named, as it always has", ({ skip }) => {
    needsUnameStandIn(skip);
    const { root, result } = bundled();
    expect(result.stderr).toContain(`the app is in ${DESKTOP}/${BUNDLE}, signed ad hoc`);
    expect(result.status).toBe(0);
    expect(calls()).toContain(`codesign --force --sign - ${SIGN}`);
    expect(calls().filter((call) => call.startsWith("security "))).toEqual([]);
    expect(existsSync(join(root, DESKTOP, BUNDLE, "Contents/MacOS/sylo-desktop"))).toBe(true);
    // The background agent, in place before the signature seals the bundle, and checked after.
    expect(readdirSync(join(root, DESKTOP, BUNDLE, "Contents/Library/LaunchAgents"))).toEqual(["im.sylo.desktop.home.plist"]);
    expect(result.stderr).toContain("Sylo.app carries im.sylo.desktop.home.plist: the app's own executable with --home");
  });

  it("carries the home's runtime bundle when this build made one, before the signature seals it, and none when it didn't", ({ skip }) => {
    needsUnameStandIn(skip);
    const root = copy();
    passGates(root);
    buildApp();
    mkdirSync(join(root, "apps/home/dist/home"), { recursive: true });
    writeFileSync(join(root, "apps/home/dist/home/config.capnp"), "# the home's configuration\n");
    const result = rustSh(root, ["bundle"]);
    expect(result.status).toBe(0);
    expect(result.stderr).toContain("Sylo.app carries the home's runtime bundle");
    expect(readdirSync(join(root, DESKTOP, BUNDLE, "Contents/Resources/home"))).toEqual(["config.capnp"]);
    rmSync(join(root, "apps/home/dist"), { recursive: true, force: true });
    expect(rustSh(root, ["bundle"]).status).toBe(0);
    expect(existsSync(join(root, DESKTOP, BUNDLE, "Contents/Resources/home"))).toBe(false);
  });

  it("signs with the Apple Development identity named, by its SHA-1, and no timestamp, so a local build needs no network", ({ skip }) => {
    needsUnameStandIn(skip);
    const { result } = bundled("Apple Development");
    expect(result.stderr).toContain(`signing with ${DEVELOPMENT}`);
    expect(result.stderr).toContain(`the app is in ${DESKTOP}/${BUNDLE}, signed with an Apple Development identity`);
    expect(result.status).toBe(0);
    expect(calls()).toContain("security find-identity -v -p codesigning");
    expect(calls()).toContain(`codesign --force --sign ${DEVELOPMENT_SHA} --options runtime --timestamp=none --entitlements macos/Sylo.entitlements ${BUNDLE}`);
  });

  it("leaves the search list alone and names no keychain when SYLO_MAC_KEYCHAIN is unset", ({ skip }) => {
    needsUnameStandIn(skip);
    const { result } = bundled(DEVELOPER_ID_SHA);
    expect(result.status).toBe(0);
    expect(calls()).toContain("security find-identity -v -p codesigning");
    expect(calls().some((call) => call.includes("--keychain") || call.startsWith("security list-keychains"))).toBe(false);
  });

  it("names SYLO_MAC_KEYCHAIN to security and to every codesign that signs", ({ skip }) => {
    needsUnameStandIn(skip);
    const root = copy();
    passGates(root);
    buildApp();
    const result = rustSh(root, ["bundle"], { SYLO_MAC_SIGNING_IDENTITY: DEVELOPER_ID_SHA, SYLO_MAC_KEYCHAIN: "/job/sylo-signing.keychain-db" });
    expect(result.status, result.stderr).toBe(0);
    expect(calls()).toContain("security list-keychains -d user -s /job/sylo-signing.keychain-db");
    expect(calls()).toContain("security find-identity -v -p codesigning /job/sylo-signing.keychain-db");
    expect(calls()).toContain(
      `codesign --force --sign ${DEVELOPER_ID_SHA} --keychain /job/sylo-signing.keychain-db --options runtime --timestamp --entitlements macos/Sylo.entitlements ${BUNDLE}`,
    );
  });

  it("signs with a Developer ID identity and a secure timestamp, which notarization requires", ({ skip }) => {
    needsUnameStandIn(skip);
    const { result } = bundled(DEVELOPER_ID_SHA);
    expect(result.stderr).toContain(`the app is in ${DESKTOP}/${BUNDLE}, signed with a Developer ID identity`);
    expect(result.status).toBe(0);
    expect(calls()).toContain(`codesign --force --sign ${DEVELOPER_ID_SHA} --options runtime --timestamp --entitlements macos/Sylo.entitlements ${BUNDLE}`);
  });

  it.for([
    ["one security doesn't list as valid", "Nobody", "no valid signing identity matches 'Nobody'"],
    ["one of another kind", "Apple Distribution", "is neither an Apple Development nor a Developer ID Application identity"],
  ])("refuses an identity that's %s, before it assembles anything", ([, identity = "", message = ""], { skip }) => {
    needsUnameStandIn(skip);
    const { root, result } = bundled(identity);
    expect(result.stderr).toContain(message);
    expect(result.stderr).toContain("error: no identity to sign Sylo.app with");
    expect(result.status).toBe(1);
    expect(calls().filter((call) => call.startsWith("codesign "))).toEqual([]);
    expect(existsSync(join(root, DESKTOP, BUNDLE))).toBe(false);
  });

  it("removes a Developer ID bundle whose signature carries no secure timestamp", ({ skip }) => {
    needsUnameStandIn(skip);
    const root = copy();
    passGates(root);
    buildApp();
    const result = rustSh(root, ["bundle"], { SYLO_MAC_SIGNING_IDENTITY: DEVELOPER_ID, NO_TIMESTAMP: "1" });
    expect(result.stdout).toContain("the signature: it carries no secure timestamp");
    expect(result.stderr).toContain(
      `error: failed: a Developer ID signature under the hardened runtime, with a secure timestamp. ${DESKTOP}/${BUNDLE} was removed.`,
    );
    expect(result.status).toBe(1);
    expect(existsSync(join(root, DESKTOP, BUNDLE))).toBe(false);
  });
});

describe("rust.sh desktop notarize", { timeout: 30_000 }, () => {
  // Sylo.app as the bundle signs it with this identity, then the stand-ins' log starts again.
  function signed(identity: string): string {
    const root = copy();
    passGates(root);
    buildApp();
    const result = rustSh(root, ["bundle"], { SYLO_MAC_SIGNING_IDENTITY: identity });
    expect(result.status).toBe(0);
    rmSync(join(dir, "calls.log"));
    return root;
  }

  function notarize(root: string, settings: Readonly<Record<string, string>> = {}): Run {
    return rustSh(root, ["notarize", join(dir, "Sylo.app.zip")], { ...NOTARY_KEY, NOTARY_ANSWER: ACCEPTED, ...settings });
  }

  it("refuses without the notary key or an absolute path to zip to, before it looks at the app", ({ skip }) => {
    needsUnameStandIn(skip);
    const root = signed(DEVELOPER_ID_SHA);
    for (const [args, settings, message] of [
      [["notarize", join(dir, "Sylo.app.zip")], { NOTARY_ANSWER: ACCEPTED }, "notarizing needs an App Store Connect team API key"],
      [["notarize", join(dir, "Sylo.app.zip")], { ...NOTARY_KEY, SYLO_MAC_NOTARY_KEY_ID: "ABC/../x" }, "notarizing needs an App Store Connect team API key"],
      [["notarize", "Sylo.app.zip"], NOTARY_KEY, "usage: tools/ci/rust.sh desktop notarize <zip>"],
      [["notarize"], NOTARY_KEY, "usage: tools/ci/rust.sh desktop notarize <zip>"],
    ] as const) {
      const result = rustSh(root, args, settings);
      expect(result.stderr).toContain(message);
      expect(result.status).toBe(1);
    }
    expect(calls()).toEqual([]);
  });

  it.for([
    ["ad hoc", undefined],
    ["with an Apple Development identity", "Apple Development"],
  ])("refuses an app signed %s, and sends Apple nothing", ([, identity], { skip }) => {
    needsUnameStandIn(skip);
    const root = copy();
    passGates(root);
    buildApp();
    expect(rustSh(root, ["bundle"], identity === undefined ? {} : { SYLO_MAC_SIGNING_IDENTITY: identity }).status).toBe(0);
    const result = notarize(root);
    expect(result.stderr).toContain("error: failed: a Developer ID signature under the hardened runtime, with a secure timestamp. Nothing was sent to Apple.");
    expect(result.status).toBe(1);
    expect(calls().filter((call) => call.startsWith("xcrun ") || call.startsWith("ditto "))).toEqual([]);
  });

  it("notarizes with the key in a file only it can read, staples the ticket, checks the app as Gatekeeper would, and zips it", ({ skip }) => {
    needsUnameStandIn(skip);
    const root = signed(DEVELOPER_ID_SHA);
    const result = notarize(root);
    expect(result.stderr).toContain(`the app in ${DESKTOP}/${BUNDLE} is notarized, its ticket stapled, and zipped to ${join(dir, "Sylo.app.zip")}`);
    expect(result.status).toBe(0);
    const made = calls();
    const submit = made.findIndex((call) => call.startsWith("xcrun notarytool submit "));
    expect(made[submit]).toMatch(
      /^xcrun notarytool submit \S+\/Sylo\.app\.zip --key \S+\/AuthKey_ABCDE12345\.p8 --key-id ABCDE12345 --issuer 69a6de7a-1234-47e3-e053-5b8c7c11a4d1 --wait --timeout 45m --output-format json$/,
    );
    expect(made[submit + 1]).toBe("the key file holds stand-in-p8, readable by its owner alone: 1; its text in the environment: none");
    expect(made.slice(submit + 2)).toEqual([
      `xcrun stapler staple ${BUNDLE}`,
      `codesign --verify --strict --verbose=2 ${BUNDLE}`,
      `xcrun stapler validate ${BUNDLE}`,
      `spctl --assess --type execute -vv ${BUNDLE}`,
      `syspolicy_check distribution ${BUNDLE}`,
      `ditto -c -k --norsrc --noextattr --noacl --keepParent ${BUNDLE} ${join(dir, "Sylo.app.zip")}`,
    ]);
    expect(readFileSync(join(dir, "Sylo.app.zip"), "utf8")).toBe(`a zip of ${BUNDLE}\n`);
    expect(existsSync(readFileSync(join(dir, "key-path"), "utf8").trim())).toBe(false);
    expect(readFileSync(join(root, DESKTOP, BUNDLE, "Contents/CodeResources"), "utf8")).toBe("ticket\n");
  });

  it("prints Apple's log and writes no zip when Apple finds the app invalid", ({ skip }) => {
    needsUnameStandIn(skip);
    const root = signed(DEVELOPER_ID_SHA);
    const result = notarize(root, { NOTARY_ANSWER: JSON.stringify({ id: SUBMISSION, message: "Processing complete", status: "Invalid" }) });
    expect(result.stderr).toContain("The signature does not include a secure timestamp.");
    expect(result.stderr).toContain(`error: Apple didn't notarize ${DESKTOP}/${BUNDLE}`);
    expect(result.status).toBe(1);
    expect(calls()).toContainEqual(expect.stringMatching(new RegExp(`^xcrun notarytool log ${SUBMISSION} --key \\S+ --key-id ABCDE12345 --issuer `)));
    expect(calls().filter((call) => call.startsWith("xcrun stapler "))).toEqual([]);
    expect(existsSync(join(dir, "Sylo.app.zip"))).toBe(false);
  });

  it("writes no zip when Gatekeeper takes the app for anything but notarized Developer ID", ({ skip }) => {
    needsUnameStandIn(skip);
    const root = signed(DEVELOPER_ID_SHA);
    const result = notarize(root, { GATEKEEPER: "source=Unnotarized Developer ID" });
    expect(result.stderr).toContain(`error: failed: Gatekeeper accepts it as notarized Developer ID. ${join(dir, "Sylo.app.zip")} wasn't written.`);
    expect(result.status).toBe(1);
    expect(existsSync(join(dir, "Sylo.app.zip"))).toBe(false);
  });

  it("warns, and leaves it to the stapled ticket and syspolicy_check, on a Mac whose Gatekeeper judges nothing", ({ skip }) => {
    needsUnameStandIn(skip);
    const root = signed(DEVELOPER_ID_SHA);
    const result = notarize(root, { GATEKEEPER: "override=security disabled", GITHUB_ACTIONS: "" });
    expect(result.stderr).toContain("warning: Gatekeeper's assessments are off on this Mac, so it couldn't judge the app");
    expect(result.status).toBe(0);
    expect(calls()).toEqual(expect.arrayContaining([`xcrun stapler validate ${BUNDLE}`, `syspolicy_check distribution ${BUNDLE}`]));
    expect(existsSync(join(dir, "Sylo.app.zip"))).toBe(true);
  });
});

// The desktop app's channels, installers and their checks (design sections 4 and 6): the version strings, a channel's identity, the Info.plist
// stamp, the bundler tools' pins, and each installer's structure check on a good fixture and a broken one.
const CHANNEL_CONF = readFileSync(join(ROOT, DESKTOP, "tauri.conf.json"), "utf8");
const STAGING_OVERLAY = readFileSync(join(ROOT, DESKTOP, "tauri.staging.json"), "utf8");
const PRODUCTION_OVERLAY = readFileSync(join(ROOT, DESKTOP, "tauri.production.json"), "utf8");
const MANIFEST_1_4 = MANIFEST.replace('version = "0.0.0"', 'version = "1.4.0"');

function nonEmptyLines(text: string): string[] {
  return text.split("\n").filter(Boolean);
}

// The facts `channel` printed, as a record.
function facts(text: string): Record<string, string> {
  return Object.fromEntries(nonEmptyLines(text).map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)]));
}

describe("version", () => {
  it("prints each channel's strings as design section 6's table has them", () => {
    const manifest = write("Cargo.toml", MANIFEST_1_4);
    expect(nonEmptyLines(run("version", manifest, "production", "57").stdout)).toEqual([
      "semver=1.4.0",
      "macos_short=1.4.0",
      "macos_build=1.4.0",
      "windows=1.4.0.0",
      "windows_config=1.4.0",
      "deb=1.4.0",
    ]);
    expect(nonEmptyLines(run("version", manifest, "staging", "57").stdout)).toEqual([
      "semver=1.4.0-staging.57",
      "macos_short=1.4.0",
      "macos_build=57",
      "windows=1.4.0.57",
      "windows_config=1.4.0-staging.57+57",
      "deb=1.4.0~staging.57",
    ]);
  });

  it.for([
    ["a crate version that isn't X.Y.Z", MANIFEST.replace('version = "0.0.0"', 'version = "1.4.0-beta.1"'), "staging", "57", "not X.Y.Z"],
    ["a channel of no release", MANIFEST_1_4, "beta", "57", "no channel named 'beta'"],
    ["run 0", MANIFEST_1_4, "staging", "0", "not a whole number from 1 to 65535"],
    ["a run past Windows' 16 bits", MANIFEST_1_4, "staging", "65536", "not a whole number from 1 to 65535"],
    ["a run that isn't a number", MANIFEST_1_4, "staging", "57a", "not a whole number from 1 to 65535"],
  ])("refuses %s", ([, manifest = "", name = "", number = "", message = ""]) => {
    const result = run("version", write("Cargo.toml", manifest), name, number);
    expect(result.stderr).toContain(message);
    expect(result.stdout).toBe("");
    expect(result.status).toBe(1);
  });

  // A production release's version is its tag's, handed to the builds in a variable; the crate's stays what staging counts from.
  const released = (version: string, ...args: string[]): Run => {
    const result = spawnSync("python3", ["-I", SCRIPT, ...args], { encoding: "utf8", env: { ...process.env, SYLO_DESKTOP_RELEASE_VERSION: version } });
    return { status: result.status, stdout: result.stdout.replaceAll("\r\n", "\n"), stderr: result.stderr.replaceAll("\r\n", "\n") };
  };

  it("gives a production build the release's version when one is handed over, on every system, and the crate's when none is", () => {
    const manifest = write("Cargo.toml", MANIFEST_1_4);
    expect(nonEmptyLines(released("2.0.13", "version", manifest, "production", "57").stdout)).toEqual([
      "semver=2.0.13",
      "macos_short=2.0.13",
      "macos_build=2.0.13",
      "windows=2.0.13.0",
      "windows_config=2.0.13",
      "deb=2.0.13",
    ]);
    expect(nonEmptyLines(released("", "version", manifest, "production", "57").stdout)).toContain("semver=1.4.0");
    const conf = write("tauri.conf.json", readFileSync(join(ROOT, DESKTOP, "tauri.conf.json"), "utf8"));
    write("tauri.production.json", PRODUCTION_OVERLAY);
    for (const system of ["macos", "windows", "linux"]) {
      const printed = facts(released("2.0.13", "channel", conf, manifest, "production", "57", system).stdout);
      expect(printed, system).toMatchObject({ semver: "2.0.13", file: "Sylo_2.0.13" });
      expect(JSON.parse(String(printed.tauri_config)), system).toMatchObject({ version: "2.0.13", identifier: "im.sylo.desktop" });
    }
  });

  it.for([
    ["a release's version handed to a staging build", "2.0.13", "staging", "names a production release's version"],
    ["one with a suffix", "2.0.13-rc.1", "production", "not X.Y.Z with each part 0 to 9999"],
    ["one with a part past four digits", "2.0.10000", "production", "not X.Y.Z with each part 0 to 9999"],
    ["one with a leading zero", "2.00.1", "production", "not X.Y.Z with each part 0 to 9999"],
    ["one with a line after it", "2.0.13\n", "production", "not X.Y.Z with each part 0 to 9999"],
  ])("refuses %s", ([, version = "", name = "", message = ""]) => {
    const result = released(version, "version", write("Cargo.toml", MANIFEST_1_4), name, "57");
    expect(result.stderr).toContain(message);
    expect(result.stdout).toBe("");
    expect(result.status).toBe(1);
  });
});

describe("channel", () => {
  function channel(name: string, system: string, overlay = STAGING_OVERLAY): Run {
    write("tauri.staging.json", overlay);
    write("tauri.production.json", PRODUCTION_OVERLAY);
    return run("channel", write("tauri.conf.json", CHANNEL_CONF), write("Cargo.toml", MANIFEST_1_4), name, "57", system);
  }

  it("names a staging build apart from the app: its own identifier, name, binary and icon, and the version this system's Tauri reads", () => {
    for (const [system, version] of [
      ["macos", "1.4.0-staging.57"],
      ["windows", "1.4.0-staging.57+57"],
      ["linux", "1.4.0-staging.57"],
    ] as const) {
      const found = facts(channel("staging", system).stdout);
      expect(found, system).toMatchObject({
        identifier: "im.sylo.desktop.staging",
        name: "Sylo Staging",
        binary: "sylo-desktop-staging",
        icon: "icons/staging/icon.png",
        ico: "icons/staging/icon.ico",
        semver: "1.4.0-staging.57",
        file: "Sylo-Staging_1.4.0-staging.57",
      });
      expect(JSON.parse(String(found.tauri_config)), system).toEqual({ ...JSON.parse(STAGING_OVERLAY), version });
    }
  });

  // An installed app carries its name (Windows' install folder and uninstall entry, the .deb's package, the Mac bundle), so a build named
  // otherwise on one system would install a second copy beside the one there.
  it("gives each channel's build one name on every system, the one Tauri is given there", () => {
    for (const name of ["staging", "production", "none"]) {
      const built = ["macos", "windows", "linux"].map((system) => facts(channel(name, system).stdout));
      expect(new Set(built.map((found) => found.name)).size, name).toBe(1);
      expect(new Set(built.map((found) => found.file)).size, name).toBe(1);
      for (const { name: product, tauri_config: config } of built) {
        if (config !== "") {
          expect(JSON.parse(String(config)).productName, name).toBe(product);
        }
      }
    }
    expect(facts(channel("staging", "windows").stdout).name).toBe("Sylo Staging");
  });

  it("pins every name: staging is Sylo Staging, production and a developer's build Sylo, the dev environment's Sylo Dev", () => {
    expect(JSON.parse(STAGING_OVERLAY)).toEqual({
      identifier: "im.sylo.desktop.staging",
      productName: "Sylo Staging",
      mainBinaryName: "sylo-desktop-staging",
      bundle: { icon: ["icons/staging/icon.png", "icons/staging/icon.ico"] },
    });
    expect(JSON.parse(PRODUCTION_OVERLAY)).toEqual({
      identifier: "im.sylo.desktop",
      productName: "Sylo",
      mainBinaryName: "sylo-desktop",
      bundle: { icon: ["icons/icon.png", "icons/icon.ico"] },
    });
    expect(JSON.parse(readFileSync(join(ROOT, DESKTOP, "tauri.dev.json"), "utf8"))).toMatchObject({
      identifier: "im.sylo.desktop.dev",
      productName: "Sylo Dev",
      bundle: { icon: ["icons/dev/icon.png", "icons/dev/icon.ico"] },
    });
    const base = JSON.parse(CHANNEL_CONF);
    expect(base).toMatchObject({ identifier: "im.sylo.desktop", productName: "Sylo" });
    expect(base.app.windows[0].title).toBe("Sylo");
    expect(facts(channel("none", "linux").stdout)).toMatchObject({ identifier: "im.sylo.desktop", name: "Sylo", binary: "sylo-desktop", file: "Sylo_1.4.0" });
  });

  it("gives a production build and a developer's the same identity and config on every system, whatever staging is named", () => {
    const app = {
      identifier: "im.sylo.desktop",
      name: "Sylo",
      binary: "sylo-desktop",
      icon: "icons/icon.png",
      ico: "icons/icon.ico",
      semver: "1.4.0",
      macos_short: "1.4.0",
      macos_build: "1.4.0",
      windows: "1.4.0.0",
      windows_config: "1.4.0",
      deb: "1.4.0",
      file: "Sylo_1.4.0",
    };
    const config = `{"bundle":{"icon":["icons/icon.png","icons/icon.ico"]},"identifier":"im.sylo.desktop","mainBinaryName":"sylo-desktop","productName":"Sylo","version":"1.4.0"}`;
    for (const system of ["macos", "windows", "linux"]) {
      expect(facts(channel("production", system).stdout), system).toEqual({ ...app, tauri_config: config });
      expect(facts(channel("none", system).stdout), system).toEqual({ ...app, tauri_config: "" });
    }
  });

  it("names production as the app, and a developer's build as tauri.conf.json and the crate say, with nothing for Tauri to merge", () => {
    expect(facts(channel("production", "macos").stdout)).toMatchObject({
      identifier: "im.sylo.desktop",
      name: "Sylo",
      binary: "sylo-desktop",
      file: "Sylo_1.4.0",
    });
    const none = facts(channel("none", "macos").stdout);
    expect(none).toMatchObject({ identifier: "im.sylo.desktop", name: "Sylo", semver: "1.4.0", macos_build: "1.4.0", tauri_config: "" });
  });

  it("names an owner's build after the owner, beside the app and every channel, with the crate's version and no updater", () => {
    const owner = facts(run("channel", write("tauri.conf.json", CHANNEL_CONF), write("Cargo.toml", MANIFEST_1_4), "none", "-", "macos", "jack").stdout);
    expect(owner).toMatchObject({
      identifier: "im.sylo.desktop.jack",
      name: "Sylo Jack",
      binary: "sylo-desktop-jack",
      icon: "icons/dev/icon.png",
      ico: "icons/dev/icon.ico",
      semver: "1.4.0",
      file: "Sylo-Jack_1.4.0",
    });
    expect(JSON.parse(String(owner.tauri_config))).toEqual({
      bundle: { icon: ["icons/dev/icon.png", "icons/dev/icon.ico"] },
      identifier: "im.sylo.desktop.jack",
      mainBinaryName: "sylo-desktop-jack",
      productName: "Sylo Jack",
      version: "1.4.0",
    });
    const numbered = facts(run("channel", write("tauri.conf.json", CHANNEL_CONF), write("Cargo.toml", MANIFEST_1_4), "none", "12", "macos", "jack").stdout);
    expect(numbered).toMatchObject({ semver: "1.4.0-dev.12", macos_short: "1.4.0", macos_build: "12", file: "Sylo-Jack_1.4.0-dev.12" });
    expect(JSON.parse(String(numbered.tauri_config)).version).toBe("1.4.0-dev.12");
    const tooBig = run("channel", write("tauri.conf.json", CHANNEL_CONF), write("Cargo.toml", MANIFEST_1_4), "none", "70000", "macos", "jack");
    expect(tooBig.stderr).toContain("not a whole number from 1 to");
    const channelled = run("channel", write("tauri.conf.json", CHANNEL_CONF), write("Cargo.toml", MANIFEST_1_4), "staging", "57", "macos", "jack");
    expect(channelled.stderr).toContain("an owner's build takes no channel");
    const named = run("channel", write("tauri.conf.json", CHANNEL_CONF), write("Cargo.toml", MANIFEST_1_4), "none", "-", "macos", "Jack");
    expect(named.stderr).toContain("an owner is 2 to 21 lowercase letters and digits");
  });

  // Builds installed side by side are told apart on the dock and the taskbar by their icons: staging's and dev's carry their channel's band.
  it("gives staging, the dev environment and an owner's build icons of their own, none of them production's", () => {
    const icons = (found: Record<string, string>) => [found.icon, found.ico];
    const dev = JSON.parse(readFileSync(join(ROOT, DESKTOP, "tauri.dev.json"), "utf8")).bundle.icon;
    const owner = facts(run("channel", write("tauri.conf.json", CHANNEL_CONF), write("Cargo.toml", MANIFEST_1_4), "none", "-", "windows", "dev").stdout);
    expect(icons(facts(channel("production", "windows").stdout))).toEqual(["icons/icon.png", "icons/icon.ico"]);
    expect(icons(facts(channel("staging", "windows").stdout))).toEqual(["icons/staging/icon.png", "icons/staging/icon.ico"]);
    expect(dev).toEqual(["icons/dev/icon.png", "icons/dev/icon.ico"]);
    expect(icons(owner)).toEqual(dev);
    expect(JSON.parse(String(owner.tauri_config)).bundle).toEqual({ icon: dev });
  });

  it("refuses an overlay that sets more than the identity, or an identity that can't be written as it is", () => {
    const window = JSON.stringify({ ...JSON.parse(STAGING_OVERLAY), app: { security: { csp: null } } });
    expect(channel("staging", "linux", window).stderr).toContain("tauri.staging.json may set only the identity");
    // One name for every system: no key names the app otherwise on one of them.
    const windows = JSON.stringify({ ...JSON.parse(STAGING_OVERLAY), windowsProductName: "Sylo" });
    for (const system of ["windows", "macos", "linux"]) {
      expect(channel("staging", system, windows).stderr, system).toContain("tauri.staging.json may set only the identity");
    }
    const named = JSON.stringify({ ...JSON.parse(STAGING_OVERLAY), productName: 'Sylo "Staging"' });
    expect(channel("staging", "linux", named).stderr).toContain("productName is 'Sylo \"Staging\"'");
    const binary = JSON.stringify({ ...JSON.parse(STAGING_OVERLAY), mainBinaryName: "../sylo" });
    expect(channel("staging", "linux", binary).status).toBe(1);
  });

  it("refuses any plugin in an overlay: the updater's feed and key are compiled in from the channel table", () => {
    const feed = (plugins: unknown) => JSON.stringify({ ...JSON.parse(STAGING_OVERLAY), plugins });
    for (const plugins of [
      { updater: { endpoints: ["https://link.example/download/desktop/latest.json"] } },
      { updater: { pubkey: "another key" } },
      { shell: {} },
    ]) {
      expect(channel("staging", "macos", feed(plugins)).stderr, JSON.stringify(plugins)).toContain("tauri.staging.json may set only the identity");
    }
  });
});

describe("the app's name in its own code", () => {
  // Data, caches, logs, keys, locks, login entries and the feed are the identifier's (Tauri's own folders too), so a rename moves none of them.
  it("is read only to title the window, name a notification's sender and find the updater's leftovers: nothing is kept under it", () => {
    const readers: string[] = [];
    for (const crate of ["src", "host-core/src", "code-host/src"]) {
      for (const entry of readdirSync(join(ROOT, DESKTOP, crate), { recursive: true, encoding: "utf8" })) {
        const path = `${crate}/${entry.replaceAll("\\", "/")}`;
        if (path.endsWith(".rs") && /package_info\(\)\s*\.name|product_name/.test(readFileSync(join(ROOT, DESKTOP, path), "utf8"))) {
          readers.push(path);
        }
      }
    }
    expect(readers.sort()).toEqual(["src/main.rs", "src/notify/linux.rs", "src/updates/leftovers.rs", "src/updates/mod.rs", "src/window.rs"]);
  });
});

describe("info-stamp", () => {
  it("stamps a channel's identity and versions into the Info.plist, which info-plist then passes against the overlay", () => {
    const stamped = join(dir, "Stamped.plist");
    expect(run("info-stamp", write("Info.plist", INFO), stamped, "im.sylo.desktop.staging", "Sylo Staging", "1.4.0", "57").status).toBe(0);
    const text = readFileSync(stamped, "utf8");
    expect(text).toContain("<key>CFBundleIdentifier</key>\n\t<string>im.sylo.desktop.staging</string>");
    expect(text).toContain("<key>CFBundleName</key>\n\t<string>Sylo Staging</string>");
    expect(text).toContain("<key>CFBundleDisplayName</key>\n\t<string>Sylo Staging</string>");
    expect(text).toContain("<key>NSAppleEventsUsageDescription</key>");
    const overlay = write("tauri.staging.json", STAGING_OVERLAY);
    const check = (version: string) => run("info-plist", stamped, write("tauri.conf.json", CONF), write("Cargo.toml", MANIFEST_1_4), overlay, version, "57");
    expect(check("1.4.0").status).toBe(0);
    expect(check("1.4.1").stdout).toContain("CFBundleShortVersionString is '1.4.0', where the channel's version is '1.4.1'");
    // Stamped for staging, the app is no longer what tauri.conf.json names.
    expect(run("info-plist", stamped, write("tauri.conf.json", CONF), write("Cargo.toml", MANIFEST)).stdout).toContain(
      "CFBundleIdentifier is 'im.sylo.desktop.staging', where tauri.conf.json's identifier is 'im.sylo.desktop'",
    );
  });

  it("refuses a value it would have to escape", () => {
    const result = run("info-stamp", write("Info.plist", INFO), join(dir, "out.plist"), "im.sylo.desktop", "Sylo<x>", "1.4.0", "57");
    expect(result.stderr).toContain("can't be stamped into an Info.plist");
    expect(result.status).toBe(1);
  });
});

describe("home-agent-stamp and home-agent", () => {
  const agentPlist = readFileSync(join(ROOT, DESKTOP, "macos/im.sylo.desktop.home.plist"), "utf8");

  function app(): string {
    const made = join(dir, "Sylo Staging.app");
    write("Sylo Staging.app/Contents/MacOS/sylo-desktop", "app");
    mkdirSync(join(made, "Contents/Library/LaunchAgents"), { recursive: true });
    return made;
  }

  it("stamps a channel's identifier into the agent, which the check then passes", () => {
    const made = app();
    const out = join(made, "Contents/Library/LaunchAgents/im.sylo.desktop.staging.home.plist");
    expect(run("home-agent-stamp", write("agent.plist", agentPlist), out, "im.sylo.desktop.staging").status).toBe(0);
    const text = readFileSync(out, "utf8");
    expect(text).toContain("<key>Label</key>\n\t<string>im.sylo.desktop.staging.home</string>");
    expect(text).toContain("<key>AssociatedBundleIdentifiers</key>\n\t<array>\n\t\t<string>im.sylo.desktop.staging</string>");
    expect(run("home-agent", made, "im.sylo.desktop.staging").status).toBe(0);
    // Stamped for staging, it isn't production's.
    expect(run("home-agent", made, "im.sylo.desktop").stdout).toContain("where it holds im.sylo.desktop.home.plist alone");
  });

  it("refuses a template that says anything else, and an identifier it would have to escape", () => {
    const changed = agentPlist.replace("<string>--home</string>", "<string>--home</string>\n\t\t<string>--debug</string>");
    const refused = run("home-agent-stamp", write("agent.plist", changed), join(dir, "out.plist"), "im.sylo.desktop");
    expect(refused.stderr).toContain("isn't the background agent this stamps");
    expect(refused.status).toBe(1);
    expect(run("home-agent-stamp", write("agent.plist", agentPlist), join(dir, "out.plist"), "im.sylo</string>").stderr).toContain("isn't a bundle identifier");
  });

  it("refuses a bundle whose agents are more than its own, or whose agent runs anything else", () => {
    const made = app();
    const folder = join(made, "Contents/Library/LaunchAgents");
    expect(
      run("home-agent-stamp", write("agent.plist", agentPlist), join(folder, "im.sylo.desktop.staging.home.plist"), "im.sylo.desktop.staging").status,
    ).toBe(0);
    write("Sylo Staging.app/Contents/Library/LaunchAgents/other.plist", agentPlist);
    expect(run("home-agent", made, "im.sylo.desktop.staging").stdout).toContain("other.plist");
    rmSync(join(folder, "other.plist"));
    const stamped = readFileSync(join(folder, "im.sylo.desktop.staging.home.plist"), "utf8");
    writeFileSync(join(folder, "im.sylo.desktop.staging.home.plist"), stamped.replace("<string>--home</string>", "<string>--login</string>"));
    expect(run("home-agent", made, "im.sylo.desktop.staging").stdout).toContain("ProgramArguments is ['sylo-desktop', '--login']");
    writeFileSync(
      join(folder, "im.sylo.desktop.staging.home.plist"),
      stamped.replace("<dict>\n", "<dict>\n\t<key>Program</key>\n\t<string>/bin/sh</string>\n"),
    );
    expect(run("home-agent", made, "im.sylo.desktop.staging").stdout).toContain("holds Program, which the agent has no use for");
    writeFileSync(join(folder, "im.sylo.desktop.staging.home.plist"), stamped);
    rmSync(join(made, "Contents/MacOS/sylo-desktop"));
    expect(run("home-agent", made, "im.sylo.desktop.staging").stdout).toContain("has no Contents/MacOS/sylo-desktop for the agent to run");
  });
});

// rust.sh's own pins, as its DESKTOP_BUNDLE_TOOLS array holds them.
const RUST_SH = readFileSync(join(ROOT, "tools/ci/rust.sh"), "utf8");
const PINS = [...(RUST_SH.match(/^readonly DESKTOP_BUNDLE_TOOLS=\(\n([\s\S]*?)\n\)$/m)?.[1] ?? "").matchAll(/^ {2}"([^"]+)"$/gm)].map(
  (found) => found[1] ?? "",
);

describe("tools", () => {
  it("passes rust.sh's pins, exactly the tools each system's bundler needs, each from https with a SHA-256", () => {
    expect(PINS).toHaveLength(6);
    expect(nonEmptyLines(run("tools", "windows", ...PINS).stdout).map((line) => line.split("\t")[0])).toEqual([
      "NSIS",
      "nsis_tauri_utils",
      "WebView2 bootstrapper",
    ]);
    expect(nonEmptyLines(run("tools", "linux", ...PINS).stdout).map((line) => line.split("\t")[0])).toEqual(["AppRun", "linuxdeploy", "AppImage runtime"]);
  });

  it.for([
    ["no SHA-256", (pin: string) => pin.replace(/\|[0-9a-f]{64}\|/, "||"), "isn't system|name|version|url|sha256|place"],
    ["a short SHA-256", (pin: string) => pin.replace(/\|([0-9a-f]{63})[0-9a-f]\|/, "|$1|"), "has no SHA-256 to check it against"],
    ["a plain http address", (pin: string) => pin.replace("https://", "http://"), "isn't an https address"],
    ["another host", (pin: string) => pin.replace("https://github.com/", "https://example.com/"), "isn't an https address"],
    ["a place outside the tools folder", (pin: string) => pin.replace("|AppRun-x86_64", "|../AppRun-x86_64"), "place in the tools folder"],
  ])("refuses a tool pinned with %s", ([, change, message]) => {
    const edit = change as (pin: string) => string;
    const pins = PINS.map((pin) => (pin.startsWith("linux|AppRun|") ? edit(pin) : pin));
    const result = run("tools", "linux", ...pins);
    expect(result.stderr).toContain(message as string);
    expect(result.stdout).toBe("");
    expect(result.status).toBe(1);
  });

  it("refuses a system whose bundler would download a tool left unpinned", () => {
    const result = run("tools", "windows", ...PINS.filter((pin) => !pin.includes("WebView2")));
    expect(result.stderr).toContain("windows's bundler needs exactly NSIS, nsis_tauri_utils, WebView2 bootstrapper; pinned: NSIS, nsis_tauri_utils");
    expect(result.status).toBe(1);
  });
});

// A zip, written by Python's zipfile (as rust.sh unpacks with it), of these members.
function zipOf(name: string, members: Readonly<Record<string, string>>): string {
  const path = join(dir, name);
  mkdirSync(dirname(path), { recursive: true });
  const script = "import json, sys, zipfile\nwith zipfile.ZipFile(sys.argv[1], 'w') as z:\n  for k, v in json.loads(sys.argv[2]).items(): z.writestr(k, v)\n";
  execFileSync("python3", ["-I", "-c", script, path, JSON.stringify(members)]);
  return path;
}

describe("extract-zip", () => {
  it("unpacks the named folder alone, into a folder that wasn't there", () => {
    const archive = zipOf("nsis.zip", { "nsis-3.13/makensis.exe": "exe", "nsis-3.13/Include/MUI2.nsh": "mui", "other/x": "x" });
    expect(run("extract-zip", archive, join(dir, "NSIS"), "nsis-3.13").status).toBe(0);
    expect(readFileSync(join(dir, "NSIS/Include/MUI2.nsh"), "utf8")).toBe("mui");
    expect(existsSync(join(dir, "NSIS/other"))).toBe(false);
    expect(run("extract-zip", archive, join(dir, "NSIS"), "nsis-3.13").stderr).toContain("is there already");
  });

  it("refuses a member that would land outside it", () => {
    const archive = zipOf("evil.zip", { "nsis-3.13/ok": "ok", "nsis-3.13/../../escaped": "x" });
    const result = run("extract-zip", archive, join(dir, "NSIS"), "nsis-3.13");
    expect(result.stderr).toContain("would land outside");
    expect(result.status).toBe(1);
    expect(existsSync(join(dir, "escaped"))).toBe(false);
  });
});

// The parts of Tauri's rendered installer.nsi the check reads, for the staging channel, including our hooks and English strings.
function installerNsi(change: (text: string) => string = (text) => text): string {
  const hooks = write("src/windows/hooks.nsh", readFileSync(join(ROOT, DESKTOP, "windows/hooks.nsh")));
  const english = write("nsis/x64/english.nsh", readFileSync(join(ROOT, DESKTOP, "windows/english.nsh")));
  write("nsis/x64/utils.nsh", `!macro CheckIfAppIsRunning\n  nsis_tauri_utils::StrReplace "$(appRunning)" "{{product_name}}" "\${productName}"\n!macroend\n`);
  const text = [
    `!include "${hooks}"`,
    '!define INSTALLMODE "currentUser"',
    '!define INSTALLWEBVIEW2MODE "embedBootstrapper"',
    '!define BUNDLEID "im.sylo.desktop.staging"',
    '!define PRODUCTNAME "Sylo Staging"',
    '!define VERSION "1.4.0-staging.57+57"',
    '!define VERSIONWITHBUILD "1.4.0.57"',
    '!define ALLOWDOWNGRADES "false"',
    `!if "\${INSTALLMODE}" == "perMachine"`,
    "  RequestExecutionLevel admin",
    "!endif",
    `!if "\${INSTALLMODE}" == "currentUser"`,
    "  RequestExecutionLevel user",
    "!endif",
    '!define MUI_FINISHPAGE_SHOWREADME_TEXT "$(createDesktop)"',
    "  System::Call 'user32::CreateWindowEx(i r3, w \"$(deleteAppData)\")' $(^RTL)",
    `      StrCpy $INSTDIR "$LOCALAPPDATA\\\${PRODUCTNAME}"`,
    `  !include "${english}"`,
    "",
  ].join("\r\n");
  return write("nsis/x64/installer.nsi", `\uFEFF${change(text)}`);
}

describe("nsis", () => {
  function nsis(script: string): Run {
    return run(
      "nsis",
      script,
      join(ROOT, DESKTOP, "windows/english.nsh"),
      join(ROOT, DESKTOP, "windows/hooks.nsh"),
      "im.sylo.desktop.staging",
      "Sylo Staging",
      "1.4.0-staging.57+57",
      "1.4.0.57",
    );
  }

  it("passes a per-user setup with the channel's identity and version, our hooks, and our words for every string it shows", () => {
    const result = nsis(installerNsi());
    expect(result.stdout).toBe("");
    expect(result.status).toBe(0);
  });

  it.for([
    ["a per-machine install", (text: string) => text.replace('INSTALLMODE "currentUser"', 'INSTALLMODE "perMachine"'), "defines INSTALLMODE as 'perMachine'"],
    ["no per-user branch", (text: string) => text.replace("RequestExecutionLevel user", "RequestExecutionLevel admin"), "no currentUser branch"],
    ["WebView2 downloaded at install", (text: string) => text.replace('"embedBootstrapper"', '"downloadBootstrapper"'), "INSTALLWEBVIEW2MODE"],
    ["another channel's identity", (text: string) => text.replace('"im.sylo.desktop.staging"', '"im.sylo.desktop"'), "defines BUNDLEID as 'im.sylo.desktop'"],
    [
      "another channel's name",
      (text: string) => text.replace('PRODUCTNAME "Sylo Staging"', 'PRODUCTNAME "Sylo"'),
      "defines PRODUCTNAME as 'Sylo', not 'Sylo Staging'",
    ],
    [
      "an install folder not the name's",
      (text: string) => text.replace(`"$LOCALAPPDATA\\\${PRODUCTNAME}"`, '"$LOCALAPPDATA\\Sylo"'),
      "doesn't install to %LOCALAPPDATA%\\Sylo Staging",
    ],
    ["no hooks", (text: string) => text.replace(/^!include ".*hooks\.nsh"\r\n/m, ""), "doesn't include hooks.nsh"],
    ["a string no file defines", (text: string) => text.replace("$(createDesktop)", "$(createStartMenu)"), "createStartMenu"],
    ["Tauri's English strings", (text: string) => text.replace(/^ {2}!include ".*english\.nsh"\r\n/m, ""), "doesn't include our English strings"],
  ])("refuses %s", ([, change, message]) => {
    const result = nsis(installerNsi(change as (text: string) => string));
    expect(result.stdout).toContain(message as string);
    expect(result.status).toBe(1);
  });
});

describe("setup-exe", () => {
  const manifest = (level: string) => `MZ\0\0<assembly><trustInfo><security><requestedPrivileges><requestedExecutionLevel level="${level}" uiAccess="false"/>`;

  it("passes a setup that runs as the person who started it, and refuses one that asks for an administrator", () => {
    expect(run("setup-exe", write("setup.exe", manifest("asInvoker"))).status).toBe(0);
    const admin = run("setup-exe", write("admin.exe", manifest("requireAdministrator")));
    expect(admin.stdout).toContain("asks to run as requireAdministrator, not asInvoker alone");
    expect(admin.status).toBe(1);
    expect(run("setup-exe", write("none.exe", "MZ\0\0")).status).toBe(1);
  });
});

// What `dpkg-deb -R` unpacks of the .deb Tauri makes for staging.
function tauriDeb(): string {
  write(
    "deb/DEBIAN/control",
    "Package: sylo-staging\nVersion: 1.4.0-staging.57\nArchitecture: amd64\nInstalled-Size: 9000\nMaintainer: Sylo\nPriority: optional\nDepends: libpam0g, libayatana-appindicator3-1, libwebkit2gtk-4.1-0, libgtk-3-0\nDescription: Your Sylo on this computer\n (none)\n",
  );
  write(
    "deb/DEBIAN/md5sums",
    "0a  usr/bin/sylo-desktop-staging\n0b  usr/share/applications/Sylo Staging.desktop\n0c  usr/share/icons/hicolor/256x256/apps/sylo-desktop-staging.png\n",
  );
  write(
    "deb/usr/share/applications/Sylo Staging.desktop",
    "[Desktop Entry]\nCategories=Office;\nComment=Your Sylo on this computer\nExec=sylo-desktop-staging\nStartupWMClass=sylo-desktop-staging\nIcon=sylo-desktop-staging\nName=Sylo Staging\nTerminal=false\nType=Application\n",
  );
  return join(dir, "deb");
}

describe("deb-fix", () => {
  it("gives the .deb its channel's version, exactly its dependencies, and its menu entry under the identifier", () => {
    const root = tauriDeb();
    expect(run("deb-fix", root, "1.4.0~staging.57", "im.sylo.desktop.staging", "Sylo Staging").status).toBe(0);
    const control = readFileSync(join(root, "DEBIAN/control"), "utf8");
    expect(control).toContain("\nVersion: 1.4.0~staging.57\n");
    expect(control).toContain("\nDepends: libwebkit2gtk-4.1-0, libgtk-3-0, libpam0g\n");
    expect(control).not.toContain("Replaces");
    expect(readFileSync(join(root, "DEBIAN/md5sums"), "utf8")).toContain("0b  usr/share/applications/im.sylo.desktop.staging.desktop\n");
    expect(existsSync(join(root, "usr/share/applications/im.sylo.desktop.staging.desktop"))).toBe(true);
    expect(existsSync(join(root, "usr/share/applications/Sylo Staging.desktop"))).toBe(false);
    expect(run("desktop-entry", join(root, "usr/share/applications/im.sylo.desktop.staging.desktop"), "Sylo Staging", "sylo-desktop-staging").status).toBe(0);
  });

  it("refuses maintainer scripts", () => {
    const root = tauriDeb();
    write("deb/DEBIAN/postinst", "#!/bin/sh\n");
    const result = run("deb-fix", root, "1.4.0~staging.57", "im.sylo.desktop.staging", "Sylo Staging");
    expect(result.stderr).toContain("runs maintainer scripts (postinst)");
    expect(result.status).toBe(1);
  });
});

describe("desktop-entry", () => {
  it("refuses a menu entry that registers a scheme, or opens something else", () => {
    const entry = (extra: string) =>
      write("x.desktop", `[Desktop Entry]\nExec=sylo-desktop\nIcon=sylo-desktop\nName=Sylo\nTerminal=false\nType=Application\n${extra}`);
    expect(run("desktop-entry", entry(""), "Sylo", "sylo-desktop").status).toBe(0);
    expect(run("desktop-entry", entry("MimeType=x-scheme-handler/sylo\n"), "Sylo", "sylo-desktop").stdout).toContain("registers x-scheme-handler/sylo");
    expect(run("desktop-entry", entry(""), "Sylo", "sh").stdout).toContain("Exec is 'sylo-desktop', not 'sh'");
  });
});

// `dpkg-deb --info` and `--contents` of the staging .deb as rust.sh packs it again.
const DEB_INFO = ` new Debian package, version 2.0.
 size 30000000 bytes: control archive=600 bytes.
     312 bytes,    11 lines      control
     229 bytes,     3 lines      md5sums
 Package: sylo-staging
 Version: 1.4.0~staging.57
 Architecture: amd64
 Installed-Size: 9000
 Maintainer: Sylo
 Priority: optional
 Depends: libwebkit2gtk-4.1-0, libgtk-3-0, libpam0g
 Description: Your Sylo on this computer
  (none)
`;
const DEB_CONTENTS = [
  "drwxr-xr-x root/root         0 2026-10-23 12:00 ./",
  "drwxr-xr-x root/root         0 2026-10-23 12:00 ./usr/",
  "drwxr-xr-x root/root         0 2026-10-23 12:00 ./usr/bin/",
  "-rwxr-xr-x root/root  30000000 2026-10-23 12:00 ./usr/bin/sylo-desktop-staging",
  "drwxr-xr-x root/root         0 2026-10-23 12:00 ./usr/share/",
  "drwxr-xr-x root/root         0 2026-10-23 12:00 ./usr/share/applications/",
  "-rw-r--r-- root/root       200 2026-10-23 12:00 ./usr/share/applications/im.sylo.desktop.staging.desktop",
  "drwxr-xr-x root/root         0 2026-10-23 12:00 ./usr/share/icons/",
  "drwxr-xr-x root/root         0 2026-10-23 12:00 ./usr/share/icons/hicolor/",
  "drwxr-xr-x root/root         0 2026-10-23 12:00 ./usr/share/icons/hicolor/256x256/",
  "drwxr-xr-x root/root         0 2026-10-23 12:00 ./usr/share/icons/hicolor/256x256/apps/",
  "-rw-r--r-- root/root    126666 2026-10-23 12:00 ./usr/share/icons/hicolor/256x256/apps/sylo-desktop-staging.png",
  "",
].join("\n");

describe("deb", () => {
  function deb(info = DEB_INFO, contents = DEB_CONTENTS): Run {
    const icon = join(ROOT, DESKTOP, "icons/staging/icon.png");
    return run(
      "deb",
      write("info.txt", info),
      write("contents.txt", contents),
      "sylo-staging",
      "1.4.0~staging.57",
      "im.sylo.desktop.staging",
      "sylo-desktop-staging",
      icon,
    );
  }

  it("passes the .deb's fields and exactly its files", () => {
    const result = deb();
    expect(result.stdout).toBe("");
    expect(result.status).toBe(0);
  });

  it("passes production's .deb, `sylo`, and holds it to replacing nothing too", () => {
    const production = (text: string) => text.replaceAll("sylo-desktop-staging", "sylo-desktop").replaceAll("im.sylo.desktop.staging", "im.sylo.desktop");
    const info = production(DEB_INFO).replace("Package: sylo-staging", "Package: sylo").replace("1.4.0~staging.57", "1.4.0");
    const check = (text: string): Run =>
      run(
        "deb",
        write("info.txt", text),
        write("contents.txt", production(DEB_CONTENTS)),
        "sylo",
        "1.4.0",
        "im.sylo.desktop",
        "sylo-desktop",
        join(ROOT, DESKTOP, "icons/icon.png"),
      );
    const passed = check(info);
    expect(passed.stdout).toBe("");
    expect(passed.status).toBe(0);
    expect(check(info.replace(" Priority: optional\n", " Priority: optional\n Replaces: sylo-staging\n")).stdout).toContain(
      "the .deb's Replaces is 'sylo-staging', not None",
    );
  });

  it.for([
    [
      "the tray's library among its dependencies",
      DEB_INFO.replace("libgtk-3-0, libpam0g", "libgtk-3-0, libpam0g, libayatana-appindicator3-1"),
      DEB_CONTENTS,
      "the .deb's Depends is",
    ],
    [
      "a maintainer script",
      DEB_INFO.replace("md5sums\n", "md5sums\n      90 bytes,     4 lines   *  postinst             #!/bin/sh\n"),
      DEB_CONTENTS,
      "not control and md5sums alone",
    ],
    ["Tauri's version", DEB_INFO.replace("1.4.0~staging.57", "1.4.0-staging.57"), DEB_CONTENTS, "the .deb's Version is '1.4.0-staging.57'"],
    [
      "a package that says it replaces production's",
      DEB_INFO.replace(" Priority: optional\n", " Priority: optional\n Replaces: sylo\n"),
      DEB_CONTENTS,
      "the .deb's Replaces is 'sylo', not None",
    ],
    [
      "a file outside its list",
      DEB_INFO,
      `${DEB_CONTENTS}-rw-r--r-- root/root 10 2026-10-23 12:00 ./etc/cron.d/sylo\n`,
      "installs ./etc/cron.d/sylo, which it mustn't",
    ],
    ["a file anyone may change", DEB_INFO, DEB_CONTENTS.replace("-rw-r--r-- root/root       200", "-rw-rw-rw- root/root       200"), "writable by anyone"],
    [
      "a file the builder owns",
      DEB_INFO,
      DEB_CONTENTS.replace("-rwxr-xr-x root/root  30000000", "-rwxr-xr-x runner/runner  30000000"),
      "owned by runner/runner",
    ],
    [
      "Tauri's menu entry name",
      DEB_INFO,
      DEB_CONTENTS.replace("im.sylo.desktop.staging.desktop", "Sylo-Staging.desktop"),
      "doesn't install ./usr/share/applications/im.sylo.desktop.staging.desktop",
    ],
  ])("refuses %s", ([, info = "", contents = "", message = ""]) => {
    const result = deb(info, contents);
    expect(result.stdout).toContain(message);
    expect(result.status).toBe(1);
  });
});

// What --appimage-extract unpacks of the staging AppImage, the parts the check reads.
// The folder the AppRun hook points GStreamer at, as the hook writes it (a shell variable, not a template).
const gstreamerDir = `\${APPDIR}/usr/lib/gstreamer-1.0`;
const scannerPath = `\${APPDIR}/usr/lib/gstreamer1.0/gstreamer-1.0/gst-plugin-scanner`;
const scannerLine = `export GST_PLUGIN_SCANNER_1_0="${scannerPath}"`;
// linuxdeploy-plugin-gstreamer.sh's hook, as linuxdeploy installs it (it names the PTP helper whether or not one is deployed).
const gstreamerHook = [
  "#! /bin/bash",
  "",
  'export GST_REGISTRY_REUSE_PLUGIN_SCANNER="no"',
  `export GST_PLUGIN_SYSTEM_PATH_1_0="${gstreamerDir}"`,
  `export GST_PLUGIN_PATH_1_0="${gstreamerDir}"`,
  "",
  scannerLine,
  `export GST_PTP_HELPER_1_0="\${APPDIR}/usr/lib/gstreamer1.0/gstreamer-1.0/gst-ptp-helper"`,
  "",
].join("\n");
const gstreamerSource = 'source "$this_dir"/apprun-hooks/"linuxdeploy-plugin-gstreamer.sh"';
const gtkSource = 'source "$this_dir"/apprun-hooks/"linuxdeploy-plugin-gtk.sh"';

// linuxdeploy's AppRun: a script with one line per hook it found, then the app's own AppRun.wrapped.
function appRun(...sources: string[]): string {
  return [
    "#! /usr/bin/env bash",
    "",
    "# autogenerated by linuxdeploy",
    "",
    "# make sure errors in sourced scripts will cause this script to stop",
    "set -e",
    "",
    'this_dir="$(readlink -f "$(dirname "$0")")"',
    "",
    ...sources,
    "",
    'exec "$this_dir"/AppRun.wrapped "$@"',
    "",
  ].join("\n");
}

// The plugins of Ubuntu's packages and the AAC decoder of -bad: the ones the check names, and enough more to be over the 80 it requires.
const GSTREAMER_PLUGINS = [
  "app",
  "autodetect",
  "playback",
  "coreelements",
  "pulseaudio",
  "typefindfunctions",
  "audioconvert",
  "faad",
  ...Array.from({ length: 80 }, (_, index) => `more${index}`),
];

function appImageTree(): string {
  const root = join(dir, "squashfs-root");
  for (const file of [
    "AppRun.wrapped",
    "usr/bin/sylo-desktop-staging",
    "usr/lib/x86_64-linux-gnu/webkit2gtk-4.1/WebKitNetworkProcess",
    "usr/lib/x86_64-linux-gnu/webkit2gtk-4.1/WebKitWebProcess",
  ]) {
    chmodSync(write(`squashfs-root/${file}`, "\x7fELF"), 0o755);
  }
  chmodSync(write("squashfs-root/AppRun", appRun(gstreamerSource, gtkSource)), 0o755);
  write("squashfs-root/usr/lib/libwebkit2gtk-4.1.so.0", "\x7fELF");
  write("squashfs-root/usr/lib/libgstreamer-1.0.so.0", "\x7fELF");
  write("squashfs-root/usr/lib/libfaad.so.2", "\x7fELF");
  for (const plugin of GSTREAMER_PLUGINS) {
    write(`squashfs-root/usr/lib/gstreamer-1.0/libgst${plugin}.so`, "\x7fELF");
  }
  chmodSync(write("squashfs-root/usr/lib/gstreamer1.0/gstreamer-1.0/gst-plugin-scanner", "\x7fELF"), 0o755);
  write("squashfs-root/apprun-hooks/linuxdeploy-plugin-gstreamer.sh", gstreamerHook);
  write("squashfs-root/Sylo Staging.png", "png");
  write("squashfs-root/sylo-desktop-staging.png", "png");
  write("squashfs-root/apprun-hooks/linuxdeploy-plugin-gtk.sh", 'export GTK_DATA_PREFIX="$APPDIR"\n');
  write(
    "squashfs-root/usr/share/applications/Sylo Staging.desktop",
    "[Desktop Entry]\nExec=sylo-desktop-staging\nIcon=sylo-desktop-staging\nName=Sylo Staging\nTerminal=false\nType=Application\n",
  );
  symlinkSync("Sylo Staging.png", join(root, ".DirIcon"));
  symlinkSync("usr/share/applications/Sylo Staging.desktop", join(root, "Sylo Staging.desktop"));
  return root;
}

describe("appimage", () => {
  const check = (root: string): Run => run("appimage", root, "Sylo Staging", "sylo-desktop-staging");

  it("passes an AppImage that holds the app, the web view's processes and its menu entry", ({ skip }) => {
    skip(process.platform === "win32", "the AppImage's links need a system that makes them");
    const result = check(appImageTree());
    expect(result.stdout).toBe("");
    expect(result.status).toBe(0);
  });

  it("refuses one missing the web view's process, or with a link leaving it", ({ skip }) => {
    skip(process.platform === "win32", "the AppImage's links need a system that makes them");
    const root = appImageTree();
    rmSync(join(root, "usr/lib/x86_64-linux-gnu/webkit2gtk-4.1/WebKitWebProcess"));
    symlinkSync("/etc/passwd", join(root, "usr/lib/libz.so.1"));
    const result = check(root);
    expect(result.stdout).toContain("holds no usr/lib/x86_64-linux-gnu/webkit2gtk-4.1/WebKitWebProcess to run");
    expect(result.stdout).toContain("usr/lib/libz.so.1 links outside the AppImage, to /etc/passwd");
    expect(result.status).toBe(1);
  });

  it("refuses one without GStreamer's plugins, or whose hook doesn't point at them", ({ skip }) => {
    skip(process.platform === "win32", "the AppImage's links need a system that makes them");
    const root = appImageTree();
    rmSync(join(root, "usr/lib/gstreamer-1.0/libgstapp.so"));
    rmSync(join(root, "usr/lib/gstreamer-1.0/libgstpulseaudio.so"));
    rmSync(join(root, "usr/lib/gstreamer-1.0/libgstfaad.so"));
    rmSync(join(root, "usr/lib/libfaad.so.2"));
    write("squashfs-root/AppRun", "#!/bin/sh\nexec $APPDIR/AppRun.wrapped\n");
    write("squashfs-root/apprun-hooks/linuxdeploy-plugin-gstreamer.sh", `export GST_PLUGIN_PATH_1_0="${gstreamerDir}"\n`);
    const result = check(root);
    expect(result.stdout).toContain("the AppImage holds no usr/lib/gstreamer-1.0/libgstapp.so, so the web view finds no GStreamer plugins");
    expect(result.stdout).toContain("the AppImage holds no usr/lib/gstreamer-1.0/libgstpulseaudio.so, so the web view finds no GStreamer plugins");
    expect(result.stdout).toContain("the AppImage holds no usr/lib/gstreamer-1.0/libgstfaad.so, so the web view finds no GStreamer plugins");
    expect(result.stdout).toContain("the AppImage holds no usr/lib/libfaad.so.2, so the web view finds no GStreamer plugins");
    expect(result.stdout).toContain("AppRun doesn't source apprun-hooks/linuxdeploy-plugin-gstreamer.sh");
    expect(result.stdout).toContain(`apprun-hooks/linuxdeploy-plugin-gstreamer.sh doesn't hold export GST_PLUGIN_SYSTEM_PATH_1_0="${gstreamerDir}"`);
    expect(result.stdout).toContain(`apprun-hooks/linuxdeploy-plugin-gstreamer.sh doesn't hold ${scannerLine}`);
    expect(result.status).toBe(1);
  });

  it("refuses an AppRun that sources only the GTK hook, or has the GStreamer line commented out or changed", ({ skip }) => {
    skip(process.platform === "win32", "the AppImage's links need a system that makes them");
    const message = "AppRun doesn't source apprun-hooks/linuxdeploy-plugin-gstreamer.sh";
    for (const text of [
      appRun(gtkSource),
      appRun(`# ${gstreamerSource}`, gtkSource),
      appRun(gstreamerSource.replace("this_dir", "other_dir"), gtkSource),
      // The words of the check in a line that doesn't run the hook.
      appRun(`echo ${gstreamerSource}`, gtkSource),
      appRun('for hook in "$this_dir"/apprun-hooks/*.sh; do source "$hook"; done'),
    ]) {
      const root = appImageTree();
      write("squashfs-root/AppRun", text);
      const result = check(root);
      expect(result.stdout, text).toContain(message);
      expect(result.status).toBe(1);
      rmSync(root, { recursive: true });
    }
    // Both hooks, in either order, and the one alone, are fine.
    for (const text of [appRun(gtkSource, gstreamerSource), appRun(gstreamerSource)]) {
      const root = appImageTree();
      write("squashfs-root/AppRun", text);
      expect(check(root).status).toBe(0);
      rmSync(root, { recursive: true });
    }
  });

  it("refuses a hook whose plugin scanner isn't the bundled one", ({ skip }) => {
    skip(process.platform === "win32", "the AppImage's links need a system that makes them");
    for (const hook of [
      gstreamerHook.replace(scannerLine, ""),
      gstreamerHook.replace(scannerLine, 'export GST_PLUGIN_SCANNER_1_0="/usr/lib/x86_64-linux-gnu/gstreamer1.0/gstreamer-1.0/gst-plugin-scanner"'),
      gstreamerHook.replace(scannerLine, `# ${scannerLine}`),
    ]) {
      const root = appImageTree();
      write("squashfs-root/apprun-hooks/linuxdeploy-plugin-gstreamer.sh", hook);
      const result = check(root);
      expect(result.stdout, hook).toContain(`apprun-hooks/linuxdeploy-plugin-gstreamer.sh doesn't hold ${scannerLine}`);
      expect(result.status).toBe(1);
      rmSync(root, { recursive: true });
    }
  });

  it("refuses helpers beside the scanner, no scanner at all, or too few plugins", ({ skip }) => {
    skip(process.platform === "win32", "the AppImage's links need a system that makes them");
    const helpers = "usr/lib/gstreamer1.0/gstreamer-1.0";
    const withHelper = appImageTree();
    chmodSync(write(`squashfs-root/${helpers}/gst-ptp-helper`, "\x7fELF"), 0o755);
    let result = check(withHelper);
    expect(result.stdout).toContain(`${helpers}/ holds gst-plugin-scanner, gst-ptp-helper, not gst-plugin-scanner alone`);
    expect(result.stdout).toContain(`${helpers}/gst-ptp-helper is in the AppImage, which carries no gst-ptp-helper`);
    expect(result.status).toBe(1);
    rmSync(withHelper, { recursive: true });

    const without = appImageTree();
    rmSync(join(without, helpers, "gst-plugin-scanner"));
    result = check(without);
    expect(result.stdout).toContain(`${helpers}/ holds nothing, not gst-plugin-scanner alone`);
    expect(result.status).toBe(1);
    rmSync(without, { recursive: true });

    const few = appImageTree();
    for (const plugin of GSTREAMER_PLUGINS.slice(8, 60)) {
      rmSync(join(few, `usr/lib/gstreamer-1.0/libgst${plugin}.so`));
    }
    result = check(few);
    expect(result.stdout).toContain("usr/lib/gstreamer-1.0/ holds 36 libgst*.so plugins, not at least 80");
    expect(result.status).toBe(1);
  });

  it("does not count a setgid directory, only a file, as one that runs as its group", ({ skip }) => {
    skip(process.platform === "win32", "a setgid bit needs a system that has one");
    const root = appImageTree();
    mkdirSync(join(root, "usr/share/shared"));
    chmodSync(join(root, "usr/share/shared"), 0o2775);
    const result = check(root);
    expect(result.stdout).toBe("");
    expect(result.status).toBe(0);
  });

  it("refuses a file that runs as its owner or group, and a PTP helper anywhere", ({ skip }) => {
    skip(process.platform === "win32", "a setuid bit needs a system that has one");
    const root = appImageTree();
    chmodSync(join(root, "usr/bin/sylo-desktop-staging"), 0o4755);
    chmodSync(join(root, "usr/lib/x86_64-linux-gnu/webkit2gtk-4.1/WebKitNetworkProcess"), 0o2755);
    chmodSync(write("squashfs-root/usr/libexec/gst-ptp-helper", "\x7fELF"), 0o755);
    const result = check(root);
    expect(result.stdout).toContain("usr/bin/sylo-desktop-staging runs as its owner or group (setuid or setgid)");
    expect(result.stdout).toContain("usr/lib/x86_64-linux-gnu/webkit2gtk-4.1/WebKitNetworkProcess runs as its owner or group (setuid or setgid)");
    expect(result.stdout).toContain("usr/libexec/gst-ptp-helper is in the AppImage, which carries no gst-ptp-helper");
    expect(result.status).toBe(1);
  });
});

// The start of a 64-bit x86-64 ELF program with these program header types; a dynamic one (2) points at a dynamic section of these tags.
function elf(types: readonly number[], dynamicTags: readonly number[] = []): Uint8Array {
  const sectionAt = 64 + 56 * types.length;
  const data = new Uint8Array(sectionAt + 16 * dynamicTags.length);
  const view = new DataView(data.buffer);
  data.set([0x7f, 0x45, 0x4c, 0x46, 2, 1, 1]);
  view.setUint16(18, 62, true);
  // The program headers' offset, a 64-bit field whose high half stays 0.
  view.setUint32(32, 64, true);
  view.setUint16(54, 56, true);
  view.setUint16(56, types.length, true);
  for (const [index, type] of types.entries()) {
    view.setUint32(64 + 56 * index, type, true);
    if (type === 2) {
      view.setUint32(64 + 56 * index + 8, sectionAt, true);
      view.setUint32(64 + 56 * index + 32, 16 * dynamicTags.length, true);
    }
  }
  for (const [index, tag] of dynamicTags.entries()) {
    view.setUint32(sectionAt + 16 * index, tag, true);
  }
  return data;
}

describe("elf-static", () => {
  it("passes a static runtime, a static position-independent one among them, as the type-2 runtime is", () => {
    expect(run("elf-static", write("static.AppImage", elf([1, 1, 4]))).status).toBe(0);
    // The pinned runtime 20251108's own: a dynamic section to relocate itself (RELA, RELASZ, FLAGS_1 …), no interpreter, no library.
    expect(run("elf-static", write("pie.AppImage", elf([1, 1, 2, 4, 7], [12, 13, 25, 27, 5, 6, 10, 11, 7, 8, 9, 30, 0x6ffffffb, 0]))).status).toBe(0);
  });

  it("refuses a runtime with an interpreter or a library to load, which would need libfuse2, and anything but ELF", () => {
    const interpreted = run("elf-static", write("dynamic.AppImage", elf([6, 3, 1, 2], [1, 5, 0])));
    expect(interpreted.stdout).toContain("it names an interpreter (PT_INTERP)");
    expect(interpreted.stdout).toContain("its dynamic section needs 1 shared libraries (DT_NEEDED)");
    expect(interpreted.status).toBe(1);
    expect(run("elf-static", write("needs.AppImage", elf([1, 2], [1, 1, 0]))).stdout).toContain("needs 2 shared libraries");
    expect(run("elf-static", write("script.AppImage", "#!/bin/sh\n")).status).toBe(1);
  });
});

describe("dmg", () => {
  /** What the mounted DMG holds: the app, the link, and the window's two hidden files as dmg-layout writes them for this volume. */
  function mounted(volume: string): void {
    write("mount/Sylo Staging.app/Contents/Info.plist", INFO);
    symlinkSync("/Applications", join(dir, "mount/Applications"));
    write("mount/.background/background.png", readFileSync(join(ROOT, "apps/desktop/src-tauri/macos/dmg/background.png")));
    expect(run("dmg-layout", join(dir, "mount"), volume, "Sylo Staging").status).toBe(0);
  }

  it("passes the app and the link to /Applications with the window's layout behind them, and refuses anything more", ({ skip }) => {
    skip(process.platform === "win32", "the DMG's link needs a system that makes them");
    mounted("Sylo Staging");
    const passed = run("dmg", join(dir, "mount"), "Sylo Staging", "Sylo Staging");
    expect(passed.stderr).toContain("in a window of 660 x 400 with its picture");
    expect(passed.status).toBe(0);
    write("mount/.background.png", "png");
    expect(run("dmg", join(dir, "mount"), "Sylo Staging", "Sylo Staging").stdout).toContain(
      "the DMG hides .DS_Store, .background, .background.png, not .DS_Store and .background",
    );
    rmSync(join(dir, "mount/.background.png"));
    write("mount/README.txt", "x");
    expect(run("dmg", join(dir, "mount"), "Sylo Staging", "Sylo Staging").stdout).toContain("the DMG holds Applications, README.txt, Sylo Staging.app");
  });

  it("refuses a layout of another volume, a layout missing, or one that isn't a file", ({ skip }) => {
    skip(process.platform === "win32", "the DMG's link needs a system that makes them");
    mounted("Sylo");
    expect(run("dmg", join(dir, "mount"), "Sylo Staging", "Sylo Staging").stdout).toContain("the picture's alias doesn't name the volume");
    rmSync(join(dir, "mount/.DS_Store"));
    expect(run("dmg", join(dir, "mount"), "Sylo Staging", "Sylo Staging").stdout).toContain("the DMG hides .background, not .DS_Store and .background");
    mkdirSync(join(dir, "mount/.DS_Store"));
    expect(run("dmg", join(dir, "mount"), "Sylo Staging", "Sylo Staging").stdout).toContain(".DS_Store isn't a file");
  });
});

// A .tar.gz written by Python's tarfile, of these members (a name ending in / a folder), with these pax headers on the executable.
function tarOf(name: string, members: readonly string[], pax: Readonly<Record<string, string>> = {}): string {
  const path = join(dir, name);
  const script = `import io, json, sys, tarfile
members, pax = json.loads(sys.argv[2]), json.loads(sys.argv[3])
with tarfile.open(sys.argv[1], "w:gz", format=tarfile.PAX_FORMAT) as tar:
  for member in members:
    info = tarfile.TarInfo(member.rstrip("/"))
    if member.endswith("/"):
      info.type, info.mode = tarfile.DIRTYPE, 0o755
      tar.addfile(info)
    else:
      info.mode, info.size = (0o755 if member.endswith("/sylo-desktop") else 0o644), 1
      if member.endswith("/sylo-desktop"): info.pax_headers = pax
      tar.addfile(info, io.BytesIO(b"x"))
`;
  execFileSync("python3", ["-I", "-c", script, path, JSON.stringify(members), JSON.stringify(pax)]);
  return path;
}

describe("tarball", () => {
  const App = ["Sylo.app/", "Sylo.app/Contents/", "Sylo.app/Contents/Info.plist", "Sylo.app/Contents/MacOS/", "Sylo.app/Contents/MacOS/sylo-desktop"];

  it("passes the bundle alone", () => {
    expect(run("tarball", tarOf("ok.tar.gz", App), "Sylo").status).toBe(0);
  });

  it("refuses AppleDouble files, extended attributes and what lies outside the bundle", () => {
    expect(run("tarball", tarOf("double.tar.gz", [...App, "Sylo.app/Contents/._Info.plist"]), "Sylo").stdout).toContain("is an AppleDouble file");
    expect(run("tarball", tarOf("xattr.tar.gz", App, { "LIBARCHIVE.xattr.com.apple.provenance": "AQ" }), "Sylo").stdout).toContain(
      "carries extended attributes",
    );
    expect(run("tarball", tarOf("outside.tar.gz", [...App, "other.txt"]), "Sylo").stdout).toContain("other.txt is outside Sylo.app/");
    expect(run("tarball", tarOf("staging.tar.gz", App), "Sylo Staging").status).toBe(1);
  });
});

describe("tree-paths", () => {
  it("refuses any file of an unpacked installer that names a build folder", () => {
    write("tree/usr/lib/loaders.cache", '"/home/runner/work/sylo/apps/desktop/src-tauri/target/release/bundle/appimage/Sylo.AppDir/usr/lib/x.so"');
    write("tree/usr/share/ok", "nothing of the machine");
    const result = run("tree-paths", join(dir, "tree"), "/home/runner/work/sylo");
    expect(nonEmptyLines(result.stdout)).toEqual([`usr/lib/loaders.cache holds 1 paths under /home/runner/work/sylo/`]);
    expect(result.status).toBe(1);
  });
});

describe("rust.sh desktop channels", { timeout: 30_000 }, () => {
  it("prints a channel's version strings, and refuses a mode's options it doesn't take", ({ skip }) => {
    needsUnameStandIn(skip);
    const root = copy();
    const printed = rustSh(root, ["version", "--channel", "staging", "--run", "57"]);
    expect(nonEmptyLines(printed.stdout)).toContain("windows=0.0.0.57");
    expect(printed.status).toBe(0);
    expect(rustSh(root, ["version"]).stderr).toContain("desktop version needs --channel staging or --channel production");
    expect(rustSh(root, ["build", "--channel", "staging"]).stderr).toContain("desktop build needs --run <n>");
    expect(rustSh(root, ["bundle", "--target", "x86_64-apple-darwin"]).stderr).toContain("desktop bundle takes no option --target");
    expect(rustSh(root, ["build", "--target", "armv7-linux-androideabi"]).stderr).toContain("no target named 'armv7-linux-androideabi'");
  });

  it("bundles a staging build as Sylo Staging.app, its Info.plist stamped and its icon the channel's", ({ skip }) => {
    needsUnameStandIn(skip);
    const root = copy();
    passGates(root);
    buildApp(STAGING_AS);
    // The icon is the staging channel's own .icns, copied as it is.
    writeFileSync(join(root, DESKTOP, "icons/staging/icon.icns"), "the staging icns\n");
    const result = rustSh(root, ["bundle", "--channel", "staging", "--run", "57"]);
    expect(result.stderr).toContain(`the app is in ${DESKTOP}/target/release/Sylo Staging.app, signed ad hoc`);
    expect(result.status).toBe(0);
    const info = readFileSync(join(root, DESKTOP, "target/release/Sylo Staging.app/Contents/Info.plist"), "utf8");
    expect(info).toContain("<string>im.sylo.desktop.staging</string>");
    expect(info).toContain("<key>CFBundleName</key>\n\t<string>Sylo Staging</string>");
    expect(info).toContain("<key>CFBundleVersion</key>\n\t<string>57</string>");
    expect(readFileSync(join(root, DESKTOP, "target/release/Sylo Staging.app/Contents/Resources/Sylo.icns"), "utf8")).toBe("the staging icns\n");
  });

  it("bundles an owner's build as Sylo Jack.app, its own identity beside the app and every channel's, its icon the dev channel's", ({ skip }) => {
    needsUnameStandIn(skip);
    const root = copy();
    passGates(root);
    buildApp(OWNER_AS);
    writeFileSync(join(root, DESKTOP, "icons/dev/icon.icns"), "the dev icns\n");
    const result = rustSh(root, ["bundle", "--owner", "jack"], { SYLO_EDGE_URL: "wss://edge.jack.sylo.im/connect" });
    expect(result.stderr).toContain(`the app is in ${DESKTOP}/target/release/Sylo Jack.app, signed ad hoc`);
    expect(result.status).toBe(0);
    const info = readFileSync(join(root, DESKTOP, "target/release/Sylo Jack.app/Contents/Info.plist"), "utf8");
    expect(info).toContain("<string>im.sylo.desktop.jack</string>");
    expect(info).toContain("<string>Sylo Jack</string>");
    expect(readFileSync(join(root, DESKTOP, "target/release/Sylo Jack.app/Contents/Resources/Sylo.icns"), "utf8")).toBe("the dev icns\n");
    expect(existsSync(join(root, DESKTOP, BUNDLE))).toBe(false);
  });

  it("refuses an owner's build without its edge, one made for another owner, and a channel's options", ({ skip }) => {
    needsUnameStandIn(skip);
    const root = copy();
    passGates(root);
    buildApp();
    expect(rustSh(root, ["build", "--owner", "jack"]).stderr).toContain("an owner's build names its edge: set SYLO_EDGE_URL");
    expect(rustSh(root, ["build", "--owner", "jack", "--channel", "staging"]).stderr).toContain("an owner's build takes no --channel");
    expect(rustSh(root, ["bundle", "--owner", "Jack"], { SYLO_EDGE_URL: "wss://edge.jack.sylo.im/connect" }).stderr).toContain(
      "an owner is 2 to 21 lowercase letters and digits",
    );
    expect(rustSh(root, ["bundle", "--owner", "jack"], { SYLO_EDGE_URL: "wss://edge.jack.sylo.im/connect" }).stderr).toContain(
      "was built as channel=none, identifier=im.sylo.desktop, semver=0.0.0, not channel=none, identifier=im.sylo.desktop.jack",
    );
  });

  it("refuses to bundle a build made for another channel or run", ({ skip }) => {
    needsUnameStandIn(skip);
    const root = copy();
    passGates(root);
    buildApp();
    const result = rustSh(root, ["bundle", "--channel", "staging", "--run", "57"]);
    expect(result.stderr).toContain("was built as channel=none, identifier=im.sylo.desktop, semver=0.0.0, not channel=staging");
    expect(result.status).toBe(1);
    expect(existsSync(join(root, DESKTOP, "target/release/Sylo Staging.app"))).toBe(false);
  });

  it("joins the arm64 and x86_64 builds with --universal, and removes a bundle whose executable lacks one", ({ skip }) => {
    needsUnameStandIn(skip);
    const root = copy();
    passGates(root);
    buildApp(STAGING_AS, `repo/${DESKTOP}/target/aarch64-apple-darwin/release/sylo-desktop`);
    buildApp(STAGING_AS, `repo/${DESKTOP}/target/x86_64-apple-darwin/release/sylo-desktop`);
    const universal = rustSh(root, ["bundle", "--universal", "--channel", "staging", "--run", "57"], { ARCHS: "x86_64 arm64" });
    expect(universal.status).toBe(0);
    expect(calls().find((call) => call.startsWith("lipo -create"))).toBe(
      `lipo -create -output target/release/Sylo Staging.app/Contents/MacOS/sylo-desktop target/aarch64-apple-darwin/release/sylo-desktop target/x86_64-apple-darwin/release/sylo-desktop`,
    );
    const thin = rustSh(root, ["bundle", "--universal", "--channel", "staging", "--run", "57"], { ARCHS: "arm64" });
    expect(thin.stderr).toContain("the universal executable holds arm64, not arm64 x86_64");
    expect(thin.status).toBe(1);
    expect(existsSync(join(root, DESKTOP, "target/release/Sylo Staging.app"))).toBe(false);
  });

  it("makes a DMG of the app and the link to /Applications, checks it mounted, and always detaches it", ({ skip }) => {
    needsUnameStandIn(skip);
    const root = copy();
    passGates(root);
    buildApp(STAGING_AS);
    expect(rustSh(root, ["bundle", "--channel", "staging", "--run", "57"]).status).toBe(0);
    const made = rustSh(root, ["dmg", "--channel", "staging", "--run", "57"], { ARCHS: "x86_64 arm64" });
    expect(made.stderr).toContain(`the DMG is ${DESKTOP}/target/installers/Sylo-Staging_0.0.0-staging.57_universal.dmg`);
    expect(made.status).toBe(0);
    expect(
      calls()
        .filter((call) => call.startsWith("hdiutil "))
        .map((call) => call.split(" ")[1]),
    ).toEqual(["create", "verify", "attach", "detach"]);
    const extra = rustSh(root, ["dmg", "--channel", "staging", "--run", "57"], { DMG_EXTRA: ".background.png" });
    expect(extra.stdout).toContain("the DMG hides .DS_Store, .background, .background.png, not .DS_Store and .background");
    expect(extra.status).toBe(1);
    expect(calls().filter((call) => call.startsWith("hdiutil detach")).length).toBe(2);
    expect(existsSync(join(root, DESKTOP, "target/installers/Sylo-Staging_0.0.0-staging.57_aarch64.dmg"))).toBe(false);
    // A bundle of another run is refused before anything is made.
    expect(rustSh(root, ["dmg", "--channel", "staging", "--run", "58"]).stderr).toContain("isn't this build's");
  });

  it("tries hdiutil create again when it fails once, and says why when it never succeeds", ({ skip }) => {
    needsUnameStandIn(skip);
    const root = copy();
    passGates(root);
    buildApp(STAGING_AS);
    expect(rustSh(root, ["bundle", "--channel", "staging", "--run", "57"]).status).toBe(0);
    const options = ["dmg", "--channel", "staging", "--run", "57"];
    const creates = () => calls().filter((call) => call.startsWith("hdiutil create"));
    const once = rustSh(root, options, { DMG_CREATE_FAILS: "1", SYLO_DMG_RETRY_PAUSE: "0" });
    expect(once.stderr).toContain("hdiutil create failed (try 1 of 3):");
    expect(once.stderr).toContain("hdiutil: create failed - Resource busy");
    expect(once.stderr).toContain(`the DMG is ${DESKTOP}/target/installers/Sylo-Staging_0.0.0-staging.57_aarch64.dmg`);
    expect(once.status).toBe(0);
    expect(creates().length).toBe(2);
    rmSync(join(dir, "calls.log.creates"), { force: true });
    const never = rustSh(root, options, { DMG_CREATE_FAILS: "9", SYLO_DMG_RETRY_PAUSE: "0" });
    expect(never.stderr).toContain("hdiutil create failed (try 3 of 3):");
    expect(never.stderr).toContain("hdiutil: create failed - Resource busy");
    expect(never.stderr).toContain("error: hdiutil couldn't make");
    expect(never.stderr).toContain("after 3 tries");
    expect(never.status).toBe(1);
    expect(creates().length).toBe(5);
    expect(existsSync(join(root, DESKTOP, "target/installers/Sylo-Staging_0.0.0-staging.57_aarch64.dmg"))).toBe(false);
  });

  it("signs a Developer ID staging build with its Keychain group and the profile that grants it, and every other build with the plain entitlements and no profile", ({
    skip,
  }) => {
    needsUnameStandIn(skip);
    const root = copy();
    passGates(root);
    buildApp(STAGING_AS);
    const options = ["--channel", "staging", "--run", "57"];
    const app = join(root, DESKTOP, "target/release/Sylo Staging.app");
    const signedWith = () => readFileSync(join(app, "Contents/_CodeSignature/entitlements.plist"), "utf8");

    expect(rustSh(root, ["bundle", ...options], { SYLO_MAC_SIGNING_IDENTITY: DEVELOPER_ID_SHA }).status).toBe(0);
    expect(existsSync(join(app, "Contents/embedded.provisionprofile"))).toBe(true);
    expect(signedWith()).toContain("<string>ABCDE12345.im.sylo.desktop.staging</string>");
    expect(signedWith()).not.toContain("TEAM_ID");
    expect(calls().some((call) => /^codesign --force --sign \S+ --options runtime --timestamp --entitlements \S+Sylo\.staging\.entitlements /.test(call))).toBe(
      true,
    );
    // Staging's build is made from staging's files alone: its own profile embedded as it is, and nothing of production's read or named.
    expect(readFileSync(join(app, "Contents/embedded.provisionprofile"), "utf8")).toBe("stand-in\n");
    expect(calls().filter((call) => call.startsWith("plutil "))).toEqual([
      "plutil -lint macos/Info.plist macos/Sylo.entitlements macos/Sylo.staging.entitlements macos/Sylo.owner.entitlements macos/im.sylo.desktop.home.plist",
    ]);
    expect(calls().some((call) => /^openssl smime .* -in macos\/profiles\/im\.sylo\.desktop\.staging\.provisionprofile /.test(call))).toBe(true);
    expect(calls().join("\n")).not.toContain("production");

    // The profile the build embeds is the one it checks, and a build whose signature claims anything else is removed.
    const staging = join(root, DESKTOP, "macos/Sylo.staging.entitlements");
    writeFileSync(
      staging,
      readFileSync(staging, "utf8").replace(
        "<key>keychain-access-groups</key>",
        "<key>com.apple.security.get-task-allow</key><true/><key>keychain-access-groups</key>",
      ),
    );
    const refused = rustSh(root, ["bundle", ...options], { SYLO_MAC_SIGNING_IDENTITY: DEVELOPER_ID_SHA });
    expect(refused.status).toBe(1);
    expect(refused.stderr).toContain("error: failed: exactly the entitlements the app needs.");
    expect(existsSync(app)).toBe(false);
    writeFileSync(staging, readFileSync(join(ROOT, DESKTOP, "macos/Sylo.staging.entitlements"), "utf8"));

    // A signer its profile doesn't list is refused as well: the system would not let the app start.
    const unlisted = rustSh(root, ["bundle", ...options], { SYLO_MAC_SIGNING_IDENTITY: DEVELOPER_ID_SHA, SIGNER: "another certificate" });
    expect(unlisted.status).toBe(1);
    expect(existsSync(app)).toBe(false);

    // Ad hoc and a developer's own certificate claim no Keychain group and carry no profile: a restricted entitlement without one kills the app.
    for (const identity of [{}, { SYLO_MAC_SIGNING_IDENTITY: DEVELOPMENT_SHA }]) {
      expect(rustSh(root, ["bundle", ...options], identity).status).toBe(0);
      expect(existsSync(join(app, "Contents/embedded.provisionprofile"))).toBe(false);
      expect(signedWith()).not.toContain("keychain-access-groups");
    }
  });

  it("signs a Developer ID production build with production's own profile and Keychain group, and signs none when that profile is missing", ({ skip }) => {
    needsUnameStandIn(skip);
    const root = copy();
    passGates(root);
    buildApp(PRODUCTION_AS);
    const options = ["--channel", "production", "--run", "57"];
    const app = join(root, DESKTOP, "target/release/Sylo.app");
    const profile = "macos/profiles/im.sylo.desktop.provisionprofile";
    const signedWith = () => readFileSync(join(app, "Contents/_CodeSignature/entitlements.plist"), "utf8");
    const developerId = { SYLO_MAC_SIGNING_IDENTITY: DEVELOPER_ID_SHA };

    // Without its profile the app would keep no hardware key and take no Sylo in: the build stops before anything is assembled or signed.
    expect(readFileSync(join(root, DESKTOP, profile), "utf8")).toBe("stand-in production\n");
    rmSync(join(root, DESKTOP, profile));
    const missing = rustSh(root, ["bundle", ...options], developerId);
    expect(missing.status).toBe(1);
    expect(missing.stderr).toContain(`${DESKTOP}/${profile} is missing, so the production channel has no Developer ID build`);
    expect(missing.stderr).toContain("the App ID im.sylo.desktop,");
    expect(missing.stderr).toContain("Nothing was signed.");
    expect(calls().some((call) => call.startsWith("codesign --force"))).toBe(false);
    expect(existsSync(app)).toBe(false);

    // Staging's profile in its place is another app's, and signs nothing either.
    writeFileSync(join(root, DESKTOP, profile), "stand-in\n");
    const stagings = rustSh(root, ["bundle", ...options], developerId);
    expect(stagings.status).toBe(1);
    expect(stagings.stderr).toContain(`${profile} can't sign im.sylo.desktop with the Keychain group`);
    expect(calls().some((call) => call.startsWith("codesign --force"))).toBe(false);

    writeFileSync(join(root, DESKTOP, profile), "stand-in production\n");
    expect(rustSh(root, ["bundle", ...options], developerId).status).toBe(0);
    expect(readFileSync(join(app, "Contents/embedded.provisionprofile"), "utf8")).toBe("stand-in production\n");
    expect(signedWith()).toContain("<string>ABCDE12345.im.sylo.desktop</string>");
    expect(signedWith()).not.toContain("staging");
    expect(signedWith()).not.toContain("TEAM_ID");
    expect(
      calls().some((call) => /^codesign --force --sign \S+ --options runtime --timestamp --entitlements \S+Sylo\.production\.entitlements /.test(call)),
    ).toBe(true);
    expect(calls().some((call) => /^(?:openssl|codesign) .*(?:im\.sylo\.desktop\.staging\.provisionprofile|Sylo\.staging\.entitlements)/.test(call))).toBe(
      false,
    );

    // Ad hoc and a developer's own certificate need no profile, claim no Keychain group and carry none, as on staging.
    rmSync(join(root, DESKTOP, profile));
    for (const identity of [{}, { SYLO_MAC_SIGNING_IDENTITY: DEVELOPMENT_SHA }]) {
      expect(rustSh(root, ["bundle", ...options], identity).status).toBe(0);
      expect(existsSync(join(app, "Contents/embedded.provisionprofile"))).toBe(false);
      expect(signedWith()).not.toContain("keychain-access-groups");
    }
  });

  it("signs the DMG with a Developer ID identity, and notarize-dmg sends it to Apple, staples it and checks it as a download opens", ({ skip }) => {
    needsUnameStandIn(skip);
    const root = copy();
    passGates(root);
    buildApp(STAGING_AS);
    const options = ["--channel", "staging", "--run", "57"];
    const dmg = "target/installers/Sylo-Staging_0.0.0-staging.57_aarch64.dmg";
    expect(rustSh(root, ["bundle", ...options], { SYLO_MAC_SIGNING_IDENTITY: DEVELOPER_ID_SHA }).status).toBe(0);
    const made = rustSh(root, ["dmg", ...options], { SYLO_MAC_SIGNING_IDENTITY: DEVELOPER_ID_SHA });
    expect(made.stderr).toContain(`the DMG is ${DESKTOP}/${dmg}, signed with a Developer ID: tools/ci/rust.sh desktop notarize-dmg sends it to Apple`);
    expect(made.status).toBe(0);
    expect(calls()).toContain(`codesign --force --sign ${DEVELOPER_ID_SHA} --timestamp ${dmg}`);
    rmSync(join(dir, "calls.log"));
    const notarized = rustSh(root, ["notarize-dmg", ...options], { ...NOTARY_KEY, NOTARY_ANSWER: ACCEPTED });
    expect(notarized.stderr).toContain(`the DMG ${DESKTOP}/${dmg} is notarized and its ticket stapled`);
    expect(notarized.status).toBe(0);
    const after = calls();
    const submit = after.findIndex((call) => call.startsWith(`xcrun notarytool submit ${dmg} --key `));
    expect(submit).toBeGreaterThan(-1);
    expect(after.slice(submit + 2)).toEqual([
      `xcrun stapler staple ${dmg}`,
      `codesign --verify --strict --verbose=2 ${dmg}`,
      `xcrun stapler validate ${dmg}`,
      `spctl --assess --type open --context context:primary-signature -vv ${dmg}`,
    ]);
    expect(existsSync(readFileSync(join(dir, "key-path"), "utf8").trim())).toBe(false);
    // Gatekeeper takes it for anything else: the DMG goes.
    const refused = rustSh(root, ["notarize-dmg", ...options], { ...NOTARY_KEY, NOTARY_ANSWER: ACCEPTED, GATEKEEPER: "source=Unnotarized Developer ID" });
    expect(refused.stderr).toContain(`error: failed: Gatekeeper opens the DMG as notarized Developer ID. ${DESKTOP}/${dmg} was removed.`);
    expect(refused.status).toBe(1);
    expect(existsSync(join(root, DESKTOP, dmg))).toBe(false);
  });

  it("leaves a DMG unsigned for any identity but a Developer ID, and notarize-dmg refuses it before Apple sees it", ({ skip }) => {
    needsUnameStandIn(skip);
    const root = copy();
    passGates(root);
    buildApp(STAGING_AS);
    const options = ["--channel", "staging", "--run", "57"];
    expect(rustSh(root, ["bundle", ...options], { SYLO_MAC_SIGNING_IDENTITY: "Apple Development" }).status).toBe(0);
    const made = rustSh(root, ["dmg", ...options], { SYLO_MAC_SIGNING_IDENTITY: "Apple Development" });
    expect(made.stderr).toContain("the DMG isn't signed: only a Developer ID signs a DMG people download");
    expect(made.status).toBe(0);
    expect(calls().filter((call) => call.startsWith("codesign --force") && call.endsWith(".dmg"))).toEqual([]);
    rmSync(join(dir, "calls.log"));
    const refused = rustSh(root, ["notarize-dmg", ...options], { ...NOTARY_KEY, NOTARY_ANSWER: ACCEPTED });
    expect(refused.stderr).toContain("error: failed: the DMG's Developer ID signature, with a secure timestamp. Nothing was sent to Apple.");
    expect(refused.status).toBe(1);
    expect(calls().filter((call) => call.startsWith("xcrun "))).toEqual([]);
    expect(rustSh(root, ["notarize-dmg", ...options]).stderr).toContain("notarizing needs an App Store Connect team API key");
    expect(rustSh(root, ["notarize-dmg"], NOTARY_KEY).stderr).toContain("desktop notarize-dmg needs --channel staging or --channel production");
  });

  it("archives the bundle for the updater with no AppleDouble file", ({ skip }) => {
    needsUnameStandIn(skip);
    skip(!existsSync("/usr/bin/tar"), "no /usr/bin/tar here");
    const root = copy();
    passGates(root);
    buildApp(STAGING_AS);
    expect(rustSh(root, ["bundle", "--channel", "staging", "--run", "57"]).status).toBe(0);
    const result = rustSh(root, ["updater-tarball", "--channel", "staging", "--run", "57"]);
    expect(result.stderr).toContain(`the updater's archive is ${DESKTOP}/target/installers/Sylo-Staging_0.0.0-staging.57_aarch64.app.tar.gz`);
    expect(result.status).toBe(0);
  });

  it("refuses installers on macOS, whose installer is the DMG", ({ skip }) => {
    needsUnameStandIn(skip);
    const root = copy();
    expect(rustSh(root, ["installers", "--channel", "staging", "--run", "57"]).stderr).toContain("macOS's installer is the DMG");
  });

  it("takes Windows' sign command on Windows alone", ({ skip }) => {
    needsUnameStandIn(skip);
    const root = copy();
    passGates(root);
    buildApp(STAGING_AS);
    const result = rustSh(root, ["installers", "--channel", "staging", "--run", "57"], { SYLO_WIN_SIGN_CONFIG: write("sign.json", "{}") }, "Linux");
    expect(result.stderr).toContain("SYLO_WIN_SIGN_CONFIG signs Windows' installer, and this is linux");
    expect(result.status).toBe(1);
  });
});

// rust.sh desktop installers on Windows, with the bundler stood in: its tools pinned to fixtures the stand-in curl serves (from github.com, as
// the real pins are), and a stand-in tauri.js that records how it was run and writes what Tauri's NSIS bundler writes.
describe("rust.sh desktop installers", { timeout: 60_000 }, () => {
  const NsisZip = { "nsis-3.13/makensis.exe": "makensis", "nsis-3.13/NSIS.exe": "nsis" };
  const Served = { "nsis-3.13.zip": "", "nsis_tauri_utils.dll": "dll", "MicrosoftEdgeWebview2Setup.exe": "bootstrapper" };

  function sha256(path: string): string {
    return execFileSync("python3", ["-I", "-c", "import hashlib, sys; print(hashlib.sha256(open(sys.argv[1], 'rb').read()).hexdigest())", path], {
      encoding: "utf8",
    }).trim();
  }

  // A copy whose pins name the fixtures, a stand-in curl serving them (and failing, as the real one would, through the closed proxy), and
  // the stand-in bundler.
  function windowsCopy(bundler: string, serveBadly = false): string {
    const root = copy();
    const served = join(dir, "served");
    zipOf("served/nsis-3.13.zip", NsisZip);
    for (const [name, text] of Object.entries(Served)) {
      if (text !== "") {
        write(`served/${name}`, text);
      }
    }
    const pins = [
      `windows|NSIS|3.13|https://github.com/fixture/nsis-3.13.zip|${sha256(join(served, "nsis-3.13.zip"))}|NSIS|nsis-3.13`,
      `windows|nsis_tauri_utils|0.5.3|https://github.com/fixture/nsis_tauri_utils.dll|${sha256(join(served, "nsis_tauri_utils.dll"))}|NSIS/Plugins/x86-unicode/additional/nsis_tauri_utils.dll`,
      `windows|WebView2 bootstrapper|1|https://github.com/fixture/MicrosoftEdgeWebview2Setup.exe|${sha256(join(served, "MicrosoftEdgeWebview2Setup.exe"))}|MicrosoftEdgeWebview2Setup.exe`,
      ...PINS.filter((pin) => pin.startsWith("linux|")),
    ];
    if (serveBadly) {
      write("served/nsis_tauri_utils.dll", "tampered");
    }
    const script = join(root, "tools/ci/rust.sh");
    writeFileSync(
      script,
      readFileSync(script, "utf8").replace(
        /^readonly DESKTOP_BUNDLE_TOOLS=\(\n[\s\S]*?\n\)$/m,
        `readonly DESKTOP_BUNDLE_TOOLS=(\n${pins.map((pin) => `  "${pin}"`).join("\n")}\n)`,
      ),
    );
    chmodSync(
      write(
        "bin/curl",
        `#!/usr/bin/env bash
if [[ -n \${HTTPS_PROXY:-} ]]; then exit 7; fi
while (($# > 1)); do if [[ $1 == --output ]]; then out=$2; fi; shift; done
cp -- "${served}/\${1##*/}" "\${out}"
`,
      ),
      0o755,
    );
    chmodSync(write("bin/cygpath", `#!/usr/bin/env bash\nprintf '%s\\n' "\${*: -1}"\n`), 0o755);
    write(`repo/apps/desktop/node_modules/@tauri-apps/cli/tauri.js`, bundler);
    return root;
  }

  // What Tauri's bundler writes for the staging channel: the setup and the script it rendered, which includes our hooks and strings.
  const Bundler = `const fs = require("node:fs"), path = require("node:path");
const out = path.join(process.env.REPO, "${DESKTOP}", "target/release");
fs.writeFileSync(path.join(process.env.LOG_DIR, "bundler.json"), JSON.stringify({ args: process.argv.slice(2), proxy: process.env.HTTPS_PROXY ?? null, noProxy: process.env.NO_PROXY ?? null, config: JSON.parse(fs.readFileSync(process.argv[process.argv.indexOf("--config") + 1], "utf8")) }));
fs.mkdirSync(path.join(out, "bundle/nsis"), { recursive: true });
fs.mkdirSync(path.join(out, "nsis/x64"), { recursive: true });
fs.writeFileSync(path.join(out, "bundle/nsis/Sylo Staging_0.0.0-staging.57+57_x64-setup.exe"), 'MZ<requestedExecutionLevel level="asInvoker"/>');
fs.copyFileSync(process.env.NSI, path.join(out, "nsis/x64/installer.nsi"));
fs.copyFileSync(path.join(path.dirname(process.env.NSI), "utils.nsh"), path.join(out, "nsis/x64/utils.nsh"));
`;

  function installers(root: string, settings: Readonly<Record<string, string>> = {}): Run {
    const nsi = installerNsi((text) => text.replaceAll("1.4.0-staging.57+57", "0.0.0-staging.57+57").replaceAll("1.4.0.57", "0.0.0.57"));
    return rustSh(
      root,
      ["installers", "--channel", "staging", "--run", "57"],
      {
        LOCALAPPDATA: join(dir, "local"),
        REPO: root,
        LOG_DIR: dir,
        NSI: nsi,
        NO_PROXY: "github.com",
        ...settings,
      },
      "MINGW64_NT-10.0",
    );
  }

  it("seeds the pinned tools, runs the bundler with the network closed to it, checks the setup and keeps it", ({ skip }) => {
    needsUnameStandIn(skip);
    const root = windowsCopy(Bundler);
    passGates(root);
    buildApp(STAGING_AS, `repo/${DESKTOP}/target/release/sylo-desktop.exe`);
    const result = installers(root);
    expect(result.stderr).toContain(`the setup is ${DESKTOP}/target/installers/Sylo-Staging_0.0.0-staging.57_x64-setup.exe`);
    expect(result.status).toBe(0);
    expect(readFileSync(join(dir, "local/tauri/NSIS/Plugins/x86-unicode/additional/nsis_tauri_utils.dll"), "utf8")).toBe("dll");
    expect(readFileSync(join(dir, "local/tauri/NSIS/makensis.exe"), "utf8")).toBe("makensis");
    expect(existsSync(join(root, DESKTOP, "target/release/sylo-desktop-staging.exe"))).toBe(true);
    const bundler = JSON.parse(readFileSync(join(dir, "bundler.json"), "utf8"));
    expect(bundler.args.slice(0, 2)).toEqual(["bundle", "--bundles"]);
    expect(bundler.args).toContain("nsis");
    expect(bundler.proxy).toBe("http://127.0.0.1:9");
    expect(bundler.noProxy).toBeNull();
    expect(bundler.config).toEqual({ ...JSON.parse(STAGING_OVERLAY), version: "0.0.0-staging.57+57" });
    expect(bundler.config.productName).toBe("Sylo Staging");
  });

  it("refuses a tool whose download doesn't match its pin, and never runs the bundler", ({ skip }) => {
    needsUnameStandIn(skip);
    const root = windowsCopy(Bundler, true);
    passGates(root);
    buildApp(STAGING_AS, `repo/${DESKTOP}/target/release/sylo-desktop.exe`);
    const result = installers(root);
    expect(result.stderr).toContain("checksum mismatch: nsis_tauri_utils 0.5.3");
    expect(result.status).toBe(1);
    expect(existsSync(join(dir, "bundler.json"))).toBe(false);
  });

  it("refuses to bundle when the network isn't closed to the bundler", ({ skip }) => {
    needsUnameStandIn(skip);
    const root = windowsCopy(Bundler);
    passGates(root);
    buildApp(STAGING_AS, `repo/${DESKTOP}/target/release/sylo-desktop.exe`);
    // A curl that ignores the proxy, as a client that reached the network would.
    const served = readFileSync(join(dir, "bin/curl"), "utf8").replace(`if [[ -n \${HTTPS_PROXY:-} ]]; then exit 7; fi\n`, "");
    chmodSync(write("bin/curl", served), 0o755);
    const result = installers(root);
    expect(result.stderr).toContain("was reachable with the bundler's environment");
    expect(result.stderr).toContain("error: failed: the network is closed to the bundler. The bundler didn't run.");
    expect(existsSync(join(dir, "bundler.json"))).toBe(false);
  });

  it("keeps nothing from a bundler that changed a file the gates read, or a setup that asks for an administrator", ({ skip }) => {
    needsUnameStandIn(skip);
    const root = windowsCopy(`${Bundler}fs.appendFileSync(path.join(process.env.REPO, "${DESKTOP}", "Cargo.toml"), "# rewritten\\n");\n`);
    passGates(root);
    buildApp(STAGING_AS, `repo/${DESKTOP}/target/release/sylo-desktop.exe`);
    expect(installers(root).stderr).toContain("the bundler changed a file the crate gates read");
    const admin = windowsCopy(Bundler.replace('level="asInvoker"', 'level="requireAdministrator"'));
    passGates(admin);
    const result = installers(admin);
    expect(result.stderr).toContain("error: failed: the setup runs as the person who started it (asInvoker)");
    expect(existsSync(join(admin, DESKTOP, "target/installers/Sylo-Staging_0.0.0-staging.57_x64-setup.exe"))).toBe(false);
  });
});
