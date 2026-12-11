"""The checks tools/ci/rust.sh runs on crypto/ that read TOML, JSON or a built module. Standard library only; rust.sh runs it with
`python3 -I`, so it reads no environment variable and imports nothing from beside it.

  policy <store> <graph> <package>...  cargo-vet's policy holds every crate the shipped builds use to safe-to-deploy, and the store
                                       vets them only as crypto/README.md says
  accepted <store> <verdict> <graph>   and, by cargo-vet's own verdict, the exemptions they stand on are exactly the ones the store's
                                       accepted-exemptions.toml lists
  exemptions <verdict> <graph>         prints each of them that stands on an exemption, and fails if any does
  bypasses <store> <out>               writes the stores the release guard's own test must see it refuse
  acceptances <store> <out>            and the stores whose list of accepted exemptions isn't exact, which it must refuse too
  manifests <dir>                      prints every Cargo.toml under <dir>, for the gates' stamp
  linked <dir>                         prints the sources of every path crate outside the workspace at <dir> that it builds, for the stamp
  vet-metadata <metadata>              no manifest names a cargo-vet store or setting of its own
  build-scripts <metadata>             no member of the workspace has a build script
  toolchain <dir> [<active>]           <dir>/rust-toolchain.toml is in its pinned form, and rustup runs it (`rustup show active-toolchain`)
  workspace <dir> <located>            cargo's workspace is <dir> (`cargo locate-project --workspace --message-format plain`)
  lint-escapes <path>...               nothing in these sources or manifests switches off a Clippy ban, or hides code from Clippy
  clippy-config <dir>                  no Clippy configuration under <dir> but <dir>/clippy.toml
  clippy-bans <clippy.toml> <metadata> <messages> <package>=<example>...
                                       Clippy flagged every ban in these packages' examples, and nothing else
  paths <module> <prefix>...           a built module holds no path under these folders of the machine that built it
  app-paths <app> <prefix>...          nor does any file of the desktop app's bundle
  info-plist <plist> <tauri.conf.json> <Cargo.toml> [<overlay> <short> <build>]
                                       the bundle's Info.plist names tauri.conf.json's (or a channel overlay's) identifier and name, the
                                       crate's executable, the crate's version (or these), and no URL scheme
  info-stamp <template> <out> <identifier> <name> <short> <build>
                                       writes the bundle's Info.plist from its template with a channel's identity and versions
  home-agent-stamp <template> <out> <identifier>
                                       writes the bundle's background agent (Contents/Library/LaunchAgents) from its template for the
                                       build's identifier
  home-agent <app> <identifier>        the bundle holds that agent alone: the build's label, the app's own executable with --home, started
                                       again only after an unclean exit, and nothing else
  version <Cargo.toml> <channel> <run> prints a channel's version strings (design section 6)
  channel <tauri.conf.json> <Cargo.toml> <channel|none> <run> <system>
                                       prints a build's identity, versions, installer file stem and the config Tauri takes for it
  tools <system> <pin>...              prints the bundler tools pinned for windows or linux, refusing any pin short of a URL and SHA-256
  extract-zip <zip> <dest> <folder>    unpacks a zip's folder into dest, refusing what would land outside it
  nsis <installer.nsi> <english.nsh> <hooks.nsh> <identifier> <name> <version> <version with build>
                                       the installer script Tauri rendered installs per user, with our hooks and strings
  setup-exe <setup.exe>                the setup runs as the person who started it (asInvoker)
  deb-fix <root> <version> <identifier> <name>
                                       makes an unpacked .deb ours: its version, its dependencies, its menu entry's name
  desktop-entry <file> <name> <binary> a menu entry opens the app and registers no scheme
  deb <info> <contents> <package> <version> <identifier> <binary> <icon>
                                       the .deb's control fields and exactly its files, with no maintainer script
  appimage <root> <name> <binary>      what --appimage-extract unpacked holds the app and links nowhere outside it
  elf-static <AppImage>                the AppImage's runtime is a static x86-64 program
  dmg <mountpoint> <name> <volume>     the mounted DMG holds the app, a link to /Applications and the install window's two hidden files,
                                       whose layout is the one dmg-layout wrote
  dmg-layout <stage> <volume> <name>   writes the install window's .DS_Store into <stage>, whose .background/background.png is its picture
  tarball <tar.gz> <name>              the updater's archive holds the app alone, with no AppleDouble file
  tree-paths <dir> <prefix>...         no file under an unpacked installer holds a path under these folders
  entitlements <plist> <key>...        the app is signed with exactly these entitlements, each true
  profile <profile> <identifier> [development]
                                       the provisioning profile (what `security cms -D` printed) is a Developer ID one for this app identifier:
                                       its App ID and team match, it grants the Keychain group, and it hasn't expired
  stamp-entitlements <template> <profile> <identifier> <out> [development]
                                       writes a channel's entitlements into <out>: its template with TEAM_ID the profile's team
  channel-entitlements <plist> <profile> <identifier> <certificate> [development]
                                       a channel's app is signed with exactly apple-events, audio input, its application identifier, its team and its
                                       Keychain group, as the profile grants them, by a certificate (the DER file codesign extracted) that
                                       the profile lists, as the system refuses an app whose profile doesn't list its signer
  identity <identities> <wanted>       prints the kind and SHA-1 of the one Apple Development or Developer ID Application identity that
                                       <wanted> names, by SHA-1 or by (part of) its name
  signature <details> <kind>           the app's signature is of this kind (adhoc, development or developer-id) under the hardened runtime
  notary <result>                      prints the submission's id, and passes only if Apple accepted it

<store> is a supply-chain folder, <graph> what `cargo tree --prefix none --format {p}` printed for the shipped packages, <verdict> what
`cargo vet --output-format json` printed, <metadata> what `cargo metadata --format-version 1` printed, <messages> what
`cargo clippy --message-format json` printed, an entitlements <plist> what `codesign --display --entitlements - --xml` printed,
<identities> what `security find-identity -v -p codesigning` printed, <details> what `codesign --display --verbose=2` printed, and
<result> what `xcrun notarytool submit --wait --output-format json` printed. Each command prints what it found and exits 1 when anything
fails.
"""

import json
import os
import plistlib
import re
import shutil
import stat
import struct
import sys
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

if sys.version_info < (3, 11):
    sys.exit("rust_checks.py needs Python 3.11 or later, for tomllib")

import tomllib

SAFE_TO_DEPLOY = "safe-to-deploy"


def fail(message):
    sys.exit(f"rust_checks.py: {message}")


def load_toml(path):
    try:
        with open(path, "rb") as file:
            return tomllib.load(file)
    except (OSError, tomllib.TOMLDecodeError) as error:
        fail(f"{path}: {error}")


def load_plist(path):
    try:
        with open(path, "rb") as file:
            return plistlib.load(file)
    except (OSError, plistlib.InvalidFileException, ValueError) as error:
        fail(f"{path}: {error}")


def load_json(path):
    try:
        with open(path, encoding="utf-8") as file:
            return json.load(file)
    except (OSError, ValueError) as error:
        fail(f"{path}: {error}")


def json_lines(path):
    """cargo's --message-format json: one JSON object per line."""
    try:
        with open(path, encoding="utf-8") as file:
            return [json.loads(line) for line in file if line.strip()]
    except (OSError, ValueError) as error:
        fail(f"{path}: {error}")


def criteria_of(value):
    """cargo-vet takes one criterion or a list of them; anything else is None."""
    if isinstance(value, str):
        return [value]
    if isinstance(value, list) and all(isinstance(item, str) for item in value):
        return value
    return None


def tables(document, key, where):
    value = document.get(key, {})
    if not isinstance(value, dict) or not all(isinstance(entry, dict) for entry in value.values()):
        fail(f"{where}: [{key}] isn't a table of tables")
    return value


# One line of `cargo tree --prefix none --format {p}`: a name, its version, then what cargo adds in parentheses: the source of a crate not
# from crates.io (a path crate: ours), "proc-macro", or "*" for a crate already shown.
GRAPH_LINE = re.compile(r"(?P<name>[A-Za-z0-9_-]+) v(?P<version>[0-9A-Za-z.+-]+)(?P<rest>.*)")


def read_graph(path):
    """The crates in a graph as (name, version, ours): `ours` for a path crate, which cargo-vet doesn't vet."""
    crates = set()
    with open(path, encoding="utf-8") as file:
        for line in file:
            if not line.strip():
                continue
            match = GRAPH_LINE.fullmatch(line.strip())
            if match is None:
                fail(f"{path}: not a line of cargo tree's {{p}} format: {line.strip()!r}")
            rest = match["rest"].replace("(*)", "").replace("(proc-macro)", "").strip()
            crates.add((match["name"], match["version"], rest != ""))
    if not crates:
        fail(f"{path}: no crates")
    return crates


def policy(store, graph_path, packages):
    """cargo-vet requires of a crate the criteria its dependents' policies name, and a crate's own policy replaces what its dependents
    require of it, so every policy that touches a crate the shipped builds use must hold it to safe-to-deploy. A criterion that implies
    safe-to-deploy makes audits and exemptions under it count as safe-to-deploy ones. And the store may vet a crate only as
    crypto/README.md says (store_shape)."""
    config = load_toml(store / "config.toml")
    audits = load_toml(store / "audits.toml")
    imports = load_toml(store / "imports.lock")
    names = {name for name, _, _ in read_graph(graph_path)}
    problems = store_shape(config, audits, imports)
    policies = tables(config, "policy", "config.toml")
    for package in packages:
        if package not in names:
            problems.append(f"{package} isn't in the shipped graph")
        if not any(key.partition(":")[0] == package for key in policies):
            problems.append(f"config.toml has no [policy.{package}]: each shipped package names safe-to-deploy itself")
    for key, entry in policies.items():
        package = key.partition(":")[0]
        if package not in names:
            continue
        if "criteria" in entry:
            criteria = criteria_of(entry["criteria"])
            if criteria is None or SAFE_TO_DEPLOY not in criteria:
                problems.append(f"[policy.{key}] criteria = {entry['criteria']!r}: the shipped builds use {package}, so it needs {SAFE_TO_DEPLOY}")
        elif package in packages:
            problems.append(f"[policy.{key}] names no criteria: a shipped package names {SAFE_TO_DEPLOY} itself")
        dependencies = entry.get("dependency-criteria", {})
        if not isinstance(dependencies, dict):
            problems.append(f"[policy.{key}] dependency-criteria isn't a table")
            continue
        for dependency, value in dependencies.items():
            criteria = criteria_of(value)
            if dependency in names and (criteria is None or SAFE_TO_DEPLOY not in criteria):
                problems.append(f"[policy.{key}] dependency-criteria asks {value!r} of {dependency}, which the shipped builds use")
    for name, entry in tables(audits, "criteria", "audits.toml").items():
        implies = criteria_of(entry.get("implies", []))
        if name == SAFE_TO_DEPLOY or implies is None or SAFE_TO_DEPLOY in implies:
            problems.append(f"audits.toml: [criteria.{name}] stands in for {SAFE_TO_DEPLOY} (implies = {entry.get('implies')!r})")
    for problem in problems:
        print(problem)
    if problems:
        return 1
    print(f"cargo-vet's policy holds every crate the shipped builds use to {SAFE_TO_DEPLOY}, and the store vets only as crypto/README.md says", file=sys.stderr)
    return 0


# The audit sets crypto/README.md names, each by the one https URL it's published at. An import vets crates by whatever the set says, so a new
# one, another URL for one, or a key that changes what an import counts (criteria-map, exclude) is a reviewed change here, as a proc macro is in
# rust.sh. imports.lock holds what each set said, which the run against the published sets takes from these URLs again.
IMPORTS = {
    "bytecode-alliance": {"url": "https://raw.githubusercontent.com/bytecodealliance/wasmtime/main/supply-chain/audits.toml"},
    "google": {"url": "https://raw.githubusercontent.com/google/supply-chain/main/audits.toml"},
    "isrg": {"url": "https://raw.githubusercontent.com/divviup/libprio-rs/main/supply-chain/audits.toml"},
    "mozilla": {"url": "https://raw.githubusercontent.com/mozilla/supply-chain/main/audits.toml"},
    "zcash": {"url": "https://raw.githubusercontent.com/zcash/rust-ecosystem/main/supply-chain/audits.toml"},
}
# What each file of the store may hold. Each other key cargo-vet 0.10 reads vets a crate in a way crypto/README.md doesn't list:
# - config.toml's default-criteria, or its exemptions under their old name, unaudited;
# - audits.toml's wildcard-audits, which trust every release of a crates.io account as a trust entry does, under another name;
# - imports.lock's unpublished, which counts a crate version as audited when an earlier one is, under every criterion: a run against the
#   published sets keeps it, and none of our crates is unpublished;
# - a policy's audit-as-crates-io, which makes a member of this workspace a crate that audits vet.
CONFIG_KEYS = {"cargo-vet", "imports", "policy", "exemptions"}
POLICY_KEYS = {"criteria", "dependency-criteria", "dev-criteria", "notes"}
AUDITS_KEYS = {"criteria", "audits", "trusted"}
IMPORTS_LOCK_KEYS = {"publisher", "audits"}
# `cargo vet trust` ends a trust entry a year on, and cargo-vet refuses a wildcard audit ending later, but takes any end for a trust entry.
TRUST_DAYS = 366


def store_shape(config, audits, imports):
    problems = []
    for file, document, allowed in (("config.toml", config, CONFIG_KEYS), ("audits.toml", audits, AUDITS_KEYS), ("imports.lock", imports, IMPORTS_LOCK_KEYS)):
        for key in sorted(document.keys() - allowed):
            problems.append(f"{file}: {key} vets crates in a way crypto/README.md doesn't list; a new kind of entry is a reviewed change to rust_checks.py")
    imported = config.get("imports", {})
    if not isinstance(imported, dict):
        imported = {}
    for name in sorted(imported.keys() | IMPORTS.keys()):
        if imported.get(name) != IMPORTS.get(name):
            problems.append(
                f"[imports.{name}] = {json.dumps(imported.get(name))}: the audit sets imported are {', '.join(IMPORTS)}, each as rust_checks.py pins it"
            )
    locked = imports.get("audits", {})
    for name in sorted(locked.keys() - IMPORTS.keys() if isinstance(locked, dict) else []):
        problems.append(f"imports.lock holds audits from {name}, which isn't an audit set imported here")
    for key, entry in tables(config, "policy", "config.toml").items():
        for field in sorted(entry.keys() - POLICY_KEYS):
            problems.append(f"[policy.{key}] {field}: a policy here names criteria, dependency-criteria, dev-criteria and notes only")
    latest = date.today() + timedelta(days=TRUST_DAYS)
    for name, entries in tables_of_lists(audits, "trusted"):
        for entry in entries:
            start, end = iso_date(entry.get("start")), iso_date(entry.get("end"))
            if start is None or end is None or start > end or end > latest:
                problems.append(
                    f"[[trusted.{name}]] start = {entry.get('start')!r}, end = {entry.get('end')!r}:"
                    " a trust entry runs from a date to at most a year from today"
                )
    return problems


def iso_date(value):
    if not isinstance(value, str):
        return None
    try:
        return date.fromisoformat(value) if re.fullmatch(r"\d{4}-\d{2}-\d{2}", value) else None
    except ValueError:
        return None


def standing(verdict_path, graph_path):
    """cargo-vet lists a crate under vetted_with_exemptions when an exemption alone vets it, and under vetted_partially when audits vet it
    only from an exempted version; either way an exemption stands in for an audit. Returns the crates the shipped builds use, which of the
    two lists holds each one that isn't fully vetted, and every crate version the verdict names, the test-only ones included."""
    try:
        with open(verdict_path, encoding="utf-8") as file:
            verdict = json.load(file)
    except (OSError, ValueError) as error:
        fail(f"{verdict_path}: {error}")
    if not isinstance(verdict, dict) or verdict.get("conclusion") != "success":
        fail(f"{verdict_path}: cargo-vet's verdict isn't a success: {str(verdict)[:200]}")
    listed = {}
    for key in ("vetted_fully", "vetted_partially", "vetted_with_exemptions"):
        entries = verdict.get(key)
        if not isinstance(entries, list) or not all(
            isinstance(entry, dict) and isinstance(entry.get("name"), str) and isinstance(entry.get("version"), str) for entry in entries
        ):
            fail(f"{verdict_path}: {key} isn't a list of crates")
        for entry in entries:
            listed[(entry["name"], entry["version"])] = key
    shipped = {(name, version) for name, version, ours in read_graph(graph_path) if not ours}
    unnamed = sorted(shipped - listed.keys())
    if unnamed:
        fail(f"cargo-vet's verdict names none of {', '.join(f'{name} {version}' for name, version in unnamed)}, which the shipped builds use")
    return shipped, {crate: listed[crate] for crate in shipped if listed[crate] != "vetted_fully"}, set(listed)


def exemptions(verdict_path, graph_path):
    shipped, exempt, _ = standing(verdict_path, graph_path)
    for name, version in sorted(exempt):
        print(f"{name} {version} ({exempt[(name, version)]})")
    if exempt:
        print(f"{len(exempt)} crates the shipped builds use stand on an exemption in place of a {SAFE_TO_DEPLOY} audit", file=sys.stderr)
        return 1
    print(f"no crate the shipped builds use stands on an exemption ({len(shipped)} crates)", file=sys.stderr)
    return 0


# The exemptions a release may stand on, in a file beside the store's three: each entry names a crate version config.toml exempts, the
# criterion it is exempt under, why it is accepted without an audit, and when its audit is due. An entry whose exempted version doesn't
# ship itself also names, as `ships`, the shipped version audits vet from it.
ACCEPTED_FILE = "accepted-exemptions.toml"
ACCEPTED_KEYS = {"version", "criteria", "reason", "due"}
ACCEPTED_SHIPS = "ships"
ACCEPTED_DUE = "the security pass"


def accepted(store, verdict_path, graph_path):
    """A release ships on an exemption only when the list accepts it, and the list is exact. The exemptions a release stands on are, by
    crate name and version:
    - one of a version the shipped builds use, which cargo-vet's verdict says an exemption alone vets;
    - the base of a shipped version the verdict says audits vet only from an exempted one. The verdict names the shipped version and not
      its base, so the guard takes as bases the exemptions of that crate at versions the verdict doesn't name at all (no build uses them,
      so nothing else explains them), and holds each such shipped version to exactly one, as cargo-vet prunes any other: with none or
      several it fails rather than guess. Its entry names both versions.
    Each must be listed, at its version and criterion, and nothing else may be: not an entry that is no exemption, not one whose exemption
    an audit has since covered, not one of a version only the tests build. An exemption of such a version is none of the guard's."""
    shipped, exempt, named = standing(verdict_path, graph_path)
    config = {
        (name, entry.get("version")): entry.get("criteria")
        for name, entries in tables_of_lists(load_toml(store / "config.toml"), "exemptions")
        for entry in entries
    }
    problems = []
    # What must be listed: the exemption, and for a base the shipped version it stands for (None for a shipped version's own exemption).
    needed = {crate: None for crate, kind in exempt.items() if kind == "vetted_with_exemptions" and crate in config}
    for (name, version), kind in sorted(exempt.items()):
        if kind == "vetted_with_exemptions" and (name, version) not in config:
            problems.append(f"cargo-vet says an exemption vets {name} {version}, and config.toml holds none for that version")
        if kind != "vetted_partially":
            continue
        bases = sorted(base for crate, base in config if crate == name and (crate, base) not in named)
        if len(bases) == 1:
            needed[(name, bases[0])] = version
        elif bases:
            problems.append(
                f"{name} {version} (vetted_partially) stands on one exempted version, and config.toml exempts {len(bases)} of {name} that no build"
                f" uses ({', '.join(map(str, bases))}): `cargo vet prune` drops the ones it doesn't stand on"
            )
        else:
            problems.append(f"{name} {version} (vetted_partially) stands on an exemption the guard can't name: config.toml exempts no unused version of it")
    document = load_toml(store / ACCEPTED_FILE)
    problems += [f"{ACCEPTED_FILE}: {key}: the file holds [[accepted.<crate>]] entries only" for key in sorted(document.keys() - {"accepted"})]
    listed = {}
    for name, entries in tables_of_lists(document, "accepted"):
        for entry in entries:
            version = entry.get("version")
            where = f"{ACCEPTED_FILE}: [[accepted.{name}]] version = {version!r}"
            if entry.keys() - {ACCEPTED_SHIPS} != ACCEPTED_KEYS:
                problems.append(
                    f"{where} holds {', '.join(sorted(entry)) or 'nothing'}: each entry holds {', '.join(sorted(ACCEPTED_KEYS))}, and {ACCEPTED_SHIPS}"
                    " when its version doesn't ship itself"
                )
            if not isinstance(entry.get("reason"), str) or not entry["reason"].strip():
                problems.append(f"{where} gives no reason")
            if entry.get("due") != ACCEPTED_DUE:
                problems.append(f"{where} due = {entry.get('due')!r}: the audit of each is due at {ACCEPTED_DUE}")
            if entry.get("criteria") != SAFE_TO_DEPLOY:
                problems.append(f"{where} criteria = {entry.get('criteria')!r}: a shipped crate is exempt under {SAFE_TO_DEPLOY} and nothing else")
            if not isinstance(version, str) or (name, version) in listed:
                problems.append(f"{where}: each entry names one version, once")
                continue
            listed[(name, version)] = entry
    for (name, version), ships in sorted(needed.items()):
        entry = listed.get((name, version))
        stands = f"{name} {ships} ships on it" if ships is not None else "the shipped builds use it"
        if entry is None:
            problems.append(f"config.toml exempts {name} {version}, {stands}, and {ACCEPTED_FILE} doesn't list it")
            continue
        if config[(name, version)] != entry.get("criteria"):
            problems.append(
                f"config.toml exempts {name} {version} under {config[(name, version)]!r}, and {ACCEPTED_FILE} accepts it under {entry.get('criteria')!r}"
            )
        if entry.get(ACCEPTED_SHIPS) != ships:
            problems.append(
                f"{ACCEPTED_FILE} lists {name} {version} with {ACCEPTED_SHIPS} = {entry.get(ACCEPTED_SHIPS)!r}: "
                + (f"audits vet the shipped {ships} from it, which the entry names" if ships is not None else "that version ships itself")
            )
    for name, version in sorted(listed.keys() - needed.keys()):
        if (name, version) not in config:
            problems.append(f"{ACCEPTED_FILE} lists {name} {version}, which config.toml doesn't exempt: remove it")
        elif (name, version) in shipped:
            problems.append(f"{ACCEPTED_FILE} lists {name} {version}, which no longer stands on its exemption: `cargo vet prune`, then remove it")
        else:
            problems.append(f"{ACCEPTED_FILE} lists {name} {version}, an exemption no shipped crate stands on: the list holds what ships, so remove it")
    for problem in problems:
        print(problem)
    if problems:
        print(f"the exemptions the shipped builds stand on aren't exactly the ones {ACCEPTED_FILE} accepts", file=sys.stderr)
        return 1
    print(
        f"{len(exempt)} of the {len(shipped)} crates the shipped builds use stand on an exemption, each accepted in {ACCEPTED_FILE} with its audit"
        f" due at {ACCEPTED_DUE}",
        file=sys.stderr,
    )
    return 0


# A crate version that is nobody's exemption, for the list's own test.
UNLISTED = ("example-unlisted", "0.0.0")


def acceptances(store, out):
    """Two copies of the store whose list isn't exact, for the release guard's own test: one leaves out its first entry, so a shipped crate
    stands on an exemption nobody accepted; the other accepts a crate version that is no exemption. cargo-vet reads neither change, so
    its verdict on each is the real store's."""
    text = (store / ACCEPTED_FILE).read_text(encoding="utf-8")
    head, marker, rest = text.partition("[[accepted.")
    _, more, others = rest.partition("\n[[accepted.")
    if not marker or not more:
        fail(f"{store / ACCEPTED_FILE} holds fewer than two entries to make an inexact list from")
    name, version = UNLISTED
    variants = {
        "unlisted-exemption": head + more.lstrip("\n") + others,
        "stale-acceptance": text
        + f'\n[[accepted.{name}]]\nversion = "{version}"\ncriteria = "{SAFE_TO_DEPLOY}"\nreason = "None."\ndue = "{ACCEPTED_DUE}"\n',
    }
    for variant, accepted_text in variants.items():
        target = out / variant
        shutil.rmtree(target, ignore_errors=True)
        shutil.copytree(store, target)
        (target / ACCEPTED_FILE).write_text(accepted_text, encoding="utf-8", newline="\n")
        print(variant)
    return 0


AUDITS_HEADER = "\n# cargo-vet audits file\n"
FORGED_WHO = "Nobody <nobody@example.invalid>"


def bypasses(store, out):
    """The stores that got past the release guard, all of which cargo-vet accepts. Line counting saw no safe-to-deploy exemption in two:
    one names a criterion that implies safe-to-deploy and exempts under it, the other asks only safe-to-run of the shipped packages. In
    the other two, which a manifest named as cargo-vet's store while the checks read supply-chain/, nothing is exempt: every exemption
    became an imported audit nobody published, or an audit at safe-to-run under policies lowered to match. In the last five nothing is
    exempt either, and only the store's shape stands in the way: every exemption became an audit by nobody in a set imported from a URL
    of our choosing, or from a second URL for a set we import; an audit by nobody of an earlier version, which imports.lock says the used
    one is audited as; a wildcard audit by nobody, or a trust entry until the year 9999, of an account imports.lock says published them.
    The first two keep cargo-vet's format; the rest need `cargo vet fmt` to sort what was added."""
    config = (store / "config.toml").read_text(encoding="utf-8")
    audits = (store / "audits.toml").read_text(encoding="utf-8")
    imports = (store / "imports.lock").read_text(encoding="utf-8")
    if not audits.startswith(AUDITS_HEADER):
        fail(f"{store / 'audits.toml'} doesn't start as cargo-vet writes it")
    head, marker, rest = config.partition("[[exemptions.")
    custom = (
        head + marker + rest.replace(f'criteria = "{SAFE_TO_DEPLOY}"', 'criteria = "deployable"'),
        AUDITS_HEADER
        + f'\n[criteria.deployable]\ndescription = "Reviewed enough to ship."\nimplies = "{SAFE_TO_DEPLOY}"\n'
        + audits[len(AUDITS_HEADER) :],
        imports,
    )
    downgraded = (config.replace(f'criteria = "{SAFE_TO_DEPLOY}"', 'criteria = "safe-to-run"'), audits, imports)
    if downgraded[0].count('criteria = "safe-to-run"') - config.count('criteria = "safe-to-run"') < 2:
        fail(f"{store / 'config.toml'} holds fewer than two {SAFE_TO_DEPLOY} policies to lower")
    # cargo-vet writes the exemptions last, so the head is the config without them.
    parsed = load_toml(store / "config.toml")
    if tomllib.loads(head) != {key: value for key, value in parsed.items() if key != "exemptions"}:
        fail(f"{store / 'config.toml'} doesn't hold its exemptions last, as cargo-vet writes it")
    exempt = sorted((name, entry["version"]) for name, entries in tables_of_lists(parsed, "exemptions") for entry in entries)
    importer = next(iter(tables(parsed, "imports", "config.toml")), None)
    if importer is None:
        fail(f"{store / 'config.toml'} imports no audit set to forge an audit from")
    forged = (head, audits, imports + "".join(audit(f"audits.{importer}.audits.{name}", SAFE_TO_DEPLOY, version) for name, version in exempt))
    lowered = (
        head.replace(f'criteria = "{SAFE_TO_DEPLOY}"', 'criteria = "safe-to-run"'),
        audits + "".join(audit(f"audits.{name}", "safe-to-run", version) for name, version in exempt),
        imports,
    )
    url = IMPORTS.get(importer, {}).get("url")
    if url is None or f'url = "{url}"' not in head:
        fail(f"{store / 'config.toml'} doesn't import {importer} as rust_checks.py pins it")
    names = sorted({name for name, _ in exempt})
    extra = (
        head + f'\n[imports.example]\nurl = "{ATTACKER_URL}"\n',
        audits,
        imports + "".join(audit(f"audits.example.audits.{name}", SAFE_TO_DEPLOY, version) for name, version in exempt),
    )
    second = (head.replace(f'url = "{url}"', f'url = ["{url}", "{ATTACKER_URL}"]', 1), audits, forged[2])
    earlier = (head, audits + "".join(audit(f"audits.{name}", SAFE_TO_DEPLOY, EARLIER) for name in names), unpublished(imports, exempt))
    # cargo-vet refuses a wildcard audit ending more than a year from today.
    ends = (date.today() + timedelta(days=300)).isoformat()
    wildcard = (
        head,
        audits
        + "".join(
            f'\n[[wildcard-audits.{name}]]\nwho = "{FORGED_WHO}"\ncriteria = "{SAFE_TO_DEPLOY}"\nuser-id = {FORGED_USER}'
            f'\nstart = "2015-01-01"\nend = "{ends}"\n'
            for name in names
        ),
        published(imports, exempt),
    )
    forever = (
        head,
        audits
        + "".join(
            f'\n[[trusted.{name}]]\ncriteria = "{SAFE_TO_DEPLOY}"\nuser-id = {FORGED_USER}\nstart = "1970-01-01"\nend = "9999-12-31"\n' for name in names
        ),
        published(imports, exempt),
    )
    variants = {
        "custom-criterion": custom,
        "downgraded-policies": downgraded,
        "forged-imports": forged,
        "lowered-audits": lowered,
        "extra-import": extra,
        "second-url": second,
        "unpublished": earlier,
        "wildcard-audits": wildcard,
        "trust-forever": forever,
    }
    for name, (config_text, audits_text, imports_text) in variants.items():
        target = out / name
        shutil.rmtree(target, ignore_errors=True)
        shutil.copytree(store, target)
        (target / "config.toml").write_text(config_text, encoding="utf-8", newline="\n")
        (target / "audits.toml").write_text(audits_text, encoding="utf-8", newline="\n")
        (target / "imports.lock").write_text(imports_text, encoding="utf-8", newline="\n")
        print(name)
    return 0


def audit(table, criteria, version):
    """An audit of one version by nobody, as cargo-vet writes one, under a [[table]] header."""
    return f'\n[[{table}]]\nwho = "{FORGED_WHO}"\ncriteria = "{criteria}"\nversion = "{version}"\n'


# An address of nobody's (RFC 2606), over plain http, which cargo-vet takes.
ATTACKER_URL = "http://audits.example.invalid/audits.toml"
EARLIER = "0.0.0"
FORGED_USER = 1
IMPORTS_HEADER = "\n# cargo-vet imports lock\n"


def unpublished(imports, exempt):
    """imports.lock saying each exempted version is unpublished, and audited as EARLIER."""
    if not imports.startswith(IMPORTS_HEADER):
        fail("imports.lock doesn't start as cargo-vet writes it")
    entries = "".join(f'\n[[unpublished.{name}]]\nversion = "{version}"\naudited_as = "{EARLIER}"\n' for name, version in exempt)
    return IMPORTS_HEADER + entries + imports[len(IMPORTS_HEADER) :]


def published(imports, exempt):
    """imports.lock saying FORGED_USER published each exempted version."""
    if not imports.startswith(IMPORTS_HEADER):
        fail("imports.lock doesn't start as cargo-vet writes it")
    entries = "".join(
        f'\n[[publisher.{name}]]\nversion = "{version}"\nwhen = "2025-06-01"\nuser-id = {FORGED_USER}\nuser-login = "nobody"\n' for name, version in exempt
    )
    return IMPORTS_HEADER + entries + imports[len(IMPORTS_HEADER) :]


def tables_of_lists(document, key):
    """[[key.name]] arrays of tables, as (name, entries)."""
    value = document.get(key, {})
    if not isinstance(value, dict) or not all(isinstance(entries, list) and all(isinstance(entry, dict) for entry in entries) for entries in value.values()):
        fail(f"[[{key}.*]] isn't a table of arrays of tables")
    return value.items()


def vet_metadata(metadata_path):
    """With no --store-path, cargo-vet takes its store from [workspace.metadata.vet] or the root package's [package.metadata.vet]. rust.sh
    names supply-chain/ in every run, which wins over both, and no manifest may name another: the checks read only supply-chain/. This
    reads cargo's own parse of the manifests, so no TOML spelling hides the key."""
    metadata = load_json(metadata_path)
    if not isinstance(metadata, dict) or not isinstance(metadata.get("packages"), list) or not isinstance(metadata.get("workspace_members"), list):
        fail(f"{metadata_path}: not what cargo metadata prints")
    problems = []
    # cargo metadata prints [workspace.metadata] as `metadata`.
    workspace = metadata.get("metadata")
    if isinstance(workspace, dict) and "vet" in workspace:
        problems.append(f"[workspace.metadata.vet] = {json.dumps(workspace['vet'])}: cargo-vet's store is supply-chain/, which rust.sh names itself")
    members = set(metadata["workspace_members"])
    for package in metadata["packages"]:
        own = package.get("metadata") if isinstance(package, dict) else None
        if isinstance(package, dict) and package.get("id") in members and isinstance(own, dict) and "vet" in own:
            problems.append(f"{package.get('name')}: [package.metadata.vet] = {json.dumps(own['vet'])}: cargo-vet's store is supply-chain/")
    for problem in problems:
        print(problem)
    if problems:
        return 1
    print("no manifest names a cargo-vet store of its own", file=sys.stderr)
    return 0


def build_scripts(metadata_path):
    """A member's build script runs before Clippy sees the crate, and can set a cfg only when no Clippy runs (it can tell from the
    environment), so code under it would ship unlinted. deny.toml's allow-build-scripts refuses one too; this says why."""
    metadata = load_json(metadata_path)
    if not isinstance(metadata, dict) or not isinstance(metadata.get("packages"), list) or not isinstance(metadata.get("workspace_members"), list):
        fail(f"{metadata_path}: not what cargo metadata prints")
    members = set(metadata["workspace_members"])
    problems = [
        f"{package.get('name')}: {target.get('src_path')} is a build script, which could hide code from Clippy"
        for package in metadata["packages"]
        if isinstance(package, dict) and package.get("id") in members
        for target in package.get("targets", [])
        if "custom-build" in target.get("kind", [])
    ]
    for problem in problems:
        print(problem)
    if problems:
        return 1
    print(f"no member of the workspace has a build script ({len(members)} members)", file=sys.stderr)
    return 0


# What crypto/rust-toolchain.toml says, but for the release: a `path` toolchain, or a channel naming no release, would run every check and
# build on whatever it names. A bump changes the channel alone.
TOOLCHAIN_REST = {"profile": "minimal", "components": ["rustfmt", "clippy"], "targets": ["wasm32-unknown-unknown"]}
RELEASE = re.compile(r"[0-9]+\.[0-9]+\.[0-9]+")


def same_file(first, second):
    return os.path.normcase(os.path.realpath(first)) == os.path.normcase(os.path.realpath(second))


def toolchain(directory, active):
    """<directory>/rust-toolchain.toml in exactly its pinned form and, given what `rustup show active-toolchain` printed there, rustup
    running that release because the file says so. rustup looks from the current folder up, an override before a file in each, so a
    `rustup override` set for <dir> beats the file, as RUSTUP_TOOLCHAIN does."""
    pin = directory / "rust-toolchain.toml"
    document = load_toml(pin)
    settings = document.get("toolchain")
    channel = settings.get("channel") if isinstance(settings, dict) else None
    problems = []
    if (
        list(document) != ["toolchain"]
        or not isinstance(channel, str)
        or RELEASE.fullmatch(channel) is None
        or {key: value for key, value in settings.items() if key != "channel"} != TOOLCHAIN_REST
    ):
        problems.append(
            f"{pin} holds {json.dumps(document)}: only [toolchain] with a release's number as channel and {json.dumps(TOOLCHAIN_REST)}, so the"
            " toolchain is the release it names"
        )
    elif active is not None:
        said = re.fullmatch(rf"{re.escape(channel)}-\S+ \(overridden by '(.+)'\)\s*", active)
        if said is None or not same_file(said[1], pin):
            problems.append(f"rustup runs {active.strip()!r}, not {channel} because {pin} pins it: remove the override")
    for problem in problems:
        print(problem)
    if problems:
        return 1
    print(f"{pin} pins {channel}" + ("" if active is None else ", which rustup runs here"), file=sys.stderr)
    return 0


def workspace(directory, located):
    """What `cargo locate-project --workspace --message-format plain` printed in <directory> names <directory>/Cargo.toml: the lockfile,
    profiles and members cargo uses are this workspace's."""
    if not same_file(located.strip(), directory / "Cargo.toml"):
        print(f"cargo's workspace here is {located.strip()}, not {directory / 'Cargo.toml'}")
        return 1
    print(f"cargo's workspace is {directory}", file=sys.stderr)
    return 0


# Any mention of the bans' lints, whatever the attribute around it: a lint name is one identifier, and no macro_rules! macro can build one
# from parts. The singular names are the lints' old ones, which rustc still maps to them.
BANNED_LINTS = re.compile(r"disallowed_(?:method|type)s?")
# The lint groups that hold the bans (both are Clippy style lints), and `warnings`, which allows every lint at the warn level.
BANNED_GROUPS = {"clippy::all", "clippy::style", "warnings"}
ATTRIBUTE_START = re.compile(r"#\s*!?\s*\[")
# Comments, character literals and strings, raw ones included: what's inside them is no attribute and no bracket.
NOT_CODE = re.compile(r"""//[^\n]*|/\*.*?\*/|'(?:[^'\\\n]|\\.)'|b?r(#*)".*?"\1|b?"(?:[^"\\]|\\.)*\"""", re.DOTALL)
LEVEL = re.compile(r"\b(?:allow|expect)\s*\(")
# A lint path anywhere in an allow or expect, not only as a list's item: `clippy::all $(, reason = $r)?` hides it in a fragment's parentheses.
LINT_PATH = re.compile(r"(?:\br#)?\b([A-Za-z_]\w*)\s*::\s*(?:r#)?([A-Za-z_]\w*)|\b(warnings)\b")
# A macro_rules! macro can build a whole attribute from a fragment, which no reading of the source sees: `#[$a]`, `#[$($a)*]`, `#$a` with
# the brackets in the fragment, or an attribute cfg_attr applies, `#[cfg_attr(all(), $a)]`. Invoked with `expect(clippy::all, ...)`.
FRAGMENT_HASH = re.compile(r"#\s*!?\s*\$")
# Only Clippy's runs set the `clippy` cfg, so code under `cfg(not(clippy))` would ship unlinted: no cfg, cfg_attr or cfg! may name it.
CLIPPY_CFG = re.compile(r"\bclippy\b(?!\s*::)")
MANIFEST_CLIPPY_CFG = re.compile(r"cfg\s*\([^\n]*\bclippy\b")
# include! compiles another file in place and #[path] reads a module from another file, of any name and anywhere: either could bring in what
# this scan doesn't read. include_str! and include_bytes! read data, not code.
INCLUDE = re.compile(r"\binclude\b")
PATH_ATTRIBUTE = re.compile(r"\bpath\s*=")
SKIPPED_DIRS = {"target", "node_modules", "dist", ".git"}


def code_only(text):
    """The text with comments and literals blanked, keeping every offset and line break."""
    return NOT_CODE.sub(lambda match: re.sub(r"[^\n]", " ", match[0]), text)


def top_level_items(text):
    """A comma-separated list split at its own commas, not those inside brackets."""
    items, depth, start = [], 0, 0
    for index, char in enumerate(text):
        if char in "([{":
            depth += 1
        elif char in ")]}":
            depth -= 1
        elif char == "," and depth == 0:
            items.append(text[start:index])
            start = index + 1
    return [*items, text[start:]]


def from_fragment(inner):
    """Whether an attribute's contents, or an attribute cfg_attr applies, starts with a macro fragment."""
    inner = re.sub(r"^\s*(?:r#)?", "", inner)
    if inner.startswith("$"):
        return True
    applied = re.fullmatch(r"cfg_attr\s*\((.*)\)\s*", inner, re.DOTALL)
    return applied is not None and any(from_fragment(item) for item in top_level_items(applied[1])[1:])


def attributes(text):
    """Each attribute as (offset, text): `#[...]` or `#![...]`, across lines, brackets matched. Comments and literals are blanked first,
    keeping every offset and line break."""
    text = code_only(text)
    for start in ATTRIBUTE_START.finditer(text):
        depth, index = 0, start.end() - 1
        while index < len(text):
            if text[index] == "[":
                depth += 1
            elif text[index] == "]":
                depth -= 1
                if depth == 0:
                    yield start.start(), text[start.start() : index + 1]
                    break
            index += 1


def bracketed(text, start):
    """What the bracket at text[start] encloses, to its matching bracket or the end."""
    depth = 0
    for index in range(start, len(text)):
        if text[index] in "([{":
            depth += 1
        elif text[index] in ")]}":
            depth -= 1
            if depth == 0:
                return text[start + 1 : index]
    return text[start + 1 :]


def lint_escapes_in_rust(path, text):
    code = code_only(text)

    def at(offset):
        return f"{path}:{text.count(chr(10), 0, offset) + 1}"

    for match in FRAGMENT_HASH.finditer(code):
        yield f"{at(match.start())}: `{' '.join(match[0].split())}` makes an attribute from a macro fragment, which could switch off the Clippy bans unseen"
    for match in CLIPPY_CFG.finditer(code):
        yield f"{at(match.start())}: names the clippy cfg, which only Clippy's runs set: code under it would ship unlinted, or be linted and not ship"
    for match in INCLUDE.finditer(code):
        yield f"{at(match.start())}: include! compiles another file, which this scan may not read"
    for offset, attribute in attributes(text):
        if from_fragment(attribute[attribute.index("[") + 1 : -1]):
            yield f"{at(offset)}: {' '.join(attribute.split())} makes an attribute from a macro fragment, which could switch off the Clippy bans unseen"
        if PATH_ATTRIBUTE.search(attribute):
            yield f"{at(offset)}: {' '.join(attribute.split())} reads a module from a file of its choosing, which this scan may not read"
        for level in LEVEL.finditer(attribute):
            inside = bracketed(attribute, level.end() - 1)
            # rustc reads `clippy::r#style` as `clippy::style`.
            lints = {f"{found[1]}::{found[2]}" if found[1] else found[3] for found in LINT_PATH.finditer(inside)}
            escaped = sorted(lints & BANNED_GROUPS) + (["a macro fragment"] if "$" in inside else [])
            if escaped:
                yield f"{at(offset)}: {' '.join(attribute.split())} allows {', '.join(escaped)}, which would switch off the Clippy bans"


def lint_escapes_in_manifest(path, text):
    for match in MANIFEST_CLIPPY_CFG.finditer(text):
        yield f"{path}:{text.count(chr(10), 0, match.start()) + 1}: names the clippy cfg, which only Clippy's runs set"
    manifest = load_toml(path)
    for where, lints in (("lints", manifest.get("lints")), ("workspace.lints", manifest.get("workspace", {}).get("lints"))):
        if not isinstance(lints, dict):
            continue
        for tool, names in lints.items():
            if not isinstance(names, dict):
                continue
            for name, setting in names.items():
                level = setting.get("level") if isinstance(setting, dict) else setting
                lint = name if tool == "rust" else f"{tool}::{name}"
                if lint in BANNED_GROUPS and level in ("allow", "expect"):
                    yield f"{path}: [{where}.{tool}] {name} = {level!r} would switch off the Clippy bans"


def manifest_paths(root):
    """Every Cargo.toml under <root>, at any depth, but in build output, as paths from it with forward slashes, sorted."""
    found = []
    for directory, subdirectories, files in os.walk(root):
        subdirectories[:] = [name for name in subdirectories if name not in SKIPPED_DIRS]
        found.extend((Path(directory) / name).relative_to(root).as_posix() for name in files if name == "Cargo.toml")
    return sorted(found)


def manifests(root):
    """Every Cargo.toml under <root>, at any depth, as paths from it with forward slashes, sorted."""
    found = manifest_paths(root)
    if not found:
        fail(f"no Cargo.toml under {root}")
    for path in found:
        print(path)
    return 0


DEPENDENCY_TABLES = ("dependencies", "dev-dependencies", "build-dependencies")


def workspace_root(directory):
    """The manifest of the Cargo workspace a crate in <directory> belongs to: the nearest Cargo.toml at or above it with a [workspace]."""
    for folder in (directory, *directory.parents):
        manifest = folder / "Cargo.toml"
        if manifest.is_file() and "workspace" in load_toml(manifest):
            return manifest
    return None


def path_dependencies(manifest, document, linked):
    """The folders of the path crates <manifest> depends on, its own [workspace.dependencies] among them; one it takes with `workspace = true`
    is read from its workspace's. A crate outside the workspace (`linked`) builds no dev-dependencies, as cargo resolves none for it."""
    tables = [name for name in DEPENDENCY_TABLES if not (linked and name == "dev-dependencies")]
    found = [document.get(name, {}) for name in tables]
    found.extend(target.get(name, {}) for target in document.get("target", {}).values() for name in tables)
    found.append(document.get("workspace", {}).get("dependencies", {}))
    for table in found:
        for name, spec in table.items():
            if not isinstance(spec, dict):
                continue
            if isinstance(spec.get("path"), str):
                yield (manifest.parent / spec["path"]).resolve()
            elif spec.get("workspace") is True:
                root = workspace_root(manifest.parent)
                inherited = load_toml(root).get("workspace", {}).get("dependencies", {}).get(name) if root else None
                if isinstance(inherited, dict) and isinstance(inherited.get("path"), str):
                    yield (root.parent / inherited["path"]).resolve()


def linked(root):
    """The files of every path crate outside the workspace at <root> that its manifests reach, at any depth: each crate's Cargo.toml, its
    build.rs and every file under its src/ (a source may include_str! a file beside it), with the manifest of the workspace it belongs to,
    whose package fields, dependencies and lints it inherits, and that workspace's rustfmt.toml, by which `cargo fmt --all` formats it.
    Printed as paths from <root> with forward slashes, sorted: the files the desktop app's crate gates stamp beside its own, so a change to the
    crypto core it links runs them again. A link among them fails, as it could bring in files this doesn't read."""
    root = root.resolve()
    pending = [(root / path, False) for path in manifest_paths(root)]
    seen, crates, files, problems = set(), [], set(), []
    while pending:
        manifest, outside = pending.pop()
        for folder in path_dependencies(manifest, load_toml(manifest), outside):
            if folder in seen or folder == root or root in folder.parents:
                continue
            seen.add(folder)
            crates.append(folder)
            pending.append((folder / "Cargo.toml", True))
    for crate in crates:
        files.add(crate / "Cargo.toml")
        if (crate / "build.rs").is_file():
            files.add(crate / "build.rs")
        if is_link(crate / "src"):
            problems.append(f"{crate / 'src'} is a link")
        for directory, subdirectories, names in os.walk(crate / "src"):
            here = Path(directory)
            for name in subdirectories + names:
                if is_link(here / name):
                    problems.append(f"{here / name} is a link")
            subdirectories[:] = sorted(name for name in subdirectories if not is_link(here / name))
            files.update(here / name for name in names if not is_link(here / name))
        workspace = workspace_root(crate)
        if workspace is not None:
            files.add(workspace)
            files.update(config for config in (workspace.parent / "rustfmt.toml", workspace.parent / ".rustfmt.toml") if config.is_file())
    for problem in problems:
        print(problem, file=sys.stderr)
    if problems:
        return 1
    for path in sorted(Path(os.path.relpath(file, root)).as_posix() for file in files):
        print(path)
    return 0


def is_link(path):
    return os.path.islink(path) or os.path.isjunction(path)


def sources(paths, problems):
    """Every Rust source and manifest under the given folders, at any depth, as a module can be anywhere. Skipped: build output at a
    folder's top, and npm's node_modules beside a package.json, which mod can't reach without #[path]. A link is a problem: what it points
    to may be outside, unread."""
    for path in paths:
        if path.is_file():
            yield path
            continue
        for directory, subdirectories, files in os.walk(path):
            here = Path(directory)
            skipped = {"target", ".git"} if here == path else set()
            if (here / "package.json").is_file():
                skipped.add("node_modules")
            for name in sorted(subdirectories + files):
                if is_link(here / name) and name not in skipped:
                    problems.append(f"{here / name} is a link: a crate could compile what it points to, which this scan doesn't read")
            subdirectories[:] = sorted(name for name in subdirectories if name not in skipped and not is_link(here / name))
            for name in sorted(files):
                if (name.endswith(".rs") or name == "Cargo.toml") and not is_link(here / name):
                    yield here / name


def lint_escapes(paths):
    """crypto/clippy.toml bans some methods and types in the core and the module; an allow or expect of their lints, in any spelling,
    or of a group holding them, would let code use them unseen. The workspace denies plain #[allow], but #[expect] passes. Every source
    under crypto/ is read, as a module can sit anywhere, and none may pull in code from a file this can't tell it reads."""
    problems, scanned = [], 0
    for path in sources(paths, problems):
        scanned += 1
        text = path.read_text(encoding="utf-8")
        for match in BANNED_LINTS.finditer(text):
            line = text.count("\n", 0, match.start()) + 1
            problems.append(f"{path}:{line}: names {match[0]}: no source or manifest here may change the Clippy bans' level")
        if path.name == "Cargo.toml":
            problems.extend(lint_escapes_in_manifest(path, text))
        else:
            problems.extend(lint_escapes_in_rust(path, text))
    if scanned == 0:
        fail(f"no Rust source or manifest under {', '.join(map(str, paths))}")
    for problem in problems:
        print(problem)
    if problems:
        return 1
    print(f"nothing switches off the Clippy bans, or hides code from them, in {scanned} files", file=sys.stderr)
    return 0


CLIPPY_CONFIGS = {"clippy.toml", ".clippy.toml"}


def clippy_config(root):
    """Clippy reads the first clippy.toml or .clippy.toml it finds from a package's folder upwards, in any case on a case-insensitive file
    system, so one anywhere below <root> would replace <root>/clippy.toml, and its bans, for the packages under it."""
    problems = []
    if not (root / "clippy.toml").is_file():
        problems.append(f"{root / 'clippy.toml'} is missing: it holds the Clippy bans")
    for directory, subdirectories, files in os.walk(root):
        subdirectories[:] = sorted(name for name in subdirectories if name not in SKIPPED_DIRS)
        for name in sorted(files):
            if name.lower() in CLIPPY_CONFIGS and (Path(directory), name) != (root, "clippy.toml"):
                problems.append(f"{Path(directory) / name}: Clippy would read it in place of {root / 'clippy.toml'}, and its bans")
    for problem in problems:
        print(problem)
    if problems:
        return 1
    print(f"no Clippy configuration under {root} but {root / 'clippy.toml'}", file=sys.stderr)
    return 0


BAN_LINTS = {"clippy::disallowed_methods", "clippy::disallowed_types"}
BAN_MESSAGE = re.compile(r"use of a disallowed (?:method|type) `([^`]+)`")
STANDARD_LIBRARY = {"std", "core", "alloc"}


def clippy_bans(clippy_toml, metadata_path, messages_path, fixtures):
    """Each package's example (a <package>=<example> pair) calls every method and type clippy.toml bans that the package can name (the
    standard library's, and its own dependencies'), so the Clippy run that checks the package flags each call there only while the ban holds
    for it: a Clippy config of its own, a lint level in a manifest or in rustflags would leave a call unflagged. The run forbids the bans'
    lints, so each flag is an error, and the examples' builds fail on them; anything else the run reports fails here, as it would with
    warnings denied, and so does a run cargo didn't finish."""
    config = load_toml(clippy_toml)
    bans = set()
    for key in ("disallowed-methods", "disallowed-types"):
        for entry in config.get(key, []):
            path = entry.get("path") if isinstance(entry, dict) else entry
            if not isinstance(path, str):
                fail(f"{clippy_toml}: {key} holds {entry!r}, not a path")
            bans.add(path)
    examples = dict(fixture.partition("=")[::2] for fixture in fixtures)
    if not all(examples.values()):
        fail(f"not <package>=<example> pairs: {' '.join(fixtures)}")
    metadata = load_json(metadata_path)
    members = set(metadata.get("workspace_members", [])) if isinstance(metadata, dict) else set()
    by_id = {package["id"]: package for package in metadata.get("packages", []) if package.get("id") in members}
    names = {package["name"]: package for package in by_id.values()}
    expected = {}
    for name in examples:
        if name not in names:
            fail(f"{name} isn't a member of the workspace")
        crates = STANDARD_LIBRARY | {
            (dependency.get("rename") or dependency["name"]).replace("-", "_") for dependency in names[name]["dependencies"] if dependency.get("kind") is None
        }
        expected[name] = {ban for ban in bans if ban.split("::")[0] in crates}
    flagged = {name: set() for name in examples}
    problems, finished = [], None
    for message in json_lines(messages_path):
        if message.get("reason") == "build-finished":
            finished = message
        if message.get("reason") != "compiler-message":
            continue
        diagnostic, target = message.get("message", {}), message.get("target", {})
        package = by_id.get(message.get("package_id"), {}).get("name")
        ban = BAN_MESSAGE.match(diagnostic.get("message", ""))
        if (
            package in examples
            and target.get("name") == examples[package]
            and target.get("kind") == ["example"]
            and diagnostic.get("level") == "error"
            and (diagnostic.get("code") or {}).get("code") in BAN_LINTS
            and ban is not None
        ):
            flagged[package].add(ban[1])
        else:
            problems.append((diagnostic.get("rendered") or diagnostic.get("message") or str(message)).rstrip())
    if finished is None:
        problems.append("cargo clippy didn't finish its run")
    for name, example in examples.items():
        for ban in sorted(expected[name] - flagged[name]):
            problems.append(f"Clippy didn't flag {ban} in {name}'s {example} example: the ban doesn't hold for {name}")
    for ban in sorted(bans - set().union(*expected.values())):
        print(f"{ban}: none of {', '.join(examples)} depends on its crate, so none can call it", file=sys.stderr)
    for problem in problems:
        print(problem)
    if problems:
        return 1
    print(f"Clippy flags every ban in the examples {', '.join(examples.values())}, and nothing else", file=sys.stderr)
    return 0


def spellings(prefix):
    """A folder as rustc may have written it: as given, with either separator, and a Windows drive as C:, c: or Git Bash's /c."""
    prefix = prefix.rstrip("/\\")
    forms = {prefix}
    drive = re.fullmatch(r"([A-Za-z]):(.*)", prefix) or re.fullmatch(r"/([A-Za-z])((?:/.*)?)", prefix)
    if drive is not None:
        rest = drive[2]
        forms |= {f"{letter}:{rest}" for letter in (drive[1].upper(), drive[1].lower())} | {f"/{drive[1].lower()}{rest}"}
    forms |= {form.replace("\\", "/") for form in forms} | {form.replace("/", "\\") for form in forms}
    # A file system's root, or a drive's, is in every path, built here or not.
    return sorted(form for form in forms if not re.fullmatch(r"[/\\]?|[A-Za-z]:[/\\]?|[/\\][A-Za-z]", form))


# What a built file starts with: a WebAssembly module, a static library, or the desktop app's executable (ELF on Linux, PE on Windows, Mach-O
# on macOS, as a 64-bit image or a universal one).
BUILT_MAGIC = (b"\0asm", b"!<arch>\n", b"\x7fELF", b"MZ", b"\xcf\xfa\xed\xfe", b"\xca\xfe\xba\xbe")


def paths_in(name, data, prefixes):
    found = []
    for prefix in prefixes:
        for form in spellings(prefix):
            for separator in ("/", "\\"):
                count = data.count((form + separator).encode("utf-8"))
                if count:
                    found.append(f"{name} holds {count} paths under {form + separator}")
    return found


def paths(module, prefixes):
    """Panic locations name source files, so without --remap-path-prefix a module, the mobile binding's static library or the desktop app
    carries the folders it was built from."""
    data = module.read_bytes()
    if not data.startswith(BUILT_MAGIC):
        fail(f"{module} isn't a WebAssembly module, a static library or an executable")
    problems = paths_in(module, data, prefixes)
    for problem in problems:
        print(problem)
    if problems:
        return 1
    print(f"{module.name} holds no path under the folders it was built from", file=sys.stderr)
    return 0


def app_paths(app, prefixes):
    """Every file of the desktop app's bundle: the executable, and what's assembled around it (the Info.plist, the icon, the signature's
    list of resources). A link counts by where it points."""
    if not (app / "Contents" / "Info.plist").is_file():
        fail(f"{app} isn't an app bundle")
    problems = []
    for path in sorted(app.rglob("*")):
        if path.is_symlink():
            problems.extend(paths_in(path, os.readlink(path).encode("utf-8"), prefixes))
        elif path.is_file():
            problems.extend(paths_in(path, path.read_bytes(), prefixes))
    for problem in problems:
        print(problem)
    if problems:
        return 1
    print(f"{app.name} holds no path under the folders it was built from", file=sys.stderr)
    return 0


def info_plist(path, conf_path, manifest_path, overlay_path=None, short_version=None, bundle_version=None):
    """The bundle's Info.plist: the identifier macOS keeps the person's permissions under and the name it shows, tauri.conf.json's or, for a
    channel's build, its overlay's (tauri.staging.json, tauri.production.json), the crate's executable, and the versions: the crate's for a
    build without a channel, the channel's as `version` prints them otherwise. No URL types: a scheme the app declared would let any page or
    app open it with an address of its choosing."""
    info = load_plist(path)
    if not isinstance(info, dict):
        fail(f"{path} holds no dictionary")
    package = load_toml(manifest_path).get("package")
    package = package if isinstance(package, dict) else {}
    identity, source = load_json(conf_path), conf_path.name
    if overlay_path is not None:
        identity, source = load_json(overlay_path), overlay_path.name
    version, version_source = package.get("version"), f"{manifest_path.name}'s version"
    short = (short_version, "the channel's version") if short_version is not None else (version, version_source)
    build = (bundle_version, "the channel's build") if bundle_version is not None else (version, version_source)
    expected = {
        "CFBundleIdentifier": (identity.get("identifier"), f"{source}'s identifier"),
        "CFBundleName": (identity.get("productName"), f"{source}'s productName"),
        "CFBundleDisplayName": (identity.get("productName"), f"{source}'s productName"),
        "CFBundleExecutable": (package.get("name"), f"{manifest_path.name}'s package name"),
        "CFBundleShortVersionString": short,
        "CFBundleVersion": build,
    }
    problems = [
        f"{path}: {key} is {info.get(key)!r}, where {source} is {value!r}"
        for key, (value, source) in expected.items()
        if not isinstance(value, str) or info.get(key) != value
    ]
    if "CFBundleURLTypes" in info:
        problems.append(f"{path} declares URL types (CFBundleURLTypes): no scheme may open the app")
    # In a bundle, the icon the Info.plist names is a real file beside it: without one macOS lists the app (Privacy & Security, Finder) with
    # the generic blank icon.
    resources = path.parent / "Resources"
    if resources.is_dir():
        icon = info.get("CFBundleIconFile")
        icon = icon if isinstance(icon, str) and icon else None
        icon_path = resources / (icon if icon is None or icon.endswith(".icns") else f"{icon}.icns")
        if icon is None:
            problems.append(f"{path}: CFBundleIconFile names no icon")
        elif not icon_path.is_file() or icon_path.stat().st_size == 0:
            problems.append(f"{path}: CFBundleIconFile {icon!r} is no icon file in {resources}")
    for problem in problems:
        print(problem)
    if problems:
        return 1
    print(f"{path} names {info['CFBundleIdentifier']}, {info['CFBundleExecutable']} {info['CFBundleShortVersionString']}, and no URL types", file=sys.stderr)
    return 0


def info_stamp(template, out, identifier, name, short_version, bundle_version):
    """Writes the bundle's Info.plist from macos/Info.plist, its template, with a channel's identity and versions stamped in: the identifier,
    the name Finder and the menu bar show, and the two versions macOS reads (`version` prints them). Everything else is the template's."""
    info = load_plist(template)
    if not isinstance(info, dict):
        fail(f"{template} holds no dictionary")
    for value in (identifier, name, short_version, bundle_version):
        if not value or any(char in value for char in "<>&\n"):
            fail(f"{value!r} can't be stamped into an Info.plist")
    info.update(
        {
            "CFBundleIdentifier": identifier,
            "CFBundleName": name,
            "CFBundleDisplayName": name,
            "CFBundleShortVersionString": short_version,
            "CFBundleVersion": bundle_version,
        }
    )
    try:
        with open(out, "wb") as file:
            plistlib.dump(info, file, fmt=plistlib.FMT_XML, sort_keys=True)
    except OSError as error:
        fail(f"{out}: {error}")
    print(f"{out} names {identifier} ({name}), {short_version} ({bundle_version})", file=sys.stderr)
    return 0


# The background agent's property list, which SMAppService.agent registers (apps/desktop/src-tauri/src/home/register.rs): the app's own
# executable run with --home, at every login and again after an unclean exit, in the person's own graphical session. Its template is the
# developer build's, im.sylo.desktop's.
HOME_AGENT_TEMPLATE_IDENTIFIER = "im.sylo.desktop"


def home_agent_expected(identifier):
    return {
        "Label": f"{identifier}.home",
        "BundleProgram": "Contents/MacOS/sylo-desktop",
        "ProgramArguments": ["sylo-desktop", "--home"],
        "AssociatedBundleIdentifiers": [identifier],
        "RunAtLoad": True,
        "KeepAlive": {"SuccessfulExit": False},
        "ProcessType": "Standard",
        "LimitLoadToSessionType": "Aqua",
    }


def home_agent_stamp(template, out, identifier):
    """Writes the bundle's background agent from macos/im.sylo.desktop.home.plist with the build's identifier: its label and the app it
    belongs to. The template must be exactly the agent this stamps, so nothing else rides into the bundle with it."""
    if not IDENTIFIER.fullmatch(identifier):
        fail(f"{identifier!r} isn't a bundle identifier")
    if load_plist(template) != home_agent_expected(HOME_AGENT_TEMPLATE_IDENTIFIER):
        fail(f"{template} isn't the background agent this stamps: its keys and values are fixed")
    try:
        with open(out, "wb") as file:
            plistlib.dump(home_agent_expected(identifier), file, fmt=plistlib.FMT_XML, sort_keys=True)
    except OSError as error:
        fail(f"{out}: {error}")
    print(f"{out} names {identifier}.home", file=sys.stderr)
    return 0


def home_agent(app, identifier):
    """The bundle's background agent: Contents/Library/LaunchAgents holds <identifier>.home.plist and nothing else, as home_agent_stamp
    writes it, and the program it names is the bundle's own executable."""
    folder = app / "Contents" / "Library" / "LaunchAgents"
    name = f"{identifier}.home.plist"
    found = sorted(entry.name for entry in folder.iterdir()) if folder.is_dir() else []
    problems = []
    if found != [name]:
        problems.append(f"{folder} holds {found}, where it holds {name} alone")
    else:
        agent = load_plist(folder / name)
        expected = home_agent_expected(identifier)
        problems += [f"{folder / name}: {key} is {agent.get(key)!r}, not {value!r}" for key, value in expected.items() if agent.get(key) != value]
        problems += [f"{folder / name} holds {key}, which the agent has no use for" for key in sorted(set(agent) - set(expected))]
        if not (app / expected["BundleProgram"]).is_file():
            problems.append(f"{app} has no {expected['BundleProgram']} for the agent to run")
    for problem in problems:
        print(problem)
    if problems:
        return 1
    print(f"{app.name} carries {name}: the app's own executable with --home", file=sys.stderr)
    return 0


# The release channels (design section 6). A build without one is a developer's: tauri.conf.json's identity, the crate's version, no updater.
CHANNELS = ("staging", "production")
PLAIN_VERSION = re.compile(r"(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)")
RUN_NUMBER = re.compile(r"[1-9][0-9]*")
# Windows keeps each part of a file's version in 16 bits, and a staging build's run number is its fourth part.
MAX_RUN = 65535
IDENTIFIER = re.compile(r"[A-Za-z0-9][A-Za-z0-9-]*(?:\.[A-Za-z0-9][A-Za-z0-9-]*)+")
PRODUCT_NAME = re.compile(r"[A-Za-z0-9][A-Za-z0-9 ]*[A-Za-z0-9]")
BINARY_NAME = re.compile(r"[a-z0-9][a-z0-9-]*")


# A production release's version is its tag's (desktop-vX.Y.Z), which the release workflow's plan checks and hands every build job in this
# variable; no file changes for a release. Each part stays within four digits, as the plan holds it, so Windows' 16 bits take it.
RELEASE_VERSION = "SYLO_DESKTOP_RELEASE_VERSION"
RELEASE_VERSION_FORM = re.compile(r"(?:0|[1-9][0-9]{0,3})\.(?:0|[1-9][0-9]{0,3})\.(?:0|[1-9][0-9]{0,3})")


def version_strings(manifest_path, channel, run):
    """Every version string a channel's build carries, as design section 6's table pins them: staging's from the crate's version
    (apps/desktop/src-tauri/Cargo.toml) and the release run's number, production's the release's own version (RELEASE_VERSION, its tag's)
    or, with none given, the crate's. `semver` is what the updater compares; macOS reads `macos_short` and
    `macos_build`; `windows` is the file and product version of the app and its setup, which Tauri takes from `windows_config` (semver, with
    the run as build metadata, which only the fourth part reads); `deb` is the .deb's version, which dpkg orders below the release's own."""
    package = load_toml(manifest_path).get("package")
    version = package.get("version") if isinstance(package, dict) else None
    if not isinstance(version, str) or not PLAIN_VERSION.fullmatch(version):
        fail(f"{manifest_path}'s version is {version!r}, not X.Y.Z: the channel adds its own suffix")
    if channel not in CHANNELS:
        fail(f"no channel named {channel!r}: staging or production")
    if not RUN_NUMBER.fullmatch(run) or int(run) > MAX_RUN:
        fail(f"the run number is {run!r}, not a whole number from 1 to {MAX_RUN}")
    released = os.environ.get(RELEASE_VERSION, "")
    if released:
        if channel != "production":
            fail(f"{RELEASE_VERSION} names a production release's version: a {channel} build takes the crate's and its run's number")
        if not RELEASE_VERSION_FORM.fullmatch(released):
            fail(f"{RELEASE_VERSION} is {released!r}, not X.Y.Z with each part 0 to 9999")
        version = released
    if channel == "production":
        return {"semver": version, "macos_short": version, "macos_build": version, "windows": f"{version}.0", "windows_config": version,
                "deb": version}
    semver = f"{version}-staging.{run}"
    return {"semver": semver, "macos_short": version, "macos_build": run, "windows": f"{version}.{run}", "windows_config": f"{semver}+{run}",
            "deb": f"{version}~staging.{run}"}


def version(manifest_path, channel, run):
    """Prints the channel's version strings, one `name=value` a line."""
    for key, value in version_strings(manifest_path, channel, run).items():
        print(f"{key}={value}")
    return 0


def identity_of(conf, where):
    """The identity a config gives the app: its identifier, its name, its binary's name and its icons, each checked as the files and
    installers that carry them need it, with nothing to escape."""
    identifier, name = conf.get("identifier"), conf.get("productName")
    binary = conf.get("mainBinaryName", "sylo-desktop")
    icons = conf.get("bundle", {}).get("icon") if isinstance(conf.get("bundle"), dict) else None
    if not isinstance(identifier, str) or not IDENTIFIER.fullmatch(identifier):
        fail(f"{where}'s identifier is {identifier!r}, not a reverse-DNS name")
    if not isinstance(name, str) or not PRODUCT_NAME.fullmatch(name):
        fail(f"{where}'s productName is {name!r}: letters, digits and spaces")
    if not isinstance(binary, str) or not BINARY_NAME.fullmatch(binary):
        fail(f"{where}'s mainBinaryName is {binary!r}: lower-case letters, digits and dashes")
    if not isinstance(icons, list) or not all(isinstance(icon, str) for icon in icons):
        fail(f"{where} lists no icons (bundle.icon)")
    png = [icon for icon in icons if icon.endswith(".png")]
    ico = [icon for icon in icons if icon.endswith(".ico")]
    if len(png) != 1 or len(ico) != 1 or any(icon.startswith("/") or ".." in icon.split("/") for icon in icons):
        fail(f"{where}'s bundle.icon is {icons!r}: one .png and one .ico, inside the workspace")
    return {"identifier": identifier, "name": name, "binary": binary, "icon": png[0], "ico": ico[0]}


# The keys a channel's overlay sets, and nothing else: the identity, so a channel can't change the window, the CSP, the capabilities or the
# updater (its feed and key are compiled in from the channel table, src/updates/channel.rs). The name is one for every system: an installed
# app carries it (Windows' install folder, a .deb's package), and a system given another would install a second copy beside it.
OVERLAY_KEYS = {"identifier", "productName", "mainBinaryName", "bundle"}


# An owner's build: the personal dev environment's own app (docs/ops/dev-environment.md), named after the owner as the Android build is, so it
# installs beside production's Sylo and staging's Sylo Staging. It is a developer's build in every other way: the crate's version, no updater.
OWNER = re.compile(r"[a-z][a-z0-9]{1,20}")
# It wears the dev channel's icons (tauri.dev.json's), as the phones' own builds do, so it isn't taken for Sylo or Sylo Staging beside it.
OWNER_ICONS = ["icons/dev/icon.png", "icons/dev/icon.ico"]


def owner_identity(owner):
    """The identity an owner's build carries: `im.sylo.desktop.<owner>`, `Sylo <Owner>`, `sylo-desktop-<owner>` and the dev channel's icons,
    the owner checked as the name of a DNS label and a package segment."""
    if not OWNER.fullmatch(owner):
        fail("an owner is 2 to 21 lowercase letters and digits, starting with a letter (it is a DNS label and a package segment)")
    return {"identifier": f"im.sylo.desktop.{owner}", "productName": f"Sylo {owner[0].upper()}{owner[1:]}", "mainBinaryName": f"sylo-desktop-{owner}",
            "bundle": {"icon": OWNER_ICONS}}


def channel(conf_path, manifest_path, name, run, system, owner=""):
    """What a build of the channel `name` (or `none`, a developer's) for `system` (macos, windows or linux) is: its identity, from
    tauri.conf.json merged with tauri.<channel>.json beside it, its version strings, the stem of its installers' file names, and the config
    Tauri's build and bundler take for it (`tauri_config`, the overlay with the version this system's Tauri reads; none without a channel).
    `owner` names an owner's build instead: a developer's build with the owner's identity, which the config passes to Tauri the same way.
    Prints one `name=value` a line."""
    if system not in ("macos", "windows", "linux"):
        fail(f"no system named {system!r}: macos, windows or linux")
    if owner and name != "none":
        fail("an owner's build takes no channel: it is a developer's build")
    conf = load_json(conf_path)
    package = load_toml(manifest_path).get("package")
    crate = package.get("version") if isinstance(package, dict) else None
    if name == "none":
        identity = owner_identity(owner) if owner else {}
        facts = identity_of({**conf, **identity}, conf_path.name if not owner else f"an owner's build ({owner})")
        strings = {"semver": crate, "macos_short": crate, "macos_build": crate, "windows": f"{crate}.0", "windows_config": crate, "deb": crate}
        if owner and run != "-":
            # An owner's build with a run is a numbered dev build, `X.Y.Z-dev.N`: the form the owner's dev app takes its updates in (src/updates/feed.rs).
            if not RUN_NUMBER.fullmatch(run) or int(run) > MAX_RUN:
                fail(f"the run number is {run!r}, not a whole number from 1 to {MAX_RUN}")
            semver = f"{crate}-dev.{run}"
            strings = {"semver": semver, "macos_short": crate, "macos_build": run, "windows": f"{crate}.{run}", "windows_config": f"{semver}+{run}",
                       "deb": f"{crate}~dev.{run}"}
        version_now = strings["windows_config"] if system == "windows" else strings["semver"]
        tauri_config = json.dumps({**identity, "version": version_now}, separators=(",", ":"), sort_keys=True) if owner else ""
    else:
        overlay_path = conf_path.with_name(f"tauri.{name}.json")
        overlay = load_json(overlay_path)
        if not isinstance(overlay, dict) or set(overlay) - OVERLAY_KEYS or set(overlay.get("bundle", {})) - {"icon"}:
            fail(f"{overlay_path.name} may set only the identity ({', '.join(sorted(OVERLAY_KEYS))}, and bundle.icon)")
        merged = {**conf, **{key: value for key, value in overlay.items() if key != "bundle"}}
        merged["bundle"] = {**conf.get("bundle", {}), **overlay.get("bundle", {})}
        facts = identity_of(merged, overlay_path.name)
        strings = version_strings(manifest_path, name, run)
        version_here = strings["windows_config"] if system == "windows" else strings["semver"]
        tauri_config = json.dumps({**overlay, "version": version_here}, separators=(",", ":"), sort_keys=True)
    file_stem = f"{facts['name'].replace(' ', '-')}_{strings['semver']}"
    for key, value in {**facts, **strings, "file": file_stem, "tauri_config": tauri_config}.items():
        print(f"{key}={value}")
    return 0


# The bundler's tools rust.sh puts in its tools folder before it runs, by system: tauri bundle would download each (Tauri's own NSIS and its
# plugin, Microsoft's WebView2 bootstrapper, linuxdeploy and AppRun), and appimagetool the AppImage runtime. Each pin names where the tool
# comes from, its version and its SHA-256, and where in the tools folder it goes.
BUNDLE_TOOLS = {
    "windows": ("NSIS", "nsis_tauri_utils", "WebView2 bootstrapper"),
    "linux": ("AppRun", "linuxdeploy", "AppImage runtime"),
}
TOOL_HOSTS = ("github.com", "msedge.sf.dl.delivery.mp.microsoft.com")
SHA256 = re.compile(r"[0-9a-f]{64}")
TOOL_PLACE = re.compile(r"[A-Za-z0-9._-]+(?:/[A-Za-z0-9._-]+)*")


def tools(system, entries):
    """The pins for `system` among `entries` (`system|name|version|url|sha256|place[|zip folder]`, rust.sh's DESKTOP_BUNDLE_TOOLS): each
    one whole, from an https URL on a host the bundler's own tools come from, with a SHA-256 to check it against and a place inside the
    tools folder, and exactly the tools that system's bundler needs. Prints the system's as tab-separated lines for rust.sh."""
    if system not in BUNDLE_TOOLS:
        fail(f"no bundler tools for {system!r}: windows or linux")
    problems, found = [], []
    for entry in entries:
        fields = entry.split("|")
        if len(fields) not in (6, 7) or not all(fields):
            problems.append(f"{entry!r} isn't system|name|version|url|sha256|place[|zip folder]")
            continue
        where, name, version_, url, sha, place = fields[:6]
        host = re.fullmatch(r"https://([^/]+)/\S+", url)
        if host is None or host[1] not in TOOL_HOSTS:
            problems.append(f"{name}: {url} isn't an https address on {' or '.join(TOOL_HOSTS)}")
        if not SHA256.fullmatch(sha):
            problems.append(f"{name} has no SHA-256 to check it against ({sha!r})")
        if not TOOL_PLACE.fullmatch(place) or ".." in place.split("/"):
            problems.append(f"{name}'s place in the tools folder is {place!r}")
        if len(fields) == 7 and (not url.endswith(".zip") or not TOOL_PLACE.fullmatch(fields[6])):
            problems.append(f"{name} names a folder to take from {url}, which isn't a zip")
        if where == system:
            found.append(fields)
    names = [fields[1] for fields in found]
    if sorted(names) != sorted(BUNDLE_TOOLS[system]):
        problems.append(f"{system}'s bundler needs exactly {', '.join(BUNDLE_TOOLS[system])}; pinned: {', '.join(names) or 'none'}")
    for problem in problems:
        print(problem, file=sys.stderr)
    if problems:
        return 1
    for fields in found:
        print("\t".join(fields[1:] + ([""] if len(fields) == 6 else [])))
    return 0


def extract_zip(archive, dest, folder):
    """Unpacks the folder `folder` of a zip into `dest`, which mustn't exist: only files and folders under it, none escaping `dest`, and no
    link. Python's zipfile, as Windows' runners have no unzip."""
    import zipfile

    if dest.exists():
        fail(f"{dest} is there already")
    prefix = folder.rstrip("/") + "/"
    try:
        with zipfile.ZipFile(archive) as zipped:
            members = [member for member in zipped.infolist() if member.filename.startswith(prefix) and member.filename != prefix]
            if not members:
                fail(f"{archive} holds no {prefix}")
            for member in members:
                relative = member.filename[len(prefix):]
                parts = relative.rstrip("/").split("/")
                if relative.startswith("/") or "\\" in relative or ".." in parts or ":" in relative:
                    fail(f"{archive}: {member.filename} would land outside {dest}")
                if (member.external_attr >> 16) & 0o170000 == 0o120000:
                    fail(f"{archive}: {member.filename} is a link")
                target = dest.joinpath(*parts)
                if member.is_dir():
                    target.mkdir(parents=True, exist_ok=True)
                    continue
                target.parent.mkdir(parents=True, exist_ok=True)
                with zipped.open(member) as source, open(target, "wb") as out:
                    shutil.copyfileobj(source, out)
    except (OSError, zipfile.BadZipFile) as error:
        fail(f"{archive}: {error}")
    print(f"{prefix} of {archive.name} unpacked to {dest}", file=sys.stderr)
    return 0


LANG_STRING = re.compile(r'^LangString\s+(\w+)\s+\$\{LANG_ENGLISH\}\s+"(.*)"\s*$', re.MULTILINE)
LANG_USE = re.compile(r"\$\((\w+)\)")
NSIS_INCLUDE = re.compile(r'^\s*!include\s+"([^"]+)"\s*$', re.MULTILINE)
REMOVE_DATA_TEXT = "Also remove ${PRODUCTNAME}'s data on this PC"


def nsis(script, language, hooks, identifier, name, version_, version_with_build):
    """The installer script Tauri rendered (target/release/nsis/x64/installer.nsi) for a per-user install: installMode currentUser, whose
    branch asks for no more than the user's own rights (RequestExecutionLevel user) and installs to %LOCALAPPDATA%\\<name>; WebView2's
    bootstrapper embedded; the channel's identifier, name and versions; our hooks and our English strings included, and every string the
    script and its utils.nsh show defined there, the uninstaller's data checkbox in our words."""
    text = script.read_text(encoding="utf-8-sig", errors="replace").replace("\r\n", "\n")
    problems = []
    defines = dict(re.findall(r'^!define (\w+) "(.*)"$', text, re.MULTILINE))
    for key, value in {
        "INSTALLMODE": "currentUser",
        "INSTALLWEBVIEW2MODE": "embedBootstrapper",
        "BUNDLEID": identifier,
        "PRODUCTNAME": name,
        "VERSION": version_,
        "VERSIONWITHBUILD": version_with_build,
        "ALLOWDOWNGRADES": "false",
    }.items():
        if defines.get(key) != value:
            problems.append(f"{script.name} defines {key} as {defines.get(key)!r}, not {value!r}")
    if not re.search(r'^!if "\$\{INSTALLMODE\}" == "currentUser"\n\s*RequestExecutionLevel user\n!endif$', text, re.MULTILINE):
        problems.append(f"{script.name} has no currentUser branch that asks for the user's own rights (RequestExecutionLevel user)")
    if 'StrCpy $INSTDIR "$LOCALAPPDATA\\${PRODUCTNAME}"' not in text:
        problems.append(f"{script.name} doesn't install to %LOCALAPPDATA%\\{name}")
    included = NSIS_INCLUDE.findall(text)
    if not any(Path(path).name == hooks.name and Path(path).read_bytes() == hooks.read_bytes() for path in included if Path(path).is_file()):
        problems.append(f"{script.name} doesn't include {hooks.name}")
    ours = language.read_text(encoding="utf-8-sig")
    strings = {}
    for path in included:
        if Path(path).is_file() and Path(path).suffix == ".nsh":
            strings.update(LANG_STRING.findall(Path(path).read_text(encoding="utf-8-sig", errors="replace")))
    if not any(Path(path).is_file() and Path(path).read_text(encoding="utf-8-sig", errors="replace") == ours for path in included):
        problems.append(f"{script.name} doesn't include our English strings ({language.name})")
    utils = script.with_name("utils.nsh")
    shown = text + (utils.read_text(encoding="utf-8-sig", errors="replace") if utils.is_file() else "")
    missing = sorted({key for key in LANG_USE.findall(shown)} - set(strings))
    if missing:
        problems.append(f"{script.name} shows strings no included file defines in English: {', '.join(missing)}")
    if strings.get("deleteAppData") != REMOVE_DATA_TEXT:
        problems.append(f"the uninstaller's data checkbox reads {strings.get('deleteAppData')!r}, not {REMOVE_DATA_TEXT!r}")
    for problem in problems:
        print(problem)
    if problems:
        return 1
    print(f"{script.name} installs {name} {version_} for the user alone, with our hooks and words", file=sys.stderr)
    return 0


def setup_exe(setup):
    """The setup's own manifest, which Windows reads before it runs: it asks to run as the person who started it (asInvoker), so neither
    installing nor updating asks for an administrator."""
    data = setup.read_bytes()
    if not data.startswith(b"MZ"):
        fail(f"{setup} isn't a Windows program")
    levels = set(re.findall(rb'requestedExecutionLevel\s+level="(\w+)"', data))
    if levels != {b"asInvoker"}:
        print(f"{setup.name} asks to run as {', '.join(sorted(level.decode() for level in levels)) or 'nothing it names'}, not asInvoker alone")
        return 1
    print(f"{setup.name} runs as the person who started it", file=sys.stderr)
    return 0


DEB_DEPENDS = "libwebkit2gtk-4.1-0, libgtk-3-0, libpam0g"
MAINTAINER_SCRIPTS = ("preinst", "postinst", "prerm", "postrm", "config", "triggers", "templates")


def deb_fix(root, version_, identifier, name):
    """What `dpkg-deb -R` unpacked of the .deb Tauri made, made ours before it's packed again: the channel's .deb version (dpkg orders
    1.4.0~staging.57 below 1.4.0), exactly DEB_DEPENDS (Tauri adds the app indicator library for the tray, which only macOS has), and the
    menu entry named after the identifier, as GNOME and KDE look for it, with md5sums following the rename. Refuses maintainer scripts."""
    control_path = root / "DEBIAN" / "control"
    sums_path = root / "DEBIAN" / "md5sums"
    applications = root / "usr" / "share" / "applications"
    scripts = [script for script in MAINTAINER_SCRIPTS if (root / "DEBIAN" / script).exists()]
    if scripts:
        fail(f"the .deb runs maintainer scripts ({', '.join(scripts)}), which it mustn't")
    try:
        control = control_path.read_text(encoding="utf-8")
        sums = sums_path.read_text(encoding="utf-8")
    except OSError as error:
        fail(f"{error}")
    if not re.search(r"^Version: .+$", control, re.MULTILINE):
        fail(f"{control_path} names no version")
    control = re.sub(r"^Version: .+$", f"Version: {version_}", control, flags=re.MULTILINE)
    if re.search(r"^Depends: .+$", control, re.MULTILINE):
        control = re.sub(r"^Depends: .+$", f"Depends: {DEB_DEPENDS}", control, flags=re.MULTILINE)
    else:
        control = control.replace("\nPriority:", f"\nDepends: {DEB_DEPENDS}\nPriority:", 1)
    tauri_entry, entry = applications / f"{name}.desktop", applications / f"{identifier}.desktop"
    if not tauri_entry.is_file() or [path.name for path in applications.iterdir()] != [tauri_entry.name]:
        fail(f"{applications} doesn't hold {tauri_entry.name} alone")
    tauri_entry.rename(entry)
    old, new = f"  usr/share/applications/{name}.desktop", f"  usr/share/applications/{identifier}.desktop"
    if sums.count(old + "\n") != 1:
        fail(f"{sums_path} doesn't list {old.strip()} once")
    control_path.write_text(control, encoding="utf-8")
    sums_path.write_text(sums.replace(old + "\n", new + "\n"), encoding="utf-8")
    print(f"the .deb is {version_}, depends on {DEB_DEPENDS}, its menu entry {entry.name}", file=sys.stderr)
    return 0


def desktop_entry(path, name, binary):
    """A menu entry (.desktop file): it opens the app's binary by name, with its icon and name, as an application, and registers no URL
    scheme or file type, so no page or other app can open Sylo with an address of its choosing."""
    try:
        lines = path.read_text(encoding="utf-8").splitlines()
    except OSError as error:
        fail(f"{error}")
    fields = dict(line.split("=", 1) for line in lines[1:] if "=" in line)
    problems = [] if lines[:1] == ["[Desktop Entry]"] else [f"{path.name} doesn't start with [Desktop Entry]"]
    for key, value in {"Exec": binary, "Icon": binary, "Name": name, "Type": "Application", "Terminal": "false"}.items():
        if fields.get(key) != value:
            problems.append(f"{path.name}: {key} is {fields.get(key)!r}, not {value!r}")
    if "MimeType" in fields:
        problems.append(f"{path.name} registers {fields['MimeType']}: no scheme or file type may open the app")
    for problem in problems:
        print(problem)
    return 1 if problems else 0


def png_size(path):
    data = path.read_bytes()[:24]
    if not data.startswith(b"\x89PNG\r\n\x1a\n") or data[12:16] != b"IHDR":
        fail(f"{path} isn't a PNG")
    return int.from_bytes(data[16:20], "big"), int.from_bytes(data[20:24], "big")


TAR_LINE = re.compile(r"^([-dl])([rwxsStT-]{9})\s+(\S+)/(\S+)\s+\d+\s+\S+\s+\S+\s+(\./.*?)(?: -> .*)?$")


def deb(info, contents, package, version_, identifier, binary, icon):
    """The .deb as dpkg reads it: `dpkg-deb --info` (its control fields, and a control archive holding control and md5sums alone, no
    maintainer script) and `dpkg-deb --contents` (exactly the app's binary, its menu entry and its icon under /usr, owned by root, nothing
    else and nothing writable by others)."""
    info_text = info.read_text(encoding="utf-8", errors="replace")
    problems = []
    fields = dict(re.findall(r"^ ([A-Za-z-]+): (.*)$", info_text, re.MULTILINE))
    # No Replaces: a package that says it replaces another may take that package's files, and staging's `sylo-staging` and production's
    # `sylo` install side by side, neither ever over the other.
    for key, value in {"Package": package, "Version": version_, "Architecture": "amd64", "Depends": DEB_DEPENDS, "Replaces": None}.items():
        if fields.get(key) != value:
            problems.append(f"the .deb's {key} is {fields.get(key)!r}, not {value!r}")
    members = re.findall(r"^\s+\d+ bytes,\s+\d+ lines\s+\*?\s*(\S+)", info_text, re.MULTILINE)
    if sorted(members) != ["control", "md5sums"]:
        problems.append(f"the .deb's control archive holds {', '.join(members) or 'nothing'}, not control and md5sums alone")
    width, height = png_size(icon)
    expected = {
        "./": "d", "./usr/": "d", "./usr/bin/": "d", "./usr/share/": "d", "./usr/share/applications/": "d", "./usr/share/icons/": "d",
        "./usr/share/icons/hicolor/": "d", f"./usr/share/icons/hicolor/{width}x{height}/": "d",
        f"./usr/share/icons/hicolor/{width}x{height}/apps/": "d", f"./usr/bin/{binary}": "x",
        f"./usr/share/applications/{identifier}.desktop": "-", f"./usr/share/icons/hicolor/{width}x{height}/apps/{binary}.png": "-",
    }
    listed = {}
    for line in contents.read_text(encoding="utf-8", errors="replace").splitlines():
        found = TAR_LINE.match(line)
        if found is None:
            problems.append(f"dpkg-deb --contents printed a line this check can't read: {line!r}")
            continue
        kind, mode, owner, group, path = found.groups()
        if (owner, group) != ("root", "root"):
            problems.append(f"{path} is owned by {owner}/{group}, not root")
        if mode[7] == "w" or mode[2] in "sS" or mode[5] in "sS":
            problems.append(f"{path} is writable by anyone or runs as its owner ({mode})")
        listed[path if kind != "d" or path.endswith("/") else path + "/"] = "x" if kind == "-" and mode[2] == "x" else kind
    for path in sorted(set(listed) - set(expected)):
        problems.append(f"the .deb installs {path}, which it mustn't")
    for path in sorted(set(expected) - set(listed)):
        problems.append(f"the .deb doesn't install {path}")
    kinds = {"d": "a folder", "-": "a file", "x": "an executable", "l": "a link"}
    for path in sorted(set(expected) & set(listed)):
        if listed[path] != expected[path]:
            problems.append(f"{path} is {kinds[listed[path]]}, not {kinds[expected[path]]}")
    for problem in problems:
        print(problem)
    if problems:
        return 1
    print(f"the .deb installs {package} {version_}: /usr/bin/{binary}, its menu entry and its icon, and runs no script", file=sys.stderr)
    return 0


def appimage(root, name, binary):
    """What `--appimage-extract` unpacked of the AppImage (squashfs-root): AppRun, the icon and the menu entry at its top, which link only
    inside it, the app's binary, the web view's helper processes and its library, GStreamer's libraries, plugins, the one helper (the plugin scanner) and
    the hook that points at them, which AppRun sources, no file that runs as its owner or group, and no link leaving the image; then the menu entry's own
    check."""
    problems = []
    top = sorted(path.name for path in root.iterdir())
    # linuxdeploy's GTK plugin wraps AppRun (AppRun.wrapped, then AppRun runs its hooks first), and linuxdeploy copies the icon to the top
    # under the binary's name beside Tauri's own.
    allowed = sorted(["AppRun", "AppRun.wrapped", ".DirIcon", f"{name}.desktop", f"{name}.png", f"{binary}.png", "apprun-hooks", "usr"])
    if top != allowed:
        problems.append(f"the AppImage's top holds {', '.join(top)}, not {', '.join(allowed)}")
    for required in [f"usr/bin/{binary}", "usr/lib/x86_64-linux-gnu/webkit2gtk-4.1/WebKitNetworkProcess",
                     "usr/lib/x86_64-linux-gnu/webkit2gtk-4.1/WebKitWebProcess", "usr/lib/libwebkit2gtk-4.1.so.0", "AppRun",
                     "AppRun.wrapped"]:
        path = root / required
        if not path.is_file() or not os.access(path, os.X_OK) and required != "usr/lib/libwebkit2gtk-4.1.so.0":
            problems.append(f"the AppImage holds no {required} to run")
    # The GStreamer libraries and plugins WebKit plays media with (the plugin script of linuxdeploy copies them), its scanner, and the hook that
    # makes AppRun point GStreamer at them and at nothing of the host: a host's own plugins, of another version, are refused by GStreamer.
    for required in ["usr/lib/libgstreamer-1.0.so.0", "usr/lib/gstreamer-1.0/libgstapp.so", "usr/lib/gstreamer-1.0/libgstautodetect.so",
                     "usr/lib/gstreamer-1.0/libgstplayback.so", "usr/lib/gstreamer-1.0/libgstcoreelements.so",
                     "usr/lib/gstreamer-1.0/libgstpulseaudio.so", "usr/lib/gstreamer-1.0/libgsttypefindfunctions.so",
                     "usr/lib/gstreamer-1.0/libgstaudioconvert.so", "usr/lib/gstreamer-1.0/libgstfaad.so", "usr/lib/libfaad.so.2",
                     "usr/lib/gstreamer1.0/gstreamer-1.0/gst-plugin-scanner"]:
        if not (root / required).is_file():
            problems.append(f"the AppImage holds no {required}, so the web view finds no GStreamer plugins")
    hook = root / "apprun-hooks" / "linuxdeploy-plugin-gstreamer.sh"
    hook_text = hook.read_text(errors="replace") if hook.is_file() else ""
    hook_lines = [line.strip() for line in hook_text.splitlines()]
    for line in ('export GST_PLUGIN_SYSTEM_PATH_1_0="${APPDIR}/usr/lib/gstreamer-1.0"', 'export GST_PLUGIN_PATH_1_0="${APPDIR}/usr/lib/gstreamer-1.0"',
                 'export GST_PLUGIN_SCANNER_1_0="${APPDIR}/usr/lib/gstreamer1.0/gstreamer-1.0/gst-plugin-scanner"'):
        if line not in hook_lines:
            problems.append(f"apprun-hooks/linuxdeploy-plugin-gstreamer.sh doesn't hold {line}")
    # AppRun is linuxdeploy's script, which sources one line per hook it found (the GTK one as well as GStreamer's): this hook's own line has to be
    # there, or nothing points GStreamer at the plugins inside the AppImage and the host's, of another version, are refused.
    app_run = root / "AppRun"
    if app_run.is_file() and not re.search(r'^[ \t]*source "\$this_dir"/apprun-hooks/"linuxdeploy-plugin-gstreamer\.sh"[ \t]*$',
                                           app_run.read_text(errors="replace"), re.MULTILINE):
        problems.append("AppRun doesn't source apprun-hooks/linuxdeploy-plugin-gstreamer.sh, so GStreamer is not pointed at the plugins inside the AppImage")
    # The scanner is the one helper: the folder holds nothing else (the PTP helper, which would run with a capability, isn't ours to ship), and the
    # plugins are the over a hundred of Ubuntu's three packages, not a few.
    helpers = root / "usr/lib/gstreamer1.0/gstreamer-1.0"
    held = sorted(path.name for path in helpers.iterdir()) if helpers.is_dir() else []
    if held != ["gst-plugin-scanner"]:
        problems.append(f"usr/lib/gstreamer1.0/gstreamer-1.0/ holds {', '.join(held) or 'nothing'}, not gst-plugin-scanner alone")
    plugins = root / "usr/lib/gstreamer-1.0"
    count = len(list(plugins.glob("libgst*.so"))) if plugins.is_dir() else 0
    if count < 80:
        problems.append(f"usr/lib/gstreamer-1.0/ holds {count} libgst*.so plugins, not at least 80 (Ubuntu's libgstreamer1.0-0, gstreamer1.0-plugins-base and -good have over 100)")
    for link, target in ((".DirIcon", f"{name}.png"), (f"{name}.desktop", f"usr/share/applications/{name}.desktop")):
        if not (root / link).is_symlink() or os.readlink(root / link) != target:
            problems.append(f"the AppImage's {link} doesn't link to {target}")
    resolved_root = root.resolve()
    for path in sorted(root.rglob("*")):
        # Nothing in the image runs as its owner or its group: not the PTP helper (setuid root or a file capability on a host), nor anything else.
        if path.name == "gst-ptp-helper":
            problems.append(f"{path.relative_to(root)} is in the AppImage, which carries no gst-ptp-helper")
        if stat.S_ISREG(path.lstat().st_mode) and path.lstat().st_mode & (stat.S_ISUID | stat.S_ISGID):
            problems.append(f"{path.relative_to(root)} runs as its owner or group (setuid or setgid)")
        if path.is_symlink():
            target = os.readlink(path)
            landing = (path.parent / target).resolve() if not os.path.isabs(target) else Path(target)
            if os.path.isabs(target) or resolved_root not in (landing, *landing.parents):
                problems.append(f"{path.relative_to(root)} links outside the AppImage, to {target}")
    entry = root / "usr" / "share" / "applications" / f"{name}.desktop"
    if not entry.is_file() or desktop_entry(entry, name, binary) != 0:
        problems.append(f"the AppImage's menu entry {entry.name} isn't the app's")
    for problem in problems:
        print(problem)
    if problems:
        return 1
    print(f"the AppImage holds {binary}, the web view's processes and the menu entry, and links nowhere outside it", file=sys.stderr)
    return 0


PT_INTERP, PT_DYNAMIC, DT_NEEDED = 3, 2, 1
# The runtime sits at the AppImage's start, well inside this; the image after it is the squashfs.
RUNTIME_BYTES = 4 * 1024 * 1024


def elf_static(path):
    """The AppImage's runtime, the ELF program at its start: an x86-64 one that loads no shared library, the type-2 runtime that needs no
    libfuse2, which Ubuntu 24.04 no longer installs. It has no interpreter (PT_INTERP), so nothing could load a library for it, and its
    dynamic section, which a static position-independent program keeps to relocate itself, names none (DT_NEEDED)."""
    with open(path, "rb") as file:
        data = file.read(RUNTIME_BYTES)
    if not data.startswith(b"\x7fELF") or len(data) < 64:
        fail(f"{path} doesn't start with an ELF program")
    if data[4] != 2 or data[5] != 1 or int.from_bytes(data[18:20], "little") != 62:
        fail(f"{path}'s runtime isn't a 64-bit x86-64 program")
    phoff, phentsize, phnum = int.from_bytes(data[32:40], "little"), int.from_bytes(data[54:56], "little"), int.from_bytes(data[56:58], "little")
    if phnum == 0 or phentsize < 56 or phoff + phentsize * phnum > len(data):
        fail(f"{path}'s runtime has no program headers this check can read")
    problems = []
    for index in range(phnum):
        header = data[phoff + index * phentsize: phoff + (index + 1) * phentsize]
        kind = int.from_bytes(header[0:4], "little")
        if kind == PT_INTERP:
            problems.append("it names an interpreter (PT_INTERP), which loads shared libraries for it")
        if kind == PT_DYNAMIC:
            offset, size = int.from_bytes(header[8:16], "little"), int.from_bytes(header[32:40], "little")
            if offset + size > len(data):
                fail(f"{path}'s runtime has a dynamic section this check can't read")
            tags = [int.from_bytes(data[entry: entry + 8], "little") for entry in range(offset, offset + size - 15, 16)]
            if DT_NEEDED in tags:
                problems.append(f"its dynamic section needs {tags.count(DT_NEEDED)} shared libraries (DT_NEEDED)")
    for problem in problems:
        print(f"{path.name}'s runtime is linked dynamically: {problem}, which the system may lack (libfuse2 among them)")
    if problems:
        return 1
    print(f"{path.name}'s runtime is static", file=sys.stderr)
    return 0


# The install window of the Mac's DMG: its size, the hidden toolbar, the picture behind it, and the app's and the Applications link's places.
# Finder keeps all of it in the volume's .DS_Store, which Finder itself writes only from a window on screen (a script of Finder is flaky on a
# build machine with nobody logged in), so this writes the file directly, in the format the ds_store and mac_alias libraries read, with the
# standard library alone. The window is 660 x 400 points: the app at (180, 190) and the link at (480, 190), with the arrow the picture draws
# between them (macos/dmg/background.svg, whose 2x PNG is tagged 144 dpi so that Finder draws it at 660 x 400).
DMG_WINDOW = (200, 120, 660, 400)
DMG_ICON_SIZE = 128.0
DMG_TEXT_SIZE = 13.0
DMG_APP_AT = (180, 190)
DMG_APPLICATIONS_AT = (480, 190)
DMG_BACKGROUND_FOLDER = ".background"
DMG_BACKGROUND_FILE = "background.png"


def _alias_tag(tag, data):
    return struct.pack(">hh", tag, len(data)) + data + (b"\0" if len(data) & 1 else b"")


def dmg_background_alias(volume, folder, file):
    """The alias record Finder finds the window's picture by, <volume>/<folder>/<file>: version 2, with the volume's and the file's names and
    paths and none of this machine's identifiers, so that it is found by its path on whatever mount the DMG gets."""
    body = struct.pack(
        ">h28pI2shI64pII4s4shhI2s10s",
        0,  # kind: a file
        volume.replace(":", "/").encode("utf-8"),
        0,  # the volume's creation date
        b"H+",
        0,  # a fixed disk
        0,  # the folder's identifier
        file.replace(":", "/").encode("utf-8"),
        0,  # the file's identifier
        0,  # its creation date
        b"\0\0\0\0",
        b"\0\0\0\0",
        -1,
        -1,
        0,
        b"\0\0",
        b"\0" * 10,
    )
    carbon = f"{volume}:{folder}:\0{file}".encode("utf-8")
    tail = b"".join(
        [
            _alias_tag(0, folder.encode("utf-8")),  # the folder's name
            struct.pack(">hhQhhQ", 16, 8, 0, 17, 8, 0),  # the volume's and the file's creation dates, high resolution
            _alias_tag(2, carbon),  # the path, Carbon style
            _alias_tag(14, struct.pack(">h", len(file)) + file.encode("utf-16-be")),
            _alias_tag(15, struct.pack(">h", len(volume)) + volume.encode("utf-16-be")),
            _alias_tag(18, f"/{folder}/{file}".encode("utf-8")),  # the path from the volume
            _alias_tag(19, f"/Volumes/{volume}".encode("utf-8")),  # and where the volume is mounted
            struct.pack(">hh", -1, 0),
        ]
    )
    size = 8 + len(body) + len(tail)
    return struct.pack(">4shh", b"\0\0\0\0", size, 2) + body + tail


def _ds_record(name, code, kind, value):
    """One record of a .DS_Store: the file's name (the folder itself is "."), a four-letter code, a four-letter type, and its value."""
    utf16 = name.encode("utf-16-be")
    head = struct.pack(">I", len(utf16) // 2) + utf16 + code + kind
    if kind == b"blob":
        return head + struct.pack(">I", len(value)) + value
    if kind == b"long":
        return head + struct.pack(">I", value)
    if kind == b"type":
        return head + value
    raise ValueError(f"no record type {kind!r}")


def dmg_ds_store(volume, app_name):
    """The bytes of the install window's .DS_Store: one root block, the header of its one-page tree, and that page holding every record."""
    x, y, width, height = DMG_WINDOW
    window = {
        "ContainerShowSidebar": False,
        "PreviewPaneVisibility": False,
        "ShowPathbar": False,
        "ShowSidebar": False,
        "ShowStatusBar": False,
        "ShowTabView": False,
        "ShowToolbar": False,
        "SidebarWidth": 0,
        "WindowBounds": f"{{{{{x}, {y}}}, {{{width}, {height}}}}}",
    }
    icons = {
        "viewOptionsVersion": 1,
        "arrangeBy": "none",
        "backgroundColorBlue": 1.0,
        "backgroundColorGreen": 1.0,
        "backgroundColorRed": 1.0,
        "backgroundType": 2,
        "backgroundImageAlias": dmg_background_alias(volume, DMG_BACKGROUND_FOLDER, DMG_BACKGROUND_FILE),
        "gridOffsetX": 0.0,
        "gridOffsetY": 0.0,
        "gridSpacing": 100.0,
        "iconSize": DMG_ICON_SIZE,
        "labelOnBottom": True,
        "scrollPositionX": 0.0,
        "scrollPositionY": 0.0,
        "showIconPreview": True,
        "showItemInfo": False,
        "textSize": DMG_TEXT_SIZE,
    }

    def place(at):
        return struct.pack(">IIII", at[0], at[1], 0xFFFFFFFF, 0xFFFF0000)

    records = [
        (".", b"bwsp", b"blob", plistlib.dumps(window, fmt=plistlib.FMT_BINARY)),
        (".", b"icvl", b"type", b"icnv"),
        (".", b"icvp", b"blob", plistlib.dumps(icons, fmt=plistlib.FMT_BINARY)),
        (".", b"vSrn", b"long", 1),
        ("Applications", b"Iloc", b"blob", place(DMG_APPLICATIONS_AT)),
        (app_name + ".app", b"Iloc", b"blob", place(DMG_APP_AT)),
    ]
    records.sort(key=lambda record: (record[0].lower(), record[1]))
    page = struct.pack(">II", 0, len(records)) + b"".join(_ds_record(*record) for record in records)
    if len(page) > 4096:
        fail(f"the install window's records take {len(page)} bytes, more than the one page of 4096 that holds them")
    # The buddy allocator's three blocks, as the ds_store library lays a new file out: the root block (2048 bytes at 0x800), the tree's header
    # (32 at 0x20) and its one page (at 0x2000); the free lists hold what is left of the 2 GB below them.
    root = struct.pack(">II", 3, 0) + struct.pack(">3I", 0x800 | 11, 0x20 | 5, 0x2000 | 13) + b"\0" * (4 * 253)
    root += struct.pack(">I", 1) + struct.pack("B", 4) + b"DSDB" + struct.pack(">I", 1)
    for width_of in range(32):
        free = [0x40 << (width_of - 6)] if 6 <= width_of <= 30 and width_of not in (11, 13) else []
        root += struct.pack(">I", len(free)) + b"".join(struct.pack(">I", offset) for offset in free)
    root += b"\0" * (2048 - len(root))
    header = struct.pack(">I4sIII16s", 1, b"Bud1", 0x800, 0x800, 0x800, b"\x00\x00\x10\x0c\x00\x00\x00\x87\x00\x00\x20\x0b\x00\x00\x00\x00")
    tree = struct.pack(">5I", 2, 0, len(records), 1, 4096)
    out = bytearray(0x4004)
    out[0:36] = header
    out[0x24 : 0x24 + len(tree)] = tree
    out[0x804 : 0x804 + len(root)] = root
    out[0x2004 : 0x2004 + len(page)] = page
    return bytes(out)


def read_ds_store(data):
    """The records of a .DS_Store of one page (what dmg_ds_store writes, and what Finder writes for a window of this few items), as
    (name, code, type, value) with the blob plists decoded; None when it isn't one."""
    try:
        magic, root_at, root_size, again = struct.unpack_from(">4sIII", data, 4)
        if magic != b"Bud1" or root_at != again:
            return None
        root = data[root_at + 4 : root_at + 4 + root_size]
        count, _ = struct.unpack_from(">II", root, 0)
        blocks = struct.unpack_from(f">{count}I", root, 8)
        at = 8 + 4 * ((count + 255) & ~255)
        (names,) = struct.unpack_from(">I", root, at)
        at += 4
        table = {}
        for _ in range(names):
            size = root[at]
            table[bytes(root[at + 1 : at + 1 + size])] = struct.unpack_from(">I", root, at + 1 + size)[0]
            at += 5 + size
        header_at = blocks[table[b"DSDB"]] & ~31
        node, levels, total, _, _ = struct.unpack_from(">5I", data, header_at + 4)
        if levels != 0:
            return None
        page = blocks[node] & ~31
        pointer, entries = struct.unpack_from(">II", data, page + 4)
        if pointer != 0:
            return None
        at = page + 12
        found = []
        for _ in range(entries):
            (length,) = struct.unpack_from(">I", data, at)
            name = data[at + 4 : at + 4 + 2 * length].decode("utf-16-be")
            at += 4 + 2 * length
            code, kind = struct.unpack_from(">4s4s", data, at)
            at += 8
            if kind == b"blob":
                (size,) = struct.unpack_from(">I", data, at)
                value = bytes(data[at + 4 : at + 4 + size])
                at += 4 + size
                if code in (b"bwsp", b"icvp"):
                    value = plistlib.loads(value)
                elif code == b"Iloc":
                    value = struct.unpack(">II", value[:8])
            elif kind == b"long":
                (value,) = struct.unpack_from(">I", data, at)
                at += 4
            elif kind == b"type":
                value = bytes(data[at : at + 4])
                at += 4
            else:
                return None
            found.append((name, code.decode("latin-1"), kind.decode("latin-1"), value))
        return found if len(found) == total else None
    except (struct.error, KeyError, IndexError, ValueError, plistlib.InvalidFileException):
        return None


def png_facts(path):
    """A PNG's width and height in pixels, and the dots per metre its pHYs chunk says (None when it has none)."""
    data = path.read_bytes()
    if data[:8] != b"\x89PNG\r\n\x1a\n":
        fail(f"{path} isn't a PNG")
    width, height = struct.unpack(">II", data[16:24])
    dpm = None
    at = 8
    while at + 8 <= len(data):
        length, kind = struct.unpack(">I4s", data[at : at + 8])
        if kind == b"pHYs":
            dpm = struct.unpack(">II", data[at + 8 : at + 16])
        at += 12 + length
    return width, height, dpm


def dmg_layout(stage, volume, name):
    """Puts the install window's .DS_Store in the folder a DMG is made from, whose .background/background.png is the picture behind it, and
    reads it back: the record of every setting is there. The picture is the window's size at 2x, tagged 144 dpi (5669 dots per metre)."""
    picture = stage / DMG_BACKGROUND_FOLDER / DMG_BACKGROUND_FILE
    if not picture.is_file():
        fail(f"{picture} isn't there")
    width, height, dpm = png_facts(picture)
    if (width, height) != (2 * DMG_WINDOW[2], 2 * DMG_WINDOW[3]) or dpm is None or dpm[0] != 5669 or dpm[1] != 5669:
        fail(f"{picture} is {width} x {height} at {dpm} dots per metre, not {2 * DMG_WINDOW[2]} x {2 * DMG_WINDOW[3]} at (5669, 5669), 144 dpi")
    (stage / ".DS_Store").write_bytes(dmg_ds_store(volume, name))
    problems = dmg_window_problems(stage / ".DS_Store", volume, name)
    for problem in problems:
        print(problem)
    return 1 if problems else 0


def dmg_window_problems(path, volume, name):
    """What is wrong with a .DS_Store as the install window's: printed, and returned."""
    problems = []
    records = read_ds_store(path.read_bytes())
    if records is None:
        problems.append(f"{path.name} isn't a one-page .DS_Store")
    else:
        by = {(entry[0], entry[1]): entry[3] for entry in records}
        window, icons = by.get((".", "bwsp"), {}), by.get((".", "icvp"), {})
        x, y, width, height = DMG_WINDOW
        if window.get("WindowBounds") != f"{{{{{x}, {y}}}, {{{width}, {height}}}}}":
            problems.append(f"the window's bounds are {window.get('WindowBounds')!r}")
        for key in ("ShowToolbar", "ShowSidebar", "ShowStatusBar", "ShowPathbar", "ShowTabView"):
            if window.get(key) is not False:
                problems.append(f"the window shows {key[4:]}")
        if by.get((".", "icvl")) != b"icnv":
            problems.append("the window isn't an icon view")
        if icons.get("backgroundType") != 2 or icons.get("iconSize") != DMG_ICON_SIZE or icons.get("arrangeBy") != "none":
            problems.append("the window has no picture behind it, or its icons aren't 128 points and free")
        alias = icons.get("backgroundImageAlias", b"")
        if f"/{DMG_BACKGROUND_FOLDER}/{DMG_BACKGROUND_FILE}".encode() not in alias or volume.encode() not in alias:
            problems.append("the picture's alias doesn't name the volume and the picture")
        for item, at in ((f"{name}.app", DMG_APP_AT), ("Applications", DMG_APPLICATIONS_AT)):
            if by.get((item, "Iloc")) != at:
                problems.append(f"{item} is at {by.get((item, 'Iloc'))}, not {at}")
    return problems


def dmg(mount, name, volume):
    """The DMG as a person opens it: the app and a link to /Applications to drag it onto, and nothing else in sight; behind them the window's
    hidden layout (its .DS_Store and its picture), as dmg-layout wrote it."""
    listed = sorted(path.name for path in mount.iterdir() if not path.name.startswith("."))
    hidden = sorted(path.name for path in mount.iterdir() if path.name.startswith("."))
    problems = []
    if listed != sorted([f"{name}.app", "Applications"]):
        problems.append(f"the DMG holds {', '.join(listed) or 'nothing'}, not {name}.app and Applications")
    if hidden != sorted([".DS_Store", DMG_BACKGROUND_FOLDER]):
        problems.append(f"the DMG hides {', '.join(hidden) or 'nothing'}, not .DS_Store and {DMG_BACKGROUND_FOLDER}")
    applications = mount / "Applications"
    if not applications.is_symlink() or os.readlink(applications) != "/Applications":
        problems.append("the DMG's Applications isn't a link to /Applications")
    if not (mount / f"{name}.app" / "Contents" / "Info.plist").is_file():
        problems.append(f"the DMG's {name}.app isn't an app bundle")
    folder = mount / DMG_BACKGROUND_FOLDER
    if (sorted(path.name for path in folder.iterdir()) if folder.is_dir() else []) != [DMG_BACKGROUND_FILE]:
        problems.append(f"the DMG's {DMG_BACKGROUND_FOLDER} doesn't hold {DMG_BACKGROUND_FILE} alone")
    store = mount / ".DS_Store"
    if store.is_symlink() or not store.is_file():
        problems.append("the DMG's .DS_Store isn't a file")
    else:
        problems += dmg_window_problems(store, volume, name)
    for problem in problems:
        print(problem)
    if problems:
        return 1
    print(f"the DMG holds {name}.app and the link to /Applications, in a window of {DMG_WINDOW[2]} x {DMG_WINDOW[3]} with its picture", file=sys.stderr)
    return 0


def tarball(archive, name):
    """The updater's .app.tar.gz: the app bundle alone, under <name>.app/, with no AppleDouble (._) file (a plain extraction would add it to
    the bundle and break its seal), no extended attribute, nothing outside it, and its executable still executable."""
    import tarfile

    problems = []
    try:
        with tarfile.open(archive, "r:gz") as tar:
            members = tar.getmembers()
    except (OSError, tarfile.TarError) as error:
        fail(f"{archive}: {error}")
    executable = f"{name}.app/Contents/MacOS/sylo-desktop"
    found = False
    for member in members:
        parts = member.name.rstrip("/").split("/")
        if member.name.startswith("/") or ".." in parts or parts[0] != f"{name}.app":
            problems.append(f"{member.name} is outside {name}.app/")
        if any(part.startswith("._") for part in parts):
            problems.append(f"{member.name} is an AppleDouble file")
        if any(key.startswith(("SCHILY.xattr.", "LIBARCHIVE.xattr.")) for key in member.pax_headers):
            problems.append(f"{member.name} carries extended attributes")
        if not (member.isdir() or member.isfile() or member.issym()):
            problems.append(f"{member.name} is neither a file, a folder nor a link")
        if member.issym() and (member.linkname.startswith("/") or ".." in member.linkname.split("/")):
            problems.append(f"{member.name} links outside the bundle, to {member.linkname}")
        if member.name == executable:
            found = member.isfile() and member.mode & 0o111 == 0o111
    if not found:
        problems.append(f"{executable} isn't there as an executable")
    for problem in problems:
        print(problem)
    if problems:
        return 1
    print(f"{archive.name} holds {name}.app alone, with no AppleDouble file or extended attribute", file=sys.stderr)
    return 0


def tree_paths(root, prefixes):
    """Every file under an installer's unpacked tree (the .deb's, the AppImage's): none holds a path of the machine that built it. A link
    counts by where it points."""
    problems = []
    for path in sorted(root.rglob("*")):
        if path.is_symlink():
            problems.extend(paths_in(path.relative_to(root), os.readlink(path).encode("utf-8"), prefixes))
        elif path.is_file():
            problems.extend(paths_in(path.relative_to(root), path.read_bytes(), prefixes))
    for problem in problems:
        print(problem)
    if problems:
        return 1
    print(f"nothing under {root.name} holds a path under the folders it was built from", file=sys.stderr)
    return 0


def entitlements(signed, keys):
    """The entitlements the app's signature carries: these, each true, and no other. The sandbox, JIT, unsigned executable memory, disabled
    library validation, get-task-allow or anything else would each loosen the hardened runtime or what the app may reach."""
    granted = load_plist(signed)
    if not isinstance(granted, dict):
        fail(f"{signed} holds no dictionary of entitlements")
    problems = [f"the app is signed with {key}, which it mustn't be" for key in sorted(set(granted) - set(keys))]
    problems.extend(f"the app isn't signed with {key} = true" for key in sorted(set(keys)) if granted.get(key) is not True)
    for problem in problems:
        print(problem)
    if problems:
        return 1
    print(f"the app is signed with {', '.join(sorted(set(keys)))} alone", file=sys.stderr)
    return 0


# The entitlements a channel's Developer ID build carries beyond the one every build has: the Keychain group that lets it keep Secure Enclave
# keys, which the system allows only for an app whose provisioning profile grants it (and which kills any other app that claims it at launch).
PROFILE_ENTITLEMENTS = ("com.apple.application-identifier", "com.apple.developer.team-identifier", "keychain-access-groups")


def profile_team(data, identifier, development=False):
    """The team and the problems of a decoded provisioning profile for the app identifier `identifier`: a Developer ID one (every device), or with
    `development` an owner's Apple Development one, which names the Macs it provisions."""
    if not isinstance(data, dict):
        return "", ["the provisioning profile isn't a dictionary"]
    granted = data.get("Entitlements")
    teams = data.get("TeamIdentifier")
    if not isinstance(granted, dict) or not isinstance(teams, list) or len(teams) != 1 or not isinstance(teams[0], str) or not teams[0]:
        return "", ["the provisioning profile holds no entitlements, or not exactly one team"]
    team, problems = teams[0], []
    if granted.get("com.apple.application-identifier") != f"{team}.{identifier}":
        problems.append(f"the provisioning profile's App ID isn't this team's {identifier}")
    if granted.get("com.apple.developer.team-identifier") != team:
        problems.append("the provisioning profile's team identifier isn't its team")
    groups = granted.get("keychain-access-groups")
    if not isinstance(groups, list) or (f"{team}.{identifier}" not in groups and f"{team}.*" not in groups):
        problems.append(f"the provisioning profile doesn't grant the Keychain group of {identifier}")
    expires = data.get("ExpirationDate")
    if not isinstance(expires, datetime):
        problems.append("the provisioning profile has no expiry")
    elif expires.replace(tzinfo=None) <= datetime.now(timezone.utc).replace(tzinfo=None):
        problems.append("the provisioning profile has expired")
    named = data.get("ProvisionedDevices")
    if development:
        if data.get("ProvisionsAllDevices") is True or not isinstance(named, list) or not named:
            problems.append("the provisioning profile isn't a development one (it provisions every device, or none is named)")
    elif data.get("ProvisionsAllDevices") is not True:
        problems.append("the provisioning profile isn't a Developer ID one (it provisions named devices, or none)")
    if "OSX" not in (data.get("Platform") or []):
        problems.append("the provisioning profile isn't a macOS one")
    return team, problems


def profile(path, identifier, development=False):
    _, problems = profile_team(load_plist(path), identifier, development)
    for problem in problems:
        print(problem)
    if problems:
        return 1
    print(f"the provisioning profile is a {'development' if development else 'Developer ID'} one for {identifier}, grants its Keychain group and hasn't expired", file=sys.stderr)
    return 0


def stamp_entitlements(template, path, identifier, out, development=False):
    """A channel's entitlements template with the profile's team in place of TEAM_ID (and an owner's app identifier in place of APP_ID), so
    the team is read from the profile, never repeated."""
    team, problems = profile_team(load_plist(path), identifier, development)
    for problem in problems:
        print(problem)
    if problems:
        return 1
    try:
        text = Path(template).read_text(encoding="utf-8")
        Path(out).write_text(text.replace("TEAM_ID", team).replace("APP_ID", identifier), encoding="utf-8")
    except OSError as error:
        fail(f"{template}: {error}")
    print(f"wrote {Path(out).name} for {identifier}", file=sys.stderr)
    return 0


def channel_entitlements(signed, path, identifier, certificate, development=False):
    """A channel's Developer ID app (or an owner's development one) is signed with exactly apple-events, audio input and the three the profile
    grants, the Keychain group of this app alone."""
    data = load_plist(path)
    team, problems = profile_team(data, identifier, development)
    granted = load_plist(signed)
    if not isinstance(granted, dict):
        fail(f"{signed} holds no dictionary of entitlements")
    try:
        leaf = Path(certificate).read_bytes()
    except OSError as error:
        fail(f"{certificate}: {error}")
    listed = data.get("DeveloperCertificates") if isinstance(data, dict) else None
    if not isinstance(listed, list) or leaf not in listed:
        problems.append("the app is signed with a certificate its provisioning profile doesn't list")
    wanted = {
        "com.apple.security.automation.apple-events": True,
        "com.apple.security.device.audio-input": True,
        "com.apple.application-identifier": f"{team}.{identifier}",
        "com.apple.developer.team-identifier": team,
        "keychain-access-groups": [f"{team}.{identifier}"],
    }
    problems.extend(f"the app is signed with {key}, which it mustn't be" for key in sorted(set(granted) - set(wanted)))
    problems.extend(f"the app isn't signed with the {key} it needs" for key in sorted(wanted) if granted.get(key) != wanted[key])
    for problem in problems:
        print(problem)
    if problems:
        return 1
    print(f"the app is signed with apple-events, audio input, {', '.join(PROFILE_ENTITLEMENTS)}, the Keychain group of {identifier} alone", file=sys.stderr)
    return 0


# The certificates the app may be signed with, by the start of their common name: a developer's own, whose designated requirement stays the
# same from build to build, so macOS keeps their grants; and the team's Developer ID, the only one Apple notarizes for a download.
SIGNING_KINDS = {"development": "Apple Development: ", "developer-id": "Developer ID Application: "}
CERTIFICATES = {"development": "an Apple Development certificate", "developer-id": "a Developer ID Application certificate"}
IDENTITY_LINE = re.compile(r'^\s*\d+\)\s+([0-9A-Fa-f]{40})\s+"(.+)"')
SHA1 = re.compile(r"[0-9A-Fa-f]{40}")


def identity(identities, wanted):
    """The signing identity `wanted` names among the valid ones `security find-identity -v -p codesigning` listed: by its SHA-1, or by its
    name or part of it, as codesign takes either, but naming exactly one (an exact name wins). Prints its kind and SHA-1, which codesign
    then signs with, so a second certificate with the same name, such as a renewal, can't be taken instead."""
    try:
        text = identities.read_text(encoding="utf-8", errors="replace")
    except OSError as error:
        fail(f"{identities}: {error}")
    listed = {}
    for line in text.splitlines():
        found = IDENTITY_LINE.match(line)
        if found:
            listed.setdefault(found.group(1).upper(), found.group(2))
    if SHA1.fullmatch(wanted):
        matches = [(sha, name) for sha, name in listed.items() if sha == wanted.upper()]
    else:
        matches = [(sha, name) for sha, name in listed.items() if wanted in name]
        matches = [match for match in matches if match[1] == wanted] or matches
    if not matches:
        fail(f"no valid signing identity matches {wanted!r}, among the {len(listed)} `security find-identity -v -p codesigning` lists")
    if len(matches) > 1:
        fail(f"{wanted!r} matches {len(matches)} signing identities ({'; '.join(name for _, name in matches)}): give one's SHA-1")
    sha, name = matches[0]
    kind = next((kind for kind, prefix in SIGNING_KINDS.items() if name.startswith(prefix)), None)
    if kind is None:
        fail(f"{name} is neither an Apple Development nor a Developer ID Application identity, the only two Sylo.app is signed with")
    print(f"{kind} {sha}")
    print(f"signing with {name}", file=sys.stderr)
    return 0


CODE_DIRECTORY_FLAGS = re.compile(r"^CodeDirectory .* flags=0x[0-9a-f]+\(([^)]*)\) ", re.MULTILINE)
TEAM_ID = re.compile(r"[0-9A-Z]{10}")


def signature(details, kind):
    """codesign's account of the app's signature: under the hardened runtime and no other flag, and of the kind it was signed as. Ad hoc names
    no certificate; an Apple Development or Developer ID signature names its certificate first among its authorities, and its team. A
    Developer ID signature also carries a secure timestamp (Timestamp=; Signed Time= is only the signing machine's clock), which Apple
    requires to notarize it."""
    if kind != "adhoc" and kind not in SIGNING_KINDS:
        fail(f"no signature kind named {kind}: adhoc, development or developer-id")
    try:
        text = details.read_text(encoding="utf-8", errors="replace")
    except OSError as error:
        fail(f"{details}: {error}")
    lines = text.splitlines()
    authorities = [line.removeprefix("Authority=") for line in lines if line.startswith("Authority=")]
    teams = [line.removeprefix("TeamIdentifier=") for line in lines if line.startswith("TeamIdentifier=")]
    flags = CODE_DIRECTORY_FLAGS.search(text)
    expected = "adhoc,runtime" if kind == "adhoc" else "runtime"
    problems = []
    if flags is None or flags.group(1) != expected:
        problems.append(f"its flags are ({flags.group(1) if flags else 'unknown'}), not ({expected})")
    if kind == "adhoc":
        if "Signature=adhoc" not in lines:
            problems.append("it isn't ad hoc")
        if authorities:
            problems.append(f"it names a certificate, {authorities[0]}")
    else:
        if "Signature=adhoc" in lines:
            problems.append(f"it's ad hoc, not signed with {CERTIFICATES[kind]}")
        if not authorities or not authorities[0].startswith(SIGNING_KINDS[kind]):
            problems.append(f"its certificate is {authorities[0] if authorities else 'none'}, not {CERTIFICATES[kind]}")
        if len(teams) != 1 or not TEAM_ID.fullmatch(teams[0]):
            problems.append(f"it names no team ({', '.join(teams) or 'no TeamIdentifier'})")
        if kind == "developer-id" and not any(line.startswith("Timestamp=") for line in lines):
            problems.append("it carries no secure timestamp, which Apple requires to notarize it")
    for problem in problems:
        print(f"the signature: {problem}")
    if problems:
        return 1
    print(f"the app's signature is {'ad hoc' if kind == 'adhoc' else authorities[0]}'s, under the hardened runtime", file=sys.stderr)
    return 0


def dmg_signature(details):
    """codesign's account of a DMG's own signature, as `desktop dmg` signs one for a download: a Developer ID Application certificate's,
    first among its authorities, its team named, and a secure timestamp, which Apple requires to notarize it. A disk image has no hardened
    runtime, so its flags aren't read."""
    try:
        lines = details.read_text(encoding="utf-8", errors="replace").splitlines()
    except OSError as error:
        fail(f"{details}: {error}")
    authorities = [line.removeprefix("Authority=") for line in lines if line.startswith("Authority=")]
    teams = [line.removeprefix("TeamIdentifier=") for line in lines if line.startswith("TeamIdentifier=")]
    problems = []
    if "Signature=adhoc" in lines or not authorities or not authorities[0].startswith(SIGNING_KINDS["developer-id"]):
        problems.append(f"its certificate is {authorities[0] if authorities else 'none'}, not {CERTIFICATES['developer-id']}")
    if len(teams) != 1 or not TEAM_ID.fullmatch(teams[0]):
        problems.append(f"it names no team ({', '.join(teams) or 'no TeamIdentifier'})")
    if not any(line.startswith("Timestamp=") for line in lines):
        problems.append("it carries no secure timestamp, which Apple requires to notarize it")
    for problem in problems:
        print(f"the DMG's signature: {problem}")
    if problems:
        return 1
    print(f"the DMG's signature is {authorities[0]}'s, timestamped", file=sys.stderr)
    return 0


# The sign command tools/ci/win-sign.sh writes for the bundler: Git's bash.exe running that script's `sign` on each file (%1).
WIN_BASH = re.compile(r"[A-Za-z]:\\(?:[^\\\"]+\\)*bin\\bash\.exe")
WIN_SIGN_SCRIPT = re.compile(r"[A-Za-z]:/(?:[^/\"]+/)*tools/ci/win-sign\.sh")


def sign_config(path):
    """The one extra config `desktop installers` hands the Windows bundler: bundle.windows.signCommand and nothing else, that command
    tools/ci/win-sign.sh's own (Git's bash.exe, the script, `sign`, %1), so a config passed in can change no other setting of the build."""
    conf = load_json(path)
    command = None
    if isinstance(conf, dict) and set(conf) == {"bundle"}:
        bundle = conf["bundle"]
        if isinstance(bundle, dict) and set(bundle) == {"windows"} and isinstance(bundle["windows"], dict) and set(bundle["windows"]) == {"signCommand"}:
            command = bundle["windows"]["signCommand"]
    ok = (
        isinstance(command, dict)
        and set(command) == {"cmd", "args"}
        and isinstance(command["cmd"], str)
        and WIN_BASH.fullmatch(command["cmd"]) is not None
        and isinstance(command["args"], list)
        and len(command["args"]) == 3
        and isinstance(command["args"][0], str)
        and WIN_SIGN_SCRIPT.fullmatch(command["args"][0]) is not None
        and command["args"][1:] == ["sign", "%1"]
    )
    if not ok:
        print(f"{path} isn't bundle.windows.signCommand alone, running tools/ci/win-sign.sh sign %1 with Git's bash.exe")
        return 1
    print("the Windows bundler signs each file with tools/ci/win-sign.sh", file=sys.stderr)
    return 0


SUBMISSION_ID = re.compile(r"[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}")


def notary(result):
    """What `notarytool submit --wait --output-format json` printed: its last JSON object. Prints the submission's id, which its log is
    fetched by, and passes only if Apple accepted it: notarytool can exit 0 for an upload Apple then found invalid."""
    try:
        text = result.read_text(encoding="utf-8", errors="replace")
    except OSError as error:
        fail(f"{result}: {error}")
    submission = None
    for chunk in [text, *reversed(text.splitlines())]:
        try:
            parsed = json.loads(chunk)
        except ValueError:
            continue
        if isinstance(parsed, dict):
            submission = parsed
            break
    if submission is None:
        fail(f"{result} holds no result from notarytool")
    submission_id, status = submission.get("id"), submission.get("status")
    if isinstance(submission_id, str) and SUBMISSION_ID.fullmatch(submission_id):
        print(submission_id)
    if status != "Accepted":
        print(f"Apple's notary service answered {status!r}: {submission.get('message')!r}", file=sys.stderr)
        return 1
    print(f"Apple accepted submission {submission_id}", file=sys.stderr)
    return 0


def main(argv):
    usage = (
        "usage: rust_checks.py policy|accepted|exemptions|bypasses|acceptances|manifests|linked|vet-metadata|build-scripts|toolchain|workspace|lint-escapes"
        "|clippy-config|clippy-bans|paths|app-paths|info-plist|entitlements|profile|stamp-entitlements|channel-entitlements"
        "|identity|signature|dmg-signature|notary|sign-config|version|channel"
        "|info-stamp|home-agent-stamp|home-agent|tools"
        "|extract-zip|nsis|setup-exe|deb-fix|desktop-entry|deb|appimage|elf-static|dmg|dmg-layout|tarball|tree-paths"
        " <arguments> (the module's docstring says which)"
    )
    if len(argv) < 2:
        fail(usage)
    command, args = argv[1], argv[2:]
    if command == "policy" and len(args) >= 3:
        return policy(Path(args[0]), Path(args[1]), args[2:])
    if command == "exemptions" and len(args) == 2:
        return exemptions(Path(args[0]), Path(args[1]))
    if command == "accepted" and len(args) == 3:
        return accepted(Path(args[0]), Path(args[1]), Path(args[2]))
    if command == "acceptances" and len(args) == 2:
        return acceptances(Path(args[0]), Path(args[1]))
    if command == "bypasses" and len(args) == 2:
        return bypasses(Path(args[0]), Path(args[1]))
    if command == "manifests" and len(args) == 1:
        return manifests(Path(args[0]))
    if command == "linked" and len(args) == 1:
        return linked(Path(args[0]))
    if command == "vet-metadata" and len(args) == 1:
        return vet_metadata(Path(args[0]))
    if command == "build-scripts" and len(args) == 1:
        return build_scripts(Path(args[0]))
    if command == "toolchain" and len(args) in (1, 2):
        return toolchain(Path(args[0]), args[1] if len(args) == 2 else None)
    if command == "workspace" and len(args) == 2:
        return workspace(Path(args[0]), args[1])
    if command == "lint-escapes" and args:
        return lint_escapes([Path(arg) for arg in args])
    if command == "clippy-config" and len(args) == 1:
        return clippy_config(Path(args[0]))
    if command == "clippy-bans" and len(args) >= 4:
        return clippy_bans(Path(args[0]), Path(args[1]), Path(args[2]), args[3:])
    if command == "paths" and len(args) >= 2:
        return paths(Path(args[0]), [arg for arg in args[1:] if arg])
    if command == "app-paths" and len(args) >= 2:
        return app_paths(Path(args[0]), [arg for arg in args[1:] if arg])
    if command == "info-plist" and len(args) == 3:
        return info_plist(Path(args[0]), Path(args[1]), Path(args[2]))
    if command == "info-plist" and len(args) == 6:
        return info_plist(Path(args[0]), Path(args[1]), Path(args[2]), Path(args[3]), args[4], args[5])
    if command == "info-stamp" and len(args) == 6:
        return info_stamp(Path(args[0]), Path(args[1]), *args[2:])
    if command == "home-agent-stamp" and len(args) == 3:
        return home_agent_stamp(Path(args[0]), Path(args[1]), args[2])
    if command == "home-agent" and len(args) == 2:
        return home_agent(Path(args[0]), args[1])
    if command == "version" and len(args) == 3:
        return version(Path(args[0]), args[1], args[2])
    if command == "channel" and len(args) in (5, 6):
        return channel(Path(args[0]), Path(args[1]), *args[2:])
    if command == "tools" and args:
        return tools(args[0], args[1:])
    if command == "extract-zip" and len(args) == 3:
        return extract_zip(Path(args[0]), Path(args[1]), args[2])
    if command == "nsis" and len(args) == 7:
        return nsis(Path(args[0]), Path(args[1]), Path(args[2]), *args[3:])
    if command == "setup-exe" and len(args) == 1:
        return setup_exe(Path(args[0]))
    if command == "deb-fix" and len(args) == 4:
        return deb_fix(Path(args[0]), *args[1:])
    if command == "desktop-entry" and len(args) == 3:
        return desktop_entry(Path(args[0]), args[1], args[2])
    if command == "deb" and len(args) == 7:
        return deb(Path(args[0]), Path(args[1]), *args[2:6], Path(args[6]))
    if command == "appimage" and len(args) == 3:
        return appimage(Path(args[0]), args[1], args[2])
    if command == "elf-static" and len(args) == 1:
        return elf_static(Path(args[0]))
    if command == "dmg" and len(args) == 3:
        return dmg(Path(args[0]), args[1], args[2])
    if command == "dmg-layout" and len(args) == 3:
        return dmg_layout(Path(args[0]), args[1], args[2])
    if command == "tarball" and len(args) == 2:
        return tarball(Path(args[0]), args[1])
    if command == "tree-paths" and len(args) >= 2:
        return tree_paths(Path(args[0]), [arg for arg in args[1:] if arg])
    if command == "entitlements" and len(args) >= 2:
        return entitlements(Path(args[0]), args[1:])
    if command == "profile" and len(args) in (2, 3) and args[2:] in ([], ["development"]):
        return profile(Path(args[0]), args[1], len(args) == 3)
    if command == "stamp-entitlements" and len(args) in (4, 5) and args[4:] in ([], ["development"]):
        return stamp_entitlements(args[0], Path(args[1]), args[2], args[3], len(args) == 5)
    if command == "channel-entitlements" and len(args) in (4, 5) and args[4:] in ([], ["development"]):
        return channel_entitlements(Path(args[0]), Path(args[1]), args[2], args[3], len(args) == 5)
    if command == "identity" and len(args) == 2:
        return identity(Path(args[0]), args[1])
    if command == "signature" and len(args) == 2:
        return signature(Path(args[0]), args[1])
    if command == "notary" and len(args) == 1:
        return notary(Path(args[0]))
    if command == "dmg-signature" and len(args) == 1:
        return dmg_signature(Path(args[0]))
    if command == "sign-config" and len(args) == 1:
        return sign_config(Path(args[0]))
    fail(usage)


if __name__ == "__main__":
    sys.exit(main(sys.argv))
